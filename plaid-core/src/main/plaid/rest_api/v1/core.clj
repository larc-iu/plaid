(ns plaid.rest-api.v1.core
  (:require [reitit.ring :as ring]
            [reitit.ring.coercion :as coercion]
            [reitit.openapi :as openapi]
            [reitit.swagger-ui :as swagger-ui]
            [reitit.coercion.malli]
            [reitit.ring.middleware.muuntaja :as muuntaja]
            [reitit.ring.middleware.parameters :as parameters]
            [reitit.ring.middleware.exception :as exception]
            [reitit.ring.middleware.multipart :as multipart]
            [muuntaja.core :as m]
            [malli.util :as mu]
            [plaid.server.config :refer [config]]
            [plaid.rest-api.v1.middleware :as prm]
            [plaid.rest-api.v1.layer-constraints :as layer-constraints]
            [plaid.rest-api.v1.auth :as pra :refer [authentication-routes logout-routes]]
            [plaid.rest-api.v1.user :refer [user-routes avatar-link-routes]]
            [plaid.rest-api.v1.api-token :refer [api-token-routes]]
            [plaid.rest-api.v1.user-data :refer [user-data-routes]]
            [plaid.rest-api.v1.invite :refer [invite-routes]]
            [plaid.rest-api.v1.project :as project :refer [project-routes]]
            [plaid.rest-api.v1.message :refer [message-routes]]
            [plaid.rest-api.v1.document :refer [document-routes]]
            [plaid.rest-api.v1.text :refer [text-routes]]
            [plaid.rest-api.v1.text-layer :refer [text-layer-routes]]
            [plaid.rest-api.v1.token-layer :refer [token-layer-routes]]
            [plaid.rest-api.v1.token :refer [token-routes]]
            [plaid.rest-api.v1.span :refer [span-routes]]
            [plaid.rest-api.v1.span-layer :refer [span-layer-routes]]
            [plaid.rest-api.v1.relation-layer :refer [relation-layer-routes]]
            [plaid.rest-api.v1.relation :refer [relation-routes]]
            [plaid.rest-api.v1.admin :refer [admin-routes]]
            [plaid.rest-api.v1.audit :refer [audit-routes]]
            [plaid.rest-api.v1.operation-group :refer [operation-group-routes]]
            [plaid.rest-api.v1.batch :refer [batch-routes]]
            [plaid.rest-api.v1.imports :refer [import-routes]]
            [plaid.rest-api.v1.idempotency :as idempotency]
            [plaid.rest-api.v1.vocab-layer :as vocab-layer :refer [vocab-layer-routes]]
            [plaid.rest-api.v1.vocab-item :refer [vocab-item-routes]]
            [plaid.rest-api.v1.vocab-link :refer [vocab-link-routes]]
            [plaid.rest-api.v1.comment :refer [comment-routes]]
            [plaid.rest-api.v1.announcement :refer [announcement-routes]]
            [plaid.rest-api.v1.notification :refer [notification-routes project-notification-routes]]
            [plaid.rest-api.v1.client-event :refer [client-event-routes]]
            [plaid.rest-api.v1.file :refer [file-routes]]
            [plaid.rest-api.v1.guideline :refer [guideline-routes]]
            [plaid.rest-api.v1.job :refer [job-routes]]
            [plaid.rest-api.v1.query :refer [query-routes]]
            [plaid.rest-api.v1.health :refer [health-routes]]
            [plaid.rest-api.v1.info :refer [info-routes]]))

(def coercion
  (reitit.coercion.malli/create
   {:transformers {:body {:default reitit.coercion.malli/default-transformer-provider
                          :formats {"application/json" reitit.coercion.malli/json-transformer-provider}}
                   :string {:default reitit.coercion.malli/string-transformer-provider}
                   :response {:default reitit.coercion.malli/default-transformer-provider}}
     ;; Keys `reitit.coercion/encode-error` may build. `:value` is the whole
     ;; submitted body — on POST /users that includes the password — `:schema`
     ;; is the route's shape, and `:errors` is every failing leaf with its own
     ;; value. Nothing puts any of them on the wire (`prm/wrap-coercion-error`
     ;; reads `:humanized` and drops the rest), so none is built in the first
     ;; place. `:humanized` is built from the raw explain data, not from
     ;; `:errors`.
    :error-keys #{:type :coercion :in :humanized}
     ;; support lite syntax?
    :lite true
     ;; schema identity function (default: close all map schemas)
    :compile mu/closed-schema
     ;; validate request & response
    :validate true
     ;; top-level short-circuit to disable request & response coercion
    :enabled true
     ;; strip-extra-keys (effects only predefined transformers)
    :strip-extra-keys true
     ;; add/set default values
    :default-values true
     ;; malli options
    :options nil}))

