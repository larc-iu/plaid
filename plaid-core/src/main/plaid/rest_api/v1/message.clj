(ns plaid.rest-api.v1.message
  (:require [plaid.rest-api.v1.auth :as pra]
            [buddy.sign.jwt :as jwt]
            [taoensso.timbre :as log]
            [plaid.server.events :as events]
            [plaid.server.log-buffer :as log-buffer]
            [plaid.sql.api-token :as api-token]
            [plaid.sql.operation :as op]
            [plaid.sql.operation-group :as og]
            [plaid.sql.project :as prj]
            [plaid.sql.service-registry :as service-registry]
            [plaid.sql.user :as user]
            [clojure.core.async :as async]
            [clojure.data.json :as json]
            [clojure.string :as str]
            [org.httpkit.server :as http-kit]))

(defn get-project-id [{params :parameters}]
  (-> params :path :id))

(defn- opener-of
  "The credential `req` was let in with, as a stream registry keeps it whole
  under `:opener` for `still-entitled?`: the user, the API token
  (`:token-id`), a session token's password_changes claim
  (`:token-version`), the token's `exp` claim (`:token-exp`), a delegated
  token's `scope/runner` and `delegated/api-token` claims (`:runner`,
  `:origin-token`) and the database its standing is checked in (`:db`). A
  service channel's has no `:runner` or `:origin-token`, since a delegated
  token cannot open one."
  [req]
  {:user-id (pra/->user-id req)
   :token-id (:api-token/id req)
   :token-version (-> req :jwt-data :version)
   :token-exp (-> req :jwt-data :exp)
   :runner (-> req :jwt-data :scope/runner)
   :origin-token (-> req :jwt-data :delegated/api-token)
   :db (:db req)})

(defn- still-entitled?
  "Would the credential that opened this channel (an entry's `:opener`, see
  `opener-of`) still be let in to open it now? The same questions `wrap-read-jwt` and the route's privilege
  middleware ask: the user exists and is active, an API token is not
  revoked, a session token's password_changes claim still matches, and the
  user holds `privilege` on the project (`:project/writers` for a service
  channel, `:project/readers` for a /listen stream) or is an admin. The
  project must also still exist, since the privilege check lets an admin in
  on any project id, and an admin's channel has to close when its project
  is deleted. And a token that expires (`token-exp`, its `exp` claim) is
  let in only until then. A delegated token handed to a service someone else
  runs (`runner`, its `scope/runner` claim) is let in only while that runner
  may act for others on the project (`pra/runner-delegates?`), as
  `wrap-read-jwt` asks of every request it makes. A delegated token obtained
  by a request signed with a named API token (`origin-token`, its
  `delegated/api-token` claim) is let in only while that API token is
  active."
  [{:keys [project-id opener]} privilege]
  (let [{:keys [db user-id token-id token-version token-exp runner origin-token]} opener
        account (user/get-internal db user-id)]
    (boolean
     (and account
          (or (nil? token-exp) (< (quot (System/currentTimeMillis) 1000) token-exp))
          (prj/get db project-id)
          (nil? (:user/deactivated-at account))
          (or (nil? runner) (pra/runner-delegates? db runner project-id))
          (or (nil? origin-token) (api-token/active? db origin-token))
          (if token-id
            (api-token/active? db token-id)
            (= token-version (:user/password-changes account)))
          (pra/privileged? {:db db
                            :parameters {:path {:id project-id}}
                            :jwt-data {:user/id user-id}
                            :user/record (user/get db user-id)}
                           privilege
                           get-project-id)))))

(defn- standing-holds?
  "`still-entitled?` for one registry entry, where a check that cannot be
  answered (a busy database) keeps the channel open rather than failing the
  caller."
  [entry privilege]
  (try (still-entitled? entry privilege)
       (catch Exception e
         (log/warn e "Could not check the standing of a channel on project" (:project-id entry))
         true)))

(defn- close-listen-stream!
  "Close a /listen stream whose holder lost the right to it."
  [{:keys [channel project-id]}]
  (events/cleanup-channel! channel)
  (log/info "Closed a /listen stream on project" project-id
            "because its credential no longer admits it"))

