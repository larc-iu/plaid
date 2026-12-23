(ns plaid.rest-api.v1.auth
  "Implements JWT-based authentication and provides authorization middleware."
  (:require [buddy.hashers :as hashers]
            [plaid.rest-api.v1.schema :as schema]
            [buddy.sign.jwt :as jwt]
            [clojure.string :as str]
            [plaid.query.ast :as ast]
            [plaid.rest-api.v1.rate-limit :as rl]
            [plaid.server.config :refer [config]]
            [plaid.server.log-buffer :as log-buffer]
            [plaid.sql.api-token :as api-token]
            [plaid.sql.common :as psc]
            [plaid.sql.crud :as crud]
            [plaid.sql.job :as job]
            [plaid.sql.last-seen :as last-seen]
            [plaid.sql.operation :as op]
            [plaid.sql.project :as prj]
            [plaid.sql.user :as user]
            [plaid.sql.vocab-layer :as vocab]
            [taoensso.timbre :as log]))

(def ^:private default-jwt-ttl-seconds
  "Default JWT lifetime: 30 days. Used when `config` doesn't override.
  30 days matches the prior implicit horizon (the old
  `password_changes` check could keep any token valid forever until
  the user changed their password). Operators can override via
  `:plaid.auth :jwt-ttl-seconds` in config."
  (* 60 60 24 30))

(def ^:private dummy-password-hash
  "A valid bcrypt+sha512 hash used when a login names no existing user.
  Checking it keeps the missing-user path computationally comparable to the
  real-user path, so response timing does not disclose account existence."
  "bcrypt+sha512$9c3cd2a5ac65c3f01d2b83d66efdd574$12$8908f8fa4e503e77625eb8101a2d2b9d95b2fe7f9124eb37")

(defn jwt-ttl-seconds
  "Lookup the configured JWT TTL. Read at call time rather than
  captured at load so tests/operators can swap config without a
  restart. Falls back to `default-jwt-ttl-seconds` (30 days) if the
  key is absent — preserves prior behavior on an un-tuned config."
  []
  (get-in config [:plaid.auth :jwt-ttl-seconds] default-jwt-ttl-seconds))

(def ^:private default-delegated-token-ttl-seconds
  "Default lifetime of a delegated token (see `issue-delegated-token!`):
  one hour. Long enough for a service to finish the work a user handed it,
  short enough that a leaked one is a bounded problem."
  (* 60 60))

