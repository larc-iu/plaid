(ns plaid.rest-api.v1.middleware
  (:require [plaid.server.log-buffer :as log-buffer]
            [reitit.coercion :as reitit-coercion]
            [plaid.sql.audit-write :as psaw]
            [plaid.sql.common :as psc]
            [plaid.sql.datasource :as psd]
            [plaid.sql.operation :as op]
            [plaid.sql.operation-group :as og]
            [plaid.util.canonical :as canonical]
            [taoensso.timbre :as log]
            [clojure.string :as str]
            [clojure.data.json :as json])
  (:import (java.time Instant)
           (java.time.format DateTimeParseException)))

(defn- humanized->messages
  "Flatten malli's `humanize` output into `field: reason` strings.

  `humanize` nests exactly as the schema does: a map schema yields a map
  of key to reason, a nested map yields a nested map, and a leaf yields
  either a string or a collection of strings. Only key names and reasons
  are read, never a value."
  [humanized path]
  (cond
    (map? humanized)
    (mapcat (fn [[k v]] (humanized->messages v (conj path k))) humanized)

    (sequential? humanized)
    (mapcat #(humanized->messages % path) humanized)

    (nil? humanized)
    nil

    :else
    [(if (seq path)
       (str (str/join "." (map name path)) ": " humanized)
       (str humanized))]))

(defn- coercion-error-message
  "A one-line, value-free description of a coercion failure.

  `:value` is deliberately never read: on `POST /users` it is the request
  body, password included."
  [prefix data]
  (let [;; `:humanized` is not on the thrown ex-data. The coercion builds it
        ;; only in `encode-error`, which is also where `:value` would come
        ;; back, so read the one key and drop the rest.
        humanized (:humanized (reitit-coercion/encode-error data))
        messages (seq (distinct (humanized->messages humanized [])))]
    (if messages
      (str prefix " " (str/join ", " messages))
      prefix)))

(defn wrap-coercion-error
  "Answer a reitit coercion failure with the `{:error ...}` body every
  other error uses.

  Reitit's own `coerce-exceptions-middleware` returns the raw ex-data map
  as the response body. Nothing encodes it (that middleware sits outside
  muuntaja) so the client gets a printed Clojure map under
  `application/octet-stream`, carrying the full schema, every error path
  and the offending value. Clients parse `{\"error\": ...}` and cannot
  read that at all.

  Placement matters: OUTSIDE both coercion middlewares (so it catches
  what they throw) and INSIDE `format-response-middleware` (so the map
  returned here is encoded to the negotiated format). See the middleware
  vector in `plaid.rest-api.v1.core/rest-handler`."
  [handler]
  (fn [request]
    (try
      (handler request)
      (catch clojure.lang.ExceptionInfo e
        (case (:type (ex-data e))
          :reitit.coercion/request-coercion
          {:status 400
           :body {:error (coercion-error-message "Request validation failed." (ex-data e))}}

          :reitit.coercion/response-coercion
          {:status 500
           :body {:error (coercion-error-message "Response validation failed." (ex-data e))}}

          (throw e))))))

(defn wrap-malformed-json-400
  "Map a request-body decode failure (muuntaja/Jackson can't parse the
  JSON) to HTTP 400 instead of letting it fall through to the ring
  default handler's opaque 500.

  The trigger we hit in practice: a supplementary-plane (\"astral\") char
  in a JSON object KEY — the standard client's
  `json.dumps(ensure_ascii=True)` emits it as an escaped surrogate pair,
  which Jackson's field-name decoder rejects. That's malformed CLIENT
  input → 400, not a server fault.

  Placement matters: this MUST sit OUTSIDE `format-request-middleware`
  (so it catches that middleware's `:muuntaja/decode` throw) but INSIDE
  `format-response-middleware` (so the 400 map we return still gets
  encoded to JSON). See the middleware vector in
  `plaid.rest-api.v1.core/rest-handler`. reitit's own
  `exception-middleware` is intentionally disabled there, so nothing else
  catches this."
  [handler]
  (fn [request]
    (try
      (handler request)
      (catch Exception e
        (if (= :muuntaja/decode (:type (ex-data e)))
          {:status 400 :body {:error (or (ex-message e) "Malformed request body.")}}
          (throw e))))))

(defn- sends-body?
  "Whether the request came with a body, by the two headers that say so in
  HTTP/1.1. The stream itself does not: a form post's is already read by
  `wrap-params` when the router sees it."
  [{:keys [headers]}]
  (let [length (get headers "content-length")]
    (or (contains? headers "transfer-encoding")
        (and (some? length) (not (re-matches #"\s*0*\s*" length))))))

(def json-body-only
  "Refuse a request body that is not JSON with 415, on every route. The two
  upload routes, which declare `multipart/form-data` in their `:openapi` data,
  take that and nothing else.

  JSON holds text, numbers, booleans, null, lists and objects. EDN and transit
  also hold keywords and symbols, which HoneySQL writes into a statement as
  SQL, so a query sent in either could read the whole database. The decoders
  for both are gone too (`plaid.rest-api.v1.core/rest-handler`). A body with
  no Content-Type is refused as well: it would be dropped unread.

  Placement: inside `format-negotiate-middleware`, whose reading of the
  Content-Type it uses, and `format-response-middleware`, which encodes the
  answer, and outside `format-request-middleware`, so nothing refused is
  decoded. A batch's operations carry no body of their own to read."
  {:name ::json-body-only
   :compile
   (fn [route-data _]
     (let [upload? (contains? (get-in route-data [:openapi :requestBody :content]) "multipart/form-data")
           ;; `:format` is what muuntaja will decode the body as.
           accepted? (if upload?
                       #(= "multipart/form-data" (some-> (:raw-format %) str/trim str/lower-case))
                       #(= "application/json" (:format %)))
           refusal {:status 415
                    :body {:error (if upload?
                                    "The request body must be a file upload, sent with Content-Type multipart/form-data."
                                    "The request body must be JSON, sent with Content-Type application/json.")}}]
       {:name ::json-body-only
        :wrap (fn [handler]
                (fn [request]
                  (if (or (not (sends-body? request))
                          (accepted? (:muuntaja/request request)))
                    (handler request)
                    refusal)))}))})

(defn wrap-sqlite-busy-503
  "Answer any route whose write found SQLite's write lock held past
  busy_timeout with the retryable 503 that `submit-operation*` and the batch
  route already give, instead of the default handler's 500.

  Writes outside the operation path (user data, the service registry's claim
  and seen rows, job decisions) run a plain statement, so a busy throws
  straight out of the route. Every client retries a 503 and none retries a
  500. A busy comes from the statement or the BEGIN that never got the lock,
  so nothing it was part of was written and a retry is safe.

  Placement: inside `format-response-middleware`, so the map is encoded, and
  outside the route, so it catches what any handler throws."
  [handler]
  (fn [request]
    (try
      (handler request)
      (catch Exception e
        (if (psd/sqlite-busy? e)
          (do (log/warn e "Database busy after busy_timeout:" (:request-method request) (:uri request))
              {:status 503 :body psd/busy-body})
          (throw e))))))

(defn error-body
  "The response body for a failed `submit-operation*` result: its message,
  plus the fields its refusal added (`:plaid/body` in the ex-data, such as
  `id-taken` on a create that names an id already used)."
  [result]
  (merge {:error (:error result)} (:error-body result)))

(defn op-error
  "The response to a failed operation `result`: the status is its `:code`,
  else `code` (500). The body is `error-body` with `extras?`, which keeps the
  fields the refusal added, and otherwise only its message, else `message`
  (\"Internal server error\", nil for none). Each route keeps the fallbacks
  and the body shape it always answered with."
  ([result] (op-error result {}))
  ([result {:keys [code message extras?]
            :or {code 500 message "Internal server error"}}]
   {:status (or (:code result) code)
    :body (if extras?
            (error-body result)
            ;; A busy write's code goes with its message whatever the route
            ;; (`psd/busy-body`).
            (merge {:error (or (:error result) message)}
                   (when (= 503 (:code result)) (:error-body result))))}))

(defn assoc-document-versions-in-header
  "Set X-Document-Versions on the response to the current version of every
  document in `doc-ids`: a JSON map of doc-id to its integer
  `documents.version`.

  A bulk write reaches the documents of one project, and a client that
  learned only one of their versions goes on to write the rest with a
  stale one, which its own strict mode then refuses.

  A document this request's own operations wrote is named at the version
  they left it, read inside their transactions (`op/*written-versions*`):
  read here, after the commit, it could already be a later writer's. The
  rest come from `psc/document-versions`, one SELECT over the ids. Reading
  them through `doc/get` cost a walk of the media directory and a metadata
  query per document, on every write response there is."
  [response db doc-ids]
  (if (and (seq doc-ids) (>= (:status response) 200) (< (:status response) 300))
    (let [written (some-> op/*written-versions* deref)
          written-by-text (into {} (map (fn [[k v]] [(str k) [k v]])) written)
          {mine true others false} (group-by #(contains? written-by-text (str %)) (distinct doc-ids))
          versions (into (psc/document-versions db others)
                         (map #(written-by-text (str %)))
                         mine)]
      (if (seq versions)
        (assoc-in response [:headers "X-Document-Versions"] (json/write-str versions))
        response))
    response))

(def document-versions-cap
  "The most documents a response names in X-Document-Versions. Past it the
  header is left out and `X-Document-Versions-Omitted` says so
  (`wrap-document-versions-cap`)."
  50)

(defn wrap-document-versions-cap
  "Leave X-Document-Versions out of a response that would name more than
  `document-versions-cap` documents, and send `X-Document-Versions-Omitted`
  with the number of documents it would have named instead.

  The header grows by about 43 bytes a document with no limit, and every
  consumer refuses a response whose header is too large, although the write
  is already committed: a reverse proxy at 4 to 8 KB (a 502 at about 100 to
  190 documents), Node's fetch at 16 KB, Python's http.client at 64 KB.
  Respelling one common entry restated 1,997 documents and sent 85 KB. A
  client that sees the marker forgets the versions it held and reads a
  document's version again before its next strict write there.

  The top-level response only. A batch's sub-responses travel in its BODY,
  where size is no problem and both clients read each sub-response's map,
  so they keep the whole list and only the batch's merged header is capped."
  [handler]
  (fn [request]
    (let [response (handler request)
          header (get-in response [:headers "X-Document-Versions"])]
      (if (or (nil? header) (get request log-buffer/sub-request-key))
        response
        (let [n (count (json/read-str header))]
          (if (> n document-versions-cap)
            (update response :headers
                    #(-> %
                         (dissoc "X-Document-Versions")
                         (assoc "X-Document-Versions-Omitted" (str n))))
            response))))))

(defn assoc-document-version-in-header
  "Set X-Document-Versions on the response to one document's version."
  [response db doc-id]
  (assoc-document-versions-in-header response db (when doc-id [doc-id])))

(defn wrap-request-extras
  "Inject `:db` (the HikariCP DataSource) and `:secret-key` onto every request.
  The atomic batch handler passes through sub-requests with `:db` already set
  to a tx-Connection; preserve that override so sub-handlers share the batch's
  transaction instead of opening fresh ones against the pool.

  `:plaid/datasource` is always the pool, batch or not, for work a handler
  hands on to run after the request (a project's removal)."
  [handler db secret-key]
  (fn [request]
    (let [request (-> request
                      (update :db #(or % db))
                      (assoc :plaid/datasource db)
                      (assoc :secret-key secret-key))]
      ;; One record of written versions per request. A batch's sub-requests
      ;; come through here again and share the batch's.
      (if op/*written-versions*
        (handler request)
        (binding [op/*written-versions* (atom {})]
          (handler request))))))

(defn- method-name [m]
  (some-> m name str/upper-case))

(def ^:private sensitive-name-tokens
  "Lowercased local-name suffixes whose values must be redacted from
  any request/response shape before it lands in a debug log line. We
  match by `(name k)` (case-folded) rather than literal key identity
  so namespaced variants like `:user/password`, `:plaid.auth/token`
  and `:secret-key` (injected onto every request by
  `wrap-request-extras`) all hit. A literal set would let namespaced
  keys leak through.

  `code` is here for the invite and password-reset codes: one appears in
  the body of `POST /invites/{lookup,redeem}` and one in the 201 body that
  mints it, and a code is a credential that creates an account or sets a
  password on one. The match is on the whole local name, so `status-code`
  is untouched.

  `media-token` and `avatar-token` are the link tokens a media link and a
  profile picture's URL carry (see Link tokens in `plaid.rest-api.v1.auth`),
  so one is in the query string of every request a playing recording or a
  shown picture makes.

  Beyond the whole names here, `redact-key?` takes any name containing
  `password` or `secret` (`current-password`, `client-secret`) and any ending
  in `-token` (`api-token`, `scoped-token`). Not every name containing
  `token`: `tokens` and `token-layer` hold ids, not credentials."
  #{"password" "token" "authorization" "secret-key" "code" "media-token" "avatar-token"})

(defn- redact-key?
  "True if key `k` should have its value replaced with <redacted>.
  Accepts keywords, strings, and symbols. Matches on the local name
  (case-insensitive) so namespaces don't smuggle a sensitive field
  past the check."
  [k]
  (when k
    (let [n (cond
              (keyword? k) (name k)
              (symbol? k) (name k)
              (string? k) k
              :else (str k))]
      (let [n (str/lower-case n)]
        (or (contains? sensitive-name-tokens n)
            (str/includes? n "password")
            (str/includes? n "secret")
            (str/ends-with? n "-token"))))))

(defn redact-sensitive
  "Walk a request/response shape and replace sensitive values with the
  string \"<redacted>\". Recurses through maps and any seqable values
  (vectors, lists, sets) but leaves scalars untouched."
  [x]
  (cond
    (map? x)
    (reduce-kv (fn [acc k v]
                 (assoc acc k (if (redact-key? k)
                                "<redacted>"
                                (redact-sensitive v))))
               {}
               x)
    (vector? x) (mapv redact-sensitive x)
    (set? x) (set (map redact-sensitive x))
    (seq? x) (doall (map redact-sensitive x))
    :else x))

(defn- decode-query-name
  "A query parameter's name as the server reads it, or as written when it
  does not decode."
  [k]
  (try (java.net.URLDecoder/decode ^String k "UTF-8")
       (catch IllegalArgumentException _ k)))

(defn- redact-query-string
  "Percent-encoded query string with any sensitive parameter's value
  replaced. The ones that matter are the link tokens: media and image
  elements cannot send an Authorization header, so a media link or a
  picture's URL carries its link token, and the access line is read by
  everyone who can read the log. `token` is redacted as well: core no longer
  reads a login token from the URL, but a caller may still send one."
  [qs]
  (when-not (str/blank? qs)
    (->> (str/split qs #"&")
         (map (fn [pair]
                (let [[k v] (str/split pair #"=" 2)]
                  ;; Read the name as the server reads it: `media%2Dtoken`
                  ;; is `media-token` to the route, and was logged whole.
                  (if (and v (redact-key? (decode-query-name k))) (str k "=<redacted>") pair))))
         (str/join "&"))))

(defn- access-record
  "The structured form of one access line, for the admin Logs screen. Holds
  what the text line holds plus the fields that only fit in a table.
  `replayed` is a write answered from its Idempotency-Key's stored answer."
  [request identity status elapsed thrown replayed]
  {:method (method-name (:request-method request))
   :path   (:uri request)
   :query  (redact-query-string (:query-string request))
   :status (when (integer? status) status)
   :ms     elapsed
   :user   (:user identity)
   :ip     (:remote-addr request)
   :token  (:token identity)
   :replayed (boolean replayed)
   :error  (when thrown (.getName (class thrown)))})

(defn- access-line
  "One line per request, in the order an operator reads it: what was asked
  for, how it went, and who asked. `user=-` is an unauthenticated request,
  and `token=` appears only when a named API token signed it."
  [{:keys [method path query ms user ip token replayed]} status-text]
  (str method " " path (when query (str "?" query))
       " " status-text
       (when replayed " replayed")
       " " ms "ms"
       " user=" (or user "-")
       " ip=" (or ip "-")
       (when token (str " token=" token))))

(defn- skip-logging?
  "`/health` is served by an outer middleware and won't normally reach this
  point, but include it so a future reorder doesn't surprise us with
  health-check spam. The OpenAPI document and the docs UI are noise for the
  same reason: nobody debugs an instance by watching its own docs load.

  Reading the log is not logged either, and that one is load-bearing rather
  than tidy. The admin Logs screen can poll, and on an otherwise idle
  instance its own reads would be the only traffic there is, filling the
  buffer with the act of watching it and evicting whatever the operator
  opened the screen to find."
  [uri]
  (or (= uri "/api/v1/openapi.json")
      (= uri "/health")
      (str/starts-with? uri "/api/v1/docs")
      (str/starts-with? uri "/api/v1/admin/logs")))

(defn wrap-access-log
  "One line per request, and one structured record for the admin Logs screen.

  OUTERMOST in the stack, on purpose, and outside the ROUTER as well as the
  route middleware: it is `ring/ring-handler`'s own `:middleware`, so a path
  that matches no route (404) and a method the route does not have (405) are
  logged too. Both are answered by the default handler, which route data can
  never reach. A request refused by authentication (401) or by coercion (400)
  never reaches any inner middleware either, and those together are exactly
  the requests an operator goes looking for.

  The cost of sitting out there is that the account is not on the request
  yet, so authentication hands it back through the volatile under
  `log-buffer/identity-key`. A request refused BEFORE authentication runs at
  all (a body that fails coercion, say) therefore has no account to name, and
  reads as `user=-` even where the caller held a good token. The address is
  still there, and the alternative was the request not being logged.

  Level tracks the outcome, so a default-level (info) log surfaces failures
  without the granular per-request debug dumps: a thrown handler or a 5xx is
  an error, a 4xx is a warning, everything else is info. The same facts ride
  along in Timbre's context, which is what sorts the entry into the request
  buffer rather than the event one. Logged once, read two ways: nothing can
  appear on that screen that was not logged.

  A batch sub-operation is the exception: it is re-routed through this same
  handler, and it gets a debug line with no record. See
  `log-buffer/sub-request-key`."
  [handler]
  (fn [request]
    (if (skip-logging? (:uri request))
      (handler request)
      (let [identity (volatile! nil)
            request (assoc request log-buffer/identity-key identity)
            start (System/currentTimeMillis)
            response (volatile! nil)
            thrown (volatile! nil)]
        ;; try/finally so the access line fires even if the handler throws. On
        ;; exception we log the exception class in place of a numeric status,
        ;; which beats the request silently disappearing from the log.
        (try
          (vreset! response (handler request))
          (catch Throwable t
            (vreset! thrown t))
          (finally
            (let [elapsed (- (System/currentTimeMillis) start)
                  status (cond
                           @thrown (str ":throw " (.getName (class @thrown)))
                           (some? @response) (:status @response)
                           :else "???")
                  record (access-record request @identity status elapsed @thrown
                                        (get-in @response [:headers "Idempotent-Replayed"]))]
              (if (get request log-buffer/sub-request-key)
                (log/debug (access-line record status))
                (log/with-context+ {log-buffer/context-key record}
                  (cond
                    @thrown                                  (log/error (access-line record status))
                    (and (integer? status) (>= status 500))  (log/error (access-line record status))
                    (and (integer? status) (>= status 400))  (log/warn (access-line record status))
                    :else                                     (log/info (access-line record status))))))))
        (if @thrown
          (throw @thrown)
          @response)))))

(defn wrap-request-debug
  "Full request and response shapes, with sensitive values redacted, at debug
  level only. Runs inside coercion so `:parameters` is populated by the time
  it reads them, which is the whole reason it is not part of
  `wrap-access-log`."
  [handler]
  (fn [request]
    (if (or (not (log/may-log? :debug)) (skip-logging? (:uri request)))
      (handler request)
      (let [req-id (hash request)]
        (log/debug (str "Received request " req-id ": "
                        (redact-sensitive
                         (select-keys request
                                      [:remote-addr :user/id :form-params
                                       :parameters :scheme :request-method :uri]))))
        (let [response (handler request)]
          (when response
            (log/debug (str "Sending response to request " req-id ": "
                            (redact-sensitive response))))
          response)))))

(defn- percent-decode-preserving-plus
  "URL-decode `s` (turn `%3A` → `:`, `%2B` → `+`, etc.) while leaving a
  LITERAL `+` as `+` rather than form-decoding it to a space. ISO-8601
  instants never contain spaces, but their timezone offsets contain `+`
  (e.g. `2026-05-28T09:00:00+00:00`); a client that sends that `+`
  un-percent-encoded must not have it collapsed to a space. We protect
  literal `+` by escaping it to `%2B` before handing the string to
  `URLDecoder` (which would otherwise treat `+` as space). Malformed
  `%`-sequences make `URLDecoder` throw — we fall back to the raw string
  so the caller's `Instant/parse` produces the 400 instead of a 500."
  [^String s]
  (try
    (java.net.URLDecoder/decode (str/replace s "+" "%2B") "UTF-8")
    (catch IllegalArgumentException _ s)))

(defn- raw-as-of-param
  "Pull the `as-of=` value out of the request's query string, or nil if
  absent. Operates on the raw query string because `:as-of` is not
  declared in OpenAPI schemas, so malli would otherwise strip it before
  middleware sees it. The value is percent-decoded (preserving literal
  `+` in timezone offsets) since well-behaved HTTP clients percent-encode
  the `:` separators of an ISO-8601 instant (`%3A`)."
  [request]
  (when-let [qs (:query-string request)]
    (some (fn [^String p]
            ;; Case-insensitive on the param NAME so `As-Of=`/`AS-OF=`
            ;; aren't silently ignored (which would serve CURRENT state
            ;; for a request that asked for a snapshot).
            (let [eq (.indexOf p "=")]
              (when (and (pos? eq)
                         (= "as-of" (str/lower-case (subs p 0 eq))))
                (percent-decode-preserving-plus (subs p (inc eq))))))
          (str/split qs #"&"))))

(defn wrap-reject-as-of
  "Reject `?as-of=` with 400. Applied to every non-document route —
  as-of reconstruction is document-scoped, so a time-travel query
  against `/projects`, `/users`, `/audit-log`, etc. has no defined
  semantics.

  Document GETs replace this with `wrap-route-as-of` (see below)."
  [handler]
  (fn [request]
    (if (some? (raw-as-of-param request))
      {:status 400
       :body {:error "as-of query parameter is not supported on this endpoint. Time travel is available on the GET of a document, a project, a project's documents and a vocabulary."}}
      (handler request))))

(defn wrap-reject-as-of-except
  "Middleware: `wrap-reject-as-of` for every route of a group but `routes`,
  given as [method path-regex], which read at a time and parse the value
  themselves."
  [routes]
  (fn [handler]
    (let [reject (wrap-reject-as-of handler)]
      (fn [{:keys [request-method uri] :as request}]
        (if (some (fn [[m re]] (and (= m request-method) (re-matches re (or uri ""))))
                  routes)
          (handler request)
          (reject request))))))

(defn parse-as-of
  "The `?as-of=` value as an Instant, or nil when it does not parse."
  [s]
  (when s
    (try (Instant/parse s) (catch DateTimeParseException _ nil))))

(def invalid-as-of
  "Invalid as-of value (expected ISO-8601 instant, e.g. 2026-05-28T09:00:00Z): ")

(defn history-error
  "A thrown history read as a response: a structured code where the throw
  carries one (404, 400), 400 for a time below the pruned history."
  [e]
  (let [{:keys [code type]} (ex-data e)]
    (if (= type :history/pruned)
      {:status 400 :body {:error (ex-message e)}}
      {:status (or code 500)
       :body {:error (if (and code (< code 500)) (ex-message e) "Internal error")}})))

(def ^:private bare-doc-get-path-regex
  ;; `?as-of=` is only meaningful on the top-level doc GET
  ;; (`/api/v1/documents/<uuid>`). Sub-routes (`/lock`, `/media`,
  ;; `/metadata/...`) read non-bitemporal state (filesystem media,
  ;; in-memory locks, or — for metadata — handlers wired only against
  ;; the OLTP `:db`). Injecting `:as-of-ts` for them would silently
  ;; serve CURRENT state instead of state at `ts`, so we reject 400
  ;; rather than mislead the caller. The trailing-`/?` tolerates the
  ;; one-trailing-slash case some proxies emit.
  #"/api/v1/documents/[0-9a-fA-F-]{36}/?")

(def ^:private restore-path-regex
  ;; `POST /documents/<uuid>/restore?as-of=` is the one writer that takes
  ;; a time: it names the state to go back to, and the handler parses it
  ;; itself (the value is in its query schema). Left alone here.
  #"/api/v1/documents/[0-9a-fA-F-]{36}/restore/?")

(defn wrap-route-as-of
  "Document-route variant of as-of handling. When `?as-of=<ISO-8601>`
  is present on the top-level document GET, parse it and inject
  `:as-of-ts` on the request; downstream handlers then serve the read
  from the audit log (`plaid.history.read`) instead of current OLTP
  state. The document restore (POST `/restore`) takes `as-of` as its
  own parameter and is passed through untouched.

  Always available: the audit log lives in the same database the write
  committed to, so there is no replica to enable, lag behind, or stall
  — the old 425/staleness and 503-disabled contracts are gone.

  `?as-of=` on a doc SUB-route (lock/media/metadata) is rejected with
  400 — those handlers read non-bitemporal state (filesystem media,
  in-memory locks, OLTP-wired metadata) and would silently serve
  current state, which is worse than failing loud.

  Error mapping:
   * malformed ISO-8601                     → 400
   * as-of on non-top-level doc route       → 400
   * non-GET/HEAD                           → 400
   * `:history/pruned` (T below the
     audit_retention marker)                → 400 + the marker ts
   * any other exception                    → 500 with a correlation id
     (logged; no message leaked to the client)"
  [handler]
  (fn [request]
    (if-let [raw (when-not (and (= :post (:request-method request))
                                (re-matches restore-path-regex (or (:uri request) "")))
                   (raw-as-of-param request))]
      (let [parsed (parse-as-of raw)]
        (cond
          (nil? parsed)
          {:status 400
           :body {:error (str invalid-as-of raw)}}

          (not (re-matches bare-doc-get-path-regex (or (:uri request) "")))
          {:status 400
           :body {:error "as-of query parameter is not supported on this endpoint. Time travel is only available on the top-level document GET."}}

          ;; Only GET / HEAD read time-travel. HEAD is the canonical
          ;; "does this exist at T?" probe — ring strips the response
          ;; body, so it routes identically to GET here. Anything else
          ;; (PATCH/DELETE/POST/PUT/OPTIONS) is rejected: silently
          ;; passing `?as-of=` on a writer would have it hit OLTP while
          ;; appearing to operate at `ts` (a permission-bypass shape);
          ;; OPTIONS is CORS preflight and has no time-travel meaning.
          (not (contains? #{:get :head} (:request-method request)))
          {:status 400
           :body {:error "as-of query parameter is only allowed with GET or HEAD requests."}}

          :else
          ;; Single Throwable catch so unknown exceptions can't escape
          ;; this middleware and leak internals via the ring default
          ;; 500 handler. Type-route inside the catch body.
          (try
            (handler (assoc request :as-of-ts parsed))
            (catch Throwable t
              (let [d (when (instance? clojure.lang.ExceptionInfo t)
                        (ex-data t))]
                (if (= :history/pruned (:type d))
                  {:status 400
                   :body {:error "as-of timestamp predates pruned audit history"
                          :pruned-below-ts (:pruned-below-ts d)
                          :requested-ts (:requested-ts d)}}
                  (let [cid (format "as-of-%08x"
                                    (bit-and 0xFFFFFFFF
                                             (hash [(.getName (class t)) (.getMessage t)])))]
                    (log/error t (str "as-of read failed [" cid "] uri=" (:uri request)))
                    {:status 500
                     :body {:error "as-of read failed"
                            :correlation-id cid}})))))))
      (handler request))))

(defn- extract-raw-document-version
  "Pull the raw document-version value out of the request's query-string,
  if present."
  [request]
  (when-let [qs (:query-string request)]
    (some (fn [param]
            (when (str/starts-with? param "document-version=")
              (subs param (count "document-version="))))
          (str/split qs #"&"))))

(defn claimed-document
  "The document a strict-mode client's claim is about, the
  `document-version-of` of the query string as a UUID, or nil when the
  request names none (H20-1)."
  [request]
  (when-let [qs (:query-string request)]
    (some (fn [param]
            (when (str/starts-with? param "document-version-of=")
              (parse-uuid (subs param (count "document-version-of=")))))
          (str/split qs #"&"))))

(defn- names-ids?
  "Does the request name any entity by id, in its path or anywhere in its
  body? A versioned write whose ids resolve to no document names things that
  were deleted, where one naming none names nothing. No route sends the second
  kind here now: an empty bulk body is answered before the version is
  looked at (`auth/wrap-bulk-of-something`, `wrap-bulk-delete-of-nothing`),
  and every other versioned route requires an id."
  [request]
  (let [{:keys [path body]} (:parameters request)]
    (boolean (some uuid? (tree-seq coll? seq [(vals path) body])))))

(defn wrap-document-version
  "Optimistic-concurrency middleware. For non-GET requests carrying
  `document-version=<int>` in the query, BINDS the parsed integer to
  `plaid.sql.audit-write/*expected-document-version*` so the authoritative
  check fires inside the write tx in `submit-operation*` — closing the
  TOCTOU window that existed when the middleware did the comparison
  before the handler opened its tx.

  The version is the integer `documents.version` column that every write
  to the document bumps. A value that is not an integer is refused with a
  400 rather than silently bypassing the check.

  A pre-flight read still happens here as a fast-fail (avoids opening a
  tx when the version is already known to be stale from a stable read);
  the in-tx check inside `submit-operation*` is the authoritative one
  for racing writers.

  `document-version-of=<document id>` beside it names the document the
  version is claimed for (a client in strict mode on that document stamps
  every write). A write whose route resolves to another document goes
  unchecked, as it would with no claim, unless it also writes that one
  (H20-1)."
  [handler ->document-id]
  (fn [request]
    (let [method (:request-method request)
          document-version (get-in request [:parameters :query :document-version])
          raw-version (extract-raw-document-version request)
          parsed-version (cond
                           (nil? document-version) nil
                           (integer? document-version) document-version
                           (string? document-version) (try (Long/parseLong document-version)
                                                           (catch Exception _ ::parse-error))
                           :else ::parse-error)]
      (cond
        ;; A document-version was given (raw query string carries it) but
        ;; malli/our parsing couldn't produce an integer. Fail loudly rather
        ;; than silently skipping the OCC check.
        (and (some? raw-version)
             (or (= parsed-version ::parse-error)
                 (and (nil? document-version) (seq raw-version))))
        {:status 400
         :body {:error (str "Invalid document-version (expected integer; "
                            "v2 UUIDs are no longer supported)")}}

        (and parsed-version (not= parsed-version ::parse-error) (not= method :get))
        (if-let [doc-id (->document-id request)]
          (if (when-let [of (claimed-document request)] (not= (str of) (str doc-id)))
            ;; the claim is about another document: no pre-flight here, and
            ;; the in-tx check passes over every document but that one, so
            ;; a write that also reaches it is still checked (or, for a bulk
            ;; update over several documents, refused)
            (binding [psaw/*expected-document-version* parsed-version
                      psaw/*expected-document-version-of* (claimed-document request)]
              (handler request))
            (let [validated-versions psaw/*batch-validated-document-versions*
                  already-validated (if validated-versions
                                      (get @validated-versions doc-id ::not-validated)
                                      ::not-validated)
                  latest-version (psc/document-version (:db request) doc-id)]
            ;; Fast-fail pre-flight: bail with 409 if the visible version
            ;; is ALREADY ahead of the client. Not authoritative — a
            ;; racing writer can bump between this read and the in-tx
            ;; check — but it cheaply rejects obviously-stale requests
            ;; without opening a transaction. The authoritative check
            ;; runs in `submit-operation*` against the in-tx snapshot.
              (cond
                (and (not= already-validated ::not-validated)
                     (not= already-validated parsed-version))
                {:status 409
                 :body {:error "Inconsistent document versions were supplied for the same document in one batch."}}

                (= already-validated parsed-version)
                (binding [psaw/*expected-document-version* nil]
                  (handler request))

                (and latest-version (not= latest-version parsed-version))
                {:status 409
                 :body {:error psaw/version-mismatch}}
                :else
                (do
                  (when validated-versions
                    (swap! validated-versions assoc doc-id parsed-version))
                  (binding [psaw/*expected-document-version* parsed-version
                            psaw/*expected-document-version-of* (claimed-document request)]
                    (handler request))))))
          ;; The resolver found no document at all. When the request names
          ;; ids, they are gone: another user deleted the token or span this
          ;; write hangs on after the client read the document. That is the
          ;; document changing under the client, the 409 above, and a client
          ;; that refetches on a 409 shows it. A request that names nothing
          ;; is a malformed one.
          (if (names-ids? request)
            {:status 409
             :body {:error (str "Document version mismatch. What this request names is no longer "
                                "in the document.")}}
            {:status 400 :body {:error "document-version was provided but this request names no document."}}))

        :else
        (handler request)))))

(defn request-credential
  "What kind of credential signed `request`, as `plaid.sql.operation/*credential*`
  records it: \"delegated\" for a scoped token, \"named-token\" for a named
  API token, \"login\" for a session, nil when the request is not signed.
  It is read from the token alone. Whether that token also holds a service
  channel open says nothing about the write: anyone may open one with their
  script's token (H9-ACL-3, 2026-10-08, which retired \"service\")."
  [request]
  (cond
    (:auth/token-scope request) "delegated"
    (:api-token/id request) "named-token"
    (:user/id request) "login"
    :else nil))

(defn wrap-api-token-id
  "Bind the request's validated API-token id (set by `wrap-read-jwt` from the
  `:token/id` JWT claim, nil for session logins) to
  `plaid.sql.operation/*token-id*` so it lands on the operations row, the
  kind of credential (`request-credential`) to
  `plaid.sql.operation/*credential*` likewise, and a
  scoped token's `:jti` to `plaid.sql.operation/*scoped-token-key*` so it
  lands on an operation group the request creates. Must run
  INSIDE `wrap-read-jwt` — it depends on the `:api-token/id` that middleware
  assoc's onto the request."
  [handler]
  (fn [request]
    (binding [op/*token-id* (:api-token/id request)
              op/*credential* (request-credential request)
              op/*scoped-token-key* (-> request :auth/token-scope :token-key)]
      (handler request))))

(def ^:private audit-message-max-length
  "Cap on a client-supplied audit message AFTER templating. Generous —
  this is audit-log readability, not a security control (trusted-user
  threat model); it just bounds pathological description bloat."
  1000)

(defn- raw-query-param
  "Pull the raw `<pname>=` value out of the request's query string
  (URL-decoded and composed), or nil if absent. Read from the raw query string — not
  `:parameters` — because these audit params are not declared in route
  OpenAPI schemas, so reitit/malli request coercion (`:strip-extra-keys
  true` + closed schemas) drops them before middleware would see them. Same
  approach as `as-of`/`document-version`.

  Takes everything after the FIRST `=` so an encoded `%3D` inside the
  value survives. Param NAME match is case-insensitive. Falls back to
  the raw (still-encoded) value if URLDecoder rejects a malformed
  `%`-sequence rather than 500-ing."
  [request ^String pname]
  (when-let [qs (:query-string request)]
    (some (fn [^String p]
            (let [eq (.indexOf p "=")]
              (when (and (pos? eq)
                         (= pname (str/lower-case (subs p 0 eq))))
                (let [v (subs p (inc eq))]
                  ;; composed, as every query parameter is (see
                  ;; `compose-text`)
                  (canonical/nfc
                   (try
                     (java.net.URLDecoder/decode v "UTF-8")
                     (catch IllegalArgumentException _ v)))))))
          (str/split qs #"&"))))

(defn refusal-response
  "A thrown 4xx refusal (an ex-info with `:code`) as a response, with the
  fields its `:plaid/body` adds. Anything else is thrown on."
  [e]
  (let [{:keys [code] :plaid/keys [body]} (ex-data e)]
    (if (and code (< code 500))
      {:status code :body (merge {:error (ex-message e)} body)}
      (throw e))))

(def label-query-params
  "The query parameters that label a write in the audit log rather than say
  what it does, which every write takes beside its own."
  #{"group-id" "group-message" "group-kind" "group-ref" "audit-message"})

(defn wrap-only-query-params
  "Refuse (400, nothing done) a request whose query string names a parameter
  other than `allowed` and `label-query-params`. For the destructive routes
  whose dry run moved to a read of its own: they once took `?dry-run=true`
  and did nothing, so a page or a client from before that sends it must be
  refused, not obeyed as a delete. Coercion cannot do this, since it strips
  the keys a route does not declare."
  [handler allowed]
  (let [ok (into label-query-params allowed)]
    (fn [request]
      (if-let [unknown (some (fn [^String p]
                               (let [eq (.indexOf p "=")
                                     k (str/lower-case (let [raw (if (neg? eq) p (subs p 0 eq))]
                                                         (try (java.net.URLDecoder/decode raw "UTF-8")
                                                              (catch IllegalArgumentException _ raw))))]
                                 (when-not (ok k) k)))
                             (remove str/blank? (str/split (or (:query-string request) "") #"&")))]
        {:status 400 :body {:error (str "This request takes no query parameter " unknown ".")}}
        (handler request)))))

(defn- normalize-template-key
  "Fold a param key to a canonical form so `{spanId}`, `{span-id}`, and
  `{span_id}` all resolve to the same wire param. Lowercase, drop `-`/`_`."
  [k]
  (-> (if (keyword? k) (name k) (str k))
      (str/lower-case)
      (str/replace #"[-_]" "")))

(defn- password-key?
  "A body key that holds a password, at any depth. A secret is compared as
  it was typed, so it is never composed, and it is never written into the
  history."
  [k]
  (boolean (re-find #"(?i)password" (if (keyword? k) (name k) (str k)))))

(defn- template-lookup-map
  "Merge the request's path/query/body params into one normalized-key map
  for `{placeholder}` substitution. Coerced `:parameters` (keyword keys)
  are the primary source; raw `:path-params` (string keys) are folded in
  as a fallback. Only an associative (JSON object) body contributes — a
  vector/scalar/multipart body simply yields no body keys. A password is
  left out, since the message is kept in the history."
  [request]
  (let [{:keys [path query body]} (:parameters request)]
    (reduce (fn [acc [k v]]
              (cond-> acc (not (password-key? k)) (assoc (normalize-template-key k) v)))
            {}
            (concat (when (map? path) path)
                    (when (map? query) query)
                    (when (map? body) body)
                    (when (map? (:path-params request)) (:path-params request))))))

(defn- apply-audit-template
  "Substitute `{name}` placeholders in `message` from `lookup`. Single
  pass — Clojure's fn-replace quotes the replacement and writes past each
  match, so a substituted value containing braces is never re-scanned and
  `$`/`\\` are literal. Unresolved placeholders are left literal as a
  debugging signal that the template references a missing param."
  [^String message lookup]
  (str/replace message
               #"\{([^{}]+)\}"
               (fn [[whole k]]
                 (if-let [v (get lookup (normalize-template-key k))]
                   (str v)
                   whole))))

(defn- truncate-audit-message
  "Truncate to `audit-message-max-length` UTF-16 units without splitting a
  surrogate pair (a lone high surrogate can't be encoded as valid UTF-8
  for SQLite TEXT)."
  [^String s]
  (if (<= (count s) audit-message-max-length)
    s
    (let [n audit-message-max-length
          end (if (Character/isHighSurrogate (.charAt s (dec n))) (dec n) n)]
      (subs s 0 end))))

(defn wrap-audit-message
  "When a write request carries `?audit-message=<template>`, template it
  against the endpoint's OWN path/query/body params and BIND the result to
  `plaid.sql.operation/*custom-description*`, which `submit-operation*`
  uses to OVERRIDE the auto-generated `operations.description`.

  Registered as GLOBAL middleware (`core.clj`), so it also runs for every
  batch sub-operation re-routed through `rest-handler`: a per-op
  `?audit-message=` is templated and bound per op. Harmless on GET (no
  operation row is created).

  The stored message is client-chosen free text (NOT server-authoritative)
  for audit-log readability; it is capped at `audit-message-max-length` and
  stored verbatim — HTML-escaping for display is the audit UI's job."
  [handler]
  (fn [request]
    (if-let [raw (raw-query-param request "audit-message")]
      (binding [op/*custom-description*
                (truncate-audit-message
                 (apply-audit-template raw (template-lookup-map request)))]
        (handler request))
      (handler request))))

(defn- group-structure-error
  "Why `?group-kind=` / `?group-ref=` on a request cannot be taken, or nil.
  Both describe a group, so either one without `?group-id=` is refused
  rather than dropped: a study reads these, and a silently lost kind reads
  as an operation that had none. A ref is one line with no control
  character: programs match it by prefix (REV-CA-3)."
  [gid kind ref]
  (cond
    (and (nil? gid) (or kind ref))
    "group-kind and group-ref need a group-id"

    (and kind (not (contains? og/kinds kind)))
    (str "group-kind must be one of " (str/join ", " (sort og/kinds)))

    (and ref (> (count ref) og/ref-max-length))
    (str "group-ref must be at most " og/ref-max-length " characters")

    (and ref (re-find #"[\p{Cc}\x{2028}\x{2029}]" ref))
    "group-ref must be one line without control characters"))

(defn- job-ref-refusal
  "Why the request's `?group-ref=` `ref` may not be taken from `user-id`, or
  nil. A ref is the caller's claim about its own write, and core reads only
  one kind, `job:<id>/...`, to decide anything (whether a job stands undone,
  which writes are a job's own). So the rule: a ref that names a job is
  taken only from that job's starter, the account every token of the job
  writes as (`plaid.rest-api.v1.auth/issue-job-token!`), and `job:<id>/undo`
  from nobody, since core writes it itself on a job's undo (ACL7-1), nor
  `job:<id>/redo`, which core no longer writes. Any other ref is a label core never reads. A ref is judged by
  its `job:` prefix and read across line terminators, so no line break lets
  one past (REV-CA-3), and `group-structure-error` refuses those anyway."
  [db ref user-id]
  (when-let [[_ job tail] (when (some-> ref (str/starts-with? "job:"))
                            (re-matches #"(?s)job:([^/]*)(/.*)?" ref))]
    (when (or (contains? #{"/undo" "/redo"} tail)
              (not= (some-> user-id str)
                    (some-> (psc/q1 db {:select [:started_by] :from [:jobs] :where [:= :id job]})
                            :started_by str)))
      "A group-ref that names a job is taken only from that job's starter, and never names its undo.")))

(defn wrap-operation-group
  "When a write request carries `?group-id=<uuid>` (plus an optional
  `?group-message=<text>`, `?group-kind=<kind>` and `?group-ref=<text>`),
  bind `plaid.sql.operation/*current-group-id*` and its message, kind and
  ref so the operation row is stamped with the logical-operation group and
  the group row is lazily created on first sight (see
  `plaid.sql.operation/ensure-group-row!`).

  Registered as GLOBAL middleware (`core.clj`) so it also runs for every
  batch sub-operation re-routed through `rest-handler` — the client stamps
  each queued op's path. Harmless on GET.

  The id is client-minted (a correlation id the client propagates across
  however many requests make up the logical operation); it must parse as a
  UUID, otherwise the request is rejected with 400 rather than silently
  dropping the grouping. The message is NOT templated (it labels the whole
  operation, not one request) and is capped like `?audit-message=`. The
  kind must be one of `plaid.sql.operation-group/kinds` and the ref at most
  `ref-max-length` characters, or the request is refused (400): unlike the
  message, both are read by programs, so a cut ref or an unknown kind would
  be a wrong record rather than an untidy one. A ref that names a job is
  taken only from that job's starter (`job-ref-refusal`), else 403."
  [handler]
  (fn [request]
    (let [raw (raw-query-param request "group-id")
          kind (raw-query-param request "group-kind")
          ref (raw-query-param request "group-ref")
          gid (when raw
                (try (java.util.UUID/fromString raw)
                     (catch IllegalArgumentException _ nil)))]
      (cond
        (and raw (nil? gid))
        {:status 400
         :body {:error "group-id must be a UUID"}}

        (group-structure-error gid kind ref)
        {:status 400
         :body {:error (group-structure-error gid kind ref)}}

        (job-ref-refusal (:db request) ref (:user/id request))
        {:status 403
         :body {:error (job-ref-refusal (:db request) ref (:user/id request))}}

        gid
        (binding [op/*current-group-id* gid
                  op/*current-group-message* (some-> (raw-query-param request "group-message")
                                                     truncate-audit-message)
                  op/*current-group-kind* kind
                  op/*current-group-ref* ref]
          (handler request))

        :else
        (handler request)))))

;; ============================================================
;; Text is stored composed
;; ============================================================

(defn- compose-request
  "`request` with every string of its body, every query parameter and every
  path parameter composed (NFC), except the top-level body keys in `raw-keys` and any
  password."
  [request raw-keys]
  (let [body (:body-params request)
        body' (if (and (map? body) (seq raw-keys))
                (let [kept (select-keys body raw-keys)]
                  (merge (canonical/compose-data (apply dissoc body raw-keys) password-key?) kept))
                (canonical/compose-data body password-key?))]
    (cond-> request
      (some? body) (assoc :body-params body')
      (:query-params request) (update :query-params canonical/compose-data (constantly false))
      ;; a config key, a user data key or a name can come by the path
      (:path-params request) (update :path-params canonical/compose-data (constantly false)))))

(def compose-text
  "Core stores all text composed (Unicode NFC, Luke 2026-10-09). This
  composes every string of a request's body, map keys included, and every
  query and path parameter before the route reads them, so a name, a value, a form,
  metadata, a config, a comment or a guideline is stored composed whatever
  route or batch it came by. A batch re-dispatches each of its operations
  through the router, so each operation is composed by its own route's rule.

  A route's data `:plaid/raw-text` says what is left as sent: `true` for
  the whole request (a batch, whose operations are composed one by one,
  a query, private user data, client events, service messages), or a set of
  top-level body keys (a text's `body` and `edits`, which
  `plaid.sql.text` composes with its token offsets). A password is never
  composed. Runs after the body is decoded and before request coercion."
  {:name ::compose-text
   :compile (fn [route-data _]
              (let [raw (:plaid/raw-text route-data)]
                (when-not (true? raw)
                  (let [raw-keys (if (set? raw) raw #{})]
                    (fn [handler]
                      (fn [request]
                        (handler (compose-request request raw-keys))))))))})