(def ^:private sse-response-headers
  ;; `Connection: close`, so a client opens its next request on a new
  ;; connection. http-kit gives a request on a kept-alive connection a fresh
  ;; channel when the server closed the connection's earlier one, but tells
  ;; only that earlier channel when the client leaves. A service channel
  ;; opened after a stream core ended (a request's answer) was then never
  ;; told its client left, and discovery listed a stopped service online.
  {"Content-Type"  "text/event-stream"
   "Cache-Control" "no-cache"
   "Connection"    "close"})

(defn sse-handler
  "Handle SSE connections for project audit log events with manual heartbeat tracking"
  [{{{:keys [id]} :path} :parameters user-id :user/id db :db :as req}]
  ;; The reader gate answers a project that does not exist (404 to an admin,
  ;; 403 to anyone else), so every id that reaches here names a project.
  (http-kit/as-channel req
                       {:on-open
                        (fn [channel]
                          (let [client-chan (async/chan (async/sliding-buffer 100))
                                stop-chan (async/chan)
                                ;; Generate unique client ID for heartbeat tracking
                                client-id (events/register-client-with-id! id client-chan)]

                            (log/debug "New SSE client connected for project" id "with client-id" client-id
                                       "- Total clients:" (events/get-client-count))

                            ;; Send SSE headers
                            (http-kit/send! channel
                                            {:status  200
                                             :headers sse-response-headers}
                                            false)                   ; don't close connection

                            ;; Send initial connection message with client ID
                            (http-kit/send! channel
                                            (str "event: connected\n"
                                                 "data: " (json/write-str {:status    "connected"
                                                                           :client-id client-id}) "\n\n")
                                            false)

                            ;; Start heartbeat loop. This shouldn't be necessary, and for Python it isn't, but something about the
                            ;; JavaScript setup we have is causing channel closes to never happen.
                            ;; From -1: no ping goes out before the first check, so none is missed there.
                            (async/go-loop [consecutive-misses -1
                                            last-check-time (System/currentTimeMillis)]
                              (let [hb-config (events/heartbeat-config)
                                    interval-ms (:interval-ms hb-config)
                                    max-misses (:max-consecutive-misses hb-config)
                                    [_ ch] (async/alts! [(async/timeout interval-ms) stop-chan])]
                                (if (= ch stop-chan)
                                  nil  ; exit loop on stop signal
                                  (do
                                                 ;; Send heartbeat ping
                                    (try
                                      (http-kit/send! channel "event: heartbeat\ndata: \"ping\"\n\n" false)
                                      (catch Exception e
                                        (log/warn "Heartbeat send failed for client" client-id ":" (.getMessage e))))

                                                 ;; Check if we received a confirmation since last check
                                    (if-let [client-info (get @events/heartbeat-registry client-id)]
                                      (let [last-heartbeat (:last-heartbeat client-info)]
                                        (if (> last-heartbeat last-check-time)
                                                       ;; Got response since last check - reset miss counter
                                          (recur 0 (System/currentTimeMillis))
                                                       ;; No response since last check - count as miss
                                          (let [new-misses (inc consecutive-misses)]
                                            (if (>= new-misses max-misses)
                                              (do
                                                (log/debug "Client" client-id "disconnected after" new-misses "consecutive missed heartbeats")
                                                (events/cleanup-channel! channel)
                                                nil)  ; exit loop
                                              (recur new-misses (System/currentTimeMillis))))))
                                      (do
                                        (log/warn "Client" client-id "not found in heartbeat registry, disconnecting")
                                        (events/cleanup-channel! channel)
                                        nil))))))

                            ;; Main event loop
                            (async/go-loop []
                              (let [[event ch] (async/alts! [client-chan stop-chan])]
                                (cond
                                  (= ch stop-chan) nil  ; exit loop on stop signal
                                  event (do
                                          (try
                                            (let [payload (events/wire-payload event)
                                                  event-str (str "event: " (:type payload) "\n"
                                                                 "data: " (json/write-str payload) "\n\n")]
                                              (http-kit/send! channel event-str false))
                                            (catch Exception e
                                              (log/warn "Event send failed for client" client-id ":" (.getMessage e))))
                                          (recur))
                                  :else nil)))  ; channel closed, exit

                            ;; Store mapping for cleanup using the channel itself as key,
                            ;; with what opened the stream, so it closes the moment that
                            ;; credential or its user's role no longer would.
                            (let [opener (opener-of req)]
                              (events/register-channel-mapping! channel client-chan id stop-chan client-id opener)
                              ;; The credential was admitted by the middleware, before this
                              ;; stream registered. A write that took it away in between
                              ;; found no stream to close, so ask again now that there is one.
                              (when-not (standing-holds? {:project-id id :opener opener} :project/readers)
                                (close-listen-stream! {:channel channel :project-id id})))))

                        :on-close
                        (fn [channel _]
                          (log/debug "Connection closed, cleaning up channel for project" id)
                          (events/cleanup-channel! channel)
                          (log/debug "After cleanup - Total clients:" (events/get-client-count)))}))

;; =============================================================================
;; Server-mediated service RPC (addressed; off the broadcast bus)
;; =============================================================================
;;
;; A client submits work to ONE specific service and the server relays that
;; service's progress/result back to only that requester — no fan-out. This is
;; deliberately separate from /listen + /message (which stay as a generic
;; medium): the service receives requests on its own SSE stream, and replies
;; via plain POSTs that the server routes to the waiting requester's stream.
;; If no service channel is open, submit fails fast (503); if a service drops
;; mid-request, its in-flight requests are failed.
;;
;; A request outlives the requester's connection. The submitting stream may
;; close (a browser tab reloaded during a minutes-long turn) and the request
;; goes on; the requester comes back for it with the request id (GET
;; /service-requests/:request-id), which replays the latest progress and then
;; delivers the result, or the result straight away if it is already in (kept
;; for a while after the service delivered it). A client that wants to be
;; able to come back mints the id itself (`?request-id=`), so it can record
;; the id before the request is even accepted. DELETE asks the service to
;; stop; the request still ends with whatever the service then reports.

(defn- sse-event
  "Format a named SSE event carrying a JSON data payload."
  [event-name data]
  (str "event: " event-name "\n"
       "data: " (json/write-str data) "\n\n"))

(defn- start-keepalive!
  "Periodically send an SSE comment so an idle stream stays open through
  proxies; exits once the channel closes."
  [channel]
  (async/go-loop []
    (async/<! (async/timeout 25000))
    (when (and (http-kit/open? channel)
               (http-kit/send! channel ": keepalive\n\n" false))
      (recur))))

(defn- finish-request!
  "Store a request's terminal event and deliver it to every connection still
  watching, closing each."
  [request-id event data]
  (when-let [{:keys [requesters]} (events/finish-request! request-id event data)]
    (doseq [ch requesters]
      (try (http-kit/send! ch (sse-event event data) false) (catch Exception _))
      (try (http-kit/close ch) (catch Exception _)))))

;; A service's channel can drop and reopen within seconds (a proxy, the
;; network, a read timeout on the service's side) while the work it was sent
;; goes on in the service's process and the requester still waits. So when the
;; last channel of a service closes with requests in flight, they are held for
;; `reconnect-grace-ms`, and the service's reports on them are taken meanwhile
;; (`reply-handler` asks only who reports).
;;
;; Only the same PROCESS can finish them, so each client names its process
;; with an instance id it mints once (`?instance-id=` on the channel, kept as
;; the entry's `:instance` and on each request sent down it). A channel of the
;; same instance and account that comes back in time adopts each held request
;; the service has reported on (`:heard`: it surely received it), and the
;; others end then, since they may have been lost on the dead connection. A
;; channel of any other instance (a restarted process, a second one) can
;; never finish them: they end the moment it opens. No channel back in time:
;; they end at the grace, "Service disconnected" as before. A client that
;; names no instance has its requests ended at the close, as before this was
;; built. A channel closed because its credential no longer admits it
;; (`drop-service-channel!`), and a held request whose service account loses
;; its standing in the gap (`end-lapsed-held-requests!`), end at once.
;;
;; The marks. `held` maps [project-id service-id] to the mark of the close
;; that left requests waiting: `{:token :ids :entry}`, its own token, the ids
;; it holds, and the channel entry that closed. One owner per mark:
;; - Only `service-channel-closed!` CREATES a mark, when no channel of the
;;   service is registered after its own channel left. A later close of a
;;   channel that was registered replaces the mark with its own (the earlier
;;   one's ids folded in) and its own grace. A close of a channel that never
;;   registered (a reconnect attempt that died before its open) leaves a
;;   standing mark alone: no new grace, the closed entry kept.
;; - A mark is TAKEN (removed, its ids settled) only by compare-and-set on the
;;   mark as read: by the timer its close started, or by
;;   `service-channel-opened!` of a channel that is still the registered one.
;;   Whoever loses the compare does nothing to the ids, so a mark is never
;;   settled twice, and none is removed by anyone but its taker.
;; - The timer takes its own mark whatever it finds, so no mark outlives its
;;   grace, a live channel beside it or not: with a live channel it settles
;;   the ids as that channel's open would have.

(def reconnect-grace-ms
  "How long a service's in-flight requests wait for its channel to come back."
  20000)

(defonce ^:private held
  ;; [project-id service-id] -> {:token :ids :entry}, see above.
  (atom {}))

(defn- take-mark!
  "Remove the mark of `k` if it is still `mark` (compare-and-set). True when
  this caller took it."
  [k mark]
  (let [[before _] (swap-vals! held (fn [m] (if (identical? (get m k) mark) (dissoc m k) m)))]
    (and (some? mark) (identical? (get before k) mark))))

(defn- end-requests!
  "End the unfinished requests among `ids` as disconnected."
  [ids]
  (doseq [id ids
          :let [entry (events/get-request id)]
          :when (and entry (nil? (:result entry)))]
    (finish-request! id "error" {:error "Service disconnected"})))

(defn- adopts?
  "Whether channel entry `live` may go on serving the held request `req`:
  the same process (a named instance) and account, and a request it has
  reported on."
  [live req]
  (boolean (and live (:heard req) (some? (:instance req))
                (= (:instance req) (:instance live))
                (= (:service-user-id req) (:user-id live)))))

(defn- settle-held!
  "Settle the ids of a taken mark against `live`, the channel entry now
  registered for the service or nil: end those it does not adopt. Returns the
  ids it adopts."
  [ids live]
  (let [reqs (keep (fn [id] (when-let [e (events/get-request id)]
                              (when (nil? (:result e)) [id e])))
                   ids)
        {adopted true ended false} (group-by (fn [[_ e]] (adopts? live e)) reqs)]
    (end-requests! (map first ended))
    (map first adopted)))

(defn service-channel-closed!
  "The `:on-close` of a service channel: deregister it, and when no channel of
  the service is left, stamp it last seen and hold its in-flight requests for
  `reconnect-grace-ms` (the marks above)."
  [db project-id service-id channel]
  (let [entry (events/get-service-entry project-id service-id)
        closing (when (identical? channel (:channel entry)) entry)]
    (events/unregister-service-channel! project-id service-id channel)
    ;; A superseded or losing channel closing does nothing more: a live
    ;; takeover is serving the requests.
    (when-not (events/get-service-channel project-id service-id)
      (try (service-registry/touch-last-seen! db project-id service-id)
           (catch Exception _))
      (let [inflight (events/requests-for-service project-id service-id)
            {named true unnamed false} (group-by (fn [[_ e]] (some? (:instance e))) inflight)]
        ;; A client that names no process: as before, at once.
        (end-requests! (map first unnamed))
        (when (seq named)
          (let [k [project-id service-id]
                token (Object.)
                wait reconnect-grace-ms
                [_ after] (swap-vals! held
                                      (fn [m]
                                        (let [old (get m k)]
                                          (if (and old (nil? closing))
                                            m
                                            (assoc m k {:token token
                                                        :ids (into (set (map first named)) (:ids old))
                                                        :entry (or closing (:entry old))})))))
                mark (get after k)]
            ;; Only a mark this close made gets a timer.
            (when (identical? token (:token mark))
              (async/go
                (when (pos? wait)
                  (async/<! (async/timeout wait)))
                (when (take-mark! k mark)
                  (settle-held! (:ids mark) (events/get-service-entry project-id service-id)))))))))))

(defn service-channel-opened!
  "A service channel registered by `user-id` with `instance` (nil when its
  client names none), and still the registered one: the requests of the
  service sent to any other process end now, since nobody can finish them,
  and it takes the mark a close left (`service-channel-closed!`), adopting
  the held requests of its own process that it has reported on. It hears
  again of every stop asked for a request of its own process, whoever took
  the mark: a stop written to a stream that was already silent before the
  drop was queued, not delivered, and a stop asked in the gap had no channel.
  A repeat is harmless, since both clients only set a flag."
  [project-id service-id user-id instance channel]
  (let [live (events/get-service-entry project-id service-id)]
    (when (and (identical? channel (:channel live)) (= user-id (:user-id live)))
      (end-requests! (for [[id e] (events/requests-for-service project-id service-id)
                           :when (not= (:instance e) instance)]
                       id))
      (let [k [project-id service-id]
            mark (get @held k)]
        (when (and mark (take-mark! k mark))
          (settle-held! (:ids mark) live))
        (doseq [[id e] (events/requests-for-service project-id service-id)
                :when (and (:cancelled e) (= instance (:instance e)))]
          (try (http-kit/send! channel (sse-event "service_cancel" {:request-id id}) false)
               (catch Exception _)))))))

(defn end-lapsed-held-requests!
  "End at once the held requests whose service's account no longer has the
  standing to report on them (`standing-ok?` of the closed channel's entry
  answers false), and take their marks."
  [standing-ok?]
  (doseq [[[project-id service-id :as k] mark] @held
          :when (and (:entry mark)
                     (not (standing-ok? (assoc (:entry mark) :project-id project-id
                                               :service-id service-id))))]
    (when (take-mark! k mark)
      (end-requests! (:ids mark)))))

(defn- drop-service-channel!
  "Deregister a service channel whose holder lost the right to it, fail the
  requests routed to it, and close it."
  [{:keys [opener project-id service-id channel]}]
  (events/unregister-service-channel! project-id service-id channel)
  (try (http-kit/send! channel
                       (sse-event "error" {:error "This connection's credentials no longer allow it"})
                       false)
       (catch Exception _))
  (when-not (events/get-service-channel project-id service-id)
    (try (service-registry/touch-last-seen! (:db opener) project-id service-id)
         (catch Exception _))
    (doseq [[request-id _] (events/requests-for-service project-id service-id)]
      (finish-request! request-id "error" {:error "Service disconnected"})))
  (try (http-kit/close channel) (catch Exception _))
  (log/info "Closed service channel" service-id "on project" project-id
            "because its credential no longer admits it"))

(defn close-at-expiry!
  "Close service channel `entry` when the token that opened it expires, if
  it does (its opener's `:token-exp`, a delegated token's hour). No write marks that
  moment, so `close-lapsed-service-channels!` would not, and the channel
  would go on receiving requests, and a delegating service the requesters'
  tokens, under a credential no longer let in anywhere."
  [{:keys [opener project-id service-id channel] :as entry}]
  (when-let [token-exp (:token-exp opener)]
    (async/go
      (async/<! (async/timeout (max 0 (- (* 1000 (long token-exp)) (System/currentTimeMillis)))))
      (when (identical? channel (events/get-service-channel project-id service-id))
        (drop-service-channel! entry)))))

(defn close-lapsed-service-channels!
  "Close every live service channel whose opener would no longer be let in.
  Runs after each write that can take that right away (see
  `events/standing-op-types`), before the write's response goes out."
  []
  (doseq [entry (events/live-service-entries)]
    (when-not (standing-holds? entry :project/writers)
      (drop-service-channel! entry)))
  (end-lapsed-held-requests! #(standing-holds? % :project/writers)))

(defn close-lapsed-listen-streams!
  "Close every open /listen stream whose opener could no longer open it, as
  `close-lapsed-service-channels!` does for service channels, so a reader
  who lost the right stops receiving the project's events at once rather
  than when their heartbeats next go unanswered."
  []
  (doseq [entry (events/live-listen-entries)]
    (when-not (standing-holds? entry :project/readers)
      (close-listen-stream! entry))))

(defonce ^:private requester-streams
  ;; A requester's stream on a service request (the submit's own, or one
  ;; attached later) -> what opened it: `{:request-id :project-id :opener}`,
  ;; `:opener` as `opener-of` makes it.
  (atom {}))

(defn- stream-opener
  "What opened a requester's stream on `project-id`, as a /listen stream
  records it."
  [req project-id request-id]
  {:request-id request-id
   :project-id project-id
   :opener (opener-of req)})

(defn- close-request-stream!
  "Close a requester's stream whose opener lost the right to it. The request
  goes on, and its other requesters are still told."
  [channel {:keys [request-id project-id]}]
  (swap! requester-streams dissoc channel)
  (events/detach-request! request-id channel)
  (try (http-kit/send! channel
                       (sse-event "error" {:error "This connection's credentials no longer allow it"})
                       false)
       (catch Exception _))
  (try (http-kit/close channel) (catch Exception _))
  (log/info "Closed a service request stream on project" project-id
            "because its credential no longer admits it"))

(defn- watch-request-stream!
  "Keep `channel`, a requester's stream, under the same standing check as a
  /listen stream, and ask it once now: the credential was admitted before
  the stream registered."
  [channel opener]
  (swap! requester-streams assoc channel opener)
  (when-not (standing-holds? opener :project/readers)
    (close-request-stream! channel opener)))

(defn- unwatch-request-stream! [channel]
  (swap! requester-streams dissoc channel))

(defn close-lapsed-request-streams!
  "Close every requester's stream on a service request whose opener could no
  longer read the project, as `close-lapsed-listen-streams!` does."
  []
  (doseq [[channel opener] @requester-streams]
    (when-not (standing-holds? opener :project/readers)
      (close-request-stream! channel opener))))

(events/on-standing-change!
 (fn []
   ;; Each kind is checked on its own, so a failure closing one never
   ;; leaves the others open.
   (doseq [close! [close-lapsed-service-channels! close-lapsed-listen-streams!
                   close-lapsed-request-streams!]]
     (try (close!)
          (catch Exception e
            (log/error e "Could not re-check the open channels after a change of standing"))))))

(defn- runner-name
  "The display name of the account that runs a service, for the requester's
  eyes."
  [db runner-id]
  (or (:user/display-name (user/get db runner-id)) "another member"))

(defn service-channel-handler
  "SSE stream a service opens to RECEIVE work requests (server -> service).
  Holding this channel open IS the service's registration; its discovery
  metadata (service-name / description / extras) rides the query string, and
  closing the channel deregisters it. The first account to open one for a
  service id on the project claims the id, and any other account is refused
  (403) until an admin releases it (ruling R10). 409 if another LIVE channel
  already holds this service-id on the project (a dead-but-unclosed channel is
  taken over, so reconnect-after-blip never self-409s). Registration also
  upserts the persistent seen_services row so discovery can show the service
  offline later."
  [{{{:keys [id service-id]} :path
     {:keys [service-name description extras instance-id]} :query} :parameters
    user-id :user/id db :db :as req}]
  (let [;; Claims the id when nobody holds it. Forced only past the
        ;; delegated-token refusal, so that token claims nothing.
        owner (delay (service-registry/claim! db id service-id user-id))
        info {:service-name service-name
              :description description
              :extras (when extras
                        (try (json/read-str extras :key-fn keyword)
                             (catch Exception _ nil)))
              ;; What opened the channel, so the channel can be closed the
              ;; moment that credential or its user's role no longer would.
              :opener (opener-of req)
              ;; The service process, as its client names it (see the marks).
              :instance (when-not (str/blank? instance-id) instance-id)}]
    ;; Conflict pre-check must happen BEFORE as-channel — SSE headers go out
    ;; in :on-open, after which a plain 409 response is no longer possible.
    (cond
      ;; A delegated token speaks for whoever asked an assistant for
      ;; something, and its holder is whoever runs that assistant. Opening a
      ;; channel with it would put a service in front of the requester's
      ;; co-members under the requester's name, and hand its holder their
      ;; tokens in turn. No service needs to: a service opens its channel
      ;; with its own credential.
      (:auth/token-scope req)
      {:status 403 :body {:error "A delegated token cannot open a service channel."}}

      ;; The id belongs to whoever first opened a channel for it here, so a
      ;; member cannot stand in for another member's service while it is
      ;; offline. Claimed before the live check: the account holding a live
      ;; channel holds the claim too, unless an admin released it meanwhile.
      (not= user-id @owner)
      {:status 403
       :body {:error (str "Service '" service-id "' belongs to " (runner-name db @owner)
                          " on this project. An admin can release it.")}}

      (events/channel-alive? (events/get-service-channel id service-id))
      {:status 409 :body {:error (str "Service '" service-id "' is already connected to this project")}}

      :else
      (http-kit/as-channel
       req
       {:on-open
        (fn [channel]
          (http-kit/send! channel {:status 200 :headers sse-response-headers} false)
          (if (= :conflict (events/try-register-service-channel! id service-id channel info user-id))
            ;; Lost the pre-check/open race to another registration.
            (do (http-kit/send! channel
                                (sse-event "error" {:error (str "Service '" service-id "' is already connected to this project")})
                                false)
                (http-kit/close channel))
            (if
              ;; The credential was admitted by the middleware, before this
              ;; channel registered. A write that took it away in between
              ;; found no channel to close, so ask again now that there is
              ;; one. Either order of the write and the registration then
              ;; ends closed.
             (not (standing-holds? (assoc info :project-id id :service-id service-id
                                          :user-id user-id)
                                   :project/writers))
              (drop-service-channel! (assoc info :project-id id :service-id service-id
                                            :channel channel))
              (do
                (http-kit/send! channel (sse-event "connected" {:status "connected" :service-id service-id}) false)
              ;; Persist to the seen-services registry. Best-effort: a busy DB
              ;; must never kill a service channel. Store the RAW extras JSON
              ;; so the snapshot parses to exactly the live wire shape.
                (try
                  (service-registry/record-seen! db id service-id
                                                 {:service-name service-name
                                                  :description description
                                                  :extras-json extras})
                  (catch Exception e
                    (log/warn e "Failed to record seen-service row for" service-id "on project" id)))
                (log/debug "Service channel opened for" service-id "on project" id)
                (service-channel-opened! id service-id user-id (:instance info) channel)
                (start-keepalive! channel)
                (close-at-expiry! (assoc info :project-id id :service-id service-id
                                         :user-id user-id :channel channel))))))
        :on-close
        (fn [channel _]
          (service-channel-closed! db id service-id channel)
          (log/debug "Service channel closed for" service-id "on project" id))}))))

(defn- request-visible?
  "May this request's caller see the request `entry`: it belongs to the
  project in the path and was submitted by the caller, or the caller is an
  admin."
  [entry req project-id]
  (boolean
   (and entry
        (= (:project-id entry) project-id)
        (or (= (:user-id entry) (pra/->user-id req))
            (user/admin? (:user/record req))))))

(defn- attach-stream
  "An SSE stream that joins an existing request: the latest progress, then
  the result when it comes; or, if it is already in, a `finished` event and
  the stored result at once."
  [req request-id]
  (http-kit/as-channel
   req
   {:on-open
    (fn [channel]
      (http-kit/send! channel {:status 200 :headers sse-response-headers} false)
      (http-kit/send! channel (sse-event "accepted" {:request-id request-id}) false)
      (let [entry (events/attach-request! request-id channel)]
        (cond
          (nil? entry)
          (do (http-kit/send! channel (sse-event "error" {:error "Unknown or expired request"}) false)
              (http-kit/close channel))

          (:result entry)
          (let [{:keys [event data]} (:result entry)]
            (http-kit/send! channel (sse-event "finished" {:request-id request-id}) false)
            (http-kit/send! channel (sse-event event data) false)
            (http-kit/close channel))

          :else
          (do (when-let [p (:last-progress entry)]
                (http-kit/send! channel (sse-event "progress" {:progress p}) false))
              (start-keepalive! channel)
              (watch-request-stream! channel (stream-opener req (:project-id entry) request-id))))))
    :on-close
    (fn [channel _]
      (unwatch-request-stream! channel)
      (events/detach-request! request-id channel))}))

(defn- uuid-string? [s]
  (boolean (and (string? s) (re-matches #"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}" s))))

(defn- delegated-projects
  "The projects a delegated token for this request is scoped to: the one the
  request is on, then each of `joined` (the other projects a conversation
  reads, `?project-ids=`) that exists and that the requester can read. A
  project the requester cannot read is left out, not refused: the service
  finds it unopenable and says so, as it does for any project it cannot open.
  A request made with a scoped token never widens that token's reach, since
  `privileged?` answers only inside it."
  [req db home joined]
  (into [(str home)]
        (comp (remove #{(str home)})
              (distinct)
              (filter #(and (prj/get db %)
                            (pra/privileged? req :project/readers (constantly %)))))
        joined))

(defn- names-list
  "\"A\", \"A and B\", \"A, B and C\"."
  [names]
  (if (< (count names) 2)
    (str (first names))
    (str (str/join ", " (butlast names)) " and " (last names))))

(defn- delegation-refusal
  "Why a delegating service may not act for this requester, or nil. A
  service acts for members other than its runner only where its runner is a
  maintainer or an admin (`pra/runner-delegates?`, Luke 2026-10-08), on the
  request's own project and on every project the conversation joins. `scope`
  is what `delegated-projects` found, the request's project first."
  [db service-entry requester-id scope]
  (let [runner (:user-id service-entry)
        service (let [n (str/trim (str (:service-name service-entry)))]
                  (if (str/blank? n) "This service" n))]
    (when (not= runner requester-id)
      (let [[home & joined] scope
            name (delay (runner-name db runner))]
        (if-not (pra/runner-delegates? db runner home)
          {:status 403
           :body {:error (str service " is run by " @name ", who is not a maintainer of this project, "
                              "so it acts only for " @name " here.")}}
          (when-let [refused (seq (remove (pra/runner-delegates-among db runner joined) joined))]
            (let [names (names-list (map #(or (:project/name (prj/get db %)) %) refused))]
              {:status 403
               :body {:error (str service " is run by " @name ", who is not a maintainer of " names
                                  ". Remove " (if (next refused) "them" names)
                                  " from this conversation to go on.")}})))))))

(defn- with-runner
  "A live discovery entry with who runs it, as the caller sees it:
  `runner-name`, `run-by-you`, and `serves-you`, whether it would take the
  caller's requests here. A delegating service does when the caller runs
  it, or a maintainer or an admin does (`delegation-refusal`). Any other
  service does when the caller writes the project."
  [req db project-id {:keys [service-id] :as entry}]
  (let [runner (:user-id (events/get-service-entry project-id service-id))
        caller (pra/->user-id req)]
    (if-not runner
      entry
      (assoc entry
             :runner-name (runner-name db runner)
             :run-by-you (= runner caller)
             :serves-you (if (events/delegating-service? entry)
                           (or (= runner caller) (pra/runner-delegates? db runner project-id))
                           (boolean (pra/privileged? req :project/writers get-project-id)))))))

(defn- parse-project-ids
  "`?project-ids=` as a list of lower-cased ids, or nil when any is not a UUID."
  [s]
  (let [ids (->> (str/split (or s "") #",") (map str/trim) (remove str/blank?) (map str/lower-case))]
    (when (every? uuid-string? ids)
      (vec ids))))

(defn- handed-group
  "The operation group a request hands its service, as a UUID, or nil: the
  `operation-group` the clients put in the request data while an operation
  is open (`requestService` / `request_service`), whose `id` the service
  adopts for its writes."
  [data]
  (let [g (when (map? data) (or (get data :operation-group) (get data "operation-group")))
        id (when (map? g) (or (get g :id) (get g "id")))]
    (when (uuid-string? id)
      (java.util.UUID/fromString id))))

(defn submit-request-handler
  "Client POSTs work for a service; the response is an SSE stream of that
  service's progress events ending in a result or error. 503 if no service is
  currently connected.

  The stream opens with an `accepted` event naming the request id. The
  client may choose the id (`?request-id=`, a UUID): submitting an id that
  names a request this user already made joins that request instead of
  starting another, so a retry after a dropped connection is safe.

  Who may submit depends on the service. A plain service acts with its OWN
  token, so driving it is a write on the project: writer required. A
  *delegating* service (`extras.delegation`) acts on the requester's behalf:
  the server mints a short-lived token for the requesting user and passes it
  to the service as `delegated-token` beside the request data, so every read
  and write the service performs for this request is checked against, and
  attributed to, the requester. Readers may drive such a service (it can do
  nothing for them that they could not do themselves). Every service is told
  who asked (`requester-id`)."
  [{{{:keys [id service-id]} :path
     {:keys [request-id project-ids]} :query
     data :body} :parameters
    db :db secret-key :secret-key :as req}]
  (let [entry (events/get-service-entry id service-id)
        delegating? (events/delegating-service? entry)
        existing (when request-id (events/get-request request-id))
        user-id (pra/->user-id req)
        requester-token (-> req :auth/token-scope :token-key)
        group-id (handed-group data)
        ;; A service handing on the group it was handed (a service that asks
        ;; another) hands it on as its requester's, in the same project.
        handed-on (when group-id (events/group-grant group-id user-id requester-token id))
        handed-elsewhere? (and handed-on (not= (str id) (str (:project-id handed-on))))
        scope (delay (delegated-projects req db id (parse-project-ids project-ids)))
        refusal (delay (when delegating? (delegation-refusal db entry user-id @scope)))]
    (cond
      ;; A job's token writes the job's own work and nothing else: a
      ;; delegated token minted from it would outlive the job by up to its
      ;; lifetime, writing as the starter after the job ended (ACL7-2).
      (some-> requester-token (str/starts-with? "job:"))
      {:status 403 :body {:error "A job's token cannot send requests to services."}}

      existing
      (if (request-visible? existing req id)
        (attach-stream req request-id)
        {:status 409 :body {:error (str "Request id " request-id " is taken")}})

      (and request-id (not (uuid-string? request-id)))
      {:status 400 :body {:error "request-id must be a UUID"}}

      (nil? (parse-project-ids project-ids))
      {:status 400 :body {:error "project-ids must be a comma-separated list of project UUIDs"}}

      (nil? entry)
      {:status 503 :body {:error (str "No live service '" service-id "' on this project")}}

      (and (not delegating?) (not (pra/privileged? req :project/writers get-project-id)))
      {:status 403 :body {:error (str "User " user-id " lacks sufficient privileges to write for project "
                                      id " (service '" service-id "' acts with its own credentials)")}}

      ;; A write that took the channel's right away closes it at once
      ;; (`close-lapsed-service-channels!`). Asked again here because a
      ;; request carries the requester's own token to the service.
      (not (still-entitled? (assoc entry :project-id id) :project/writers))
      (do (drop-service-channel! (assoc entry :project-id id))
          {:status 503 :body {:error (str "No live service '" service-id "' on this project")}})

      ;; A delegating service run by someone who does not maintain a
      ;; project acts there only for that someone.
      @refusal
      @refusal

      ;; A grant covers one project (D27), so it is not handed on into another.
      (and handed-elsewhere? (not (og/joinable? db group-id user-id requester-token)))
      {:status 403 :body {:error (str "Operation group " group-id " was handed to this service by a request "
                                      "in project " (:project-id handed-on) ", so this request cannot hand "
                                      "it to a service in another project.")}}

      ;; The service's writes go under the group it is handed, so handing
      ;; one is joining it (`og/may-join?`).
      (and group-id (not handed-on) (not (og/joinable? db group-id user-id requester-token)))
      {:status 403 :body {:error (if (events/lapsed-group-grant group-id user-id requester-token)
                                   (str "Operation group " group-id " was handed to this service by a "
                                        "request that has ended, so this request cannot hand it on.")
                                   (str "Operation group " group-id " was started by another user or "
                                        "token, so this request cannot hand it to a service."))}}

      :else
      (let [request-id (or request-id (str (java.util.UUID/randomUUID)))
            scope (when delegating? @scope)
            ;; Never longer-lived than the requester's own token, so a
            ;; delegated token cannot renew itself through a service. It
            ;; names the service's runner, so it reaches a project only
            ;; while the runner still maintains it (`pra/runner-reach`).
            ;; And it dies with the named API token the request came with,
            ;; or that the delegated token it came with carries.
            delegated-token (when delegating?
                              (pra/issue-delegated-token! db secret-key user-id scope
                                                          (-> req :jwt-data :exp)
                                                          (:user-id entry)
                                                          (or (:api-token/id req)
                                                              (-> req :jwt-data :delegated/api-token))))
            ;; The service is told which projects the token reaches, so it
            ;; can say which of the ones it was asked about it cannot open.
            event (cond-> {:request-id request-id :requester-id user-id :data data}
                    delegated-token (assoc :delegated-token delegated-token
                                           :delegated-projects scope))]
        (http-kit/as-channel
         req
         {:on-open
          (fn [requester]
            (http-kit/send! requester {:status 200 :headers sse-response-headers} false)
            ;; Re-fetch the channel at push time — it may have dropped since the
            ;; pre-check above. The account holding it is the one that may
            ;; answer the request.
            (let [{service-ch :channel service-user-id :user-id :as service-entry}
                  (events/get-service-entry id service-id)
                  ;; The token names the runner checked above. A channel
                  ;; another account opened since (the first one dropped and
                  ;; its service id was taken) is not handed it.
                  service-ch (when (or (nil? delegated-token) (= service-user-id (:user-id entry)))
                               service-ch)]
              (events/track-request! request-id requester id service-id user-id service-user-id
                                     {:instance (:instance service-entry)
                                      :model-pool (get-in service-entry [:extras :model-pool])})
              ;; While the request runs, the service may write into the group
              ;; it was handed, as the requester (`events/grant-group!`).
              (when group-id
                (events/grant-group!
                 request-id
                 {:group-id group-id
                  :project-id id
                  :owner (if (and handed-on (not handed-elsewhere?)) (:owner handed-on) user-id)
                  :owner-token (if (and handed-on (not handed-elsewhere?))
                                 (:owner-token handed-on)
                                 requester-token)
                  :grantee-user (if delegating? user-id service-user-id)
                  :grantee-token (when delegating?
                                   (some-> delegated-token (jwt/unsign secret-key) :jti))}))
              (http-kit/send! requester (sse-event "accepted" {:request-id request-id}) false)
              (start-keepalive! requester)
              (if (and service-ch
                       (http-kit/send! service-ch (sse-event "service_request" event) false))
                (watch-request-stream! requester (stream-opener req id request-id))
                (do (events/forget-request! request-id)
                    (http-kit/send! requester (sse-event "error" {:error "Service unavailable"}) false)
                    (http-kit/close requester)))))
          :on-close
          (fn [requester _]
            (unwatch-request-stream! requester)
            (events/detach-request! request-id requester))})))))

(defn attach-request-handler
  "Client GETs the stream of a request it made earlier (see
  `submit-request-handler`): 404 unless the request is known and theirs."
  [{{{:keys [id request-id]} :path} :parameters :as req}]
  (if (request-visible? (events/get-request request-id) req id)
    (attach-stream req request-id)
    {:status 404 :body {:error "Unknown or expired request"}}))

(defn cancel-request-handler
  "Client asks the service to stop a request it made. The service is told
  (`service_cancel` on its channel) and the request still ends with whatever
  the service then reports. 409 once the request has finished."
  [{{{:keys [id request-id]} :path} :parameters :as req}]
  (let [entry (events/get-request request-id)]
    (cond
      (not (request-visible? entry req id))
      {:status 404 :body {:error "Unknown or expired request"}}

      (:result entry)
      {:status 409 :body {:error "The request has already finished"}}

      :else
      (do (events/cancel-request! request-id)
          (when-let [service-ch (events/get-service-channel id (:service-id entry))]
            (try (http-kit/send! service-ch (sse-event "service_cancel" {:request-id request-id}) false)
                 (catch Exception _)))
          {:status 204}))))

(defn reply-handler
  "Service POSTs progress/result/error for an in-flight request; the server
  relays it to every connection watching the request, stores the terminal
  event for a requester that comes back later, and closes the watchers.

  Only the account that holds the service channel the request was sent down
  may report on it. Any other writer on the project, the requester and an
  admin included, is refused, so nobody who learns a request id can answer
  in the service's place. A service whose channel drops and reopens under
  the same account (another of its tokens, say) still answers what it was
  sent."
  [{{{:keys [id request-id]} :path
     {:keys [status progress data]} :body} :parameters :as req}]
  (let [{:keys [project-id result service-user-id]} (events/get-request request-id)]
    (cond
      (not (and project-id (= project-id id) (nil? result)))
      {:status 404 :body {:error "Unknown or already-completed request"}}

      ;; A delegated token is held by another member's service, not by the
      ;; account running this one, for the reason a delegated token opens no
      ;; channel (`service-channel-handler`, ACL7-3).
      (or (:auth/token-scope req) (not= service-user-id (pra/->user-id req)))
      {:status 403 :body {:error "Only the service a request was sent to can report on it."}}

      :else
      (do
        (case status
          "progress"  (doseq [ch (events/record-progress! request-id progress)]
                        (try (http-kit/send! ch (sse-event "progress" {:progress progress}) false)
                             (catch Exception _)))
          "completed" (finish-request! request-id "result" {:data data})
          "error"     (finish-request! request-id "error" (if (map? data) data {:error data}))
          nil)
        {:status 200 :body {:success true}}))))

(def message-routes
  ["/projects/:id" {:parameters {:path [:map [:id :uuid]]}}

   ;; SSE endpoint for audit log events
   ["/listen"
    {:get {:summary "Listen to audit log events and messages for a project via Server-Sent Events"
           :middleware [[pra/wrap-reader-required get-project-id]]
           :handler sse-handler}}]

   ;; Message endpoint for sending arbitrary messages to project subscribers
   ;; Heartbeat confirmation endpoint
   ["/heartbeat"
    {:plaid/idempotency false
     :post {:summary "INTERNAL, do not use directly."
            :middleware [[pra/wrap-reader-required get-project-id]]
            :parameters {:body [:map [:client-id :string]]}
            :handler (fn [{{{:keys [id]} :path
                            {:keys [client-id]} :body} :parameters
                           :as req}]
                       (if (events/record-heartbeat! id client-id)
                         {:status 200
                          :body {:success true}}
                         {:status 404
                          :body {:error "Client not found"}}))}}]

   ;; Message endpoint for sending arbitrary messages to project subscribers
   ["/message"
    {:post {:summary (str "Send a message to all clients that are listening to a project. "
                          "Useful for e.g. telling an NLP service to perform some work.")
            :middleware [[pra/wrap-writer-required get-project-id]]
            :parameters {:body any?}
            :handler (fn [{{{:keys [id]} :path
                            body :body} :parameters
                           user-id :user/id
                           :as req}]
                       (if (if (get req log-buffer/sub-request-key)
                             ;; on a batch, once its writes are durable: a
                             ;; batch refused sends nothing
                             (op/after-commit! #(events/publish-message! id (:body body) user-id))
                             (events/publish-message! id (:body body) user-id))
                         {:status 200
                          :body {:success true
                                 :message "Message sent to subscribers"}}
                         {:status 500
                          :body {:error "Failed to publish message"}}))}}]

   ;; Service discovery: every service ever seen on the project (persistent
   ;; seen_services rows, upserted on registration) merged with the live
   ;; channel registry. Live entries win on metadata and carry :online true;
   ;; the rest are offline with a :last-seen-at stamp. Synchronous read.
   ["/services"
    {:plaid/idempotency false
     :get {:summary (str "List the services seen on a project: currently connected ones "
                         "(online true) plus previously-seen offline ones with a last-seen time. A connected one "
                         "names its runner (runner-name, run-by-you) and says whether it would take "
                         "the caller's requests (serves-you). Each names who its id belongs to "
                         "(claimed-by-name) and whether that is the caller (claimed-by-you), both absent "
                         "when no account holds it, and to an administrator "
                         "the account (claimed-by). An administrator also gets each claimed id whose "
                         "registration was forgotten (seen false), so it can be released.")
           :middleware [[pra/wrap-reader-required get-project-id]]
           :handler (fn [{{{:keys [id]} :path} :parameters db :db :as req}]
                      (let [live (map #(with-runner req db id %) (events/list-live-services id))
                            live-ids (set (map :service-id live))
                            seen (try (service-registry/list-seen db id)
                                      (catch Exception e
                                        (log/warn e "Failed to read seen-services for project" id)
                                        []))
                            ;; last-seen-at for a live service is "now" in
                            ;; spirit; report the stored row's stamp if any so
                            ;; clients have one field to render.
                            seen-by-id (into {} (map (juxt :service-id identity)) seen)
                            merged (concat
                                    (map (fn [{:keys [service-id] :as entry}]
                                           (assoc entry
                                                  :online true
                                                  :last-seen-at (get-in seen-by-id [service-id :last-seen-at])))
                                         live)
                                    (->> seen
                                         (remove #(live-ids (:service-id %)))
                                         (map #(assoc % :online false))))
                            claimed (service-registry/claims db id)
                            admin? (user/admin? (:user/record req))
                            caller (pra/->user-id req)
                            names (memoize #(runner-name db %))
                            listed (set (map :service-id merged))
                            ;; A claim whose seen row was forgotten still holds
                            ;; the id, so an administrator sees it to release it.
                            claim-only (when admin?
                                         (for [sid (keys claimed) :when (not (listed sid))]
                                           {:service-id sid :online false :seen false}))]
                        {:status 200
                         :body (->> (concat merged claim-only)
                                    (map (fn [{:keys [service-id] :as entry}]
                                           (if-let [holder (get claimed service-id)]
                                             (cond-> (assoc entry :claimed-by-name (names holder)
                                                            :claimed-by-you (= holder caller))
                                               admin? (assoc :claimed-by holder))
                                             entry)))
                                    (sort-by :service-id)
                                    vec)}))}}]

   ;; Registry hygiene: forget a previously-seen (offline) service.
   ["/services/:service-id"
    {:plaid/idempotency false
     :parameters {:path [:map [:id :uuid] [:service-id :string]]}
     :delete {:summary "Forget a previously-seen service. 409 if it is currently connected."
              :middleware [[pra/wrap-maintainer-required get-project-id]]
              :handler (fn [{{{:keys [id service-id]} :path} :parameters db :db}]
                         (if (events/channel-alive? (events/get-service-channel id service-id))
                           {:status 409 :body {:error (str "Service '" service-id "' is currently connected; it would just re-register")}}
                           (if (pos? (service-registry/delete-seen! db id service-id))
                             {:status 204}
                             {:status 404 :body {:error (str "No seen service '" service-id "' on this project")}})))}}]

   ;; R10: a service id belongs to the account that first opened a channel
   ;; for it on the project. An admin lets it go, and the next account to
   ;; open one claims it.
   ["/services/:service-id/owner"
    {:plaid/idempotency false
     :parameters {:path [:map [:id :uuid] [:service-id :string]]}
     :delete {:summary (str "Admin: release a service id from the account that claimed it, so the next "
                            "account to register it claims it. 409 while it is connected.")
              :middleware [[pra/wrap-admin-required]]
              :handler (fn [{{{:keys [id service-id]} :path} :parameters db :db}]
                         (cond
                           (events/channel-alive? (events/get-service-channel id service-id))
                           {:status 409 :body {:error (str "Service '" service-id "' is connected. Stop it first.")}}

                           (pos? (service-registry/release! db id service-id))
                           {:status 204}

                           :else
                           {:status 404 :body {:error (str "No account holds service '" service-id "' on this project")}}))}}]

   ;; Server-mediated RPC: the service's inbound request stream (GET) and the
   ;; client's work-submission stream (POST). Addressed, not broadcast. Opening
   ;; the GET stream registers the service for discovery (metadata rides the
   ;; query string); closing it deregisters.
   ["/services/:service-id/requests"
    {:plaid/idempotency false
     :parameters {:path [:map [:id :uuid] [:service-id :string]]}
     :get {:summary "Service: open the inbound work-request stream (SSE); this registers the service."
           :middleware [[pra/wrap-writer-required get-project-id]]
           :parameters {:query [:map
                                [:service-name {:optional true} :string]
                                [:description {:optional true} :string]
                                [:extras {:optional true} :string]
                                [:instance-id {:optional true} :string]]}
           :handler service-channel-handler}
     :post {:summary (str "Client: submit work to a service; streams progress + result (SSE). "
                          "Writer required, or reader when the service delegates (acts on the "
                          "requester's behalf with a short-lived token the server mints). A "
                          "delegating service serves members other than its runner only where the "
                          "runner is a maintainer or an admin.")
            ;; Reader here; the handler raises the bar to writer for a
            ;; non-delegating service (see `submit-request-handler`).
            :middleware [[pra/wrap-reader-required get-project-id]]
            :parameters {:query [:map
                                 [:request-id {:optional true} :string]
                                 [:project-ids {:optional true} :string]]
                         :body any?}
            :handler submit-request-handler}}]

   ;; A request the client made earlier: rejoin its stream, or ask the
   ;; service to stop it. Only the user who submitted it (or an admin).
   ["/service-requests/:request-id"
    {:plaid/idempotency false
     :parameters {:path [:map [:id :uuid] [:request-id :string]]}
     :get {:summary (str "Client: rejoin the stream of a request made earlier (progress, then the "
                         "result; or the result at once if it already finished). 404 unless the "
                         "request is yours and still known.")
           :middleware [[pra/wrap-reader-required get-project-id]]
           :handler attach-request-handler}
     :delete {:summary (str "Client: ask the service to stop a request made earlier. The request "
                            "ends with whatever the service then reports. 409 once finished.")
              :middleware [[pra/wrap-reader-required get-project-id]]
              :handler cancel-request-handler}}]

   ;; Service reports progress/result/error for an in-flight request; the server
   ;; relays it to the waiting requester.
   ["/service-requests/:request-id/events"
    {:plaid/idempotency false
     :parameters {:path [:map [:id :uuid] [:request-id :string]]}
     :post {:summary "Service: report progress/result/error for an in-flight request."
            :middleware [[pra/wrap-writer-required get-project-id]]
            :parameters {:body [:map
                                [:status [:enum "progress" "completed" "error"]]
                                [:progress {:optional true} any?]
                                [:data {:optional true} any?]]}
            :handler reply-handler}}]])