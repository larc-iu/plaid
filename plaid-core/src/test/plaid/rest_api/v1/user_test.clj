(ns plaid.rest-api.v1.user-test
  (:require [clojure.test :refer :all]
            [clojure.string]
            [ring.mock.request :as mock]
            [plaid.rest-api.v1.rate-limit :as rl]
            [plaid.sql.common]
            [plaid.sql.operation]
            [plaid.sql.user :as user]
            [plaid.fixtures :refer [db
                                    with-db
                                    with-mount-states
                                    with-rest-handler
                                    rest-handler
                                    with-admin
                                    admin-token
                                    admin-request
                                    with-test-users
                                    user1-request with-clean-db]]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

(defn parse-response-body [response]
  (read-string (slurp (:body response))))

(deftest user-endpoints
  (testing "User creation and retrieval"
    (testing "Create user succeeds"
      (let [req (-> (admin-request :post "/api/v1/users")
                    (mock/json-body {:email "a@b.com" :password "fake-password" :is-admin true}))
            resp (rest-handler req)]
        (is (= (:status resp) 201))
        (is (= (parse-response-body resp) {:id "a@b.com"}))))

    (testing "Get user by ID succeeds"
      (let [req (admin-request :get "/api/v1/users/a@b.com")
            resp (rest-handler req)
            body (parse-response-body resp)]
        (is (= (:status resp) 200))
        (is (= body
               {:user/id               "a@b.com"
                ;; No display name supplied at creation -> the local part.
                :user/display-name     "a"
                :user/is-admin         true
                :user/deactivated-at   nil
                :user/avatar-hash      nil}))))

    (testing "Get non-existent user fails"
      (let [req (admin-request :get "/api/v1/users/nonexistent")
            resp (rest-handler req)
            body (parse-response-body resp)]
        (is (= (:status resp) 404))
        (is (= body {:error "User not found"}))))

    (testing "List all users"
      ;; GET /users returns the uniform {:entries :next-cursor} pagination
      ;; envelope (admin-only, task #95 + #99).
      (let [req (admin-request :get "/api/v1/users")
            resp (rest-handler req)
            body (parse-response-body resp)]
        (is (= (:status resp) 200))
        (is (contains? body :entries))
        (is (contains? body :next-cursor))
        (is (some #(= (:user/id %) "a@b.com") (:entries body)))))

    #_(testing "Patch on password works"
        (let [req (-> (admin-request :patch "/api/v1/users/a@b.com")
                      (mock/json-body {:password "new-password123"}))
              resp (rest-handler req)
              body (parse-response-body resp)]
          (is (= 1 (:user/password-changes body)))))

    (testing "Delete (= deactivate) user succeeds"
      (let [req (admin-request :delete "/api/v1/users/a@b.com")
            resp (rest-handler req)]
        (is (= (:status resp) 204)))

      (testing "User is deactivated, not deleted — still visible with deactivated-at"
        (let [req (admin-request :get "/api/v1/users/a@b.com")
              resp (rest-handler req)
              body (parse-response-body resp)]
          (is (= (:status resp) 200))
          (is (string? (:user/deactivated-at body)))))))

  (testing "Authentication"
    (testing "Create test user for login"
      (let [req (-> (admin-request :post "/api/v1/users")
                    (mock/json-body {:email "test@example.com" :password "test1234" :is-admin false}))
            resp (rest-handler req)]
        (is (= (:status resp) 201))))

    (testing "Login succeeds with correct credentials"
      (let [req (-> (admin-request :post "/api/v1/login")
                    (mock/json-body {:user-id "test@example.com" :password "test1234"}))
            resp (rest-handler req)
            body (parse-response-body resp)]
        (is (= (:status resp) 200))
        (is (contains? body :token))))

    (testing "Login fails with incorrect password"
      (let [req (-> (admin-request :post "/api/v1/login")
                    (mock/json-body {:user-id "test@example.com" :password "wrong-password"}))
            resp (rest-handler req)
            body (parse-response-body resp)]
        (is (= (:status resp) 401))
        ;; Generic message in both branches to avoid user-enumeration.
        (is (= body {:error "Invalid credentials"}))))

    (testing "Login fails with non-existent user"
      (let [req (-> (admin-request :post "/api/v1/login")
                    (mock/json-body {:user-id "nonexistent@example.com" :password "test1234"}))
            resp (rest-handler req)
            body (parse-response-body resp)]
        (is (= (:status resp) 401))
        ;; Same generic message — must not leak that the user doesn't exist.
        (is (= body {:error "Invalid credentials"}))))))

(deftest user-ids-must-be-email-addresses
  ;; A user's ID IS their email address instance-wide. One rule, enforced at
  ;; the single chokepoint every account-creating path goes through
  ;; (`plaid.sql.user/assert-valid-email!`); invite redemption is exercised in
  ;; invite-test.
  (let [create (fn [email]
                 (rest-handler (-> (admin-request :post "/api/v1/users")
                                   (mock/json-body {:email email
                                                    :password "correcthorsebatterystaple"
                                                    :is-admin false}))))]

    (testing "a bare name is refused at creation"
      (doseq [bad ["jsmith" "has space@example.com" "no@dot" "@example.com" "trailing@"]]
        ;; `parse-response-body` slurps the body stream, so read it ONCE.
        (let [resp (create bad)
              body (parse-response-body resp)]
          (is (= 400 (:status resp)) (str "expected 400 for " (pr-str bad)))
          (is (re-find #"email" (:error body))
              (str "error should name the rule, got: " (pr-str body))))))

    (testing "an email address is accepted"
      (is (= 201 (:status (create "valid.user+tag@example.co.uk")))))))

(deftest display-names-are-the-only-mutable-label
  ;; The email/ID is what `POST /login` authenticates against, so nothing may
  ;; rewrite it — a PATCH that tried would lock the user out of their own
  ;; account. The display name is the label that CAN change.
  (let [create (fn [email body]
                 (rest-handler (-> (admin-request :post "/api/v1/users")
                                   (mock/json-body (clojure.core/merge
                                                    {:email email
                                                     :password "correcthorsebatterystaple"
                                                     :is-admin false}
                                                    body)))))
        patch  (fn [id body]
                 (rest-handler (-> (admin-request :patch (str "/api/v1/users/" id))
                                   (mock/json-body body))))
        fetch  (fn [id] (parse-response-body
                         (rest-handler (admin-request :get (str "/api/v1/users/" id)))))]

    (testing "creation defaults the display name to the email's local part"
      (is (= 201 (:status (create "nomen@example.com" {}))))
      (is (= "nomen" (:user/display-name (fetch "nomen@example.com")))))

    (testing "creation accepts an explicit display name"
      (is (= 201 (:status (create "explicit@example.com" {:display-name "Ada Lovelace"}))))
      (is (= "Ada Lovelace" (:user/display-name (fetch "explicit@example.com")))))

    (testing "the display name can be changed, and need not look like an email"
      (is (= 200 (:status (patch "nomen@example.com" {:display-name "Grace Hopper"}))))
      (is (= "Grace Hopper" (:user/display-name (fetch "nomen@example.com")))))

    (testing "a blank display name is refused"
      (is (= 400 (:status (patch "nomen@example.com" {:display-name "   "}))))
      (is (= "Grace Hopper" (:user/display-name (fetch "nomen@example.com")))))

    (testing "display names need not be unique"
      (is (= 200 (:status (patch "explicit@example.com" {:display-name "Grace Hopper"}))))
      (is (= "Grace Hopper" (:user/display-name (fetch "explicit@example.com")))))

    (testing "the ID/email is not a PATCHable field, and the account keeps it"
      ;; The body schema has no such field, and reitit's coercion strips what
      ;; it does not declare, so an attempt to sneak one in is a no-op rather
      ;; than a rename. This is the actual regression: the address the user
      ;; logs in with must survive anything the profile form can send.
      (doseq [body [{:email "elsewhere@example.com"}
                    {:username "elsewhere@example.com"}
                    {:id "elsewhere@example.com"}
                    {:user/id "elsewhere@example.com"}]]
        (patch "nomen@example.com" body)
        (is (= "nomen@example.com" (:user/id (fetch "nomen@example.com")))
            (str "id survives PATCH " (pr-str body)))
        (is (= 404 (:status (rest-handler (admin-request :get "/api/v1/users/elsewhere@example.com"))))
            (str "no account appeared at the address in " (pr-str body))))

      (testing "and the original address still logs in"
        (let [resp (rest-handler (-> (mock/request :post "/api/v1/login")
                                     (mock/header "accept" "application/edn")
                                     (mock/json-body {:user-id "nomen@example.com"
                                                      :password "correcthorsebatterystaple"})))]
          (is (= 200 (:status resp)))
          (is (string? (:token (parse-response-body resp)))))))))

(deftest user-deactivation-lifecycle
  ;; Users are never hard-deleted (operations.user_id / token_id FKs +
  ;; audit attribution must survive). DELETE deactivates; POST
  ;; /users/:id/activate restores login only. Before this, DELETE
  ;; hard-deleted the row and 500'd on the operations FK for any user
  ;; with write history.
  (let [login (fn [user pass]
                (rest-handler (-> (mock/request :post "/api/v1/login")
                                  (mock/header "accept" "application/edn")
                                  (mock/json-body {:user-id user :password pass}))))
        bearer-get (fn [token path]
                     (rest-handler (-> (mock/request :get path)
                                       (mock/header "accept" "application/edn")
                                       (mock/header "authorization" (str "Bearer " token)))))
        _ (is (= 201 (:status (rest-handler (-> (admin-request :post "/api/v1/users")
                                                (mock/json-body {:email "deact@example.com"
                                                                 :password "hunter22"
                                                                 :is-admin false}))))))
        token (-> (login "deact@example.com" "hunter22") parse-response-body :token)
        api-tok (-> (rest-handler (-> (mock/request :post "/api/v1/users/deact@example.com/tokens")
                                      (mock/header "accept" "application/edn")
                                      (mock/json-body {:name "svc"})
                                      (mock/header "authorization" (str "Bearer " token))))
                    parse-response-body
                    :token)]
    (is (string? token) "user can log in before deactivation")
    (is (= 200 (:status (bearer-get token "/api/v1/users/deact@example.com")))
        "session token works before deactivation")
    (is (= 200 (:status (bearer-get api-tok "/api/v1/users/deact@example.com")))
        "API token works before deactivation")

    (testing "deactivation rejects logins, kills live tokens, stays visible"
      (is (= 204 (:status (rest-handler (admin-request :delete "/api/v1/users/deact@example.com")))))
      (let [resp (login "deact@example.com" "hunter22")]
        (is (= 403 (:status resp)) "login with the right password rejected after deactivation")
        (is (= {:error "This account is deactivated." :deactivated true} (parse-response-body resp))
            "the right password learns the account is deactivated, so no password reset is tried"))
      (let [resp (login "deact@example.com" "wrong-password")]
        (is (= 401 (:status resp)))
        (is (= {:error "Invalid credentials"} (parse-response-body resp))
            "a wrong password reads as for an active account or none: nothing learned without the password"))
      (is (= 401 (:status (bearer-get token "/api/v1/users/deact@example.com")))
          "pre-deactivation session token is dead immediately")
      (is (= 401 (:status (bearer-get api-tok "/api/v1/users/deact@example.com")))
          "API token is dead too (revoked by deactivation)")
      (let [body (parse-response-body (rest-handler (admin-request :get "/api/v1/users")))]
        (is (some #(and (= "deact@example.com" (:user/id %))
                        (string? (:user/deactivated-at %)))
                  (:entries body))
            "deactivated user remains listed, flagged with deactivated-at"))
      (is (= 400 (:status (rest-handler (admin-request :delete "/api/v1/users/deact@example.com"))))
          "double deactivation is a structured 400"))

    (testing "reactivation restores login only"
      (let [resp (rest-handler (admin-request :post "/api/v1/users/deact@example.com/activate"))
            body (parse-response-body resp)]
        (is (= 200 (:status resp)))
        (is (nil? (:user/deactivated-at body)) "deactivated-at cleared"))
      (is (= 200 (:status (login "deact@example.com" "hunter22")))
          "login works again with the same password")
      (is (= 401 (:status (bearer-get token "/api/v1/users/deact@example.com")))
          "the OLD token stays dead (password_changes is monotonic)")
      (is (= 401 (:status (bearer-get api-tok "/api/v1/users/deact@example.com")))
          "API tokens were REVOKED at deactivation, not suspended — reactivation does not resurrect them")
      (is (= 400 (:status (rest-handler (admin-request :post "/api/v1/users/deact@example.com/activate"))))
          "activating an active user is a structured 400"))

    (testing "non-admins can do neither"
      (is (= 403 (:status (rest-handler (user1-request :delete "/api/v1/users/deact@example.com")))))
      (is (= 403 (:status (rest-handler (user1-request :post "/api/v1/users/deact@example.com/activate"))))))

    (testing "the last-admin guard holds"
      ;; admin@example.com (the fixture admin) is the only admin here.
      (let [resp (rest-handler (admin-request :delete "/api/v1/users/admin@example.com"))]
        (is (= 400 (:status resp)))
        (is (re-find #"last admin" (:error (parse-response-body resp))))))

    (testing "the sole-maintainer guard names the projects, not their ids"
      (let [create #(parse-response-body
                     (rest-handler (-> (user1-request :post "/api/v1/projects")
                                       (mock/json-body {:name %}))))
            _ (create "Zapotec texts")
            _ (create "Ainu songs")
            resp (rest-handler (admin-request :delete "/api/v1/users/user1@example.com"))]
        (is (= 400 (:status resp)))
        (is (= "Cannot deactivate user1@example.com: they are the only maintainer of \"Ainu songs\", \"Zapotec texts\"."
               (:error (parse-response-body resp))))))))

(deftest user-list-search-and-auth
  ;; The roster list/search (GET /users) is admin-OR-maintainer only, with a
  ;; `?q=` filter used by the project-permissions UI. It matches display name
  ;; OR email, because the searcher may only know one of the two.
  (testing "?q= filters on the email (case-insensitive substring)"
    (doseq [u ["alice@example.com" "bob@example.com"]]
      (rest-handler (-> (admin-request :post "/api/v1/users")
                        (mock/json-body {:email u :password "password1" :is-admin false}))))
    (let [resp (rest-handler (admin-request :get "/api/v1/users?q=ALIC"))
          body (parse-response-body resp)
          ids (set (map :user/id (:entries body)))]
      (is (= 200 (:status resp)))
      (is (contains? ids "alice@example.com"))
      (is (not (contains? ids "bob@example.com")))))

  (testing "?q= also matches the display name"
    (rest-handler (-> (admin-request :post "/api/v1/users")
                      (mock/json-body {:email "cdarwin@example.com" :password "password1"
                                       :is-admin false :display-name "Charles Darwin"})))
    (let [body (parse-response-body (rest-handler (admin-request :get "/api/v1/users?q=darwin")))
          ids (set (map :user/id (:entries body)))]
      (is (contains? ids "cdarwin@example.com"))
      (is (not (contains? ids "bob@example.com")))))

  ;; H36: "c" matched every account by its ".com", and so added the wrong one.
  (testing "?q= matches an email only from its start, or anywhere with an @ in it"
    (rest-handler (-> (admin-request :post "/api/v1/users")
                      (mock/json-body {:email "reader_1@x.com" :password "password1"
                                       :is-admin false :display-name "Rea Der"})))
    (let [ids-for (fn [q] (->> (rest-handler (admin-request :get (str "/api/v1/users?q=" q)))
                               parse-response-body :entries (map :user/id) set))]
      (is (not (contains? (ids-for "co") "alice@example.com")) "not by its .com")
      (is (not (contains? (ids-for "co") "bob@example.com")))
      (is (not (contains? (ids-for "c") "bob@example.com")))
      (is (contains? (ids-for "c") "cdarwin@example.com") "by the start of the email and the name")
      (is (contains? (ids-for "ali") "alice@example.com") "by the start of the email")
      (is (not (contains? (ids-for "example") "alice@example.com")) "not by the middle")
      (is (contains? (ids-for "%40example") "alice@example.com") "anywhere with an @")
      (is (contains? (ids-for "e%40example.com") "alice@example.com"))
      (is (contains? (ids-for "der") "reader_1@x.com") "by the name, anywhere in it")
      (is (contains? (ids-for "reader_") "reader_1@x.com"))
      (is (not (contains? (ids-for "readerx") "reader_1@x.com")) "_ is not a wildcard")
      (is (empty? (ids-for "%25")) "% is not a wildcard")))

  ;; H2-11-1: SQLite's lower() folds ASCII only, so a name whose capital was not
  ;; ASCII was found by no search that held that capital.
  (testing "?q= matches a display name in any script and either composition"
    (doseq [[email name] [["elodie@example.com" "Élodie Ünal"]
                          ["aleksei@example.com" "Алексей Смирнов"]
                          ["eleni@example.com" "Ελένη Παπαδοπούλου"]
                          ;; stored decomposed: o + combining diaeresis
                          ["ozturk@example.com" (str "O" (char 0x308) "ztu" (char 0x308) "rk Çelik")]]]
      (rest-handler (-> (admin-request :post "/api/v1/users")
                        (mock/json-body {:email email :password "password1"
                                         :is-admin false :display-name name}))))
    (let [ids-for (fn [q] (->> (rest-handler (admin-request :get (str "/api/v1/users?q="
                                                                      (java.net.URLEncoder/encode ^String q "UTF-8"))))
                               parse-response-body :entries (map :user/id) set))]
      (doseq [[q email] [["Élodie" "elodie@example.com"] ["élodie" "elodie@example.com"]
                         ["ÉLODIE" "elodie@example.com"] ["Ünal" "elodie@example.com"]
                         ["Алексей" "aleksei@example.com"] ["смирнов" "aleksei@example.com"]
                         ["Ελένη" "eleni@example.com"] ["ΕΛΈΝΗ" "eleni@example.com"]
                         ["Öztürk" "ozturk@example.com"] ["çelik" "ozturk@example.com"]]]
        (is (contains? (ids-for q) email) q))
      (is (not (contains? (ids-for "Ünal") "aleksei@example.com")))))

  (testing "a non-admin, non-maintainer may NOT list users (403)"
    (let [resp (rest-handler (user1-request :get "/api/v1/users"))]
      (is (= 403 (:status resp)))
      (is (= "Listing users requires admin or project-maintainer privileges."
             (:error (parse-response-body resp))))))

  (testing "once user1 maintains a project, they MAY list users (200)"
    (let [created (rest-handler (-> (user1-request :post "/api/v1/projects")
                                    (mock/json-body {:name "user1 project"})))]
      (is (= 201 (:status created)))
      (let [resp (rest-handler (user1-request :get "/api/v1/users"))]
        (is (= 200 (:status resp)))))))

(deftest a-short-password-is-refused
  (testing "creating an account with a password under eight characters is a 400 that says why"
    (let [resp (rest-handler (-> (admin-request :post "/api/v1/users")
                                 (mock/json-body {:email "short@b.com" :password "abc1234" :is-admin false})))]
      (is (= 400 (:status resp)))
      (is (clojure.string/includes? (:error (parse-response-body resp)) "at least 8 characters"))
      (is (= 404 (:status (rest-handler (admin-request :get "/api/v1/users/short@b.com"))))))
    (let [resp (rest-handler (-> (admin-request :post "/api/v1/users")
                                 (mock/json-body {:email "blank@b.com" :password "        " :is-admin false})))]
      (is (= 400 (:status resp)) "eight spaces are not a password")
      (is (= 404 (:status (rest-handler (admin-request :get "/api/v1/users/blank@b.com")))))))

  (testing "eight characters is enough"
    (let [resp (rest-handler (-> (admin-request :post "/api/v1/users")
                                 (mock/json-body {:email "eight@b.com" :password "abc12345" :is-admin false})))]
      (is (= 201 (:status resp)))))

  (testing "changing a password to a short one is refused, for an admin and for yourself"
    (let [resp (rest-handler (-> (admin-request :patch "/api/v1/users/eight@b.com")
                                 (mock/json-body {:password "abc1234"})))]
      (is (= 400 (:status resp)))
      (is (clojure.string/includes? (:error (parse-response-body resp)) "at least 8 characters")))
    ;; A throwaway account: a change that wrongly went through would bump
    ;; the standing user1's password counter and end its session for every
    ;; later test.
    (let [token (-> (rest-handler (-> (mock/request :post "/api/v1/login")
                                      (mock/header "accept" "application/edn")
                                      (mock/json-body {:user-id "eight@b.com" :password "abc12345"})))
                    :body slurp read-string :token)
          self-patch (fn [password]
                       (rest-handler (-> (mock/request :patch "/api/v1/users/eight@b.com")
                                         (mock/header "accept" "application/edn")
                                         (mock/header "Authorization" (str "Bearer " token))
                                         (mock/json-body {:password password :current-password "abc12345"}))))]
      (is (string? token))
      (is (= 400 (:status (self-patch "abc1234"))))
      (is (= 400 (:status (self-patch ""))))
      (is (= 400 (:status (self-patch "        "))))
      (is (= 400 (:status (rest-handler (-> (admin-request :patch "/api/v1/users/eight@b.com")
                                            (mock/json-body {:password "\t\t\t\t\t\t\t\t"})))))
          "an admin cannot set one either")))

  (testing "someone else's short password change is still a 403, not a 400"
    (let [resp (rest-handler (-> (user1-request :patch "/api/v1/users/eight@b.com")
                                 (mock/json-body {:password "abc"})))]
      (is (= 403 (:status resp)))))

  (testing "a PATCH that leaves the password alone is not checked"
    (let [resp (rest-handler (-> (admin-request :patch "/api/v1/users/eight@b.com")
                                 (mock/json-body {:display-name "Eight"})))]
      (is (= 200 (:status resp))))))

(deftest the-password-minimum-holds-below-the-routes
  ;; The first admin is created at startup straight through `user/create`,
  ;; with no route in front of it.
  (testing "the bootstrap path refuses a short password"
    (let [result (user/create db "boot@b.com" true "abc1234" nil)]
      (is (false? (:success result)))
      (is (= 400 (:code result)))
      (is (nil? (user/get db "boot@b.com")))))

  (testing "a password of only whitespace is refused however long it is"
    (let [result (user/create db "blank-boot@b.com" true "        " nil)]
      (is (false? (:success result)))
      (is (= 400 (:code result)))
      (is (nil? (user/get db "blank-boot@b.com")))))

  (testing "an account whose password predates the minimum still logs in"
    (with-redefs [user/min-password-length 1]
      (is (:success (user/create db "old@b.com" false "abc" nil))))
    (let [resp (rest-handler (-> (mock/request :post "/api/v1/login")
                                 (mock/header "accept" "application/edn")
                                 (mock/json-body {:user-id "old@b.com" :password "abc"})))]
      (is (= 200 (:status resp))))))

(deftest the-password-hash-never-reaches-the-audit-log
  ;; The audit log is read by more people and kept longer than the account.
  ;; Every write path to `password_hash` (create, a PATCH of the password, the
  ;; in-transaction reset that invites use) records an image without it.
  (let [images (fn []
                 (->> (plaid.sql.common/q db {:select [:post_image]
                                              :from [:audit_writes]
                                              :where [:= :target_table "users"]})
                      (keep :post_image)))]
    (is (= 201 (:status (rest-handler (-> (admin-request :post "/api/v1/users")
                                          (mock/json-body {:email "hash@b.com" :password "first-pass"
                                                           :is-admin false}))))))
    (is (= 200 (:status (rest-handler (-> (admin-request :patch "/api/v1/users/hash@b.com")
                                          (mock/json-body {:password "second-pass"}))))))
    (is (:success
         (plaid.sql.operation/submit-operation! [tx db {:type :user/update :project nil :document nil
                                                        :description "reset" :user "hash@b.com"}]
                                                (user/set-password-in-tx! tx "hash@b.com" "third-pass"))))
    (let [stored (:password_hash (plaid.sql.common/fetch-by-id db :users :id "hash@b.com"))
          all (clojure.string/join " " (images))]
      (is (string? stored))
      (is (<= 3 (count (filter #(clojure.string/includes? % "hash@b.com") (images))))
          "create, PATCH and reset each still record an image")
      (is (not (clojure.string/includes? all "password_hash")))
      (is (not (clojure.string/includes? all stored)))
      (is (clojure.string/includes? all "password_changes")
          "the rest of the row is still recorded"))))

(deftest the-first-admin-is-put-down-as-creating-their-own-account
  ;; Created at startup by no one, the first admin's account would read in a
  ;; new server's activity as an operation older than accounts.
  (is (:success (user/create db "first@b.com" true "first-pass" nil)))
  (is (= "first@b.com"
         (:user_id (plaid.sql.common/q1 db {:select [:user_id] :from [:operations]
                                            :where [:= :description "Create user first@b.com"]}))))
  (testing "an account an admin creates stays theirs"
    (is (:success (user/create db "second@b.com" false "second-pass" "first@b.com")))
    (is (= "first@b.com"
           (:user_id (plaid.sql.common/q1 db {:select [:user_id] :from [:operations]
                                              :where [:= :description "Create user second@b.com"]}))))))

(defn- login-token [id password]
  (some-> (rest-handler (-> (mock/request :post "/api/v1/login")
                            (mock/header "accept" "application/edn")
                            (mock/json-body {:user-id id :password password})))
          :body slurp read-string :token))

(defn- token-patch [token id body]
  (rest-handler (-> (mock/request :patch (str "/api/v1/users/" id))
                    (mock/header "accept" "application/edn")
                    (mock/header "Authorization" (str "Bearer " token))
                    (mock/json-body body))))

(deftest changing-your-own-password-needs-the-current-one
  ;; H1-1: the Profile page asked for the current password and the server never
  ;; checked it, so an open session could take the account over.
  (doseq [[id admin?] [["self@b.com" false] ["selfadmin@b.com" true]]]
    (is (= 201 (:status (rest-handler (-> (admin-request :post "/api/v1/users")
                                          (mock/json-body {:email id :password "first-pass" :is-admin admin?}))))))
    (let [token (login-token id "first-pass")]
      (testing (str id ": no current password is a 403 and the password stays")
        (let [resp (token-patch token id {:password "second-pass"})]
          (is (= 403 (:status resp)))
          (is (= "Enter your current password" (:error (parse-response-body resp)))))
        (is (string? (login-token id "first-pass"))))
      (testing (str id ": a wrong current password is a 403 and the password stays")
        (let [resp (token-patch token id {:password "second-pass" :current-password "not-it-at-all"})]
          (is (= 403 (:status resp)))
          (is (= "Current password is incorrect" (:error (parse-response-body resp)))))
        (is (string? (login-token id "first-pass")))
        (is (nil? (login-token id "second-pass"))))
      (testing (str id ": a display name change alone needs no password")
        (is (= 200 (:status (token-patch token id {:display-name "Self"})))))
      (testing (str id ": the right current password changes it")
        (is (= 200 (:status (token-patch token id {:password "second-pass" :current-password "first-pass"}))))
        (is (string? (login-token id "second-pass")))
        (is (nil? (login-token id "first-pass"))))))
  (testing "an admin sets someone else's password with no current password"
    (is (= 200 (:status (rest-handler (-> (admin-request :patch "/api/v1/users/self@b.com")
                                          (mock/json-body {:password "third-pass"}))))))
    (is (string? (login-token "self@b.com" "third-pass"))))
  (testing "wrong guesses count against the sign-in limit"
    (let [token (login-token "self@b.com" "third-pass")
          statuses (mapv (fn [_] (:status (token-patch token "self@b.com" {:password "fourth-pass"
                                                                           :current-password "guess-guess"})))
                         (range 12))]
      (is (= 403 (first statuses)))
      (is (= 429 (last statuses))))))

(deftest a-deactivated-admin-is-not-another-admin
  (let [other "second-admin@b.com"
        call (fn [method path body]
               (rest-handler (cond-> (admin-request method path) body (mock/json-body body))))
        other-path (str "/api/v1/users/" other)
        last-admin? (fn [resp]
                      (and (= 400 (:status resp))
                           (some? (re-find #"last admin" (:error (parse-response-body resp))))))]
    (is (= 201 (:status (call :post "/api/v1/users" {:email other :password "first-pass" :is-admin true}))))
    (is (= 204 (:status (call :delete other-path nil))))
    (testing "the one admin who can sign in can be neither demoted nor deactivated"
      (is (last-admin? (call :patch "/api/v1/users/admin@example.com" {:is-admin false})))
      (is (last-admin? (call :delete "/api/v1/users/admin@example.com" nil)))
      (is (true? (:user/is-admin (user/get db "admin@example.com")))))
    (testing "the deactivated one can still be demoted"
      (is (= 200 (:status (call :patch other-path {:is-admin false}))))
      (is (false? (:user/is-admin (user/get db other)))))))

(deftest a-password-an-admin-sets-signs-in-at-once
  (let [id "locked-out@b.com"
        sign-in (fn [password]
                  (:status (rest-handler (-> (mock/request :post "/api/v1/login")
                                             (mock/header "accept" "application/edn")
                                             (mock/json-body {:user-id id :password password})))))]
    (rl/reset-all!)
    (is (= 201 (:status (rest-handler (-> (admin-request :post "/api/v1/users")
                                          (mock/json-body {:email id :password "first-pass" :is-admin false}))))))
    (dotimes [_ 10] (sign-in "not-the-password"))
    (rl/record-failure! {:remote-addr "10.0.0.9"} "someone-else@b.com")
    (is (= 429 (sign-in "first-pass")))
    (testing "a new name does not lift the limit"
      (is (= 200 (:status (rest-handler (-> (admin-request :patch (str "/api/v1/users/" id))
                                            (mock/json-body {:display-name "Locked"}))))))
      (is (= 429 (sign-in "first-pass"))))
    (testing "a new password does, for that account alone"
      (is (= 200 (:status (rest-handler (-> (admin-request :patch (str "/api/v1/users/" id))
                                            (mock/json-body {:password "second-pass"}))))))
      (is (= 200 (sign-in "second-pass")))
      (is (= ["someone-else@b.com"] (map :user-id (:logins (rl/snapshot)))))
      (is (= #{10 1} (set (map :failures (:ips (rl/snapshot))))) "the addresses keep their counts"))
    (rl/reset-all!)))