(def ^:private wrap-authentication-first
  "Run `wrap-login-required` outside request coercion on every route that
  declares it.

  Reitit applies router-level middleware outermost, so a route's own
  `wrap-login-required` runs INSIDE `coerce-request-middleware`. An
  unauthenticated caller who sent a body of the wrong shape therefore got
  a coercion 400 naming the route's fields, which is a schema read without
  a token. Authentication decides first: 401 beats 400.

  The route tree stays the one place that says which subtrees need a
  login. This finds that declaration in the compiled route data and hoists
  the same check, so a route added anywhere with `wrap-login-required` is
  covered without touching this vector."
  {:name ::authentication-first
   :compile (fn [route-data _]
              (when (some #(identical? pra/wrap-login-required %) (:middleware route-data))
                {:name ::authentication-first
                 :wrap pra/wrap-login-required}))})

(defn routes []
  ;; OpenAPI / Swagger UI exposure is gated by config. Default is
  ;; true (preserves current behavior). Operators running a hardened
  ;; production deployment can flip `:plaid.api :expose-openapi?` to
  ;; false to omit the spec and the docs UI entirely, both of which
  ;; would otherwise leak API surface area to unauthenticated callers
  ;; (or to authenticated ones who shouldn't see internal routes).
  (let [expose-openapi? (get-in config [:plaid.api :expose-openapi?] true)]
    (into ["/api/v1"
           {:responses {200 {:description "Response"}}}

           health-routes
           info-routes
           authentication-routes

           ;; Mounted outside the login-required group below, because
           ;; `/invites/lookup` and `/invites/redeem` have to be reachable
           ;; without a session: the redeemer has no account yet. The rest of
           ;; the tree carries `wrap-login-required` per subtree instead. See
           ;; the invite namespace docstring.
           ["" {:middleware [prm/wrap-reject-as-of]} invite-routes]

           ;; Login required
           [""
            {:openapi {:security [{:auth []}]}
             :middleware [pra/wrap-login-required]}

            ;; `?as-of=` is only meaningful on document-scoped GETs (the
            ;; history replica only mirrors document state). Everything else
            ;; rejects it with 400 via `wrap-reject-as-of`; document
            ;; routes route through history via `wrap-route-as-of`. These
            ;; can't live in the global middleware stack — reitit applies
            ;; global middleware outermost, which means a global reject
            ;; would fire before a per-route router could intercept.
            [""
             {:middleware [prm/wrap-reject-as-of]}
             logout-routes
             user-routes
             avatar-link-routes
             api-token-routes
             ;; The routes a scoped token may use with no project gate in
             ;; front, each with its own check. See `pra/token-scope-gate`.
             ;; Left as sent (`prm/compose-text`): private user data is
             ;; the app's own state, a batch's operations are composed one
             ;; by one, a query matches canonically on its own, client events
             ;; are telemetry and service messages are relayed, not stored.
             ["" {:plaid/token-scope pra/user-data-token-scope :plaid/raw-text true} user-data-routes]
             ["" {:plaid/raw-text true} message-routes]
             text-routes
             text-layer-routes
             token-layer-routes
             token-routes
             span-routes
             span-layer-routes
             relation-routes
             relation-layer-routes
             audit-routes
             admin-routes
             operation-group-routes
             ["" {:plaid/token-scope pra/each-operation-token-scope :plaid/raw-text true} batch-routes]
             ;; An import is run as a batch is: each of its writes goes back
             ;; through the router, gated and composed by its own route.
             ["" {:plaid/token-scope pra/each-operation-token-scope :plaid/raw-text true} import-routes]
             vocab-item-routes
             vocab-link-routes
             comment-routes
             announcement-routes
             notification-routes
             project-notification-routes
             ["" {:plaid/raw-text true} client-event-routes]
             guideline-routes
             file-routes
             job-routes
             ["" {:plaid/token-scope pra/query-token-scope :plaid/raw-text true} query-routes]]

            [""
             {:middleware [prm/wrap-route-as-of]}
             document-routes]

            ;; A project is read at a time too, itself and its list of
            ;; documents. The rest of the group refuses `?as-of=` as above.
            [""
             {:middleware [project/wrap-reject-as-of-elsewhere]}
             project-routes]

            ;; A vocabulary's history is read at a time too, on the three
            ;; routes that parse `?as-of=` themselves. The rest of the group
            ;; refuses it as above.
            [""
             {:middleware [vocab-layer/wrap-reject-as-of-elsewhere]}
             vocab-layer-routes]]]

          (when expose-openapi?
            [;; swagger documentation
             [""
              {:no-doc true}
              ["/openapi.json"
               {:get {:openapi {:info {:title "plaid-api-v1"
                                       :description "Plaid's REST API"
                                       :version "v1.0"}
                                :components {:securitySchemes {:auth {:type "http"
                                                                      :scheme "bearer"
                                                                      :bearerFormat "JWT"}}}}
                      :handler (openapi/create-openapi-handler)}}]
              ["/docs/*"
               {:middleware []
                :get (swagger-ui/create-swagger-ui-handler
                      {:url "/api/v1/openapi.json"
                       :config {:validatorUrl nil
                                :tryItOutEnabled true
                                :persistAuthorization true}})}]]]))))

(defn- json-key->keyword
  "Decode a JSON object key to a keyword with no namespace, whatever it
  holds. A plain `keyword` reads \"N/A\" as namespace N and name A, and the
  JSON writers that store metadata, config and bindings write only the name,
  so a slash in a user key was lost on every write."
  [^String k]
  (keyword nil k))

(defn rest-handler [db secret-key]
  (let [;; JSON that preserves fractional seconds. It is the only format a
        ;; request body is read in (see `prm/json-body-only`). An answer is
        ;; still written as EDN or transit for a caller whose Accept asks.
        muuntaja-instance (m/create
                           (-> m/default-options
                               (m/transform-formats (fn [format coder]
                                                      (if (= format "application/json")
                                                        ;; a media type is read in any letter case
                                                        (assoc coder :matches #"(?i)^\s*application/json\s*$")
                                                        (dissoc coder :decoder))))
                               (assoc-in [:formats "application/json" :opts :date-format] "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'")
                               (assoc-in [:formats "application/json" :opts :decode-key-fn] json-key->keyword)))
        handler (ring/ring-handler
                 (ring/router
                  [(routes)]
                  {:data {:coercion coercion
                          :muuntaja muuntaja-instance
                          :swagger {:id ::api}
                          :middleware [#_exception/exception-middleware ;; CLAUDE: DO NOT UNCOMMENT THIS
                                       parameters/parameters-middleware
                                       muuntaja/format-negotiate-middleware
                                       muuntaja/format-response-middleware
                                       ;; Outside both coercion middlewares, inside
                                       ;; response-encode: turns reitit's raw ex-data
                                       ;; map into the `{:error ...}` body every other
                                       ;; error uses. See its docstring.
                                       prm/wrap-coercion-error
                                       ;; Between response-encode (outer) and
                                       ;; request-decode (inner): catches a
                                       ;; :muuntaja/decode throw and returns a
                                       ;; 400 that the outer response middleware
                                       ;; still JSON-encodes. See its docstring.
                                       prm/wrap-malformed-json-400
                                       ;; Same place: a busy thrown by any
                                       ;; route is the retryable 503.
                                       prm/wrap-sqlite-busy-503
                                       ;; Before the body is decoded: a body that
                                       ;; is not JSON is refused, never read.
                                       prm/json-body-only
                                       muuntaja/format-request-middleware
                                       ;; After the body is decoded, before
                                       ;; coercion reads it: text is stored
                                       ;; composed. Also per batch sub-op.
                                       prm/compose-text
                                       coercion/coerce-response-middleware
                                       ;; Outside coercion: a caller with no token gets
                                       ;; 401 and learns nothing about the schema.
                                       [prm/wrap-request-extras db secret-key]
                                       pra/wrap-read-jwt
                                       wrap-authentication-first
                                       coercion/coerce-request-middleware
                                       multipart/multipart-middleware
                                       ;; Inside coercion so the shapes it dumps are the
                                       ;; coerced ones. Silent unless the level is debug.
                                       prm/wrap-request-debug
                                       ;; Inside wrap-read-jwt: needs the
                                       ;; :api-token/id it sets on the request.
                                       prm/wrap-api-token-id
                                       ;; A write refused by a layer constraint
                                       ;; answers 422 with its violations,
                                       ;; whatever the route built. Also per
                                       ;; batch sub-op.
                                       layer-constraints/wrap-constraint-refusal
                                       ;; Inner of coercion/multipart so
                                       ;; :parameters/:path-params/:body-params
                                       ;; are populated for `{...}` templating.
                                       ;; Binds op/*custom-description* from a
                                       ;; templated `?audit-message=`. Runs per
                                       ;; batch sub-op (re-routed via rest-handler).
                                       prm/wrap-audit-message
                                       ;; Binds op/*current-group-id* from
                                       ;; `?group-id=` (logical-operation
                                       ;; grouping). Also per batch sub-op.
                                       prm/wrap-operation-group
                                       ;; After authentication and body decoding,
                                       ;; before every route's own gates: a
                                       ;; replayed answer must not meet a
                                       ;; document-version its first send moved
                                       ;; past. See its namespace docstring.
                                       idempotency/wrap-idempotency-key
                                       openapi/openapi-feature]}
                   ;; Innermost on every route, after the route's own gates
                   ;; have run: a scoped token gets through only where one of
                   ;; them passed it. See `pra/token-scope-gate`.
                   :reitit.middleware/transform (fn [chain] (conj chain pra/token-scope-gate))})
                 (ring/create-default-handler)
                 ;; Around the router itself rather than in the route data, so
                 ;; that a path matching no route (404) and a method the route
                 ;; does not have (405) are logged as well. Both are answered
                 ;; by the default handler, which route middleware never
                 ;; reaches. Everything else it sits outside of is in its
                 ;; docstring.
                 {:middleware [prm/wrap-access-log
                               ;; Around the router too, so it sees the batch
                               ;; handler's merged header. See its docstring.
                               prm/wrap-document-versions-cap]})]
    ;; Wrap handler to inject itself into requests for bulk operations
    (fn [request]
      (handler (assoc request :rest-handler handler)))))

