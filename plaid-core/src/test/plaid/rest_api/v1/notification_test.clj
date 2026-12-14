(ns plaid.rest-api.v1.notification-test
  "Tests for notifications, the notices to one person that every app's bell
  shows.

  What carries the design:

    1. Only a project's maintainer or an admin sends, and a non-member is
       refused with 403 whether or not the project exists.
    2. `to` is \"maintainers\" or a list of the project's members, and one
       id that is not a member refuses the whole send.
    3. A person sees and changes only their own: another person's notice
       is 404, as an unknown id is.
    4. Each recipient keeps their 100 newest.
    5. Deleting a project deletes its notices, and a deactivated account
       gets none.
    6. Writes are not audited."
  (:require [clojure.test :refer [deftest is testing use-fixtures]]
            [ring.mock.request :as mock]
            [plaid.fixtures :refer [with-db with-mount-states with-rest-handler
                                    with-admin with-test-users with-clean-db
                                    admin-request user1-request user2-request
                                    api-call assert-status db rest-handler]]
            [plaid.sql.common :as psc]
            [plaid.sql.notification :as pn]
            [plaid.sql.user :as pxu]
            [plaid.test-helpers :refer [create-test-project delete-test-project
                                        add-project-reader add-project-writer]]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

;; ============================================================
;; Setup
;; ============================================================

(def ^:private user1 "user1@example.com")
(def ^:private user2 "user2@example.com")

(defn- send-notice [req project-id body]
  (api-call req {:method :post :path (str "/api/v1/projects/" project-id "/notifications") :body body}))

(defn- list-mine
  ([req] (list-mine req ""))
  ([req query] (api-call req {:method :get :path (str "/api/v1/notifications" query)})))

(defn- mark-read [req id]
  (api-call req {:method :post :path (str "/api/v1/notifications/" id "/read")}))

(defn- mark-all-read [req]
  (api-call req {:method :post :path "/api/v1/notifications/read-all"}))

(defn- delete-notice [req id]
  (api-call req {:method :delete :path (str "/api/v1/notifications/" id)}))

(defn- add-maintainer [req project-id user-id]
  (api-call req {:method :post :path (str "/api/v1/projects/" project-id "/maintainers/" user-id)}))

(defn- status-of
  "The status of a request whose body may fail coercion. `api-call` reads the
  body as EDN, which a coercion refusal's data map is not."
  [req-fn method path body]
  (:status (rest-handler (cond-> (req-fn method path)
                           body (mock/json-body body)))))

(defn- entries [resp] (-> resp :body :entries))

(defn- titles [resp] (mapv :notification/title (entries resp)))

(defn- sent
  "Assert a send is 201 and return its count."
  [resp]
  (assert-status 201 resp)
  (-> resp :body :count))

(defn- notice [title] {:kind "test.kind" :title title :to "maintainers"})

(defn- rows [] (psc/q db {:select [:*] :from [:notifications]}))

;; ============================================================
;; 1. Who may send
;; ============================================================

(deftest a-maintainer-sends-to-the-maintainers
  (let [p (create-test-project user1-request "P")]
    (is (= 1 (sent (send-notice user1-request p {:kind "models.training-failed"
                                                 :title "Training failed"
                                                 :body "Out of memory."
                                                 :link (str "/igt/projects/" p "?tab=models")
                                                 :data {:field "gloss" :n 3}
                                                 :to "maintainers"}))))
    (let [resp (list-mine user1-request)
          n (first (entries resp))]
      (assert-status 200 resp)
      (testing "the notice reads back whole, with the project's name, unread"
        (is (= "models.training-failed" (:notification/kind n)))
        (is (= "Training failed" (:notification/title n)))
        (is (= "Out of memory." (:notification/body n)))
        (is (= (str "/igt/projects/" p "?tab=models") (:notification/link n)))
        (is (= {"field" "gloss" "n" 3} (:notification/data n)))
        (is (= (str p) (str (:notification/project n))))
        (is (= "P" (:notification/project-name n)))
        (is (= user1 (:notification/created-by n)))
        (is (= user1 (:notification/recipient n)))
        (is (false? (:notification/read n)))
        (is (nil? (:notification/read-at n))))
      (testing "the envelope carries the unread count"
        (is (= 1 (-> resp :body :unread-count)))
        (is (contains? (:body resp) :next-cursor))))
    (testing "body, link and data are optional"
      (is (= 1 (sent (send-notice user1-request p (notice "Plain")))))
      (let [n (first (entries (list-mine user1-request)))]
        (is (= "Plain" (:notification/title n)))
        (is (nil? (:notification/body n)))
        (is (nil? (:notification/link n)))
        (is (nil? (:notification/data n)))))))

(deftest an-admin-sends-in-any-project
  (let [p (create-test-project user1-request "P")]
    (is (= 1 (sent (send-notice admin-request p (notice "From admin")))))
    (is (= ["From admin"] (titles (list-mine user1-request))))
    (testing "the admin sent it but does not receive it"
      (is (= [] (titles (list-mine admin-request)))))))

(deftest a-writer-a-reader-and-a-stranger-are-refused
  (let [p (create-test-project user1-request "P")]
    (testing "a writer"
      (assert-status 204 (add-project-writer user1-request p user2))
      (is (= 403 (:status (send-notice user2-request p (notice "No"))))))
    (testing "a stranger, whether or not the project exists"
      (let [q (create-test-project admin-request "Q")]
        (is (= 403 (:status (send-notice user2-request q (notice "No")))))
        (is (= 403 (:status (send-notice user2-request (psc/new-uuid) (notice "No")))))))
    (testing "an admin naming no project is told so"
      (is (= 404 (:status (send-notice admin-request (psc/new-uuid) (notice "No"))))))
    (is (empty? (rows)))))

(deftest an-unauthenticated-caller-is-refused
  (let [anon (fn [method path] (-> (mock/request method path) (mock/header "accept" "application/edn")))
        id (psc/new-uuid)]
    (is (= 401 (status-of anon :get "/api/v1/notifications" nil)))
    (is (= 401 (status-of anon :post "/api/v1/notifications/read-all" nil)))
    (is (= 401 (status-of anon :post (str "/api/v1/notifications/" id "/read") nil)))
    (is (= 401 (status-of anon :delete (str "/api/v1/notifications/" id) nil)))
    (is (= 401 (status-of anon :post (str "/api/v1/projects/" id "/notifications") (notice "T"))))))

;; ============================================================
;; 2. Recipients
;; ============================================================

(deftest to-a-list-of-members
  (let [p (create-test-project user1-request "P")]
    (assert-status 204 (add-project-reader user1-request p user2))
    (testing "a reader may be named, and is the only one who gets it"
      (is (= 1 (sent (send-notice user1-request p (assoc (notice "To you") :to [user2])))))
      (is (= ["To you"] (titles (list-mine user2-request))))
      (is (= [] (titles (list-mine user1-request)))))
    (testing "ids are matched as core spells them, and one named twice gets one"
      (is (= 2 (sent (send-notice user1-request p (assoc (notice "Both") :to ["USER2@example.com" user2 user1]))))))
    (testing "the maintainers are only the maintainers"
      (is (= 1 (sent (send-notice user1-request p (notice "Maintainers")))))
      (is (= ["Both" "To you"] (titles (list-mine user2-request)))))))

(deftest a-non-member-in-the-list-refuses-the-whole-send
  (let [p (create-test-project user1-request "P")
        resp (send-notice user1-request p (assoc (notice "T") :to [user1 user2]))]
    (is (= 400 (:status resp)))
    (testing "the refusal names nobody"
      (is (not (re-find #"user2" (-> resp :body :error)))))
    (is (empty? (rows)))
    (testing "nor is an empty list or another word accepted"
      (is (= 400 (:status (send-notice user1-request p (assoc (notice "T") :to [])))))
      (is (= 400 (status-of user1-request :post (str "/api/v1/projects/" p "/notifications")
                            (assoc (notice "T") :to "everyone")))))))

(deftest every-maintainer-gets-one
  (let [p (create-test-project user1-request "P")]
    (assert-status 204 (add-maintainer user1-request p user2))
    (is (= 2 (sent (send-notice admin-request p (notice "All")))))
    (is (= ["All"] (titles (list-mine user1-request))))
    (is (= ["All"] (titles (list-mine user2-request))))))

(deftest a-deactivated-account-gets-none
  (let [p (create-test-project user1-request "P")
        gone "gone@example.com"]
    (pxu/create db gone false "password-gone" nil)
    (assert-status 204 (add-maintainer user1-request p gone))
    ;; Set by hand, so the role stays and only the account's state differs.
    (psc/execute! db {:update :users :set {:deactivated_at (psc/now-iso)} :where [:= :id gone]})
    (is (= 1 (sent (send-notice user1-request p (notice "T")))))
    (is (= 400 (:status (send-notice user1-request p (assoc (notice "T") :to [gone])))))
    (is (= [user1] (mapv :recipient_id (rows))))))

;; ============================================================
;; Validation
;; ============================================================

(deftest what-a-send-must-hold
  (let [p (create-test-project user1-request "P")
        refused? (fn [body] (= 400 (:status (send-notice user1-request p (merge (notice "T") body)))))]
    (testing "kind and title are required and not blank"
      (is (= 400 (status-of user1-request :post (str "/api/v1/projects/" p "/notifications")
                            {:title "T" :to "maintainers"})))
      (is (= 400 (status-of user1-request :post (str "/api/v1/projects/" p "/notifications")
                            {:kind "k" :to "maintainers"})))
      (is (refused? {:title " "}))
      (is (refused? {:kind ""})))
    (testing "the caps, counted in code points"
      (is (= 1 (sent (send-notice user1-request p (notice (apply str (repeat 200 "😀")))))))
      (is (refused? {:title (apply str (repeat 201 "a"))}))
      (is (refused? {:kind (apply str (repeat 101 "a"))}))
      (is (refused? {:body (apply str (repeat 2001 "a"))}))
      (is (= 1 (sent (send-notice user1-request p (assoc (notice "T") :body (apply str (repeat 2000 "a"))))))))
    (testing "a link is a path that starts with one /"
      (is (refused? {:link "https://example.com/"}))
      (is (refused? {:link "//example.com/x"}))
      (is (refused? {:link "/\\example.com"}))
      (is (refused? {:link "igt/projects"}))
      (is (refused? {:link "javascript:alert(1)"}))
      (testing "with no backslash, space or control character, which a browser drops or reads as /"
        (is (refused? {:link "/\t\\example.com"}))
        (is (refused? {:link "/\n\\example.com/x"}))
        (is (refused? {:link "/a\\b"}))
        (is (refused? {:link "/igt/projects x"}))
        (is (refused? {:link (str "/igt" (char 0x7f))})))
      (is (= 1 (sent (send-notice user1-request p (assoc (notice "T") :link "/ud/projects"))))))
    (testing "data is a small object"
      (is (= 400 (status-of user1-request :post (str "/api/v1/projects/" p "/notifications")
                            (assoc (notice "T") :data [1 2]))))
      (is (refused? {:data {:big (apply str (repeat 4100 "a"))}})))))

;; ============================================================
;; 3. One's own only
;; ============================================================

(deftest another-persons-notice-is-404
  (let [p (create-test-project user1-request "P")
        _ (sent (send-notice user1-request p (notice "Mine")))
        id (-> (list-mine user1-request) entries first :notification/id)
        unknown (psc/new-uuid)]
    (is (= 404 (:status (mark-read user2-request id))))
    (is (= 404 (:status (delete-notice user2-request id))))
    (is (= 404 (:status (mark-read admin-request id))))
    (is (= 404 (:status (mark-read user1-request unknown))))
    (is (= 404 (:status (delete-notice user1-request unknown))))
    (testing "read-all touches nobody else's"
      (is (= 0 (-> (mark-all-read user2-request) :body :count))))
    (testing "untouched"
      (is (false? (-> (list-mine user1-request) entries first :notification/read))))))

(deftest read-and-delete
  (let [p (create-test-project user1-request "P")]
    (dotimes [i 3] (sent (send-notice user1-request p (notice (str "N" i)))))
    (let [[a b] (mapv :notification/id (entries (list-mine user1-request)))]
      (testing "marking one read, twice, keeps the first time"
        (let [first-read (:body (mark-read user1-request a))
              again (:body (mark-read user1-request a))]
          (is (true? (:notification/read first-read)))
          (is (= (:notification/read-at first-read) (:notification/read-at again)))
          (is (= 2 (-> (list-mine user1-request) :body :unread-count)))))
      (testing "read-all marks the rest and says how many"
        (is (= 2 (-> (mark-all-read user1-request) :body :count)))
        (is (= 0 (-> (list-mine user1-request) :body :unread-count))))
      (testing "delete takes one away"
        (assert-status 204 (delete-notice user1-request b))
        (is (= 404 (:status (delete-notice user1-request b))))
        (is (= ["N2" "N0"] (titles (list-mine user1-request))))))))

(deftest the-list-pages-newest-first
  (let [p (create-test-project user1-request "P")]
    (dotimes [i 5] (sent (send-notice user1-request p (notice (str "N" i)))))
    (let [one (list-mine user1-request "?limit=2")
          two (list-mine user1-request (str "?limit=2&cursor=" (-> one :body :next-cursor)))]
      (is (= ["N4" "N3"] (titles one)))
      (is (= ["N2" "N1"] (titles two)))
      (is (= 5 (-> two :body :unread-count))))))

;; ============================================================
;; 4. Retention
;; ============================================================

(deftest each-recipient-keeps-their-newest-100
  (let [p (create-test-project user1-request "P")]
    (assert-status 204 (add-project-reader user1-request p user2))
    (sent (send-notice user1-request p (assoc (notice "Reader's") :to [user2])))
    (dotimes [i (inc pn/keep-per-recipient)]
      (sent (send-notice user1-request p (notice (str "N" i)))))
    (let [mine (titles (list-mine user1-request "?limit=1000"))]
      (is (= pn/keep-per-recipient (count mine)))
      (is (= (str "N" pn/keep-per-recipient) (first mine)))
      (is (= "N1" (peek mine)) "the oldest went"))
    (testing "another person's are not touched"
      (is (= ["Reader's"] (titles (list-mine user2-request)))))))

;; ============================================================
;; 5. Project delete
;; ============================================================

(deftest deleting-a-project-deletes-its-notices
  (let [p (create-test-project user1-request "P")
        q (create-test-project user1-request "Q")]
    (sent (send-notice user1-request p (notice "In P")))
    (sent (send-notice user1-request q (notice "In Q")))
    (assert-status 204 (delete-test-project user1-request p))
    (is (= ["In Q"] (titles (list-mine user1-request))))))

(deftest deactivating-a-user-deletes-their-notices
  (let [p (create-test-project user1-request "P")
        leaving "leaving@example.com"]
    (pxu/create db leaving false "password-leaving" nil)
    (assert-status 204 (add-maintainer user1-request p leaving))
    (is (= 2 (sent (send-notice user1-request p (notice "To both")))))
    (is (< (:status (api-call admin-request {:method :delete :path (str "/api/v1/users/" leaving)})) 300))
    (testing "the deactivated user's are gone, and the sender's stay"
      (is (= [user1] (mapv :recipient_id (rows)))))))

(deftest removing-a-member-deletes-the-notices-they-received-about-the-project
  (let [p (create-test-project user1-request "P")
        other (create-test-project user1-request "Other")
        leaving "leaving@example.com"
        remove-maintainer (fn [project-id]
                            (api-call user1-request {:method :delete
                                                     :path (str "/api/v1/projects/" project-id
                                                                "/maintainers/" leaving)}))]
    (pxu/create db leaving false "password-leaving" nil)
    (assert-status 204 (add-maintainer user1-request p leaving))
    (assert-status 204 (add-maintainer user1-request other leaving))
    (sent (send-notice user1-request p (notice "In P")))
    (sent (send-notice user1-request other (notice "In Other")))
    (testing "taking away a role they do not hold deletes nothing"
      (api-call user1-request {:method :delete :path (str "/api/v1/projects/" p "/readers/" leaving)})
      (is (= 4 (count (rows)))))
    (assert-status 204 (remove-maintainer p))
    (testing "theirs about that project are gone, theirs about another and the sender's stay"
      (is (= #{[user1 p] [user1 other] [leaving other]}
             (set (map (juxt :recipient_id :project_id) (rows))))))))

;; ============================================================
;; 6. Not audited
;; ============================================================

(deftest writes-are-not-audited
  (let [p (create-test-project user1-request "P")
        before (count (psc/q db {:select [:op_id] :from [:audit_writes]}))]
    (sent (send-notice user1-request p (notice "T")))
    (let [id (-> (list-mine user1-request) entries first :notification/id)]
      (mark-read user1-request id)
      (mark-all-read user1-request)
      (delete-notice user1-request id))
    (is (= before (count (psc/q db {:select [:op_id] :from [:audit_writes]}))))
    (is (empty? (psc/q db {:select [:*] :from [:audit_writes] :where [:= :target_table "notifications"]})))))
