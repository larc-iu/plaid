(ns plaid.rest-api.v1.last-seen-test
  "An admin's list of accounts gives each one's `last-seen-at`, the time of
  the last request signed with the user's own session or named API token
  (`plaid.sql.last-seen`). A delegated token's request is a service at work
  and does not count. The time is held in memory and written at most once a
  minute, so a request writes nothing itself. No one but an admin reads it,
  and the audit log never records it."
  (:require [buddy.sign.jwt :as jwt]
            [clojure.string :as str]
            [clojure.test :refer [deftest is testing use-fixtures]]
            [plaid.fixtures :as fix :refer [with-db with-mount-states with-clean-db
                                            with-rest-handler with-admin with-test-users
                                            api-call admin-request user1-request]]
            [plaid.rest-api.v1.auth :as auth]
            [plaid.rest-api.v1.job-helpers :as jh]
            [plaid.sql.common :as psc]
            [plaid.sql.last-seen :as last-seen]
            [plaid.test-helpers :as h]
            [ring.mock.request :as mock]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

(defn- as [token]
  (fn [method path]
    (-> (mock/request method path)
        (mock/header "accept" "application/edn")
        (mock/header "Authorization" (str "Bearer " token)))))

(defn- listed
  "The entries of GET /users as `who` reads them."
  [who]
  (let [r (api-call who {:method :get :path "/api/v1/users"})]
    (is (= 200 (:status r)))
    (:entries (:body r))))

(defn- seen-at
  "`user-id`'s last-seen-at in the admin's list."
  [user-id]
  (:user/last-seen-at (first (filter #(= user-id (:user/id %)) (listed admin-request)))))

(defn- stored [user-id]
  (:last_seen_at (psc/q1 fix/db {:select [:last_seen_at] :from [:users] :where [:= :id user-id]})))

(defn- ping! [who]
  (api-call who {:method :get :path "/api/v1/projects"}))

(deftest a-request-sets-the-time
  (testing "an account that has made no request has none"
    (is (nil? (seen-at "user2@example.com"))))
  (testing "a request signed in sets it"
    (let [before (psc/now-iso)]
      (ping! user1-request)
      (let [t (seen-at "user1@example.com")]
        (is (string? t))
        (is (not (neg? (compare t before)))))))
  (testing "so does one with the user's own named API token"
    (let [named (auth/issue-api-token! fix/db "fake-secret" "user2@example.com" "script" "user2@example.com")]
      (ping! (as (:token named)))
      (is (string? (seen-at "user2@example.com")))))
  (testing "the admin's own read counts as a request"
    (is (string? (seen-at "admin@example.com")))))

(deftest a-delegated-request-does-not-count
  (let [p (h/create-test-project admin-request "Seen P")
        _ (api-call admin-request {:method :post :path (str "/api/v1/projects/" p "/writers/user1@example.com")})
        delegated (auth/issue-delegated-token! fix/db "fake-secret" "user1@example.com" [p])]
    (is (= 200 (:status (api-call (as delegated) {:method :get :path (str "/api/v1/projects/" p)}))))
    (is (nil? (seen-at "user1@example.com")))))

(deftest only-an-admin-reads-it
  ;; user1 maintains a project, so may list the accounts.
  (h/create-test-project user1-request "Mine")
  (ping! user1-request)
  (testing "a maintainer's list of accounts has no last-seen-at"
    (let [entries (listed user1-request)]
      (is (seq entries))
      (is (not-any? #(contains? % :user/last-seen-at) entries))))
  (testing "nor does one user read by id, by anyone"
    (doseq [who [user1-request admin-request]]
      (let [r (api-call who {:method :get :path "/api/v1/users/user1@example.com"})]
        (is (= 200 (:status r)))
        (is (not (contains? (:body r) :user/last-seen-at))))))
  (testing "an admin's has it on every entry, null for none"
    (is (every? #(contains? % :user/last-seen-at) (listed admin-request)))))

(deftest the-write-is-throttled
  ;; Read from memory and the table directly: an admin's read is a request
  ;; too, and would leave the admin's own time to write.
  (dotimes [_ 5] (ping! user1-request))
  (testing "a request writes nothing itself"
    (is (nil? (stored "user1@example.com")))
    (is (string? (last-seen/latest "user1@example.com" nil))))
  (testing "the writer writes each user's latest time once"
    (is (= 1 (last-seen/flush! fix/db)))
    (is (= (last-seen/latest "user1@example.com" nil) (stored "user1@example.com"))))
  (testing "and nothing when no one came back"
    (is (zero? (last-seen/flush! fix/db)))))

(deftest a-restart-keeps-the-stored-time
  (ping! user1-request)
  (last-seen/flush! fix/db)
  (let [t (stored "user1@example.com")]
    (is (string? t))
    ;; A new process starts with nothing in memory.
    (last-seen/reset-state!)
    (is (= t (seen-at "user1@example.com")))))

(deftest a-failed-write-is-dropped-and-the-time-kept
  (ping! user1-request)
  (let [t (seen-at "user1@example.com")
        closed (doto (com.zaxxer.hikari.HikariDataSource.
                      (doto (com.zaxxer.hikari.HikariConfig.)
                        (.setJdbcUrl "jdbc:sqlite::memory:")))
                 (.close))]
    (is (pos? (last-seen/flush! closed)) "it says how many it tried, and does not throw")
    (is (nil? (stored "user1@example.com")))
    (is (= t (seen-at "user1@example.com")) "the time is still read from memory")))

(deftest the-audit-log-never-records-it
  (ping! user1-request)
  (last-seen/flush! fix/db)
  (is (string? (stored "user1@example.com")))
  (is (= 200 (:status (api-call admin-request {:method :patch :path "/api/v1/users/user1@example.com"
                                               :body {:display-name "Renamed"}}))))
  (let [images (map :post_image (psc/q fix/db {:select [:post_image] :from [:audit_writes]
                                               :where [:and [:= :target_table "users"]
                                                       [:= :target_id "user1@example.com"]]}))]
    (is (seq images))
    (is (some #(str/includes? % "Renamed") images))
    (is (not-any? #(str/includes? % "last_seen_at") images))))

(deftest a-job-token-does-not-count
  (let [{:keys [p d1 st]} (jh/world!)
        _ (jh/start! st p)
        job-token (jh/as (-> (jh/claim! jh/worker-a) :body :token))]
    ;; Starting the job was the starter's own request. Forget it.
    (last-seen/reset-state!)
    (is (= 200 (:status (jh/call job-token :get (str "/api/v1/documents/" d1)))))
    (is (nil? (last-seen/latest "starter@example.com" nil)))))

(deftest a-link-token-does-not-count
  ;; A picture's URL opens for whoever holds it, so loading it says nothing
  ;; about whether its owner is there.
  (let [{:keys [token]} (auth/issue-avatar-token! fix/db "fake-secret" "user1@example.com"
                                                  (jwt/unsign fix/user1-token "fake-secret"))
        r (fix/rest-handler (-> (mock/request :get (str "/api/v1/users/user2@example.com/avatar?avatar-token=" token))
                                (mock/header "accept" "application/edn")))]
    (is (#{200 404} (:status r)) "the link token was accepted")
    (is (nil? (last-seen/latest "user1@example.com" nil)))))

(defn- writer-threads []
  (count (filter #(= "plaid-last-seen" (.getName ^Thread %)) (keys (Thread/getAllStackTraces)))))

(deftest the-writer-starts-once-and-writes-what-is-left-when-it-stops
  (try
    (last-seen/start! fix/db)
    (last-seen/start! fix/db)
    ;; Scheduling the run makes the executor's thread at once.
    (is (= 1 (writer-threads)) "a second start leaves one writer")
    (ping! user1-request)
    (is (nil? (stored "user1@example.com")))
    (last-seen/stop! fix/db)
    (is (string? (stored "user1@example.com")) "stopping writes what is pending")
    (Thread/sleep 100)
    (is (zero? (writer-threads)) "and leaves no writer")
    (finally (last-seen/stop! fix/db))))
