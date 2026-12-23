(ns plaid.rest-api.v1.invite
  "REST surface for invite links (signup) and admin-issued password resets.
  See `plaid.sql.invite` for the model.

  Everything lives under `/invites`, and the tree carries no blanket auth.
  Each part says for itself which side of the boundary it is on, because a
  reader who sees only one subtree should still be able to tell.

    UNAUTHENTICATED: `/invites/lookup` and `/invites/redeem`, reachable
    without a session because the whole point is that the redeemer has no
    account yet. Both are POSTs even though lookup is a read. An invite code
    is a bearer credential that can create an admin account or reset a
    password, and a GET would write it into the access log, the browser
    history, and any proxy in between. Bodies stay out of all three. Both are
    IP rate-limited.

    `:conflicting true` is what lets a literal `/lookup` sit beside `/:id`.
    Reitit then prefers the literal, exactly as `/spans/bulk` is preferred
    over `/spans/:span-id`. (These two once lived at `/invite-codes` on the
    belief that the collision was unavoidable. It was not.)

    AUTHENTICATED: accept (an existing account joins the invite's project),
    mint, list, and revoke, each subtree carrying
    `wrap-login-required` itself. Any logged-in user may call mint.
    `plaid.sql.invite/check-grant-authority!` decides whether they may grant
    what they asked for, and 403s if not. That keeps one place authoritative
    about who can grant what, rather than splitting the rule between a
    middleware and the write path.

    Auth is stated per subtree rather than inherited, because this tree is
    mounted outside the login-required group in `core.clj` so that the two
    public routes can reach a handler at all. A new subtree here is
    unauthenticated until it says otherwise: say otherwise."
  (:require [plaid.rest-api.v1.api-token :as api-token]
            [plaid.rest-api.v1.schema :as schema]
            [plaid.rest-api.v1.auth :as pra]
            [plaid.rest-api.v1.middleware :as prm]
            [plaid.rest-api.v1.pagination :as pagination]
            [plaid.rest-api.v1.rate-limit :as rl]
            [plaid.sql.invite :as invite]
            [plaid.sql.project :as prj]
            [plaid.sql.user :as user]
            [reitit.coercion.malli]))

(defn- ->wire
  "Namespaced invite map → the JSON key shape the API speaks. Never includes
  the code: it exists in exactly one response, the one that mints it."
  [inv]
  {:id             (:invite/id inv)
   :kind           (:invite/kind inv)
   :status         (:invite/status inv)
   :created-by     (:invite/created-by inv)
   :created-at     (:invite/created-at inv)
   :expires-at     (:invite/expires-at inv)
   :max-uses       (:invite/max-uses inv)
   :uses           (:invite/uses inv)
   :revoked-at     (:invite/revoked-at inv)
   :note           (:invite/note inv)
   :target-user-id (:invite/target-user-id inv)
   :grant-admin    (:invite/grant-admin inv)
   :project-id     (:invite/project-id inv)
   :project-role   (:invite/project-role inv)})

;; ============================================================
;; Routes — lookup and redeem without a session, the rest with one
;; ============================================================

(defn- may-see-project-invites?
  [db user-id project-id]
  (or (user/admin? (user/get-internal db user-id))
      (boolean (some #{user-id} (prj/maintainer-ids db project-id)))))

(def invite-routes
  ["/invites"

   ["/lookup"
    {:conflicting true
     :middleware [rl/wrap-invite-rate-limit]
     :post {:plaid/idempotency false
            :summary (str "Describe an invite code so a signup page can render itself. "
                          "POST rather than GET so the code never lands in an access log, "
                          "browser history, or proxy log. Returns the kind of link "
                          "(<body>signup</body> or <body>password-reset</body>), its status, "
                          "and the project it grants access to, if any. 404 if the code is "
                          "unknown; a known-but-dead code returns 200 with a non-active "
                          "<body>status</body> so the page can explain itself.")
            :parameters {:body {:code string?}}
            :handler (fn [{{{:keys [code]} :body} :parameters db :db :as request}]
                       (if-let [preview (invite/preview db code)]
                         {:status 200 :body preview}
                         (do (rl/record-invite-failure! request)
                             {:status 404 :body {:error "That invite code is not valid."}})))}}]

   ["/redeem"
    {:conflicting true
     :middleware [rl/wrap-invite-rate-limit]
     :post {:plaid/idempotency false
            :summary (str "Redeem an invite code. For a signup invite, supply "
                          "<body>email</body> and <body>password</body> to create the "
                          "account (plus an optional <body>display-name</body>); the invite's "
                          "grants (project role, admin) are applied in the same transaction. "
                          "The email becomes the account's ID and is what they log in with. "
                          "For a password reset link, supply <body>password</body> only and "
                          "<body>email</body> is ignored. "
                          "Returns a session token so the caller is immediately logged in, "
                          "and <body>project-id</body> when the invite joined a project. "
                          "409 if an account already exists for that email, 410 if the invite "
                          "is spent, expired, revoked, or inactive (its creator can no longer "
                          "grant what it grants, or the account a reset link is for is "
                          "deactivated), with that <body>status</body> in the body.")
            :parameters {:body [:map
                                [:code string?]
                                [:email {:optional true} schema/user-id]
                                [:display-name {:optional true} string?]
                                [:password string?]]}
            :handler (fn [{{{:keys [code email display-name password]} :body} :parameters
                           db :db secret-key :secret-key :as request}]
                       ;; `status-code`, not `code` — the request body's :code is
                       ;; the invite code and the result's is an HTTP status.
                       (let [{:keys [success extra error error-body] status-code :code}
                             (invite/redeem! db code {:email email
                                                      :password password
                                                      :display-name display-name})]
                         (if success
                           (let [user-id (:user-id extra)]
                             ;; Wrong guesses at the old password do not hold
                             ;; up the new one.
                             (when (:reset? extra) (rl/clear-user! user-id))
                             {:status 200
                              :body (cond-> {:token (pra/issue-session-token! db secret-key user-id)
                                             :user-id user-id
                                             :kind (if (:reset? extra) "password-reset" "signup")}
                                      (:project-id extra) (assoc :project-id (:project-id extra)))})
                           (do
                             ;; Only a bad CODE counts against the limiter. A
                             ;; taken email or a short password is the
                             ;; invited user fumbling a form, and locking their
                             ;; whole classroom's IP over it would be perverse.
                             (when (#{404 410} status-code)
                               (rl/record-invite-failure! request))
                             {:status (or status-code 500)
                              :body (merge {:error error} error-body)}))))}}]

   ["/accept"
    {:conflicting true
     :openapi {:security [{:auth []}]}
     :middleware [pra/wrap-login-required api-token/wrap-session-required rl/wrap-invite-rate-limit]
     :post {:plaid/idempotency false
            :summary (str "Join the project of an invite code with the account you are signed in "
                          "as. The account gets the invite's <body>project-role</body> and the link "
                          "counts one use. Checked as redemption is: 404 for an unknown code, 410 "
                          "for one that is spent, expired, revoked, or inactive (its creator can no "
                          "longer grant what it grants), with that <body>status</body> in the body. "
                          "400 for a link that only makes a new account: a password reset, an admin "
                          "grant, or no project. A role you already hold, or a stronger one, is kept "
                          "and the link is not spent (<body>joined</body> false). Returns "
                          "<body>project-id</body>, <body>project-role</body> (the role now held) and "
                          "<body>joined</body>. Needs a signed-in session: a request signed with a "
                          "named API token is refused (403).")
            :parameters {:body {:code string?}}
            :handler (fn [{{{:keys [code]} :body} :parameters db :db :as request}]
                       (let [{:keys [success extra error error-body] status-code :code}
                             (invite/accept! db code (pra/->user-id request))]
                         (if success
                           {:status 200 :body extra}
                           (do (when (#{404 410} status-code)
                                 (rl/record-invite-failure! request))
                               {:status (or status-code 500)
                                :body (merge {:error error} error-body)}))))}}]

   [""
    {:openapi {:security [{:auth []}]}
     :middleware [pra/wrap-login-required]
     :get {:summary (str "List invites you minted, oldest first, keyset-paginated. "
                         "With <body>project-id</body>, lists that project's invites instead "
                         "(including ones minted by co-maintainers) — requires maintainer or "
                         "admin on that project. With <body>all=true</body>, lists every "
                         "invite on the server — admin only, and mutually exclusive with "
                         "<body>project-id</body>. Never includes invite codes.")
           :parameters {:query (into [:map
                                      [:project-id {:optional true} string?]
                                      [:all {:optional true} boolean?]]
                                     pagination/query-params)}
           :handler (fn [{db :db {query :query} :parameters :as request}]
                      (let [user-id (pra/->user-id request)
                            project-id (:project-id query)
                            all? (:all query)]
                        (cond
                          (and all? project-id)
                          {:status 400
                           :body {:error "Pass project-id or all=true, not both."}}

                          all?
                          (if (user/admin? (user/get-internal db user-id))
                            (pagination/list-response
                             query
                             (fn [opts] (let [{:keys [entries next-cursor]}
                                              (invite/list-all db opts)]
                                          {:entries (map ->wire entries)
                                           :next-cursor next-cursor})))
                            {:status 403
                             :body {:error "Listing every invite requires admin privileges."}})

                          project-id
                          (if (may-see-project-invites? db user-id project-id)
                            (pagination/list-response
                             query
                             (fn [opts] (let [{:keys [entries next-cursor]}
                                              (invite/list-for-project db project-id opts)]
                                          {:entries (map ->wire entries)
                                           :next-cursor next-cursor})))
                            {:status 403
                             :body {:error (str "User " user-id " lacks maintainer privileges "
                                                "for project " project-id)}})

                          :else
                          (pagination/list-response
                           query
                           (fn [opts] (let [{:keys [entries next-cursor]}
                                            (invite/list-for-creator db user-id opts)]
                                        {:entries (map ->wire entries)
                                         :next-cursor next-cursor}))))))}

     :post {:plaid/idempotency false
            :summary (str "Mint an invite and return its code ONCE — the code is never stored "
                          "and can never be shown again. Build the link client-side as "
                          "<body>&lt;app-url&gt;#/invite/&lt;code&gt;</body>.\n\n"
                          "EVERY field is optional. An empty body mints a single-use signup "
                          "link that grants nothing but an account:\n\n"
                          "<body>note</body>: a human label, shown in your invite list.\n\n"
                          "<body>ttl-days</body>: days until expiry. Defaults to 14, capped at "
                          "365. Every invite expires; there is no way to mint one that does "
                          "not.\n\n"
                          "<body>max-uses</body>: how many accounts the link may create. "
                          "Defaults to 1. A class link that onboards twenty students is ONE "
                          "invite with <body>max-uses</body> 20, not twenty invites.\n\n"
                          "<body>project-id</body> and <body>project-role</body>: the project "
                          "the redeemer joins, and how. Individually optional but must be given "
                          "TOGETHER — one without the other is a 400. Role is "
                          "<body>reader</body>, <body>writer</body>, or "
                          "<body>maintainer</body>.\n\n"
                          "<body>grant-admin</body>: make the new account a global admin.\n\n"
                          "<body>target-user-id</body>: turn this into a password reset link "
                          "for that existing user instead of a signup. Mutually exclusive with "
                          "the grant fields — a reset is always single-use and grants nothing, "
                          "so combining it with <body>project-id</body>, "
                          "<body>grant-admin</body>, or a <body>max-uses</body> above 1 is a "
                          "400.\n\n"
                          "Who may ask for what: admins may mint anything. A project maintainer "
                          "may mint role grants on a project they maintain, and nothing else — "
                          "no admin grant, no password reset, and no grantless invite, so in "
                          "practice <body>project-id</body>/<body>project-role</body> are "
                          "required of a non-admin (403 without them). Authority is rechecked "
                          "at redemption, so a link stops working if the minter later loses the "
                          "authority behind it. Needs a signed-in session: a request signed with "
                          "a named API token is refused (403).")
            :middleware [api-token/wrap-session-required]
            :parameters {:body [:map
                                [:note {:optional true} string?]
                                [:ttl-days {:optional true} int?]
                                [:max-uses {:optional true} int?]
                                [:grant-admin {:optional true} boolean?]
                                [:project-id {:optional true} string?]
                                [:project-role {:optional true} string?]
                                [:target-user-id {:optional true} schema/user-id]]}
            :handler (fn [{{body :body} :parameters db :db :as request}]
                       (let [{:keys [success extra error] status-code :code}
                             (invite/create! db
                                             {:note (:note body)
                                              :ttl-days (:ttl-days body)
                                              :max-uses (:max-uses body)
                                              :grant-admin (:grant-admin body)
                                              :project-id (:project-id body)
                                              :project-role (:project-role body)
                                              :target-user-id (:target-user-id body)}
                                             (pra/->user-id request))]
                         (if success
                           {:status 201
                            :body (merge {:id (:id extra) :code (:code extra)}
                                         (->wire (invite/get db (:id extra))))}
                           {:status (or status-code 500) :body {:error error}})))}}]

   ["/:id"
    {:conflicting true
     :openapi {:security [{:auth []}]}
     :middleware [pra/wrap-login-required]
     :parameters {:path [:map [:id string?]]}}
    [""
     {:delete {:summary (str "Revoke an invite, killing the link immediately. Idempotent. "
                             "Allowed for the invite's creator, an admin, or a maintainer of "
                             "the project the invite grants access to. The row is kept "
                             "(soft-revoke) so the listing still shows the link existed and "
                             "whether it was used before being pulled.")
               :handler (fn [{{{:keys [id]} :path} :parameters db :db :as request}]
                          (let [user-id (pra/->user-id request)
                                inv (invite/get db id)]
                            (cond
                              ;; An unknown id is a 404 to an admin, and to anyone
                              ;; else the 403 another person's invite gets (ACL5-1).
                              (and (nil? inv) (user/admin? (user/get-internal db user-id)))
                              {:status 404 :body {:error "Invite not found"}}

                              (nil? inv)
                              {:status 403
                               :body {:error "You can only revoke invites you created." :unresolved true}}

                              (not (or (= user-id (:invite/created-by inv))
                                       (user/admin? (user/get-internal db user-id))
                                       (and (:invite/project-id inv)
                                            (some #{user-id}
                                                  (prj/maintainer-ids db (:invite/project-id inv))))))
                              {:status 403
                               :body {:error "You can only revoke invites you created."}}

                              :else
                              (let [{:keys [success] :as result} (invite/revoke! db id user-id)]
                                (if success
                                  {:status 204}
                                  (prm/op-error result))))))}}]]])
