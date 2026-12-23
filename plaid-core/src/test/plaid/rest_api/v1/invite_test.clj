(ns plaid.rest-api.v1.invite-test
  "End-to-end tests for invite links and admin-issued password resets:
  minting authority, the unauthenticated lookup/redeem pair, use counting
  and exhaustion, revocation, and the invariant that an invite dies with
  the authority that created it."
  (:require [clojure.test :refer [deftest is testing use-fixtures]]
            [ring.mock.request :as mock]
            [plaid.fixtures :as fixtures
             :refer [with-db with-mount-states with-rest-handler with-admin with-test-users
                     with-clean-db rest-handler db api-call
                     admin-request user1-request user2-request
                     assert-ok assert-created assert-no-content assert-forbidden
                     assert-not-found assert-bad-request assert-status]]
            [plaid.rest-api.v1.rate-limit :as rl]
            [plaid.sql.common :as psc]
            [plaid.sql.invite :as invite]
            [plaid.test-helpers :as h]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

;; ---------------------------------------------------------------------------
;; helpers
;; ---------------------------------------------------------------------------

(defn- anon-request
  "A request-fn with NO Authorization header — the state every redeemer is in.
  The public routes must work from here, and the authenticated ones must not."
  [method path]
  (-> (mock/request method path)
      (mock/header "accept" "application/edn")))

(defn- mint!
  [request-fn body]
  (api-call request-fn {:method :post :path "/api/v1/invites" :body body}))

(defn- lookup!
  [code]
  (api-call anon-request {:method :post :path "/api/v1/invites/lookup"
                          :body {:code code}}))

(defn- redeem!
  [body]
  (api-call anon-request {:method :post :path "/api/v1/invites/redeem" :body body}))

(defn- login!
  [user-id password]
  (rest-handler (-> (mock/request :post "/api/v1/login")
                    (mock/header "accept" "application/edn")
                    (mock/json-body {:user-id user-id :password password}))))

(defn- token-req-fn
  [token]
  (fn [method path]
    (-> (mock/request method path)
        (mock/header "accept" "application/edn")
        (mock/header "Authorization" (str "Bearer " token)))))

(def ^:private good-password "a-perfectly-fine-password")

(defn- throwaway-user!
  "Create a non-admin user and return `[user-id request-fn]`.

  Tests that reset a password or deactivate an account MUST use one of these
  rather than the standing user1/user2. Both actions bump `password_changes`,
  which invalidates the session token those fixtures bound ONCE for the whole
  namespace — so borrowing a standing user for a destructive test silently
  401s every later test that uses them. `with-clean-db` wipes non-standing
  users between deftests, so these cost nothing to leave behind."
  [user-id]
  (api-call admin-request {:method :post :path "/api/v1/users"
                           :body {:email user-id :password good-password
                                  :is-admin false}})
  (let [resp (login! user-id good-password)
        token (-> resp :body slurp read-string :token)]
    [user-id (token-req-fn token)]))

;; ---------------------------------------------------------------------------
;; code handling
;; ---------------------------------------------------------------------------

(deftest codes-are-high-entropy-and-forgiving-to-type
  (testing "a fresh code is 32 alphabet characters, hyphen-grouped"
    (let [code (invite/generate-code)]
      (is (= 32 (count (clojure.string/replace code "-" ""))))
      (is (re-matches #"[0-9A-HJKMNP-TV-Z]{8}(-[0-9A-HJKMNP-TV-Z]{8}){3}" code))))
  (testing "codes are distinct across a large sample"
    (is (= 500 (count (set (repeatedly 500 invite/generate-code))))))
  (testing "transcription slips normalize to the same digest"
    (let [code (invite/generate-code)
          h (invite/code-hash code)]
      (is (= h (invite/code-hash (clojure.string/lower-case code))))
      (is (= h (invite/code-hash (clojure.string/replace code "-" ""))))
      (is (= h (invite/code-hash (str "  " code "  "))))))
  (testing "characters the alphabet omits fold onto what the reader meant"
    ;; O/0, I/1, L/1 and U/V are the pairs a person reading a code off a
    ;; slide actually confuses, which is why the alphabet drops one of each.
    (is (= (invite/code-hash "0110") (invite/code-hash "OIlO")))
    (is (= (invite/code-hash "V") (invite/code-hash "U"))))
  (testing "a blank code has no digest rather than the digest of empty string"
    (is (nil? (invite/code-hash "")))
    (is (nil? (invite/code-hash "   ")))))

;; ---------------------------------------------------------------------------
;; signup invites
;; ---------------------------------------------------------------------------

(deftest admin-mints-and-a-stranger-redeems
  (let [pid (h/create-test-project admin-request "Field Methods")
        resp (mint! admin-request {:project-id pid :project-role "writer"
                                   :note "Fall 2026" :max-uses 3})]
    (assert-created resp)
    (let [code (-> resp :body :code)
          iid (-> resp :body :id)]
      (testing "the code comes back exactly once, at mint time"
        (is (string? code))
        (is (= "signup" (-> resp :body :kind)))
        (is (= "active" (-> resp :body :status))))

      (testing "an unauthenticated lookup describes the link without leaking"
        (let [pv (lookup! code)]
          (assert-ok pv)
          (is (= "signup" (-> pv :body :kind)))
          (is (= "Field Methods" (-> pv :body :project-name)))
          (is (= "writer" (-> pv :body :project-role)))
          (is (false? (-> pv :body :grant-admin)))
          (testing "and says nothing about who minted it or their bookkeeping"
            (is (nil? (-> pv :body :created-by)))
            (is (nil? (-> pv :body :note)))
            (is (nil? (-> pv :body :uses))))))

      (testing "redeeming creates the account and applies the grant atomically"
        (let [r (redeem! {:code code :email "newbie@example.com"
                          :password good-password})]
          (assert-ok r)
          (is (string? (-> r :body :token)))
          (is (= "newbie@example.com" (-> r :body :user-id)))
          (testing "and names the project it joined, for the page to open"
            (is (= pid (-> r :body :project-id))))
          (testing "the returned token is usable immediately"
            (let [me (api-call (token-req-fn (-> r :body :token))
                               {:method :get :path "/api/v1/users/newbie@example.com"})]
              (assert-ok me)
              (is (false? (-> me :body :user/is-admin)))))
          (testing "and the project role landed"
            (let [p (h/get-test-project admin-request pid)]
              (is (some #{"newbie@example.com"} (-> p :body :project/writers)))))))

      (testing "the use count moves, and the code never appears in a listing"
        (let [lr (api-call admin-request {:method :get :path "/api/v1/invites"})
              row (first (filter #(= iid (:id %)) (:entries (:body lr))))]
          (assert-ok lr)
          (is (= 1 (:uses row)))
          (is (= 3 (:max-uses row)))
          (is (nil? (:code row)))))

      (testing "the invite is spent only after max-uses redemptions"
        (assert-ok (redeem! {:code code :email "b@example.com" :password good-password}))
        (assert-ok (redeem! {:code code :email "c@example.com" :password good-password}))
        (let [r (redeem! {:code code :email "d@example.com" :password good-password})]
          (assert-status 410 r)
          (is (re-find #"already been used" (-> r :body :error))))
        (testing "and a spent code still previews, so the page can explain itself"
          (is (= "used" (-> (lookup! code) :body :status))))))))

(deftest bad-codes-are-rejected
  (let [bogus "ZZZZZZZZ-ZZZZZZZZ-ZZZZZZZZ-ZZZZZZZZ"]
    (assert-not-found (lookup! bogus))
    (assert-not-found (redeem! {:code bogus :email "x@example.com"
                                :password good-password}))
    (testing "a blank code is refused rather than matching an empty digest"
      (assert-not-found (redeem! {:code "" :email "x@example.com"
                                  :password good-password})))))

(deftest redemption-validates-without-burning-the-invite
  (let [pid (h/create-test-project admin-request "P")
        code (-> (mint! admin-request {:project-id pid :project-role "reader"}) :body :code)]
    (testing "a short password is refused, seven characters included"
      (assert-bad-request (redeem! {:code code :email "x@example.com" :password "short"}))
      (assert-bad-request (redeem! {:code code :email "x@example.com" :password "abc1234"}))
      (assert-bad-request (redeem! {:code code :email "x@example.com" :password ""}))
      (assert-bad-request (redeem! {:code code :email "x@example.com" :password "        "})))
    (testing "an id that is not an email address is refused"
      ;; Usernames ARE email addresses instance-wide; redemption is one of the
      ;; three account-creating paths, so it enforces the same rule.
      (doseq [bad ["has space" "jsmith" "no@dot"]]
        (assert-bad-request (redeem! {:code code :email bad :password good-password}))))
    (testing "a taken email is a 409, not a 500"
      (assert-status 409 (redeem! {:code code :email "user1@example.com"
                                   :password good-password})))
    (testing "none of those consumed a use — the invited person can retry"
      (let [lr (api-call admin-request {:method :get :path "/api/v1/invites"})]
        (is (= 0 (:uses (first (:entries (:body lr)))))))
      (assert-ok (redeem! {:code code :email "finally@example.com"
                           :password good-password})))))

(deftest expired-invites-are-refused
  (let [pid (h/create-test-project admin-request "P")]
    (testing "ttl-days is validated at mint time"
      (assert-bad-request (mint! admin-request {:project-id pid :project-role "reader"
                                                :ttl-days 0}))
      (assert-bad-request (mint! admin-request {:project-id pid :project-role "reader"
                                                :ttl-days 100000})))
    (testing "an invite past its expiry cannot be redeemed"
      (let [resp (mint! admin-request {:project-id pid :project-role "reader"})
            code (-> resp :body :code)]
        ;; Backdate the row directly. Nothing in the REST surface can set an
        ;; expiry in the past, which is exactly why this has to reach past it.
        (plaid.sql.common/execute!
         db {:update :invites
             :set {:expires_at "2020-01-01T00:00:00.000000000Z"}
             :where [:= :id (-> resp :body :id)]})
        (let [r (redeem! {:code code :email "late@example.com" :password good-password})]
          (assert-status 410 r)
          (is (re-find #"expired" (-> r :body :error))))
        (is (= "expired" (-> (lookup! code) :body :status)))))))

;; ---------------------------------------------------------------------------
;; revocation
;; ---------------------------------------------------------------------------

(deftest revocation-kills-the-link
  (let [pid (h/create-test-project admin-request "P")
        resp (mint! admin-request {:project-id pid :project-role "reader"})
        code (-> resp :body :code)
        iid (-> resp :body :id)]
    (assert-no-content (api-call admin-request {:method :delete
                                                :path (str "/api/v1/invites/" iid)}))
    (let [r (redeem! {:code code :email "nope@example.com" :password good-password})]
      (assert-status 410 r)
      (is (re-find #"revoked" (-> r :body :error))))
    (testing "revocation is idempotent"
      (assert-no-content (api-call admin-request {:method :delete
                                                  :path (str "/api/v1/invites/" iid)})))
    (testing "the row survives so the listing still shows it existed"
      (let [lr (api-call admin-request {:method :get :path "/api/v1/invites"})
            row (first (filter #(= iid (:id %)) (:entries (:body lr))))]
        (is (some? row))
        (is (= "revoked" (:status row)))))
    (testing "revoking an unknown invite is a 404"
      (assert-not-found (api-call admin-request
                                  {:method :delete
                                   :path "/api/v1/invites/01a03f68-0000-7000-8000-000000000000"})))))

(deftest a-revoke-is-logged-like-a-create
  ;; Activity names a Create invite row by its project, so the revoke of the
  ;; same link is filed under that project too, and its text carries no id.
  (let [pid (h/create-test-project admin-request "P")
        iid (-> (mint! admin-request {:project-id pid :project-role "reader"}) :body :id)
        ops (fn [op-type] (plaid.sql.common/q db {:select [:description :project_id]
                                                  :from [:operations]
                                                  :where [:= :op_type op-type]}))]
    (assert-no-content (api-call admin-request {:method :delete
                                                :path (str "/api/v1/invites/" iid)}))
    (is (= [{:description "Create invite" :project_id pid}] (ops "invite/create")))
    (is (= [{:description "Revoke invite" :project_id pid}] (ops "invite/revoke")))
    (testing "a link with no project is revoked with no project"
      (let [iid2 (-> (mint! admin-request {}) :body :id)]
        (assert-no-content (api-call admin-request {:method :delete
                                                    :path (str "/api/v1/invites/" iid2)}))
        (is (= #{{:description "Revoke invite" :project_id pid}
                 {:description "Revoke invite" :project_id nil}}
               (set (ops "invite/revoke"))))))))

(deftest only-entitled-users-may-revoke
  (let [pid (h/create-test-project admin-request "P")
        iid (-> (mint! admin-request {:project-id pid :project-role "reader"}) :body :id)]
    (assert-forbidden (api-call user2-request {:method :delete
                                               :path (str "/api/v1/invites/" iid)}))
    (testing "a maintainer of the invite's project may revoke a co-maintainer's link"
      (api-call admin-request {:method :post
                               :path (str "/api/v1/projects/" pid
                                          "/maintainers/user2@example.com")})
      (assert-no-content (api-call user2-request {:method :delete
                                                  :path (str "/api/v1/invites/" iid)})))))

;; ---------------------------------------------------------------------------
;; who may mint what
;; ---------------------------------------------------------------------------

(deftest minting-authority
  (let [pid (h/create-test-project admin-request "P")]
    (testing "an ordinary user may not mint against a project they don't maintain"
      (assert-forbidden (mint! user1-request {:project-id pid :project-role "writer"})))
    (testing "a non-admin may not mint a grantless invite (that is just POST /users)"
      (assert-forbidden (mint! user1-request {})))
    (testing "a non-admin may not grant admin"
      (assert-forbidden (mint! user1-request {:project-id pid :project-role "reader"
                                              :grant-admin true})))
    (testing "a non-admin may not mint a password reset link"
      (assert-forbidden (mint! user1-request {:target-user-id "user2@example.com"})))

    (testing "a project maintainer may mint for their own project"
      (api-call admin-request {:method :post
                               :path (str "/api/v1/projects/" pid
                                          "/maintainers/user1@example.com")})
      (assert-created (mint! user1-request {:project-id pid :project-role "reader"}))
      (testing "but still may not grant admin, or mint elsewhere"
        (assert-forbidden (mint! user1-request {:project-id pid :project-role "reader"
                                                :grant-admin true}))
        (let [other (h/create-test-project admin-request "Other")]
          (assert-forbidden (mint! user1-request {:project-id other
                                                  :project-role "reader"})))))

    (testing "an admin may grant admin, and the redeemed account really is one"
      (let [code (-> (mint! admin-request {:grant-admin true}) :body :code)
            r (redeem! {:code code :email "boss@example.com" :password good-password})]
        (assert-ok r)
        (let [me (api-call admin-request {:method :get
                                          :path "/api/v1/users/boss@example.com"})]
          (is (true? (-> me :body :user/is-admin))))))))

(deftest mint-input-is-validated
  (let [pid (h/create-test-project admin-request "P")]
    (testing "a project grant needs both halves"
      (assert-bad-request (mint! admin-request {:project-id pid}))
      (assert-bad-request (mint! admin-request {:project-role "reader"})))
    (testing "the role must be a real one"
      (assert-bad-request (mint! admin-request {:project-id pid :project-role "overlord"})))
    (testing "an unknown project is a 404"
      (assert-not-found (mint! admin-request
                               {:project-id "01a03f68-0000-7000-8000-000000000000"
                                :project-role "reader"})))
    (testing "max-uses must be positive"
      (assert-bad-request (mint! admin-request {:project-id pid :project-role "reader"
                                                :max-uses 0})))))

(defn- assert-dead-and-anonymous
  "A redeem refused because the minter lost authority: 410, the same shape
  as a revoked or expired link, and nothing in the body names the minter or
  the project (the visitor holding the code has no account)."
  [r minter pid]
  (assert-status 410 r)
  (is (= "inactive" (-> r :body :status)))
  (let [msg (-> r :body :error)]
    (is (string? msg))
    (is (not (re-find (re-pattern (java.util.regex.Pattern/quote minter)) (pr-str (:body r)))))
    (when pid
      (is (not (re-find (re-pattern (str pid)) (pr-str (:body r))))))))

(deftest an-invite-dies-with-the-authority-behind-it
  (let [pid (h/create-test-project admin-request "P")]
    (api-call admin-request {:method :post
                             :path (str "/api/v1/projects/" pid
                                        "/maintainers/user1@example.com")})
    (let [resp (mint! user1-request {:project-id pid :project-role "writer"})
          code (-> resp :body :code)]
      (testing "the link works while the minter still maintains the project"
        (is (= "active" (-> (lookup! code) :body :status))))
      (api-call admin-request {:method :delete
                               :path (str "/api/v1/projects/" pid
                                          "/maintainers/user1@example.com")})
      (testing "once they are demoted the preview says the link no longer works"
        (let [pv (lookup! code)]
          (assert-ok pv)
          (is (= "inactive" (-> pv :body :status)))))
      (testing "and the project's maintainers see it in their list as such"
        (let [lr (api-call admin-request {:method :get
                                          :path (str "/api/v1/invites?project-id=" pid)})]
          (assert-ok lr)
          (is (= ["inactive"] (mapv :status (:entries (:body lr)))))))
      (testing "redeem refuses it without naming the minter or the project"
        (assert-dead-and-anonymous (redeem! {:code code :email "toolate@example.com"
                                             :password good-password})
                                   "user1@example.com" pid))
      (testing "and it works again when the minter is a maintainer again"
        (api-call admin-request {:method :post
                                 :path (str "/api/v1/projects/" pid
                                            "/maintainers/user1@example.com")})
        (is (= "active" (-> (lookup! code) :body :status)))
        (assert-ok (redeem! {:code code :email "intime@example.com"
                             :password good-password}))))))

(deftest a-deactivated-minters-invites-stop-working
  (let [pid (h/create-test-project admin-request "P")
        [minter minter-request] (throwaway-user! "doomed@example.com")]
    (api-call admin-request {:method :post
                             :path (str "/api/v1/projects/" pid "/maintainers/" minter)})
    (let [code (-> (mint! minter-request {:project-id pid :project-role "reader"}) :body :code)]
      (is (string? code))
      (api-call admin-request {:method :delete :path (str "/api/v1/users/" minter)})
      (is (= "inactive" (-> (lookup! code) :body :status)))
      (assert-dead-and-anonymous (redeem! {:code code :email "orphan@example.com"
                                           :password good-password})
                                 minter pid))))

(deftest a-demoted-admins-links-stop-working
  ;; Admin grants and password resets are admin-only, so an admin who loses
  ;; admin takes those links with them.
  (let [[admin2 admin2-request] (throwaway-user! "admin2@example.com")
        [target _] (throwaway-user! "forgetful2@example.com")]
    (assert-ok (api-call admin-request {:method :patch :path (str "/api/v1/users/" admin2)
                                        :body {:is-admin true}}))
    (let [reset-code (-> (mint! admin2-request {:target-user-id target}) :body :code)
          admin-code (-> (mint! admin2-request {:grant-admin true}) :body :code)]
      (is (= "active" (-> (lookup! reset-code) :body :status)))
      (is (= "active" (-> (lookup! admin-code) :body :status)))
      (assert-ok (api-call admin-request {:method :patch :path (str "/api/v1/users/" admin2)
                                          :body {:is-admin false}}))
      (is (= "inactive" (-> (lookup! reset-code) :body :status)))
      (is (= "inactive" (-> (lookup! admin-code) :body :status)))
      (assert-dead-and-anonymous (redeem! {:code reset-code :password "a-brand-new-password"})
                                 admin2 nil)
      (assert-dead-and-anonymous (redeem! {:code admin-code :email "upstart@example.com"
                                           :password good-password})
                                 admin2 nil)
      (is (= 200 (:status (login! target good-password)))))))

;; ---------------------------------------------------------------------------
;; listing
;; ---------------------------------------------------------------------------

(deftest listing-is-scoped
  (let [pid (h/create-test-project admin-request "P")]
    (api-call admin-request {:method :post
                             :path (str "/api/v1/projects/" pid
                                        "/maintainers/user1@example.com")})
    (mint! admin-request {:project-id pid :project-role "reader" :note "from admin"})
    (mint! user1-request {:project-id pid :project-role "reader" :note "from user1"})
    (testing "the bare listing shows only what you minted"
      (let [lr (api-call user1-request {:method :get :path "/api/v1/invites"})]
        (assert-ok lr)
        (is (= ["from user1"] (mapv :note (:entries (:body lr)))))))
    (testing "the project listing shows co-maintainers' links too"
      (let [lr (api-call user1-request {:method :get
                                        :path (str "/api/v1/invites?project-id=" pid)})]
        (assert-ok lr)
        (is (= #{"from admin" "from user1"} (set (mapv :note (:entries (:body lr))))))))
    (testing "a non-maintainer cannot read the project listing"
      (assert-forbidden (api-call user2-request
                                  {:method :get
                                   :path (str "/api/v1/invites?project-id=" pid)})))
    (testing "listing requires a login at all"
      (assert-status 401 (api-call anon-request {:method :get :path "/api/v1/invites"})))))

;; ---------------------------------------------------------------------------
;; password resets
;; ---------------------------------------------------------------------------

(deftest password-reset-links
  (let [[target target-request] (throwaway-user! "forgetful@example.com")
        resp (mint! admin-request {:target-user-id target})]
    (assert-created resp)
    (is (= "password-reset" (-> resp :body :kind)))
    (let [code (-> resp :body :code)]
      (testing "the preview names the account so the redeemer knows it's theirs"
        (let [pv (lookup! code)]
          (assert-ok pv)
          (is (= "password-reset" (-> pv :body :kind)))
          (is (= target (-> pv :body :email)))
          (is (nil? (-> pv :body :project-name)))))

      (testing "a short new password is refused and leaves the link usable"
        (assert-bad-request (redeem! {:code code :password "abc1234"}))
        (assert-bad-request (redeem! {:code code :password "        "}))
        (assert-ok (lookup! code)))

      (testing "redeeming sets the new password and returns a live session"
        (let [r (redeem! {:code code :password "brand-new-password"})]
          (assert-ok r)
          (is (= "password-reset" (-> r :body :kind)))
          (is (nil? (-> r :body :project-id)))
          (is (string? (-> r :body :token)))
          (is (= 200 (:status (login! target "brand-new-password"))))))

      (testing "the old password stops working"
        (is (= 401 (:status (login! target good-password)))))

      (testing "and every session the old password was protecting is dead"
        (assert-status 401 (api-call target-request {:method :get :path "/api/v1/invites"})))

      (testing "a reset link is single-use"
        (assert-status 410 (redeem! {:code code :password "yet-another-password"}))))))

(deftest a-reset-link-dies-if-the-target-is-deactivated
  ;; The target can be closed between minting and redemption. Without the
  ;; in-tx check the reset would "succeed" and hand back a token that
  ;; wrap-read-jwt rejects on the next request.
  (let [[target _] (throwaway-user! "closed@example.com")
        code (-> (mint! admin-request {:target-user-id target}) :body :code)]
    (api-call admin-request {:method :delete :path (str "/api/v1/users/" target)})
    (is (= "inactive" (-> (lookup! code) :body :status)) "the page does not offer the form")
    (is (= ["inactive"] (->> (api-call admin-request {:method :get :path "/api/v1/invites"})
                             :body :entries (filter #(= target (:target-user-id %))) (map :status))))
    (let [r (redeem! {:code code :password "a-brand-new-password"})]
      (assert-status 410 r)
      (is (= "inactive" (-> r :body :status)))
      (is (re-find #"deactivated" (-> r :body :error))))
    (testing "and works again once the account is reactivated"
      (api-call admin-request {:method :post :path (str "/api/v1/users/" target "/activate")})
      (assert-ok (redeem! {:code code :password "a-brand-new-password"}))
      (is (= 200 (:status (login! target "a-brand-new-password")))))))

(deftest a-reset-preview-names-the-account-by-email
  ;; The preview shows the address the redeemer will type into the login form
  ;; afterwards, which is the account's id — not their display name, which
  ;; they may have changed since and which answers the wrong question ("is
  ;; this the right account?").
  (let [[target _] (throwaway-user! "renamed@example.com")
        code (-> (mint! admin-request {:target-user-id target}) :body :code)]
    (assert-ok (api-call admin-request {:method :patch
                                        :path (str "/api/v1/users/" target)
                                        :body {:display-name "Someone Else"}}))
    (is (= target (-> (lookup! code) :body :email)))))

(deftest password-reset-links-grant-nothing-else
  (let [pid (h/create-test-project admin-request "P")]
    (testing "a reset cannot be combined with grants or made multi-use"
      (assert-bad-request (mint! admin-request {:target-user-id "user1@example.com"
                                                :grant-admin true}))
      (assert-bad-request (mint! admin-request {:target-user-id "user1@example.com"
                                                :project-id pid :project-role "reader"}))
      (assert-bad-request (mint! admin-request {:target-user-id "user1@example.com"
                                                :max-uses 5})))
    (testing "the target must exist and be active"
      (assert-not-found (mint! admin-request {:target-user-id "ghost@example.com"}))
      (let [[gone _] (throwaway-user! "gone@example.com")]
        (api-call admin-request {:method :delete :path (str "/api/v1/users/" gone)})
        ;; A reset link for a deactivated user would be a way to quietly
        ;; hand out a disabled account, so it is refused at mint time.
        (assert-bad-request (mint! admin-request {:target-user-id gone}))))))

;; ---------------------------------------------------------------------------
;; the credential itself never escapes
;; ---------------------------------------------------------------------------

(deftest the-code-is-never-stored-or-re-served
  (let [pid (h/create-test-project admin-request "P")
        resp (mint! admin-request {:project-id pid :project-role "reader"})
        code (-> resp :body :code)
        iid (-> resp :body :id)]
    (testing "the plaintext code is nowhere in the row"
      (let [row (plaid.sql.common/fetch-by-id db :invites iid)]
        (is (not= code (:code_hash row)))
        (is (= (invite/code-hash code) (:code_hash row)))
        (is (nil? (:code row)))))
    (testing "and the digest never reaches the audit log either"
      ;; The audit image is redacted on purpose: it is retained longer and
      ;; read by more people than the invite it describes.
      (let [images (->> (plaid.sql.common/q db {:select [:post_image]
                                                :from [:audit_writes]
                                                :where [:= :target_table "invites"]})
                        (map :post_image)
                        (clojure.string/join " "))]
        (is (seq images))
        (is (not (clojure.string/includes? images "code_hash")))
        (is (not (clojure.string/includes? images (invite/code-hash code))))))
    (testing "no read path serves the code back"
      (let [lr (api-call admin-request {:method :get :path "/api/v1/invites"})]
        (is (not (clojure.string/includes? (pr-str (:body lr)) code)))))))

;; ---------------------------------------------------------------------------
;; an existing account takes an invite (H1-3, Luke's ruling 2026-11-09)
;; ---------------------------------------------------------------------------

(defn- accept!
  [request-fn code]
  (api-call request-fn {:method :post :path "/api/v1/invites/accept" :body {:code code}}))

(defn- project-role-of [pid user-id]
  (let [p (:body (h/get-test-project admin-request pid))]
    (some (fn [[k role]] (when (some #{user-id} (k p)) role))
          [[:project/maintainers "maintainer"] [:project/writers "writer"] [:project/readers "reader"]])))

(deftest an-existing-account-joins-with-the-links-role
  (let [pid (h/create-test-project admin-request "Pear Stories")
        [me me-request] (throwaway-user! "asha@example.com")
        code (-> (mint! admin-request {:project-id pid :project-role "writer"}) :body :code)]
    (testing "a signed-out caller is refused"
      (assert-status 401 (api-call anon-request {:method :post :path "/api/v1/invites/accept"
                                                 :body {:code code}})))
    (testing "the account joins with the link's role"
      (let [r (accept! me-request code)]
        (assert-ok r)
        (is (= pid (-> r :body :project-id)))
        (is (= "writer" (-> r :body :project-role)))
        (is (true? (-> r :body :joined))))
      (is (= "writer" (project-role-of pid me))))
    (testing "and the link is used up, for a new person too"
      (is (= "used" (-> (lookup! code) :body :status)))
      (assert-status 410 (redeem! {:code code :email "late@example.com" :password good-password}))
      (let [[_ other-request] (throwaway-user! "bo@example.com")]
        (assert-status 410 (accept! other-request code))))))

(deftest accepting-is-checked-as-redemption-is
  (let [pid (h/create-test-project admin-request "P")
        [_ me-request] (throwaway-user! "chen@example.com")]
    (testing "an unknown code is a 404"
      (assert-not-found (accept! me-request "ZZZZZZZZ-ZZZZZZZZ-ZZZZZZZZ-ZZZZZZZZ")))
    (testing "a revoked link is a 410"
      (let [resp (mint! admin-request {:project-id pid :project-role "reader"})]
        (assert-no-content (api-call admin-request {:method :delete
                                                    :path (str "/api/v1/invites/" (-> resp :body :id))}))
        (let [r (accept! me-request (-> resp :body :code))]
          (assert-status 410 r)
          (is (= "revoked" (-> r :body :status))))))
    (testing "a link whose minter lost the authority is a 410"
      (api-call admin-request {:method :post :path (str "/api/v1/projects/" pid "/maintainers/user1@example.com")})
      (let [code (-> (mint! user1-request {:project-id pid :project-role "writer"}) :body :code)]
        (api-call admin-request {:method :delete :path (str "/api/v1/projects/" pid "/maintainers/user1@example.com")})
        (let [r (accept! me-request code)]
          (assert-status 410 r)
          (is (= "inactive" (-> r :body :status))))))
    (testing "an expired link is a 410"
      (let [resp (mint! admin-request {:project-id pid :project-role "writer"})]
        (plaid.sql.common/execute! db {:update :invites :set {:expires_at "2000-01-01T00:00:00Z"}
                                       :where [:= :id (-> resp :body :id)]})
        (assert-status 410 (accept! me-request (-> resp :body :code)))))
    (testing "a link that only makes a new account is a 400 and stays unspent"
      (doseq [body [{} {:grant-admin true :project-id pid :project-role "reader"}
                    {:target-user-id "chen@example.com"}]]
        (let [code (-> (mint! admin-request body) :body :code)]
          (assert-bad-request (accept! me-request code))
          (is (= "active" (-> (lookup! code) :body :status))))))
    (testing "a named API token cannot accept"
      (let [tok (-> (api-call me-request {:method :post :path "/api/v1/users/chen@example.com/tokens"
                                          :body {:name "svc"}})
                    :body :token)
            code (-> (mint! admin-request {:project-id pid :project-role "writer"}) :body :code)]
        (assert-forbidden (accept! (token-req-fn tok) code))
        (is (= "active" (-> (lookup! code) :body :status)))))))

(deftest a-link-never-lowers-a-role
  (let [pid (h/create-test-project admin-request "P")
        [me me-request] (throwaway-user! "dee@example.com")]
    (api-call admin-request {:method :post :path (str "/api/v1/projects/" pid "/maintainers/" me)})
    (let [code (-> (mint! admin-request {:project-id pid :project-role "reader"}) :body :code)
          r (accept! me-request code)]
      (assert-ok r)
      (is (false? (-> r :body :joined)))
      (is (= "maintainer" (-> r :body :project-role)))
      (is (= "maintainer" (project-role-of pid me)))
      (testing "and a link that gave nothing is not spent"
        (is (= "active" (-> (lookup! code) :body :status)))))
    (testing "a stronger role is taken"
      (let [[you you-request] (throwaway-user! "eve@example.com")]
        (api-call admin-request {:method :post :path (str "/api/v1/projects/" pid "/readers/" you)})
        (let [code (-> (mint! admin-request {:project-id pid :project-role "writer"}) :body :code)]
          (assert-ok (accept! you-request code))
          (is (= "writer" (project-role-of pid you))))))))

(deftest a-reset-link-ends-when-the-password-is-set-another-way
  (let [[target _] (throwaway-user! "twice@example.com")
        [bystander _] (throwaway-user! "bystander@example.com")
        reset-link! (fn [user-id] (:body (mint! admin-request {:target-user-id user-id})))
        status-of (fn [link] (-> (lookup! (:code link)) :body :status))
        one (reset-link! target)
        two (reset-link! target)
        theirs (reset-link! bystander)
        signup (:body (mint! admin-request {}))]
    (testing "through another link"
      (assert-ok (redeem! {:code (:code two) :password "from-the-second-link"}))
      (is (= "used" (status-of two)))
      (is (= "revoked" (status-of one)))
      (assert-status 410 (redeem! {:code (:code one) :password "from-the-first-link"}))
      (is (= 200 (:status (login! target "from-the-second-link")))))
    (testing "by an admin"
      (let [three (reset-link! target)]
        (assert-ok (api-call admin-request {:method :patch :path (str "/api/v1/users/" target)
                                            :body {:display-name "Twice"}}))
        (is (= "active" (status-of three)) "a new name leaves the link alone")
        (assert-ok (api-call admin-request {:method :patch :path (str "/api/v1/users/" target)
                                            :body {:password "set-by-an-admin"}}))
        (is (= "revoked" (status-of three)))
        (testing "and the audit log says so, without the code's digest"
          (let [images (keep :post_image (psc/q db {:select [:post_image] :from [:audit_writes]
                                                    :where [:and [:= :target_table "invites"]
                                                            [:= :target_id (str (:id three))]]}))]
            (is (= 2 (count images)))
            (is (some #(clojure.string/includes? % "revoked_at") images))
            (is (not-any? #(clojure.string/includes? % "code_hash") images))))))
    (testing "other accounts' links and signup links stay"
      (is (= "active" (status-of theirs)))
      (is (= "active" (status-of signup))))))

(deftest a-password-set-through-a-reset-link-signs-in-at-once
  (rl/reset-all!)
  (let [[target _] (throwaway-user! "locked@example.com")
        code (-> (mint! admin-request {:target-user-id target}) :body :code)]
    (dotimes [_ 10] (login! target "not-the-password"))
    (rl/record-failure! {:remote-addr "10.0.0.9"} "someone-else@example.com")
    (is (= 429 (:status (login! target good-password))))
    (testing "a refused password lifts nothing and spends nothing"
      (assert-bad-request (redeem! {:code code :password "short"}))
      (is (= "active" (-> (lookup! code) :body :status)))
      (is (= 429 (:status (login! target good-password)))))
    (assert-ok (redeem! {:code code :password "from-the-reset-link"}))
    (is (= 200 (:status (login! target "from-the-reset-link"))))
    (is (= ["someone-else@example.com"] (map :user-id (:logins (rl/snapshot))))))
  (rl/reset-all!))