(defn delegated-token-ttl-seconds
  "Lookup the configured delegated-token TTL (`:plaid.auth
  :delegated-token-ttl-seconds`), read at call time like `jwt-ttl-seconds`."
  []
  (get-in config [:plaid.auth :delegated-token-ttl-seconds] default-delegated-token-ttl-seconds))

(defn- exp-seconds
  "Compute the JWT `exp` claim in unix seconds. Buddy verifies `exp`
  automatically on `unsign` — we just have to include the claim."
  ([] (exp-seconds (jwt-ttl-seconds)))
  ([ttl-seconds] (+ (quot (System/currentTimeMillis) 1000) ttl-seconds)))

(defn- sign-user-token
  "Issue a JWT for `id`. Centralized so the /login handler and any
  future re-issue paths (e.g. session refresh) produce identically
  shaped tokens — `:exp` in particular is easy to forget."
  ([secret-key id password-changes]
   (sign-user-token secret-key id password-changes (jwt-ttl-seconds)))
  ([secret-key id password-changes ttl-seconds]
   (sign-user-token secret-key id password-changes ttl-seconds nil))
  ([secret-key id password-changes ttl-seconds project-ids]
   (sign-user-token secret-key id password-changes ttl-seconds project-ids nil))
  ([secret-key id password-changes ttl-seconds project-ids runner]
   (sign-user-token secret-key id password-changes ttl-seconds project-ids runner nil))
  ([secret-key id password-changes ttl-seconds project-ids runner api-token-id]
   (sign-user-token secret-key id password-changes ttl-seconds project-ids runner api-token-id nil))
  ([secret-key id password-changes ttl-seconds project-ids runner api-token-id jti]
   (sign-user-token secret-key id password-changes ttl-seconds project-ids runner api-token-id jti nil))
  ([secret-key id password-changes ttl-seconds project-ids runner api-token-id jti job-worker]
   (jwt/sign (cond-> {:user/id id
                      :version password-changes
                      :exp (exp-seconds ttl-seconds)}
               ;; A scoped token: see the Scoped tokens section below. Its
               ;; `:jti` tells it apart from every other token of its user,
               ;; so it alone may relabel the operation groups it created.
               ;; A job's tokens share one (`issue-job-token!`).
               (some? project-ids) (assoc :scope/projects (vec project-ids)
                                          :jti (or jti (str (random-uuid))))
               ;; Who runs the service holding it, when that is someone else
               ;; (see `runner-reach`).
               (some? runner) (assoc :scope/runner runner)
               ;; The named API token whose request obtained it, when one
               ;; did: it dies when that token is revoked (`wrap-read-jwt`).
               (some? api-token-id) (assoc :delegated/api-token (str api-token-id))
               ;; The worker a job token was minted for (`issue-job-token!`).
               (some? job-worker) (assoc :job/worker (str job-worker)))
             secret-key)))

(defn- sign-api-token
  "Issue a JWT for a named API token. Unlike `sign-user-token` this carries:
   - NO `:exp` — API tokens live until explicitly revoked (revocation is the
     `api_tokens.revoked_at` check in `wrap-read-jwt`, not an expiry);
   - NO `:version` — they deliberately survive the user's password changes
     and /logout (both bump `password_changes`), so a machine service doesn't
     break when the human re-authenticates.
  The `:token/id` claim is what `wrap-read-jwt` keys on to take the API-token
  validation branch; it equals `api_tokens.id`."
  [secret-key user-id token-id]
  (jwt/sign {:user/id user-id
             :token/id token-id
             :token/api? true}
            secret-key))

(defn issue-session-token!
  "Sign a session JWT for `user-id`, reading the user's current
  `password_changes` so the `:version` claim matches (a mismatch is exactly
  what `wrap-read-jwt` rejects on). Returns nil if the user is missing.

  Public so invite redemption can hand back a live session: the redeemer
  just chose an email and password on the signup page, and bouncing them
  to a login form to retype both is a needless place to lose someone. This
  is the same token /login issues, by the same function that issues it."
  [db secret-key user-id]
  (when-let [account (user/get-internal db user-id)]
    (sign-user-token secret-key
                     (:user/id account)
                     (:user/password-changes account))))

(defn issue-delegated-token!
  "Sign a SHORT-LIVED session JWT for `user-id`, for a service to act on that
  user's behalf: the server mints one when a user submits work to a
  *delegating* service (see `plaid.rest-api.v1.message`) and hands it to the
  service inside the request, so everything the service does for that request
  runs under the requester's own permissions and is attributed to them in the
  audit log. It is a session token (rides `password_changes`, so a logout
  revokes it) with a `delegated-token-ttl-seconds` lifetime instead of the
  session default, and it is SCOPED to `project-ids`: core refuses it on every
  route outside those projects, admin and user routes included (see
  the Scoped tokens section below). A service is run by whoever connected it, so the token must
  not reach further than the request it was minted for. Returns nil if the
  user is missing.

  `not-after` is the `exp` of the credential the request came with, when it
  has one. The new token expires no later, so a token never mints one that
  outlives it: a delegated token that submits to a delegating service (its
  holder's own, say) cannot renew itself that way.

  `api-token-id` is the named API token the request was signed with, or that
  the delegated token signing it carries. A named token has no `exp`, so
  `not-after` does not bound the new token, and it carries the API token's
  id instead: `wrap-read-jwt` refuses it, and the streams it opened close,
  once that API token is revoked, as a link token minted under one does
  (C1-6)."
  ([db secret-key user-id project-ids]
   (issue-delegated-token! db secret-key user-id project-ids nil))
  ([db secret-key user-id project-ids not-after]
   (issue-delegated-token! db secret-key user-id project-ids not-after nil))
  ([db secret-key user-id project-ids not-after runner]
   (issue-delegated-token! db secret-key user-id project-ids not-after runner nil))
  ([db secret-key user-id project-ids not-after runner api-token-id]
   (when-let [account (user/get-internal db user-id)]
     (sign-user-token secret-key
                      (:user/id account)
                      (:user/password-changes account)
                      (cond-> (delegated-token-ttl-seconds)
                        (number? not-after)
                        (min (- (long not-after) (quot (System/currentTimeMillis) 1000))))
                      (vec (distinct (map (comp str/lower-case str) project-ids)))
                      (when (and runner (not= runner (:user/id account))) runner)
                      api-token-id))))

(def ^:private job-jti-prefix "job:")

(def job-ended-refusal
  "The answer to a job token whose job has ended or moved to another worker."
  {:status 401
   :body {:error "This job has ended, or another worker holds it." :code "job-ended"}})

(defn- job-token-ended?
  "Is `token-data` a job token (`issue-job-token!`) whose job no longer runs
  on the worker it was minted for?"
  [db token-data]
  (let [jti (:jti token-data)]
    (and (string? jti)
         (str/starts-with? jti job-jti-prefix)
         (not (job/token-live? db (subs jti (count job-jti-prefix)) (:job/worker token-data))))))

(defn issue-job-token!
  "Sign the token a job worker writes with: a delegated token for the job's
  STARTER `user-id`, scoped to the job's project, as `issue-delegated-token!`
  mints one for a delegating service, with `runner` the worker's account and
  `api-token-id` the named API token the worker's request came with. One
  difference: its `:jti` is `job:<job id>`, the same for every token of one
  job. A scoped token joins only an operation group its own `:jti` created,
  and a job writes one History entry per document over hours, under many
  renewed tokens. Minted by the claim and every heartbeat, and only while
  the starter may still write the project (`plaid.sql.job/starter-writes?`).
  It also carries `:job/worker`, the `worker-id` of the worker it is minted
  for, and `wrap-read-jwt` accepts it only while its job is running or
  stopping on that worker (`plaid.sql.job/token-live?`): a job that ended,
  or that another worker took, ends its tokens at once.
  `not-after` bounds its `exp` as for a delegated token. Returns nil if the
  user is missing."
  [db secret-key user-id project-id job-id worker-id not-after runner api-token-id]
  (when-let [account (user/get-internal db user-id)]
    (sign-user-token secret-key
                     (:user/id account)
                     (:user/password-changes account)
                     (cond-> (delegated-token-ttl-seconds)
                       (number? not-after)
                       (min (- (long not-after) (quot (System/currentTimeMillis) 1000))))
                     [(str/lower-case (str project-id))]
                     (when (and runner (not= runner (:user/id account))) runner)
                     api-token-id
                     (str job-jti-prefix job-id)
                     worker-id)))

;; ---------------------------------------------------------------------------
;; Link tokens
;; ---------------------------------------------------------------------------
;;
;; An `<img>`, `<video>` or `<audio>` element cannot send an Authorization
;; header, so a page that shows a profile picture or plays a recording puts
;; a credential in the URL. A session token there would land in access logs,
;; browser history and "Copy image address", so the URL carries a link token
;; instead: short-lived, good for one kind of resource and refused everywhere
;; else. Each kind is an audience (`:aud`):
;;
;; - "media" opens ONE document's recording, as `?media-token=` on GET
;;   `/documents/:id/media`, and that recording's waveform envelope on GET
;;   `/documents/:id/media/envelope`.
;; - "avatar" opens any user's profile picture, as `?avatar-token=` on GET
;;   `/users/:id/avatar`. Every signed-in user may see every picture, so the
;;   token names no user.
;;
;; A route marks the audience it takes with `:plaid/link-token`, and
;; `wrap-read-jwt` reads that audience's parameter there and on no other
;; route. A link token is refused as a bearer credential on
;; every route, and on a route marked for another audience.

(def media-audience
  "The `:aud` claim of a media token."
  "media")

(def avatar-audience
  "The `:aud` claim of an avatar token."
  "avatar")

(def link-token-params
  "The query parameter that carries each audience's token on its route."
  {media-audience "media-token"
   avatar-audience "avatar-token"})

(def ^:private default-media-link-ttl-seconds
  "Default lifetime of a media link: six hours, long enough to listen through
  a long session with the page open."
  (* 6 60 60))

(def ^:private default-avatar-link-ttl-seconds
  "Default lifetime of an avatar token: a day. A picture's URL is its cache
  key, so a longer-lived token means fewer fetches of pictures already seen."
  (* 24 60 60))

(defn media-link-ttl-seconds
  "Lookup the configured media-link TTL (`:plaid.media/config
  :link-ttl-seconds`), read at call time like `jwt-ttl-seconds`."
  []
  (get-in config [:plaid.media/config :link-ttl-seconds] default-media-link-ttl-seconds))

(defn avatar-link-ttl-seconds
  "Lookup the configured avatar-token TTL (`:plaid.media/config
  :avatar-link-ttl-seconds`), read at call time like `jwt-ttl-seconds`."
  []
  (get-in config [:plaid.media/config :avatar-link-ttl-seconds] default-avatar-link-ttl-seconds))

(defn- issue-link-token!
  "Sign a link token for `user-id` with `audience`, `ttl-seconds` to live, and
  the extra `claims` its audience checks. It rides `password_changes` as a
  session token does, so a logout or a password change revokes it.
  `jwt-data` is the claims of the credential the request came with: the
  token expires no later than that credential (`not-after` as in
  `issue-delegated-token!`), a scoped caller's scope and runner travel with
  it so `wrap-read-jwt` narrows it the same way, and the id of the API token
  behind the credential (its own, or the one a delegated token was obtained
  with) travels with it, so revoking that token closes the link too. Returns
  `{:token :exp}` (`exp` in unix seconds), or nil if the user is missing."
  [db secret-key user-id audience ttl-seconds claims jwt-data]
  (when-let [account (user/get-internal db user-id)]
    (let [now (quot (System/currentTimeMillis) 1000)
          not-after (:exp jwt-data)
          exp (cond-> (+ now ttl-seconds)
                (number? not-after) (min (long not-after)))
          api-token (or (:token/id jwt-data) (:delegated/api-token jwt-data))]
      {:exp exp
       :token (jwt/sign (cond-> (merge claims
                                       {:user/id (:user/id account)
                                        :version (:user/password-changes account)
                                        :exp exp
                                        :aud audience
                                        ;; Two links minted in one second
                                        ;; were otherwise the same string, so
                                        ;; a page asking for a new link after
                                        ;; a failure got the failed one back
                                        ;; and its player never tried again.
                                        :link/nonce (str (random-uuid))})
                          (:scope/projects jwt-data) (assoc :scope/projects (:scope/projects jwt-data))
                          (:scope/runner jwt-data) (assoc :scope/runner (:scope/runner jwt-data))
                          api-token (assoc :link/api-token api-token))
                        secret-key)})))

(defn issue-media-token!
  "Sign a media token for `user-id` that opens the recording of `document-id`
  and nothing else. See `issue-link-token!`."
  [db secret-key user-id document-id jwt-data]
  (issue-link-token! db secret-key user-id media-audience (media-link-ttl-seconds)
                     {:media/document (str/lower-case (str document-id))} jwt-data))

(defn issue-avatar-token!
  "Sign an avatar token for `user-id` that opens any user's profile picture
  and nothing else. See `issue-link-token!`."
  [db secret-key user-id jwt-data]
  (issue-link-token! db secret-key user-id avatar-audience (avatar-link-ttl-seconds) {} jwt-data))

(defn- link-claims?
  "Does `token-data` carry a link token's claims?"
  [token-data]
  (boolean (and (map? token-data)
                (or (contains? token-data :aud)
                    (contains? token-data :media/document)
                    (contains? token-data :link/api-token)))))

(defn- link-misuse-refusal
  "The refusal of a link token sent as a bearer credential."
  [token-data]
  (if (= avatar-audience (:aud token-data))
    "This token opens profile pictures only."
    "This token opens one recording only."))

(defn- link-route-audience
  "The audience whose link token the matched route takes for this method, or
  nil. A batch's operation never takes one: it is authenticated by the
  batch's own credential."
  [request]
  (when (nil? (get request log-buffer/sub-request-key))
    (let [audience (get-in request [:reitit.core/match :result (:request-method request)
                                    :data :plaid/link-token])]
      (when (contains? link-token-params audience) audience))))

(defn issue-api-token!
  "Mint + persist a named API token and return the signed JWT — the ONLY time
  the signed credential is ever produced (show-once). `owner` is the user the
  token belongs to; `acting-user-id` is who performed the mint (the owner, or
  an admin acting on their behalf). Returns
  `{:success true :id <token-id> :name <name> :token <jwt>}` on success, or
  the underlying op's `{:success false :code :error}` on failure."
  [db secret-key owner name acting-user-id]
  (let [{:keys [success extra] :as result} (api-token/create! db owner name acting-user-id)]
    (if success
      {:success true
       :id extra
       :name name
       :token (sign-api-token secret-key owner extra)}
      result)))

(def authentication-routes
  ["/login"
   {:plaid/idempotency false
    :post {:summary (str "Authenticate with a <body>user-id</body> (the account's email address) and "
                         "<body>password</body> and get a JWT token. The token should be included "
                         "in request headers under \"Authorization: Bearer ...\" in order to prove successful "
                         "authentication to the server. A wrong password or an unknown account answers 401. "
                         "The right password on a deactivated account answers 403 with "
                         "<body>deactivated</body> true.")
           :middleware [rl/wrap-login-rate-limit]
           :parameters {:body {:user-id schema/user-id :password string?}}
           :handler (fn [{{{:keys [user-id password]} :body} :parameters
                          db :db secret-key :secret-key :as request}]
                      ;; A wrong password and an unknown account get the same
                      ;; generic error, so nobody learns which accounts exist
                      ;; (user-enumeration via login), and a deactivated account
                      ;; reads the same to anyone without its password. Only the
                      ;; right password on a deactivated account is told so
                      ;; (Luke, 2026-11-10): a password reset cannot help it.
                      (let [{:user/keys [id password-changes password-hash deactivated-at]
                             :as account} (user/get-internal db user-id)
                            ;; Always do one bcrypt check. Missing users use a
                            ;; fixed valid hash so they take the same expensive
                            ;; path as existing users with a wrong password.
                            password-valid? (hashers/check password
                                                           (if account
                                                             password-hash
                                                             dummy-password-hash))]
                        (cond
                          (and account password-valid? (nil? deactivated-at))
                          (let [token (sign-user-token secret-key id password-changes)]
                            ;; Successful login clears the rate-limit
                            ;; bucket — an occasional typo shouldn't lock
                            ;; out a legitimate user moments after they
                            ;; finally get in.
                            (rl/clear! request user-id)
                            ;; Name the account on the access line. Only here,
                            ;; on the success branch: a failed login must not
                            ;; put the id somebody typed next to `user=`, which
                            ;; reads as an account that authenticated.
                            (some-> ^clojure.lang.Volatile (get request log-buffer/identity-key)
                                    (vreset! {:user id}))
                            {:status 200
                             :body {:token token}})

                          (and account password-valid?)
                          (do (rl/record-failure! request user-id)
                              {:status 403
                               :body {:error "This account is deactivated."
                                      :deactivated true}})

                          :else
                          (do (rl/record-failure! request user-id)
                              {:status 401
                               :body {:error "Invalid credentials"}}))))}}])

(defn ->user-id [request]
  (-> request :jwt-data :user/id))

(defn- bump-password-changes!
  "Invalidate all tokens for `user-id` by incrementing the
  password_changes counter. Wraps the SQL in a normal
  submit-operation! so it's audited like a real user/update — the
  audit row will show the counter change but no password change,
  which is exactly the right reading of /logout."
  [db user-id]
  (op/submit-operation!
   [tx db {:type :user/logout
           :project nil
           :document nil
           :description (str "Logout user " user-id)
           :user user-id}]
   (let [intern (user/get-internal tx user-id)]
     (when (some? intern)
       (let [next-counter (inc (or (:user/password-changes intern) 0))]
         (crud/update-by-id! tx :users user-id {:password_changes next-counter}))))))

(def logout-routes
  ["/logout"
   {:plaid/idempotency false
    :post {:summary (str "Invalidate all JWTs for the currently authenticated user by "
                         "bumping the per-user password_changes counter (the same "
                         "mechanism a password change uses). Subsequent requests with "
                         "those tokens are rejected with 401. Named API tokens are not "
                         "affected, so a request signed with one goes on working.")
           ;; Important behavioral note for API clients:
           ;;
           ;; Logout invalidates ALL of the user's live tokens across EVERY
           ;; device they're currently signed in on, not just the device that
           ;; made this request. The mechanism is a bump to the per-user
           ;; `password_changes` counter (the same counter a real password
           ;; change uses); every JWT in circulation embeds the counter value
           ;; it was issued with as its `:version` claim, and
           ;; `wrap-read-jwt` rejects any token whose `:version` doesn't
           ;; match the user's current `password_changes`. So one logout
           ;; logs out every browser tab, every mobile app, every CLI
           ;; session. There is no current-device-only variant.
           :handler (fn [{db :db user-id :user/id}]
                      (let [intern (user/get-internal db user-id)]
                        (if (nil? intern)
                          ;; Token validated against a now-deleted user
                          ;; — nothing to bump, treat as already logged out.
                          {:status 204 :body nil}
                          (let [result (bump-password-changes! db user-id)]
                            (cond
                              (:success result) {:status 204 :body nil}
                              ;; A refusal with its own code (503 on a busy
                              ;; database, which the clients retry) answers it.
                              (:code result) {:status (:code result)
                                              :body (merge {:error (:error result)} (:error-body result))}
                              :else (do (log/error "Logout failed for" user-id ":" (:error result))
                                        {:status 500 :body {:error "Internal error"}}))))))}}])

(def ^:private jwt-rejection-window-ms
  "How long one refused token stays quiet after the warning it earns. A client
  whose token has expired retries on a timer, and a warning per retry empties
  the 1000-entry event buffer of everything an operator came to it for. Every
  refusal still leaves its 401 in the request buffer."
  (* 5 60 1000))

(def ^:private jwt-rejection-cap
  "How many refused tokens are remembered at once. Past this the table is
  dropped whole rather than pruned: it is a noise filter, not a record, and
  the next refusal of each token simply warns again."
  256)

(defonce ^:private jwt-rejections
  (atom {}))

(defn reset-jwt-rejection-log!
  "Forget which tokens have already been warned about. For tests, which
  otherwise inherit each other's quiet windows."
  []
  (reset! jwt-rejections {}))

(defn- log-jwt-rejection!
  "Warn the first time a token is refused and once per window after that,
  debug in between. The token is never logged, only a hash of it: even a
  partial prefix of a JWT weakens the signature."
  [token ^Exception e]
  (let [k (hash token)
        now (System/currentTimeMillis)
        last-at (clojure.core/get @jwt-rejections k)
        message (str "JWT validation failed: " (.getMessage e))]
    (if (and last-at (<= (- now last-at) jwt-rejection-window-ms))
      (log/debug message)
      (do (swap! jwt-rejections
                 (fn [m] (assoc (if (>= (count m) jwt-rejection-cap) {} m) k now)))
          (log/warn message)))))

;; ---------------------------------------------------------------------------
;; Scoped tokens
;; ---------------------------------------------------------------------------
;;
;; A delegated token (`issue-delegated-token!`) carries `:scope/projects`, the
;; projects it was issued for. Whoever connected the service holds it, so it
;; must do no more than its user could do IN THOSE PROJECTS. The rule, and
;; where each part of it is enforced:
;;
;; - A token handed to a service someone else runs names that runner
;;   (`:scope/runner`), and reaches only the projects of its claim where the
;;   runner is still a maintainer, or every one if the runner is an admin
;;   (`runner-reach`, asked on every request). The submit handler refuses to
;;   mint one at all past that line (`runner-delegates?`, Luke 2026-10-08).
;; - `wrap-read-jwt` recognizes the claim, puts the scope on the request under
;;   `:auth/token-scope`, binds it to `*token-scope*` for the rest of the
;;   request, and hands the handlers a user record WITHOUT admin, so no
;;   handler's own `user/admin?` check lets the token past a project.
;; - The project gate (`holds-privilege?`, behind every `wrap-*-required` and
;;   `privileged?`) passes only on a project in scope. An admin counts as a
;;   maintainer there, and nowhere else.
;; - The vocab gates follow a vocabulary's home project (2026-11-12). A
;;   scoped token reads a vocabulary (`vocab-reader?`) through a project in
;;   scope that links it, home or borrower, where the user holds a role. It
;;   writes entries (`vocab-writer?`) and does a maintainer's acts on them
;;   (`vocab-maintainer?`) only when the HOME is in scope and the user holds
;;   that role there. An admin counts as holding every role on a project in
;;   scope.
;; - `token-scope-gate`, the innermost middleware of every login-required
;;   route, refuses the request unless one of those gates passed it, or the
;;   route names its own check under `:plaid/token-scope` (the query, the
;;   user's private data, the batch, relabelling an operation group the
;;   token's own writes created, reading the token's own user record). So a
;;   route with no project behind it
;;   (admin screens, users, tokens, invites, project creation, listings) is
;;   refused without having to be listed.
;; - A route that acts on a vocabulary as a whole carries
;;   `:plaid/vocabulary-admin` in its data: renaming, moving or deleting the
;;   vocabulary, linking it to or unlinking it from a project, restoring its
;;   entries, its config, listing who borrows it. `token-scope-gate` refuses
;;   a scoped token there whatever its user's rights, since such a change
;;   reaches every project the vocabulary is shared with (ruled 2026-09-27).
;;   Creating one is a project maintainer's act, refused below. Renaming,
;;   merging and deleting single entries stay open to it.
;; - A route behind the project maintainer gate (`wrap-maintainer-required`)
;;   refuses a scoped token the same way, whatever its user's rights: adding
;;   or removing members, renaming or deleting the project, its config and
;;   telemetry switch, creating, renaming, deleting or moving its layers,
;;   their config and constraints, and the maintainers' reads (the activity
;;   tally, the telemetry events). Whoever runs a delegating service holds
;;   the token, and a member grant or a deletion outlasts it (H9-ACL-1,
;;   2026-10-08). A maintainer action on one document carries
;;   `:plaid/document-maintainer` and stays open: restoring a document, which
;;   the assistants plan. A handler that asks `privileged?` for maintainer
;;   rights on a whole project refuses with `project-admin-refusal` itself.

(declare wrap-login-required wrap-maintainer-required)

(def ^:dynamic *token-scope*
  "The scope of the request being served when it came with a scoped token:
  `{:user-id :projects #{id} :token-key jti :admin? bool :passed (volatile! false)}`, nil
  otherwise. Bound by `wrap-read-jwt`. The vocab gates read it here because
  their callers pass a db and a user id rather than the request."
  nil)

(defn- token-projects
  "The project ids a token's claims scope it to, lower-cased, or nil for an
  unscoped token."
  [token-data]
  (when-let [ids (:scope/projects token-data)]
    (set (map (comp str/lower-case str) ids))))

(defn runner-delegates-among
  "The ids among `project-ids`, lower-cased, where the service run by
  `runner-id` may act for members other than its runner: all of them when
  the runner's account is active and an admin, those it maintains when it is
  active and not, none when it is gone or deactivated (Luke, 2026-10-08: a
  maintainer's service serves every writer). A writer's or a reader's
  service serves only its runner."
  [db runner-id project-ids]
  (let [ids (into #{} (map (comp str/lower-case str)) project-ids)
        account (some->> runner-id (user/get-internal db))]
    (cond
      (or (nil? account) (some? (:user/deactivated-at account))) #{}
      (user/admin? account) ids
      :else (prj/maintained-among db runner-id ids))))

(defn runner-delegates?
  "May the service run by `runner-id` receive delegated tokens for project
  `project-id`, that is, act there for members other than its runner? See
  `runner-delegates-among`."
  [db runner-id project-id]
  (contains? (runner-delegates-among db runner-id [project-id])
             (str/lower-case (str project-id))))

(defn- runner-reach
  "The projects of a scoped token's claims it reaches NOW. A token handed to
  a service its own user runs reaches all of them. One handed to a service
  someone else runs reaches only those where that runner still delegates
  (`runner-delegates-among`), asked on every request, so a runner demoted,
  removed or deactivated after the token was minted loses it at once. Two
  indexed reads whatever the number of projects, none past the first for an
  admin runner."
  [db token-data projects]
  (if-let [runner (:scope/runner token-data)]
    (runner-delegates-among db runner projects)
    projects))

(defn- in-scope?
  [scope project-id]
  (boolean (and project-id (contains? (:projects scope) (str/lower-case (str project-id))))))

(defn- scope-for
  "The scope that applies to a check about `user-id`: the request's, when the
  check is about the user the scoped token speaks for. A check about someone
  else (the member a route adds, the opener of a service channel) is not the
  token's to narrow."
  [user-id]
  (let [scope *token-scope*]
    (when (and scope (= user-id (:user-id scope)))
      scope)))

(defn- pass-scope!
  "Record that a gate let the scoped request through, and answer true."
  [scope]
  (vreset! (:passed scope) true)
  true)

(def ^:private scope-refusal
  {:status 403
   :body {:error "This token reaches only the projects it was issued for."}})

(def ^:private vocabulary-admin-refusal
  {:status 403
   :body {:error (str "A delegated token cannot rename, move or delete a vocabulary, change its settings, "
                      "link or unlink it, or restore its entries.")}})

(def project-admin-refusal
  "The answer to a scoped token on a route that needs maintainer rights on a
  whole project. See \"Scoped tokens\" above."
  {:status 403
   :body {:error (str "A delegated token cannot change a project's members, name, settings or layers, "
                      "delete it, or read its activity tally or telemetry.")}})

(defn- project-maintainer-gated?
  "Does route `data` sit behind the project maintainer gate, without marking
  itself a maintainer action on one document?"
  [data]
  (and (not (:plaid/document-maintainer data))
       (boolean (some #(and (vector? %) (identical? wrap-maintainer-required (first %)))
                      (:middleware data)))))

(defn query-token-scope
  "`:plaid/token-scope` for the query route: a scoped token must name its
  projects (`:scope {:project-ids [...]}`) and every one of them must be in
  scope. The query then reads only those, since the executor intersects the
  named projects with what the user can read. A body that does not parse is
  refused here, with the parser's 400 when it gives one, so the check never
  lets through a body it could not read (C1-3)."
  [request scope]
  (let [parsed (try (ast/parse (-> request :parameters :body))
                    (catch clojure.lang.ExceptionInfo e
                      (if (= 400 (:code (ex-data e)))
                        {::refusal {:status 400 :body {:error (ex-message e)}}}
                        {::refusal scope-refusal}))
                    (catch Throwable _ {::refusal scope-refusal}))]
    (or (::refusal parsed)
        (let [ids (-> parsed :scope :project-ids)]
          (when-not (and (seq ids) (every? #(in-scope? scope %) ids))
            scope-refusal)))))

(defn token-counts-token-scope
  "`:plaid/token-scope` for `/query/token-counts`: every layer the body's
  `layers` names must be a token layer of a project in scope. The counts
  read every project the user can read, so the token's scope is checked
  here, on the layers themselves (C1-3)."
  [request scope]
  (let [layers (let [body (-> request :parameters :body)]
                 (when (map? body) (:layers body)))
        ids (when (and (sequential? layers) (every? string? layers))
              (set (map str/lower-case layers)))
        projects (when (seq ids)
                   (into {} (map (juxt (comp str/lower-case str :id) :project_id))
                         (psc/q (:db request) {:select [:id :project_id]
                                               :from [:token_layers]
                                               :where [:in :id (vec ids)]})))]
    (when-not (and (some? ids)
                   (every? #(in-scope? scope (get projects %)) ids))
      scope-refusal)))

(defn user-data-token-scope
  "`:plaid/token-scope` for the private data routes: one entry at a time,
  whose key names a project in scope as one of its colon-separated segments
  (an assistant's conversation lives under `<app>:assistant:<project>:...`),
  or a listing by a prefix that names a project in scope as one of its whole
  segments, with no pattern, which reads only entries of that project (the
  files of one conversation, `<app>:assistant:<project>:file:<id>:`, which
  the assistant service deletes with it). Any other listing is refused: it
  would read the entries of every project at once. That the user is the
  token's own is `self-or-admin`'s, with admin already taken away."
  [request scope]
  (let [k (-> request :parameters :path :key)
        {:keys [prefix pattern]} (-> request :parameters :query)]
    (if k
      (when-not (some #(in-scope? scope %) (str/split k #":"))
        scope-refusal)
      ;; The last piece of a prefix may be a segment cut short, which would
      ;; match longer ones too, so only the pieces before it count.
      (when-not (and (string? prefix) (nil? pattern)
                     (some #(in-scope? scope %) (butlast (str/split prefix #":" -1))))
        scope-refusal))))

(defn operation-group-token-scope
  "`:plaid/token-scope` for `/operation-groups/:id`: a scoped token may
  relabel (PATCH) a group that its own writes created, whatever its
  projects, since a group names none. Nothing else there is open to it.
  `plaid.rest-api.v1.operation-group` has put the group's creating token on
  the request as `:operation-group/token-key`."
  [request scope]
  (let [created-by (:operation-group/token-key request)]
    (when-not (and (= :patch (:request-method request))
                   (some? created-by)
                   (= created-by (:token-key scope)))
      scope-refusal)))

(defn own-user-token-scope
  "`:plaid/token-scope` for `/users/:id`: a scoped token may read its own
  user's record, and nothing else there. A service acting for a user is told
  who they are with every request, and their record is how it learns what
  core lets them do in the projects in scope (an administrator counts as a
  maintainer there), so it refuses honestly rather than plan what core would
  refuse, or the other way round. Another user's record, and every change
  to one's own, stay refused."
  [request scope]
  (let [id (-> request :parameters :path :id)]
    (when-not (and (= :get (:request-method request))
                   (= id (:user-id scope)))
      scope-refusal)))

(defn each-operation-token-scope
  "`:plaid/token-scope` for the batch route: every operation in it goes back
  through the router, and each is checked there."
  [_ _]
  nil)

(def token-scope-gate
  "The innermost middleware of every login-required route (installed by the
  router's middleware transform in `plaid.rest-api.v1.core`). For a request
  with a scoped token, it refuses unless a project or vocab gate passed the
  request on a project in scope, or the route's own `:plaid/token-scope`
  check passes it. On a route marked `:plaid/vocabulary-admin`, and on one
  behind the project maintainer gate (`project-maintainer-gated?`), it
  refuses every scoped request. Every other request goes straight through."
  {:name ::token-scope-gate
   :compile (fn [data _]
              (when (some #(identical? wrap-login-required %) (:middleware data))
                (let [own (:plaid/token-scope data)
                      vocabulary-admin? (:plaid/vocabulary-admin data)
                      project-admin? (project-maintainer-gated? data)]
                  {:name ::token-scope-gate
                   :wrap (fn [handler]
                           (fn [request]
                             (let [scope (:auth/token-scope request)]
                               (cond
                                 (nil? scope) (handler request)
                                 vocabulary-admin? vocabulary-admin-refusal
                                 project-admin? project-admin-refusal
                                 own (or (own request scope) (handler request))
                                 @(:passed scope) (handler request)
                                 :else scope-refusal))))})))})

(defn- link-token-refusal
  "Why the link token `token-data` (already verified as signed and unexpired)
  does not open this request on a route that takes `audience`, or nil when it
  does: it must carry that audience, a media token must name the document in
  the path, and the API token it was minted under, if any, must still be
  active. The account checks are the session token's, made by
  `wrap-read-jwt` itself."
  [db request token-data audience]
  (let [path-params (:path-params request)
        path-document (some-> (or (get path-params :document-id) (get path-params "document-id"))
                              str str/lower-case)
        api-token-id (:link/api-token token-data)]
    (cond
      (not= audience (:aud token-data))
      "Token invalid. Obtain a new token."

      (and (= audience media-audience)
           (or (nil? path-document)
               (not= path-document (some-> (:media/document token-data) str str/lower-case))))
      "This link opens another recording."

      (and api-token-id (not (api-token/active? db api-token-id)))
      "Token revoked or unknown.")))

(defn wrap-read-jwt
  "Reitit middleware that looks for JWT tokens in either:
  1. \"Authorization: Bearer ...\" header (standard approach)
  2. a link token's parameter (\"media-token\", \"avatar-token\"), on a route
     marked `:plaid/link-token` with its audience only, when there is no
     header (see Link tokens above)

  A login or API token is never read from the URL: one there lands in access
  logs, proxies and anything a URL is copied into, and both clients send it
  as a header, event streams included. A link token is refused as 1, on every
  route.

  On success, token data is stored in the request map under :jwt-data."
  [handler]
  (fn [{:keys [db] :as request}]
    (let [secret-key (:secret-key request)
          auth-header (get-in request [:headers "authorization"])
          bearer? (and auth-header (.startsWith ^String auth-header "Bearer "))
          ;; A parameter given twice arrives as a vector. It names no one
          ;; credential, so it counts as absent, and the route's own gate
          ;; refuses the request as unsigned.
          one (fn [k] (let [v (get-in request [:query-params k])] (when (string? v) v)))
          link-audience (when-not bearer? (link-route-audience request))
          link-token (when link-audience (one (link-token-params link-audience)))]
      (cond (nil? secret-key)
            (do (log/error "Secret key not found in request! Are middlewares properly ordered?" nil)
                {:status 500 :body {:error (str "Improperly configured server. Contact admin.")}})

            ;; No auth header, no link token
            (and (not bearer?) (str/blank? link-token))
            (handler request)

            :else
            (let [source (if bearer? "header" (link-token-params link-audience))
                  link? (not bearer?)
                  token (if bearer? (subs auth-header 7) link-token)
                  token-data (try (jwt/unsign token secret-key)
                                  (catch Exception e e))
                  ;; An API token carries a `:token/id` claim; a session token
                  ;; does not. The two diverge on revocation: session tokens
                  ;; ride `password_changes`, API tokens ride the
                  ;; `api_tokens.revoked_at` row (and survive password changes).
                  ;; A link token never takes the API-token branch: it rides
                  ;; `password_changes` whatever minted it.
                  api-token-id (and (map? token-data) (not link?) (:token/id token-data))
                  user (and (map? token-data) (user/get-internal db (:user/id token-data)))
                  link-refusal (when (and link? (map? token-data))
                                 (link-token-refusal db request token-data link-audience))
                  ;; A scoped token (see `*token-scope*`): the handlers get a
                  ;; user record without admin, and the gates get the scope.
                  scope (when-let [projects (and (map? token-data) (token-projects token-data))]
                          {:user-id (:user/id token-data)
                           :projects (runner-reach db token-data projects)
                           :token-key (:jti token-data)
                           :admin? (user/admin? user)
                           :passed (volatile! false)})
                  proceed (fn []
                            ;; Don't log the JWT itself (token-data carries the
                            ;; claims). Don't log the raw `token` string either —
                            ;; even a partial prefix is enough to weaken
                            ;; signatures, and the JWT shows up in `request` shapes
                            ;; that wrap-logging already redacts.
                            (log/debug (str "Authenticated user " (:user/id token-data)
                                            (when api-token-id (str " via API token " api-token-id))
                                            " (source: " source ")"))
                            ;; Hand the validated identity back out to the
                            ;; access log, which runs outside this middleware
                            ;; so that the requests refused below still get a
                            ;; line. See `log-buffer/identity-key`.
                            (some-> ^clojure.lang.Volatile (get request log-buffer/identity-key)
                                    (vreset! {:user (:user/id token-data)
                                              :token (or api-token-id
                                                         (when link? (:link/api-token token-data)))}))
                            ;; The person is here: their own session or
                            ;; named token, not a service on a delegated or
                            ;; job token, nor a link anyone could open.
                            (when-not (or link? scope)
                              (last-seen/touch! (:user/id token-data)))
                            (binding [*token-scope* scope]
                              (handler (cond-> (assoc request
                                                      :jwt-data token-data
                                                      :user/id (:user/id token-data)
                                                      :user/record (cond-> (select-keys user [:user/id :user/display-name :user/is-admin])
                                                                     scope (assoc :user/is-admin false)))
                                         ;; Server-authoritative attribution: the
                                         ;; validated claim, not client input.
                                         ;; wrap-api-token-id binds this onto the
                                         ;; operations row.
                                         api-token-id (assoc :api-token/id api-token-id)
                                         scope (assoc :auth/token-scope scope)))))]
              (cond
                (instance? Exception token-data)
                ;; Just the message, and only once per token per window — a
                ;; rejected token is routine (expired, tampered, wrong secret),
                ;; not worth a stack trace, and not worth a line per retry.
                (do (log-jwt-rejection! token ^Exception token-data)
                    {:status 401
                     :body {:error (str "Token invalid. Obtain a new token.")}})

                ;; A link token opens its own route through its own
                ;; parameter and nothing else: never as a bearer credential.
                (and (not link?) (link-claims? token-data))
                {:status 401
                 :body {:error (link-misuse-refusal token-data)}}

                link-refusal
                {:status 401
                 :body {:error link-refusal}}

                (nil? user)
                {:status 401
                 :body {:error (str "Token invalid because user does not exist.")}}

                ;; Deactivated users are rejected on BOTH token kinds.
                ;; Deactivation also bumps password_changes and revokes the
                ;; user's API tokens, but this check is the authority — it
                ;; holds even if a future write path forgets one of those.
                (some? (:user/deactivated-at user))
                {:status 401
                 :body {:error (str "Token invalid because user is deactivated.")}}

                ;; A delegated token obtained by a request signed with a named
                ;; API token lives only as long as that token does.
                (and (not link?)
                     (some? (:delegated/api-token token-data))
                     (not (api-token/active? db (:delegated/api-token token-data))))
                {:status 401
                 :body {:error (str "Token revoked or unknown.")}}

                ;; API-token branch: revocation/existence is the only check.
                ;; Skips the `password_changes` version check entirely so the
                ;; token survives the owner's password rotation and /logout.
                api-token-id
                (if (api-token/active? db api-token-id)
                  (proceed)
                  {:status 401
                   :body {:error (str "Token revoked or unknown.")}})

                ;; Session-token branch: invalidated by any password_changes bump.
                (not= (:version token-data)
                      (:user/password-changes user))
                {:status 401
                 :body {:error (str "Token invalid because password has changed.")}}

                ;; A job token lives only while its job runs on the worker it
                ;; was minted for: not after the job ends, nor once another
                ;; worker has taken it.
                (and (not link?) (job-token-ended? db token-data))
                job-ended-refusal

                :else
                (proceed)))))))

(defn wrap-login-required [handler]
  (fn [request]
    (if-not (->user-id request)
      ;; 401, not 403: the request carries no valid authenticated identity
      ;; (no token, or a token wrap-read-jwt passed through as absent). That
      ;; is an AUTHENTICATION failure — same class as the 401 wrap-read-jwt
      ;; returns for a malformed/expired token. 403 is reserved for an
      ;; authenticated user who lacks permission (admin/reader/writer/etc).
      {:status 401
       :body {:error "Valid token required for this operation."}}
      (handler request))))

(defn wrap-admin-required [handler]
  (fn [request]
    (if-not (user/admin? (:user/record request))
      {:status 403
       :body {:error "Admin privileges required for this operation."}}
      (handler request))))

(defn wrap-path-user-required
  "Answer 404 unless the path's `:user-id` names an account. Goes AFTER the
  route's self-or-admin or admin gate: the user themselves always exists and
  anyone else is refused before this, so only an admin learns that an id
  names nobody (the core ruling on unknown ids). Users are deactivated, never
  deleted, so there is no history to consult."
  [handler]
  (fn [{db :db :as request}]
    (let [id (-> request :parameters :path :user-id)]
      (if (and (some? id)
               (not (psc/q1 db {:select [:id] :from [:users] :where [:= :id id]})))
        {:status 404 :body {:error "User not found"}}
        (handler request)))))

(defn wrap-user-directory-access
  "Allows reading the user directory (list/search) to admins OR any user who
  maintains at least one project — maintainers need it to find users to
  grant project access. Everyone else gets 403. Anyone may create a project
  and so become a maintainer, so every account can search the roster
  (ruling 2, 2026-10-16, the manual's Users and Permissions)."
  [handler]
  (fn [request]
    (if (or (user/admin? (:user/record request))
            (prj/maintainer-of-any? (:db request) (->user-id request)))
      (handler request)
      {:status 403
       :body {:error "Listing users requires admin or project-maintainer privileges."}})))

(def ^:private levels
  {:project/readers [:project/readers :project/writers :project/maintainers]
   :project/writers [:project/writers :project/maintainers]
   :project/maintainers [:project/maintainers]})

(def ^:private verb
  {:project/readers "read"
   :project/writers "write for"
   :project/maintainers "maintain"})

(defn bulk-resolver
  "Build the auth or document-version resolver for a bulk route. `lookup`
  takes a db and ONE ENTRY of the body (an id for a bulk delete, a map for
  a bulk create or update) and comes back with the project, document or
  vocab layer that entry belongs to, or nil where the entry names nothing.

  THE FIRST ENTRY THAT RESOLVES, not simply the first: an id already gone
  at the head of the list would otherwise leave the gate's subject
  unresolved and answer 403 (or, for the document-version gate, 400),
  where the route's own answer is the caller's real one. Whether a member
  sees 404, 403 or a plain success must not depend on where in their list
  the stale id sits. The gate is no weaker for it: an entry that DOES
  resolve is never skipped, so a member is still judged against the first
  real thing their list names. Every bulk route resolves through this,
  create, update and delete alike."
  [lookup]
  (fn [{db :db params :parameters}]
    (some #(lookup db %) (:body params))))

(defn bulk-update-resolver
  "`bulk-resolver` for a bulk UPDATE, whose entries are maps carrying the
  entity's id under `:id`. `lookup` takes a db and that id."
  [lookup]
  (bulk-resolver (fn [db entry] (lookup db (:id entry)))))

(defn- column-of
  "Column `col` of the `table` row whose id is `id`, nil when there is none."
  [db table col id]
  (when id
    (col (psc/q1 db {:select [col] :from [table] :where [:= :id id]}))))

(defn- column-by-id
  "`column-of` for many ids at once: `{id value}` of column `col` of the
  `table` rows whose ids are among `ids` (nils skipped), keyed by each id's
  `str`, the very string bound for it. The value is coerced as `column-of`'s
  is. One statement, the ids bound as one JSON array, each sought by the
  table's key.

  For a UUID or a string id, a key is there exactly when `column-of` would
  find the row, so the answers are the same. That is all a request can
  carry: every route's schema coerces each id to a UUID before any gate
  runs, and the resolvers assume such a coerced body. Called directly with
  a keyword, a symbol, a vector or a map, `column-of` handed it to HoneySQL
  as SQL (a column, a call, a subquery) where this takes its `str`."
  [db table col ids]
  (let [ids (into [] (comp (remove nil?) (map str) (distinct)) ids)]
    (if (empty? ids)
      {}
      (into {} (map (juxt :k col))
            (psc/q db [(str "SELECT j.value AS k, t." (name col) " AS " (name col)
                            " FROM json_each(?) AS j CROSS JOIN " (name table) " AS t ON t.id = j.value")
                       (psc/write-json ids)])))))

(defn entity-resolvers
  "The gate and document-version resolvers of a document-scoped kind whose
  rows carry their own `document_id`, as a map of `:project-id` and
  `:document-id` (the single routes) and `:bulk-project-id`,
  `:bulk-document-id`, `:bulk-update-project-id` and
  `:bulk-update-document-id` (`bulk-resolver` and `bulk-update-resolver`).

  - `table`: the kind's table, read for a row the request names.
  - `path-key`: the path parameter naming the row. A route that names its
    row reads only the path, so no body key can choose what the gate checks.
  - `create-document`: `[body-key table]`, on a create the parent the body
    names (the first, when the key holds a list) and the table it lives in,
    whose `document_id` is the new row's document.
  - `create-layer`: `[body-key table]`, the layer a create names, whose
    `project_id` is the new row's project. Without it a create's project is
    its document's.

  A create whose parent lies in a document of another project than its
  layer resolves to no project (the gate's 403 `unresolved` to a member, as
  for any id they cannot see), and to no document either. A bulk create does
  so when any of its entries does, judged once per distinct layer and parent.
  Only when both projects are known and differ: a parent or layer that names
  nothing (deleted a moment ago) resolves as it always did, so a versioned
  write hears 409 and refetches, and a bulk is judged by its first entry that
  resolves (`middleware-test`). Before, the gate judged the layer's project
  while the version check and the lock check ran on the parent's document,
  so a create in one's own project naming another project's text, token or
  span answered with that document's version, who held its lock and its
  project's ids (ACL3-1, ACL2-1, ACL10-5).

  A bulk create or update entry is a map read as a create body or by its
  `:id`, a bulk delete entry is the row's id."
  [{:keys [table path-key create-document create-layer]}]
  (let [row-document (fn [db id] (column-of db table :document_id id))
        project-of-document (fn [db doc-id] (column-of db :documents :project_id doc-id))
        row-project (fn [db id] (project-of-document db (row-document db id)))
        body-id (fn [body k]
                  (let [v (get body k)]
                    (if (sequential? v) (first v) v)))
        create-doc (fn [db body]
                     (let [[k t] create-document]
                       (column-of db t :document_id (body-id body k))))
        layer-project (fn [db body]
                        (let [[k t] create-layer]
                          (column-of db t :project_id (body-id body k))))
        ;; Only when both projects are known and differ: a layer or parent
        ;; that is gone keeps the answer it had (400, or 409 on a version).
        elsewhere? (fn [db body]
                     (when create-layer
                       (let [lp (layer-project db body)
                             dp (some->> (create-doc db body) (project-of-document db))]
                         (and lp dp (not= (str lp) (str dp))))))
        base-project (fn [db body]
                       (if create-layer
                         (layer-project db body)
                         (project-of-document db (create-doc db body))))
        create-project (fn [db body] (when-not (elsewhere? db body) (base-project db body)))
        create-doc-checked (fn [db body] (when-not (elsewhere? db body) (create-doc db body)))
        single (fn [of-row of-body]
                 (fn [{db :db params :parameters}]
                   (if-let [id (get-in params [:path path-key])]
                     (of-row db id)
                     (of-body db (:body params)))))
        ;; `elsewhere?` for every distinct [layer, parent] pair of the
        ;; entries, true when any pair's projects are both known and differ.
        ;; The layers' projects, the parents' documents and those documents'
        ;; projects are read in one statement each (`column-by-id`), not three
        ;; per pair: an annotation's parent is its first token, so 500 spans
        ;; were 500 pairs and 1,500 statements under the write lock, twice a
        ;; request (PERF-WRITE C1).
        bulk-elsewhere? (fn [db entries]
                          (when create-layer
                            (let [[lk lt] create-layer
                                  [dk dt] create-document
                                  pairs (into #{} (comp (filter map?) (map (fn [e] [(body-id e lk) (body-id e dk)])))
                                              entries)
                                  layer-project (column-by-id db lt :project_id (map first pairs))
                                  parent-document (column-by-id db dt :document_id (map second pairs))
                                  document-project (column-by-id db :documents :project_id (vals parent-document))]
                              (some (fn [[l d]]
                                      (let [lp (when l (get layer-project (str l)))
                                            dp (when d
                                                 (some->> (get parent-document (str d)) str (get document-project)))]
                                        (and lp dp (not= (str lp) (str dp)))))
                                    pairs))))
        bulk (fn [of-row of-body]
               (let [resolve (bulk-resolver (fn [db entry]
                                              (cond
                                                (map? entry) (of-body db entry)
                                                (uuid? entry) (of-row db entry))))]
                 (fn [{db :db params :parameters :as request}]
                   (when-not (bulk-elsewhere? db (:body params))
                     (resolve request)))))]
    {:project-id (single row-project create-project)
     :document-id (single row-document create-doc-checked)
     :bulk-project-id (bulk row-project base-project)
     :bulk-document-id (bulk row-document create-doc)
     :bulk-update-project-id (bulk-update-resolver row-project)
     :bulk-update-document-id (bulk-update-resolver row-document)}))

(defn wrap-bulk-delete-of-nothing
  "Answer a bulk DELETE 204 and write nothing when no id in its body
  resolves (`resolver` is the route's gate resolver, a `bulk-resolver`).
  Goes FIRST in the route's middleware, before its privilege gate.

  Bulk delete is idempotent: a gone id in a list is skipped and the live
  ones are deleted. A list whose ids are ALL gone gave the gate no project
  to judge, so it refused a writer 403 `unresolved` (an admin passed and got
  204), and inside a batch that refused the whole batch. A script deleting
  words and then their morphemes, which the words' delete had already
  taken, stopped halfway (D8-PRODLOG-1). A list naming any id that does
  resolve still meets the gate on that id's project, so this lets nobody
  past it. It does tell a caller whether an id of a project they cannot
  read is live (403) or names nothing (204), as `unresolved` does on a
  single route: the bit the 2026-09-14 ruling lets through, since ids are
  UUIDv7 and not guessed (ACL3-2). Single deletes keep the unknown-id
  ruling (writer 403, admin 404)."
  [handler resolver]
  (fn [request]
    (if (nil? (resolver request))
      {:status 204}
      (handler request))))

(defn wrap-bulk-of-something
  "Refuse a bulk create or update of an empty list with 400, naming `noun`.
  Goes FIRST in the route's middleware: an empty list names no project, so
  the privilege gate refused a project's own writer 403 and only an admin
  got this reason."
  [handler noun]
  (fn [request]
    (if (empty? (get-in request [:parameters :body]))
      {:status 400 :body {:error (str noun " list is empty")}}
      (handler request))))

(defn- resolve-project-id
  "Run a route's project resolver against `request`.

  `:as-of-ts` is forwarded so doc-scoped resolvers can fall through to
  audit-log reconstruction when the document has been deleted from OLTP but
  existed at `ts`. ACL membership is still resolved from CURRENT OLTP —
  historical-ACL is explicitly out of scope; only the doc→project lookup is
  allowed to time-travel."
  [{db :db :as request} get-project-id]
  (get-project-id {:parameters (:parameters request)
                   :db db
                   :as-of-ts (:as-of-ts request)}))

(defn- member-at?
  "Does `user-id` hold at least `key` on `project-id` by a role on it? The
  levels are cumulative, so the strongest role held decides."
  [db key project-id user-id]
  (boolean (some #{(prj/role-of db project-id user-id)} (key levels))))

(defn- holds-privilege?
  "Does `request`'s user hold at least `key` on `project-id`, or admin?

  With a scoped token (`*token-scope*`), only on a project in scope, where
  an admin counts as holding every level.

  Nobody holds anything on a project being deleted (`prj/hidden?`), admins
  included: it is gone from the moment the delete returns, although its rows
  are still being removed in the background."
  [{db :db :as request} key project-id]
  (let [user-id (->user-id request)]
    (cond
      (prj/hidden? db project-id)
      false

      :else
      (if-let [scope (:auth/token-scope request)]
        (boolean (and (in-scope? scope project-id)
                      (or (:admin? scope) (member-at? db key project-id user-id))
                      (pass-scope! scope)))
        (boolean (or (user/admin? (:user/record request))
                     (member-at? db key project-id user-id)))))))

(defn readable-document-ids
  "The ids among `doc-ids` whose project the request's user may read, by the
  same test the reader gate applies. A vocabulary write bumps documents in
  every project linking the vocabulary, and its X-Document-Versions names
  only these (REV-W3-REST C4). One read for the documents' projects, one
  privilege check per project."
  [{db :db :as request} doc-ids]
  (if (empty? doc-ids)
    []
    (let [project-of (->> (psc/q db {:select [:id :project_id]
                                     :from [:documents]
                                     :where [:in :id (vec (distinct doc-ids))]})
                          (into {} (map (juxt (comp str :id) :project_id))))
          readable (into #{}
                         (filter #(holds-privilege? request :project/readers %))
                         (distinct (vals project-of)))]
      (filterv #(contains? readable (project-of (str %))) doc-ids))))

(defn privileged?
  "Does the request's user hold at least `key` (`:project/readers`,
  `:project/writers`, or `:project/maintainers`) on the project that
  `get-project-id` resolves, or admin? This is the membership test behind the
  `wrap-*-required` middlewares, exposed for a handler whose requirement
  depends on runtime state (submitting to a service is reader-or-writer
  depending on whether that service delegates)."
  [request key get-project-id]
  (when-not (-> levels keys set key)
    (throw (ex-info "Bad key" {:key key})))
  (holds-privilege? request key (resolve-project-id request get-project-id)))

(defn project-readable-fn
  "A predicate on a project id: may the request's user read that project?
  Asked once per project (the answers are kept), for an audit read that
  names no project to a reader who cannot read it
  (`plaid.sql.audit/enrich-units`)."
  [request]
  (memoize (fn [pid] (boolean (privileged? request :project/readers (constantly pid))))))

(defn- named-in-path?
  "Is `id` the value of one of the request's path parameters? An id the path
  names is the resource the request is about, and one that names nothing is
  a 404 to an admin. An id a resolver found in the body (a create's parent)
  is not: a missing parent is the handler's 400."
  [request id]
  (let [id (str id)]
    (boolean (some #(= id (str %)) (vals (-> request :parameters :path))))))

(defn- unknown-project-for-admin
  "The 404 when an admin's request names, in its path, a project id no
  project has, or nil. Everyone else is left to the gate, which answers a
  non-member 403 whether or not the id is real (the core ruling on unknown
  ids), and so is an id resolved from the body."
  [{db :db :as request} id]
  (when (and (some? id)
             (user/admin? (:user/record request))
             (named-in-path? request id)
             (not (psc/q1 db {:select [:id] :from [:projects] :where [:= :id id]})))
    {:status 404 :body {:error "Project not found"}}))

(defn- unresolved-if
  "A 403 `body` with `:unresolved true` added when `unresolved?`: the id the
  request named resolved to nothing (deleted since the caller read it, or
  never there). The status stays 403 (the core ruling on unknown ids), and
  a client reads the field as changed or removed without matching the
  message's text. The field does tell a non-member that the id names
  nothing, where a live id of another project gets the 403 alone: the bit
  the ruling accepts, as ids are UUIDv7 and not guessed (ACL3-2)."
  [unresolved? body]
  (cond-> body unresolved? (assoc :unresolved true)))

(defn wrap-project-privileges-required
  "Refuse the request unless its user holds `key` on the project
  `get-project-id` resolves.

  A resolver that comes back with nothing still refuses with 403, never a
  404: the entity named in the path or the body may not exist, and a
  non-member must not be able to learn which (`comment-test/comment-on-
  missing-anchor-does-not-create` and `history.read-test/deleted-doc-
  readable-by-non-admin-reader-via-fallthrough` both pin that trade). The
  message says so rather than trailing an empty project id."
  [handler key get-project-id]
  (when-not (-> levels keys set key)
    (throw (ex-info "Bad key" {:key key})))
  (fn [request]
    (let [id (resolve-project-id request get-project-id)
          scope (:auth/token-scope request)
          unknown (unknown-project-for-admin request id)]
      (cond
        unknown
        unknown

        (holds-privilege? request key id)
        (handler request)

        (and scope id (not (in-scope? scope id)))
        scope-refusal

        ;; A project being deleted answers an admin as a removed one does. A
        ;; non-admin gets the 403 below, as for any project that is not theirs.
        (and (user/admin? (:user/record request)) (prj/hidden? (:db request) id))
        {:status 404 :body {:error "Project not found"}}

        :else
        {:status 403
         :body (unresolved-if (nil? id)
                              {:error (str "User " (->user-id request)
                                           " lacks sufficient privileges to " (key verb) " "
                                           ;; A project id the request did not name itself
                                           ;; (found from an entity, a body, a bulk list) is
                                           ;; not handed to someone with no access to it.
                                           (if (and id (named-in-path? request id))
                                             (str "project " id)
                                             "the project this entity belongs to"))})}))))

(defn- known?
  "Is there a row `id` in `table` now, or, with `history?`, one the audit log
  has ever written (a document or vocabulary deleted since, whose history
  stays readable)?"
  [db table id history?]
  (boolean
   (or (psc/q1 db {:select [:id] :from [table] :where [:= :id id]})
       (and history?
            (psc/q1 db {:select [:op_id]
                        :from [:audit_writes]
                        :where [:and
                                [:= :target_table (name table)]
                                [:= :target_id (str id)]]
                        :limit 1})))))

(defn wrap-entity-required
  "Answer 404 unless `(get-id request)` names a row of `table` (or, with
  `:history? true`, one the audit log has written). Goes AFTER a route's
  privilege gate, for a route whose gate resolves an unknown id to nil and
  whose handler would otherwise answer with an empty result. Only an admin
  gets here with such an id: the gate answers anyone else 403, so a
  non-member still learns nothing (the core ruling on unknown ids)."
  [handler {:keys [table get-id label history?]}]
  (fn [{db :db :as request}]
    (let [id (get-id request)]
      (if (and (some? id) (not (known? db table id history?)))
        {:status 404 :body {:error (str label " not found")}}
        (handler request)))))

(defn- unknown-vocab-layer
  "The 404 for a vocab gate whose path names no vocabulary, now or in its
  history, or nil. Only an admin passes a vocab gate with such an id. An id
  from the body (an entry's vocabulary on a create) is the handler's 400."
  [{db :db :as request} vocab-id]
  (when (and (some? vocab-id)
             (named-in-path? request vocab-id)
             (not (known? db :vocab_layers vocab-id true)))
    {:status 404 :body {:error "Vocab layer not found"}}))

(defn wrap-reader-required [handler get-project-id]
  (wrap-project-privileges-required handler :project/readers get-project-id))
(defn wrap-writer-required [handler get-project-id]
  (wrap-project-privileges-required handler :project/writers get-project-id))
(defn wrap-maintainer-required [handler get-project-id]
  (wrap-project-privileges-required handler :project/maintainers get-project-id))

(defn- scoped-projects-linking
  "The projects in `scope` that link vocab layer `vocab-id`."
  [db scope vocab-id]
  (when vocab-id
    (->> (psc/q db {:select [:project_id]
                    :from [:project_vocabs]
                    :where [:= :vocab_layer_id vocab-id]})
         (map :project_id)
         (filter #(in-scope? scope %)))))

(defn- scoped-vocab-right?
  "A vocab right under a scoped token. `key` `:project/readers` reads
  through a project in scope that links the vocabulary (its home or a
  borrower), where the user holds a role. `:project/writers` and
  `:project/maintainers` hold only through the home, which must be in scope.
  `:linking-writer` is a writer's role on a linking project in scope (the
  comment gate). An admin holds every role on a project in scope."
  [db scope vocab-id user-id key]
  (let [holds? (fn [k pid] (or (:admin? scope) (member-at? db k pid user-id)))]
    (boolean
     (and vocab-id
          (not (vocab/hidden-home? db vocab-id))
          (case key
            :project/readers (some #(holds? :project/readers %) (scoped-projects-linking db scope vocab-id))
            :linking-writer (some #(holds? :project/writers %) (scoped-projects-linking db scope vocab-id))
            (let [home (vocab/home-of db vocab-id)]
              (and (in-scope? scope home) (holds? key home))))
          (pass-scope! scope)))))

(defn- admin-on?
  "Is `user-record` an admin's, and the vocabulary's home not being deleted?
  An id that names no vocabulary (nil, or one deleted since) passes, as an
  admin always has: the route answers it 404 or 400 itself."
  [db user-record vocab-id]
  (and (user/admin? user-record) (not (vocab/hidden-home? db vocab-id))))

(defn- home-at?
  "Does `user-id` hold at least `key` by a role on the home of `vocab-id`?"
  [db key vocab-id user-id]
  (and vocab-id (member-at? db key (vocab/home-of db vocab-id) user-id)))

(defn vocab-reader?
  "Does `user-id` hold read access to vocab layer `vocab-id`: an admin, or a
  member of a project that links it (its home or a borrower)? The predicate
  behind `wrap-vocab-reader-required`, exposed because a bulk handler can
  touch N vocabularies, which the single-id middleware cannot express, and
  the check must be the same one.

  `user-record` is the caller's already-loaded user row where there is one."
  ([db vocab-id user-id]
   (vocab-reader? db vocab-id user-id (user/get db user-id)))
  ([db vocab-id user-id user-record]
   (if-let [scope (scope-for user-id)]
     (scoped-vocab-right? db scope vocab-id user-id :project/readers)
     (boolean (or (admin-on? db user-record vocab-id)
                  (and vocab-id (vocab/accessible-through-project? db vocab-id user-id)))))))

(defn vocab-writer?
  "Does `user-id` hold write access to the entries of vocab layer
  `vocab-id`: an admin, or a writer or maintainer of its HOME project, from
  whatever project they work (a borrower's members change no entry)? The
  predicate behind `wrap-vocab-writer-required`, exposed for the bulk
  handlers the way `vocab-reader?` is.

  `user-record` is the caller's already-loaded user row where there is one."
  ([db vocab-id user-id]
   (vocab-writer? db vocab-id user-id (user/get db user-id)))
  ([db vocab-id user-id user-record]
   (if-let [scope (scope-for user-id)]
     (scoped-vocab-right? db scope vocab-id user-id :project/writers)
     (boolean (or (admin-on? db user-record vocab-id)
                  (home-at? db :project/writers vocab-id user-id))))))

(defn vocab-maintainer?
  "Does `user-id` hold a maintainer's rights over vocab layer `vocab-id`
  and its entries: an admin, or a maintainer of its home project?"
  ([db vocab-id user-id]
   (vocab-maintainer? db vocab-id user-id (user/get db user-id)))
  ([db vocab-id user-id user-record]
   (if-let [scope (scope-for user-id)]
     (scoped-vocab-right? db scope vocab-id user-id :project/maintainers)
     (boolean (or (admin-on? db user-record vocab-id)
                  (home-at? db :project/maintainers vocab-id user-id))))))

(defn vocab-linking-writer?
  "Does `user-id` write for some project that links vocab layer `vocab-id`
  (its home or a borrower), or is an admin? Not a right over entries: the
  gate for commenting on one."
  ([db vocab-id user-id user-record]
   (if-let [scope (scope-for user-id)]
     (scoped-vocab-right? db scope vocab-id user-id :linking-writer)
     (boolean (or (admin-on? db user-record vocab-id)
                  (and vocab-id (vocab/linking-writer? db vocab-id user-id)))))))

(defn- vocab-layers-refusal*
  [allowed? what db layer-ids user-id]
  (let [refused (vec (remove #(allowed? db % user-id) (distinct layer-ids)))]
    (when (seq refused)
      {:status 403
       :body {:error (str "User " user-id " lacks " what " access to vocab layer(s) " refused)}})))

(defn vocab-layers-refusal
  "The 403 for a bulk entry write when `user-id` lacks write access to any of
  `layer-ids` (checked with `vocab-writer?`), or nil when every layer is
  writable. The single-id gate is `wrap-vocab-writer-required`, this is the
  check a bulk handler runs on every distinct layer its entries touch."
  [db layer-ids user-id]
  (vocab-layers-refusal* vocab-writer? "write" db layer-ids user-id))

(defn vocab-layers-read-refusal
  "The 403 when `user-id` cannot read one of `layer-ids` (`vocab-reader?`),
  or nil: the bulk form of `wrap-vocab-reader-required`."
  [db layer-ids user-id]
  (vocab-layers-refusal* vocab-reader? "read" db layer-ids user-id))

(defn- wrap-vocab-gate
  "Refuse the request unless `(allowed? db vocab-id user-id user-record)`
  for the vocabulary `get-vocab-id` resolves. A vocabulary whose home is
  being deleted answers an admin 404, as a project being deleted does, and
  everyone else the 403. An id that resolves to no vocabulary (an entry
  deleted since the caller read it) is refused with `unknown`, never
  `refusal`, and `unresolved: true`, so a client can read it as changed or
  removed. The status stays 403 (the core ruling on unknown ids)."
  [handler allowed? get-vocab-id {:keys [unknown refusal]}]
  (fn [{db :db :as request}]
    (let [user-id (->user-id request)
          record (:user/record request)
          vocab-id (get-vocab-id {:parameters (:parameters request) :db db})]
      (cond
        (allowed? db vocab-id user-id record)
        (or (unknown-vocab-layer request vocab-id) (handler request))

        (and (user/admin? record) (vocab/hidden-home? db vocab-id))
        {:status 404 :body {:error "Vocab layer not found"}}

        :else
        ;; Unresolved too when the path names a vocabulary there is none of
        ;; now (deleted since the caller read it, S5-2), as an id resolved
        ;; from an entry that is gone is: worded by `unknown`, never by the
        ;; route's `refusal` (REV-SJ1-6).
        (let [gone? (or (nil? vocab-id) (not (known? db :vocab_layers vocab-id false)))]
          {:status 403
           :body (unresolved-if gone?
                                {:error (cond
                                          gone? (unknown user-id vocab-id)
                                          refusal refusal
                                          :else (unknown user-id vocab-id))})})))))

(defn wrap-vocab-maintainer-required
  "Requires that the user maintains the vocab layer's home project, or is an
  admin. `refusal`, when given, is the 403's message in place of the
  generic one, for a route whose refusal a client shows as it stands."
  ([handler get-vocab-id]
   (wrap-vocab-maintainer-required handler get-vocab-id nil))
  ([handler get-vocab-id refusal]
   (wrap-vocab-gate handler vocab-maintainer? get-vocab-id
                    {:refusal refusal
                     :unknown (fn [user-id vocab-id]
                                (if vocab-id
                                  (str "User " user-id " lacks maintainer privileges for vocab layer " vocab-id)
                                  (str "User " user-id " lacks maintainer access to vocab layer")))})))

(defn wrap-vocab-home-member-required
  "Requires that the user holds any role on the vocab layer's home project,
  or is an admin: the vocabulary's side of borrowing it."
  [handler get-vocab-id refusal]
  (wrap-vocab-gate handler
                   (fn [db vocab-id user-id record]
                     (or (admin-on? db record vocab-id)
                         (boolean (home-at? db :project/readers vocab-id user-id))))
                   get-vocab-id
                   {:refusal refusal
                    :unknown (fn [user-id vocab-id] (str "User " user-id " lacks read access to vocab layer " vocab-id))}))

(defn wrap-vocab-reader-required
  "Requires that the user has read access to the vocab layer through a
  project that links it, or is an admin."
  [handler get-vocab-id]
  (wrap-vocab-gate handler vocab-reader? get-vocab-id
                   {:unknown (fn [user-id vocab-id] (str "User " user-id " lacks read access to vocab layer " vocab-id))}))

(defn wrap-vocab-writer-required
  "Requires that the user may write the vocab layer's entries: a writer or
  maintainer of its home project, or an admin."
  [handler get-vocab-id]
  (wrap-vocab-gate handler vocab-writer? get-vocab-id
                   {:unknown (fn [user-id vocab-id] (str "User " user-id " lacks write access to vocab layer " vocab-id))}))

(defn wrap-vocab-linking-writer-required
  "Requires that the user writes for a project linking the vocab layer, or
  is an admin: the gate for commenting on an entry."
  [handler get-vocab-id]
  (wrap-vocab-gate handler vocab-linking-writer? get-vocab-id
                   {:unknown (fn [user-id vocab-id] (str "User " user-id " lacks write access to vocab layer " vocab-id))}))

(defn wrap-vocab-unlink-required
  "The gate of unlinking a vocabulary from a project: a maintainer of the
  project (or an admin), as any project maintainer act, or a maintainer of
  the vocabulary's home when the project links it, whether or not they can
  read that project (ending another project's borrowing, Luke 2026-11-12)."
  [handler get-project-id get-vocab-id]
  (let [via-project (wrap-maintainer-required handler get-project-id)]
    (fn [{db :db :as request}]
      (let [pid (resolve-project-id request get-project-id)
            vid (get-vocab-id {:parameters (:parameters request) :db db})]
        (if (and pid vid
                 (not (prj/hidden? db pid))
                 (vocab/links? db pid vid)
                 (vocab-maintainer? db vid (->user-id request) (:user/record request)))
          (handler request)
          (via-project request))))))
