(ns plaid.server.events
  "Real-time event distribution system for audit log events.
   
   ## Architecture Overview
   
   This namespace implements a Server-Sent Events (SSE) based real-time event 
   system that allows clients to subscribe to audit log events for specific 
   projects. The flow is:
   
   1. Clients connect via SSE to /projects/:id/events endpoint
   2. The SSE handler registers the client for that project
   3. When database operations occur, audit events are published to the event bus
   4. The event distributor forwards events to all registered clients for affected projects
   5. Clients receive real-time updates about changes to their projects
   
   ## Key Components
   
   - **Client Registry**: Maps project IDs to sets of client channels
   - **Channel Mappings**: Maps HTTP-kit channels to client info for cleanup
   - **Event Bus**: Core.async channel that receives all audit events
   - **Event Distributor**: Background process that routes events to clients"
  (:require [clojure.core.async :as async]
            [mount.core :refer [defstate] :as mount]
            [taoensso.timbre :as log]
            [clojure.string :as str]
            [plaid.server.config :refer [config]]
            [org.httpkit.server :as http-kit]))

;; =============================================================================
;; Configuration
;; =============================================================================

(defn heartbeat-config
  "Get heartbeat configuration from global config."
  []
  (get config :plaid.server.events/heartbeat
       {:interval-ms            30000
        :max-consecutive-misses 2}))

;; =============================================================================
;; Client Subscription Management
;; =============================================================================

;; Client registry maps project-id -> #{client-channels}
;; This allows us to efficiently find all clients interested in a specific project
(defstate client-registry
  :start (atom {})
  :stop (reset! client-registry {}))

;; Channel mappings for lifecycle management
;; Maps http-kit-channel -> {:client-chan chan :project-id id :stop-chan chan :client-id id
;; :opener}, `:opener` being the credential the stream was opened with
;; This allows us to clean up resources when an SSE connection closes
(defstate channel-mappings
  :start (atom {})
  :stop (reset! channel-mappings {}))

;; Heartbeat tracking maps client-id -> {:project-id id :last-heartbeat timestamp}
;; This tracks when clients last confirmed they're alive via /heartbeat endpoint
(defstate heartbeat-registry
  :start (atom {})
  :stop (reset! heartbeat-registry {}))

;; Connected services: project-id -> {service-id -> entry}, where an entry is
;; {:channel <http-kit channel> :service-id :service-name :description :extras
;; :user-id :opener}. `:opener` is the credential the channel was opened with,
;; kept whole (`plaid.rest-api.v1.message/opener-of`), and its standing is
;; checked against it: see `on-standing-change!`. The SERVICE's open inbound SSE channel IS its registration: a
;; service is present exactly while this channel is open. Discovery lists these
;; entries; routing pushes a request down :channel. There is no separate
;; registry, TTL, or heartbeat — opening the channel registers, closing it
;; deregisters, so presence can never diverge from reachability. Distinct from
;; the broadcast bus (client-registry / event-bus): a request goes to exactly
;; one service, never fanned out. Ephemeral, not persisted, not audit-logged.
(defstate service-channels
  :start (atom {})
  :stop (reset! service-channels {}))

;; Server-mediated RPC requests, in flight or recently finished: request-id ->
;; {:requesters #{<http-kit channel>} :project-id :service-id :user-id :service-user-id
;;  :last-progress <payload|nil> :result <{:event "result"|"error" :data <map>}|nil>
;;  :finished-at <ms|nil> :cancelled <bool>}.
;;
;; A request outlives its requester's connection. The requester's stream may
;; drop (a browser tab closed or reloaded while a slow service worked) and the
;; request goes on: progress keeps being recorded, and the result the service
;; delivers while nobody is listening is kept for `finished-request-ttl-ms`.
;; The requester (that user, or an admin) comes back for it by request id
;; (`attach-request!`), receives the last progress and then the result, or the
;; stored result straight away if it already finished. Several connections may
;; watch one request. Not persisted: a server restart forgets everything.
(defstate inflight-requests
  :start (atom {})
  :stop (reset! inflight-requests {}))

;; How long a finished request's result stays available to a returning
;; requester, and how many finished requests are kept at most (oldest go first).
(def finished-request-ttl-ms (* 15 60 1000))
(def max-finished-requests 500)

(defn register-client!
  "Register a client channel to receive events for a specific project.
   Called when an SSE connection is established."
  [project-id client-chan]
  (swap! client-registry update project-id (fnil conj #{}) client-chan)
  (log/debug "Registered client for project" project-id))

(defn unregister-client!
  "Remove a client channel from receiving events for a project.
   Called during channel cleanup when SSE connection closes."
  [project-id client-chan]
  (swap! client-registry
         (fn [registry]
           (let [remaining (disj (get registry project-id #{}) client-chan)]
             (if (empty? remaining)
               (dissoc registry project-id)
               (assoc registry project-id remaining)))))
  (log/debug "Unregistered client for project" project-id))

(defn get-project-clients
  "Get all client channels currently subscribed to a specific project."
  [project-id]
  (get @client-registry project-id #{}))

(defn get-client-count
  "Get the total number of clients currently registered across all projects."
  []
  (reduce + (map count (vals @client-registry))))

(defn register-client-with-id!
  "Register a client with a unique client ID for heartbeat tracking.
   Returns the generated client-id."
  [project-id client-chan]
  (let [client-id (str (java.util.UUID/randomUUID))]
    (register-client! project-id client-chan)
    (swap! heartbeat-registry assoc client-id {:project-id     project-id
                                               :last-heartbeat (System/currentTimeMillis)})
    (log/debug "Registered client with ID" client-id "for project" project-id)
    client-id))

(defn record-heartbeat!
  "Record a heartbeat from a client. Returns true if client exists, false otherwise."
  [project-id client-id]
  (if-let [client-info (get @heartbeat-registry client-id)]
    (if (= (:project-id client-info) project-id)
      (do
        (swap! heartbeat-registry assoc-in [client-id :last-heartbeat] (System/currentTimeMillis))
        (log/debug "Recorded heartbeat for client" client-id "on project" project-id)
        true)
      (do
        (log/warn "Client" client-id "heartbeat for wrong project:" project-id "vs" (:project-id client-info))
        false))
    (do
      (log/warn "Heartbeat for unknown client" client-id)
      false)))

(defn register-channel-mapping!
  "Register the relationship between an http-kit channel and its associated
   client channel, project, stop channel, and client ID. This enables proper cleanup
   when the SSE connection closes. `opener` is the credential the stream was
   opened with, kept whole under `:opener` as a service channel keeps it, so
   the stream closes the moment its opener could no longer open it (see
   `on-standing-change!`)."
  [http-channel client-chan project-id stop-chan client-id opener]
  (swap! channel-mappings assoc http-channel
         {:opener      opener
          :client-chan client-chan
          :project-id  project-id
          :stop-chan   stop-chan
          :client-id   client-id})
  (log/debug "Registered channel mapping for client" client-id "on project" project-id))

(defn live-listen-entries
  "Every open /listen stream's mapping, each with its http-kit `:channel`."
  []
  (for [[http-channel entry] @channel-mappings]
    (assoc entry :channel http-channel)))

(defn cleanup-channel!
  "Clean up all resources associated with a closed SSE connection.
   This includes:
   - Closing the stop channel to signal any associated go-loops
   - Unregistering the client from the project
   - Closing the client channel
   - Removing the client from heartbeat registry
   - Removing the channel mapping"
  [http-channel]
  (when-let [{:keys [client-chan project-id stop-chan client-id]} (get @channel-mappings http-channel)]
    (log/debug "Cleaning up channel for client" client-id "on project" project-id)
    (try
      ;; Signal shutdown to any associated go-loops
      (when stop-chan
        (async/close! stop-chan))
      ;; Remove client from project subscription
      (unregister-client! project-id client-chan)
      ;; Remove from heartbeat registry
      (when client-id
        (swap! heartbeat-registry dissoc client-id))
      ;; Close the client channel
      (async/close! client-chan)
      ;; Close the http-kit channel to free server resources
      (http-kit/close http-channel)
      (catch Exception e
        (log/warn e "Error during channel cleanup")))
    (swap! channel-mappings dissoc http-channel)))

;; =============================================================================
;; Connected services (presence = open request channel) + RPC routing
;; =============================================================================
;;
;; Presence is derived entirely from the open request channel: a service is
;; "connected" exactly while its SSE channel (opened at GET
;; /projects/:id/services/:sid/requests) is held. Opening it registers the
;; service + its discovery metadata; closing it deregisters. There is no
;; separate registry, TTL, or heartbeat to drift out of sync. These helpers
;; only manage state — SSE framing / http-kit send! / close live in the route
;; handlers (plaid.rest-api.v1.message), mirroring how the audit distributor
;; leaves framing to the /listen handler.

(defn register-service-channel!
  "Record a connected service: its open inbound request channel plus its
  discovery metadata. Opening the channel IS registration. `info` is a map of
  {:service-name :description :extras} plus the credential the channel was
  opened with, kept whole under `:opener`. Returns nil."
  [project-id service-id channel info user-id]
  (let [entry (merge (select-keys info [:service-name :description :extras :opener :instance])
                     {:channel    channel
                      :service-id service-id
                      :user-id    user-id})]
    (swap! service-channels assoc-in [project-id service-id] entry)
    (log/debug "Service connected:" service-id "on project" project-id)
    nil))

(defn channel-alive?
  "Best-effort liveness probe for a service's held channel: open AND able to
  accept a write (an SSE comment, invisible to the service). The write probe
  catches channels whose peer vanished without a FIN — `send!` returns false
  once http-kit knows the connection is dead — which is what lets a service
  reconnect after a network blip take over its own half-dead registration
  instead of 409ing against it. Limitation: a half-open TCP connection can
  pass this probe until the OS notices; worst case re-registration is blocked
  until the 25s keepalive write fails and closes the stale channel."
  [channel]
  (boolean
   (and channel
        (try
          (and (http-kit/open? channel)
               (http-kit/send! channel ": probe\n\n" false))
          (catch Exception _ false)))))

(def ^:private service-registration-lock
  "Serializes registration check-then-install so two simultaneous
  registrations of the same service-id can't both pass the conflict check.
  Registration is rare (service startup / reconnect), so a coarse monitor is
  fine; the liveness probe is impure and can't live inside a swap! fn."
  (Object.))

(defn try-register-service-channel!
  "Register a service unless another LIVE channel already holds its
  service-id on this project. Returns :registered (also when taking over a
  dead-but-not-yet-closed channel) or :conflict. See `channel-alive?` for the
  takeover semantics."
  [project-id service-id channel info user-id]
  (locking service-registration-lock
    (let [existing (get-in @service-channels [project-id service-id :channel])]
      (if (and existing
               (not= existing channel)
               (channel-alive? existing))
        :conflict
        (do (register-service-channel! project-id service-id channel info user-id)
            :registered)))))

(defn unregister-service-channel!
  "Deregister a connected service (its channel closed), but only if it still
  maps to `channel` — so a reconnect that already replaced the entry isn't
  clobbered by the old connection's on-close. Drops the project key when its
  last service is gone."
  [project-id service-id channel]
  (swap! service-channels
         (fn [svcs]
           (if (= channel (get-in svcs [project-id service-id :channel]))
             (let [svcs' (update svcs project-id dissoc service-id)]
               (if (empty? (get svcs' project-id))
                 (dissoc svcs' project-id)
                 svcs'))
             svcs)))
  (log/debug "Service disconnected:" service-id "on project" project-id)
  nil)

(defn live-service-entries
  "Every connected service's registry entry, each with its `:project-id`."
  []
  (for [[project-id svcs] @service-channels
        [_ entry] svcs]
    (assoc entry :project-id project-id)))

;; Who may hold a service channel or a /listen stream can change while it is
;; open: its API token is revoked, its user is deactivated, logs out or
;; changes password, or loses their role on the project. The channel was
;; admitted when it opened and is never asked again by `wrap-read-jwt`, so
;; each of those writes has to close it. `publish-audit-event!` sees every
;; committed operation, and calls the listener `plaid.rest-api.v1.message`
;; installs here whenever one of these types commits. The listener re-asks
;; the opening question of every live channel and stream and closes the ones
;; that no longer pass.
(def standing-op-types
  "The operations that can take away someone's right to hold a service
  channel or a /listen stream."
  #{:api-token/revoke
    :user/update :user/deactivate :user/logout
    :invite/redeem
    :project/delete
    :project/add-reader :project/add-writer :project/add-maintainer
    :project/remove-reader :project/remove-writer :project/remove-maintainer})

(defonce ^:private standing-listener (atom nil))

(defn on-standing-change!
  "Install `f` (no arguments) to run after any operation in
  `standing-op-types` commits."
  [f]
  (reset! standing-listener f))

(defn- check-standing!
  [operations]
  (when-let [f @standing-listener]
    (when (some #(standing-op-types (:op/type %)) operations)
      (try (f)
           (catch Exception e
             (log/error e "Could not re-check the open channels after a change of standing"))))))

(defn get-service-channel
  "The open inbound channel for a service, or nil if none is connected."
  [project-id service-id]
  (get-in @service-channels [project-id service-id :channel]))

(defn get-service-entry
  "A connected service's full registry entry ({:channel :service-id
  :service-name :description :extras :user-id}), or nil if none is connected."
  [project-id service-id]
  (get-in @service-channels [project-id service-id]))

(defn delegating-service?
  "Does a registry entry advertise that it acts on the REQUESTER's behalf
  (`extras.delegation` true)? Such a service receives a short-lived token for
  the requesting user with every request (see the submit handler) and may be
  driven by readers, since every write it makes runs under the requester's
  own permissions."
  [entry]
  (true? (get-in entry [:extras :delegation])))

(defn list-live-services
  "Discovery: the connected services on a project as public metadata maps
  {:service-id :service-name :description :extras}, ordered by service-id. A
  service appears exactly while its request channel is open — there is no
  separate registry to drift out of sync."
  [project-id]
  (->> (vals (get @service-channels project-id {}))
       (map #(select-keys % [:service-id :service-name :description :extras]))
       (sort-by :service-id)
       vec))

(defn- sweep-finished
  "Drop finished requests past their TTL, and the oldest beyond the cap."
  [reqs now]
  (let [live (into {} (remove (fn [[_ {:keys [finished-at]}]]
                                (and finished-at (> (- now finished-at) finished-request-ttl-ms)))
                              reqs))
        finished (->> live (filter (comp :finished-at val)) (sort-by (comp :finished-at val)))
        excess (- (count finished) max-finished-requests)]
    (if (pos? excess)
      (apply dissoc live (map key (take excess finished)))
      live)))

(defn track-request!
  "Record a new RPC request, with the channel that submitted it as its first
  requester, so the service's reply events can be routed back.
  `service-user-id` is the account holding the service channel the request
  is sent down: only that account may report its progress or result. `sent`
  says what else of that channel the request keeps: `:instance`, the service
  process it went to (see `plaid.rest-api.v1.message/service-channel-opened!`),
  and `:model-pool`, the pool it loads (`model-pool-load`)."
  ([request-id requester-channel project-id service-id user-id]
   (track-request! request-id requester-channel project-id service-id user-id nil))
  ([request-id requester-channel project-id service-id user-id service-user-id]
   (track-request! request-id requester-channel project-id service-id user-id service-user-id nil))
  ([request-id requester-channel project-id service-id user-id service-user-id sent]
   (swap! inflight-requests
          (fn [reqs]
            (assoc (sweep-finished reqs (System/currentTimeMillis)) request-id
                   {:requesters (if requester-channel #{requester-channel} #{})
                    :project-id project-id
                    :service-id service-id
                    :user-id user-id
                    :service-user-id service-user-id
                    :last-progress nil
                    :result nil
                    :finished-at nil
                    :cancelled false
                    :instance (:instance sent)
                    :model-pool (:model-pool sent)})))
   nil))

(defn grant-group!
  "Let the service answering `request-id` write into the requester's
  operation group while the request is unfinished. `grant` is
  `{:group-id <uuid> :project-id <the request's project> :owner <requester's
  user id> :owner-token <requester's scoped token key or nil> :grantee-user
  <user id> :grantee-token <scoped token key or nil>}`: the grantee is the
  account holding the service channel, or for a delegating service the token
  minted for this request. Only the service's writes in `:project-id` join
  the group (D27). They are checked against the owner, and a group they
  create is the owner's (see `plaid.sql.operation/ensure-group-row!`)."
  [request-id grant]
  (swap! inflight-requests
         (fn [reqs]
           (if (get reqs request-id)
             (assoc-in reqs [request-id :group-grant] grant)
             reqs)))
  nil)

(defn- grant-of
  [group-id user-id token-key result? project-id]
  (let [state inflight-requests
        reqs (when (instance? clojure.lang.IDeref state) @state)]
    (when (map? reqs)
      (let [grants (keep (fn [[_ {:keys [group-grant result]}]]
                           (when (and group-grant
                                      (result? result)
                                      (= group-id (:group-id group-grant))
                                      (= user-id (:grantee-user group-grant))
                                      (= token-key (:grantee-token group-grant)))
                             group-grant))
                         reqs)]
        (or (when project-id
              (some #(when (= (str project-id) (str (:project-id %))) %) grants))
            (first grants))))))

(defn group-grant
  "The grant (see `grant-group!`) of an unfinished request that lets
  `user-id`, writing with the scoped token `token-key` (nil for any other
  credential), into the group `group-id`, or nil. When several requests
  handed the same group, the one made in `project-id` is taken first, so a
  write is checked against the grant of its own project. Nil when the
  request registry is not running (a test that never started it)."
  [group-id user-id token-key project-id]
  (grant-of group-id user-id token-key nil? project-id))

(defn lapsed-group-grant
  "The grant (see `grant-group!`) that let `user-id` with `token-key` into
  the group `group-id` for a request that has since finished (its service
  answered, or the server failed it when the service's channel dropped), or
  nil. Only a finished request the registry still keeps is found, so after a
  restart there is none."
  [group-id user-id token-key]
  (grant-of group-id user-id token-key some? nil))

(defn get-request
  "The entry for `request-id`, in flight or recently finished, or nil."
  [request-id]
  (get @inflight-requests request-id))

(defn attach-request!
  "Add `channel` as a requester of an unfinished request. Returns the entry as
  it stands after the attempt (with `:result` set when the request had already
  finished, in which case the channel was not added), or nil if unknown."
  [request-id channel]
  (get (swap! inflight-requests
              (fn [reqs]
                (if-let [entry (get reqs request-id)]
                  (if (:result entry)
                    reqs
                    (assoc reqs request-id (update entry :requesters conj channel)))
                  reqs)))
       request-id))

(defn detach-request!
  "A requester's connection closed. The request itself goes on."
  [request-id channel]
  (swap! inflight-requests
         (fn [reqs]
           (if (get reqs request-id)
             (update-in reqs [request-id :requesters] disj channel)
             reqs)))
  nil)

(defn record-progress!
  "Remember the latest progress payload (replayed to a requester that attaches
  later), and that the service has reported on the request (`:heard`), so it
  surely received it. Returns the channels to relay it to now."
  [request-id progress]
  (:requesters (get (swap! inflight-requests
                           (fn [reqs]
                             (if (get reqs request-id)
                               (update reqs request-id assoc :last-progress progress :heard true)
                               reqs)))
                    request-id)))

(defn finish-request!
  "Store a request's terminal event (`event` is \"result\" or \"error\",
  `data` its payload) and release its requesters. Returns the entry as it was
  before finishing, whose `:requesters` are the channels still to be told, or
  nil if the request is unknown or had already finished."
  [request-id event data]
  (let [before (get @inflight-requests request-id)]
    (when (and before (nil? (:result before)))
      (swap! inflight-requests
             (fn [reqs]
               (if-let [entry (get reqs request-id)]
                 (assoc reqs request-id (assoc entry
                                               :requesters #{}
                                               :result {:event event :data data}
                                               :finished-at (System/currentTimeMillis)))
                 reqs)))
      before)))

(defn cancel-request!
  "Mark an unfinished request cancelled. Returns its entry, or nil if unknown
  or finished. Whether the service stops is the service's business; the
  request stays until the service replies."
  [request-id]
  (let [entry (get @inflight-requests request-id)]
    (when (and entry (nil? (:result entry)))
      (swap! inflight-requests assoc-in [request-id :cancelled] true)
      entry)))

(defn forget-request!
  "Drop a request outright (its submission failed before the service saw it).
  Returns the removed entry, or nil."
  [request-id]
  (let [entry (get @inflight-requests request-id)]
    (swap! inflight-requests dissoc request-id)
    entry))

(defn requests-for-service
  "All unfinished [request-id entry] pairs routed to a given service — used to
  fail them when that service's channel drops."
  [project-id service-id]
  (filter (fn [[_ {p :project-id s :service-id r :result}]]
            (and (= p project-id) (= s service-id) (nil? r)))
          @inflight-requests))

;; =============================================================================
;; The job worker (see plaid.sql.job)
;; =============================================================================
;;
;; The job worker is not a service: it opens no channel. What the apps want to
;; know of it, whether one is running and which model it runs, is when it last
;; asked core for work or reported on a job, kept here and forgotten at a
;; restart. And what the worker wants to know before each model call is
;; whether people are using the model key it draws on, which is read from the
;; service registry above.

(defonce ^:private job-worker (atom {:seen-at nil :model nil :settings nil}))

(defn record-job-worker!
  "Note that a job worker asked for work or reported now, and, when it names
  its model (a claim does), that model and the settings it sent with it."
  ([model] (record-job-worker! model nil))
  ([model settings]
   (swap! job-worker (fn [w] (cond-> (assoc w :seen-at (System/currentTimeMillis))
                               model (assoc :model model :settings settings))))
   nil))

(defn job-worker-seen
  "`{:seen-at <ms or nil> :model <string or nil> :settings <map or nil>}`:
  when a job worker last asked for work or reported, since core started, and
  what its last claim said it runs."
  []
  @job-worker)

(defn model-pool-load
  "The load on model pool `pool`: `{:in-flight n :last-finished-at <ms or
  nil>}`. Counted over the requests in the registry (unfinished, and those
  finished within `finished-request-ttl-ms`) sent down a channel whose extras
  declare `model-pool` equal to `pool`, as the request keeps it, so one held
  while its service reconnects still counts, or else as the service connected
  on the request's project now declares it. A service that declares no pool is
  not counted. Zero and nil when the registries are not running."
  [pool]
  (let [state inflight-requests
        reqs (when (instance? clojure.lang.IDeref state) @state)
        services service-channels
        live (when (instance? clojure.lang.IDeref services) @services)
        in-pool (if (and (map? reqs) (map? live))
                  (filter (fn [{:keys [project-id service-id model-pool]}]
                            (= pool (or model-pool
                                        (get-in live [project-id service-id :extras :model-pool]))))
                          (vals reqs))
                  [])]
    {:in-flight (count (remove :result in-pool))
     :last-finished-at (some->> (keep :finished-at in-pool) seq (apply max))}))

;; =============================================================================
;; Helper Functions
;; =============================================================================

(defn op-type-to-string
  "Convert operation type keyword to snake_cased string format 'namespace:name'.
   This ensures consistent formatting for operation types sent to clients.
   
   Example: :text/create -> \"text:create\"
            :token-layer/update -> \"token_layer:update\""
  [op-type-kw]
  (when op-type-kw
    (let [ns-part (-> (namespace op-type-kw)
                      (str/replace #"-" "_"))
          name-part (-> (name op-type-kw)
                        (str/replace #"-" "_"))]
      (str ns-part ":" name-part))))

(defn wire-payload
  "Project an internal bus event onto its public SSE `data:` payload.

  The `:event/*` keys are routing metadata for the distributor, not part of
  the contract: `:event/projects` names the projects to fan out to, and is
  the SAME value as `:audit/projects` on an audit event. clojure.data.json
  serializes keywords by `name`, dropping the namespace, so leaving both in
  emitted a JSON object with the key \"projects\" twice. Drop the routing
  keys here and re-add `type` explicitly, so the payload is exactly the
  documented shape (see the manual's Real-time Messaging section)."
  [event]
  ;; array-map so `type` leads the serialized object (data.json writes in
  ;; seq order) — the SSE `event:` name is right above it on the wire.
  (into (array-map :type (case (:event/type event)
                           :audit-log "audit-log"
                           :message "message"
                           "unknown"))
        (dissoc event :event/type :event/projects :event/documents-by-project)))

(defn- op-for-project
  "One operation of an audit event as `project-id`'s subscribers get it: no
  other project's id nor its document's, and the anonymous sentence when its
  description names a project other than theirs (a move into another project,
  a borrow ended by the vocabulary's project), since a subscriber need not
  read that one."
  [op project-id]
  (let [mine? (fn [pid] (= (str pid) (str project-id)))
        named (:op/named-project op)
        elsewhere? (and (:op/project op) (not (mine? (:op/project op))))]
    (cond-> (dissoc op :op/named-project :op/anonymous-description)
      elsewhere? (assoc :op/project nil)
      (and elsewhere? (:op/document op)) (assoc :op/document nil)
      (and named (not (mine? named)) (:op/anonymous-description op))
      (assoc :op/description (:op/anonymous-description op)))))

(defn for-project
  "The event as `project-id`'s subscribers get it. An audit event that
  names its documents by project (`:event/documents-by-project`) is cut
  down to that project and its own documents, so one project's listeners
  never learn the ids of another project's documents, as a vocabulary
  write that bumps documents in several projects would otherwise tell them.
  Each operation names no other project (`op-for-project`)."
  [event project-id]
  (cond-> event
    (:event/documents-by-project event)
    (assoc :audit/projects #{project-id}
           :audit/documents (get (:event/documents-by-project event) project-id #{}))

    (:audit/ops event)
    (update :audit/ops (partial mapv #(op-for-project % project-id)))))

;; =============================================================================
;; Event Publishing and Distribution
;; =============================================================================

;; Counter for events dropped because the event bus buffer was full.
;; Public so /health (and tests / future metrics surfaces) can read it.
(defonce event-bus-drop-count (atom 0))

;; Global event bus that receives all audit log events.
;;
;; Uses a fixed buffer so overflow is explicitly visible to publishers:
;; `offer!` returns false when the buffer is full, letting `publish-*!`
;; log a warning + bump the drop counter. Dropping/sliding buffers accept
;; the put while silently discarding an event, defeating that observability.
(defstate event-bus
  :start
  (let [ch (async/chan 1000)]
    (log/info "Started audit event bus (fixed buffer 1000)")
    ;; Start the event distribution loop
    (log/info "Starting event distributor")
    (async/go-loop []
      (when-let [event (async/<! ch)]
        (log/debug "Event distributor received event:" event)
        (let [affected-projects (:event/projects event)
              client-count (reduce + (map #(count (get-project-clients %)) affected-projects))]
          (when (> client-count 0)
            (log/debug "Distributing to" client-count "clients across projects" affected-projects))
          ;; Send event to all clients subscribed to affected projects
          (doseq [project-id affected-projects
                  client-chan (get-project-clients project-id)]
            (when (> client-count 0)
              (log/debug "Sending event to client for project" project-id))
            ;; Using put! here is non-blocking; if client is slow, events may be dropped
            (async/put! client-chan (for-project event project-id))))
        (recur)))
    ch)
  :stop
  (do
    (log/info "Stopping audit event bus (total drops:" @event-bus-drop-count ")")
    (async/close! event-bus)))

(defn- offer-event!
  "Try to enqueue an event on the event bus. Returns true on success,
  false if the buffer is full (in which case the event is dropped and
  a warning is logged). `event-type` is a keyword tag for diagnostics.

  The drop-path warn log is dispatched to a `future` rather than emitted
  inline because the publishing thread may be holding the SQLite writer
  lock (e.g. `plaid.sql.operation/submit-operation*` publishes the audit
  event before returning to the REST handler). A slow log appender (file
  sync, remote sink, …) would otherwise extend the writer-held window
  for every dropped event."
  [event event-type]
  (let [accepted? (async/offer! event-bus event)]
    (when-not accepted?
      (let [total-drops (swap! event-bus-drop-count inc)
            ;; Capture the drop time NOW, before dispatching
            ;; the warn into a future. Under sustained overflow the
            ;; futures may queue + emit minutes later, at which point a
            ;; `(java.util.Date.)` inside the log/warn body would
            ;; describe the EMIT time, not the actual drop. Stamping
            ;; here pins the timeline so operators can correlate drops
            ;; against the upstream burst that caused them.
            drop-at (java.util.Date.)]
        (future
          (log/warn "Event bus full — dropping event"
                    {:event/type event-type
                     :event/at drop-at
                     :total-drops total-drops}))))
    (boolean accepted?)))

(defn- publish-event!
  "The one publish path of the event bus: offer `(make-event)` to it, unless
  it is not started or not writable. True when the event was queued, false
  otherwise, an exception included, which is logged as `failed` with
  `context`. `event-type` tags the event for the drop diagnostics, and
  `unwritable` is the warning for a bus that is not writable."
  [event-type {:keys [unwritable failed]} context make-event]
  (try
    (log/debug "Publishing" event-type "event" context)
    (cond
      (nil? event-bus)
      (do (log/warn "Event bus is not initialized") false)

      (not (satisfies? clojure.core.async.impl.protocols/WritePort event-bus))
      ;; An unstarted/misbound event-bus drops events, so say so: silence
      ;; here made partial mount starts invisible.
      (do (log/warn unwritable) false)

      :else
      (let [event (make-event)]
        (log/debug "Event data:" event)
        (if (offer-event! event event-type)
          (do (log/debug "Event published successfully") true)
          false)))
    (catch Exception e
      (log/error e failed context)
      false)))

(defn publish-audit-event!
  "Publish an audit event to the event bus for distribution to subscribed clients.

   This is called by the database layer (plaid.sql.operation) after successful
   write operations. The event contains:
   - audit/id: Unique identifier for this audit entry
   - audit/projects: Set of affected project IDs
   - audit/documents: Set of affected document IDs
   - audit/user: User who performed the operation
   - audit/time: Timestamp of the operation
   - audit/ops: Vector of individual operations with details

   Returns true if event was successfully published, false otherwise.

   It also closes the service channels and /listen streams an operation took the right to hold
   away from (`check-standing!`), before the write's response goes out."
  [audit-entry operations user-id]
  (check-standing! operations)
  (publish-event!
   :audit-log
   {:unwritable "Event bus is not writable; dropping audit event"
    :failed "Exception while publishing audit event"}
   {:audit-id (:audit/id audit-entry)
    :projects (:audit/projects audit-entry)
    :user-id  user-id}
   (fn []
     {:event/type      :audit-log
      :event/projects  (:audit/projects audit-entry)
      :event/documents-by-project (:audit/documents-by-project audit-entry)
      :audit/id        (:audit/id audit-entry)
      :audit/projects  (:audit/projects audit-entry)
      :audit/documents (:audit/documents audit-entry)
      :audit/user      user-id
      :audit/time      (java.util.Date.)
      :audit/ops       (mapv #(-> (select-keys % [:op/id :op/type :op/project
                                                  :op/document :op/description
                                                  :op/named-project :op/anonymous-description])
                                  (update :op/type op-type-to-string))
                             operations)})))

(defn publish-message!
  "Publish a message event to the event bus for distribution to subscribed clients.

   Messages are arbitrary data payloads that can be sent to project subscribers.
   Unlike audit events, messages are not tied to database operations and are
   purely for real-time communication.

   Parameters:
   - project-id: The project ID this message is for
   - message-data: Arbitrary data to send (will be JSON serialized)
   - user-id: The user sending the message

   Returns true if message was successfully published, false otherwise."
  [project-id message-data user-id]
  (publish-event!
   :message
   {:unwritable "Event bus is not writable"
    :failed "Exception while publishing message event"}
   {:project-id project-id
    :user-id    user-id}
   (fn []
     {:event/type      :message
      :event/projects  #{project-id}
      :message/id      (java.util.UUID/randomUUID)
      :message/project project-id
      :message/user    user-id
      :message/time    (java.util.Date.)
      :message/data    message-data})))

;; =============================================================================
;; Test helpers
;; =============================================================================

(defn reset-state!
  "Test-helper: wipe the in-memory subscriber + heartbeat + drop-counter
  state.

  Does NOT touch the `event-bus` core.async channel itself — that's
  started/stopped by mount, and a fresh channel between every deftest
  would race the distributor go-loop. Just resets the bookkeeping atoms
  + the drop counter so tests can observe drop counts and subscriber
  registrations starting from zero.

  Best-effort across mount lifecycle states: the drop-counter is a
  plain `defonce` atom and always resettable; the three defstate atoms
  are only resettable when their defstate is started (mount rebinds
  them to plain atoms on :start). Falls through silently when they're
  unstarted so the helper is safe to call from per-test fixtures that
  run before / outside `mount/start`."
  []
  (reset! event-bus-drop-count 0)
  (reset! job-worker {:seen-at nil :model nil :settings nil})
  (try (reset! client-registry {}) (catch Exception _))
  (try (reset! channel-mappings {}) (catch Exception _))
  (try (reset! heartbeat-registry {}) (catch Exception _))
  (try (reset! service-channels {}) (catch Exception _))
  (try (reset! inflight-requests {}) (catch Exception _)))
