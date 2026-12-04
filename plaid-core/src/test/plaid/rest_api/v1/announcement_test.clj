(ns plaid.rest-api.v1.announcement-test
  "Tests for announcements, the messages a server admin posts to every user.

  What carries the design:

    1. Anyone signed in reads, only an admin writes, and nobody unsigned gets
       anything.
    2. The list hides an expired announcement unless asked, and a read by id
       finds it either way.
    3. Read state is per user, kept on the server, and marking read twice is
       the same as once.
    4. PATCH changes only what it names, and a null expiry clears it.
    5. DELETE takes every user's read rows with it.
    6. Writes are not audited."
  (:require [clojure.test :refer [deftest is testing use-fixtures]]
            [ring.mock.request :as mock]
            [plaid.fixtures :refer [with-db with-mount-states with-rest-handler
                                    with-admin with-test-users with-clean-db
                                    admin-request user1-request user2-request
                                    api-call assert-status db rest-handler]]
            [plaid.sql.common :as psc]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

;; ============================================================
;; Setup
;; ============================================================

(def ^:private user1 "user1@example.com")
(def ^:private user2 "user2@example.com")

(def ^:private past "2020-01-01T00:00:00Z")
(def ^:private future-instant "2999-01-01T00:00:00Z")

(defn- create [req body]
  (api-call req {:method :post :path "/api/v1/announcements" :body body}))

(defn- patch [req id body]
  (api-call req {:method :patch :path (str "/api/v1/announcements/" id) :body body}))

(defn- delete [req id]
  (api-call req {:method :delete :path (str "/api/v1/announcements/" id)}))

(defn- fetch [req id]
  (api-call req {:method :get :path (str "/api/v1/announcements/" id)}))

(defn- mark-read [req id]
  (api-call req {:method :post :path (str "/api/v1/announcements/" id "/read")}))

(defn- list-all
  ([req] (list-all req ""))
  ([req query]
   (api-call req {:method :get :path (str "/api/v1/announcements" query)})))

(defn- titles [resp]
  (mapv :announcement/title (-> resp :body :entries)))

(defn- made
  "Assert a create is 201 and return its id."
  [resp]
  (assert-status 201 resp)
  (-> resp :body :announcement/id))

(defn- status-of
  "The status of a request whose body may fail coercion. `api-call` reads the
  body as EDN, which a coercion refusal's data map is not."
  [req-fn method path body]
  (:status (rest-handler (cond-> (req-fn method path)
                           body (mock/json-body body)))))

(defn- read-rows [id]
  (psc/q db {:select [:*] :from [:announcement_reads] :where [:= :announcement_id (str id)]}))

;; ============================================================
;; 1. Who may do what
;; ============================================================

(deftest an-admin-posts-and-everyone-reads
  (let [resp (create admin-request {:title "Downtime"
                                    :body "The server is **down** on Friday."
                                    :important true
                                    :expires-at future-instant})
        id (made resp)
        a (:body resp)]
    (testing "the answer is the whole announcement, unread by its author"
      (is (= "Downtime" (:announcement/title a)))
      (is (= "The server is **down** on Friday." (:announcement/body a)))
      (is (true? (:announcement/important a)))
      (is (= "2999-01-01T00:00:00.000000000Z" (:announcement/expires-at a)))
      (is (= "admin@example.com" (:announcement/created-by a)))
      (is (some? (:announcement/created-at a)))
      (is (= (:announcement/created-at a) (:announcement/updated-at a)))
      (is (false? (:announcement/read a)))
      (is (nil? (:announcement/read-at a))))

    (testing "important is false when not given, and expires-at null"
      (let [b (:body (create admin-request {:title "Hello" :body "Welcome."}))]
        (is (false? (:announcement/important b)))
        (is (nil? (:announcement/expires-at b)))))

    (testing "any signed-in user lists and reads one"
      (assert-status 200 (fetch user1-request id))
      (is (= ["Hello" "Downtime"] (titles (list-all user2-request)))))))

(deftest a-non-admin-is-refused-every-write
  (let [id (made (create admin-request {:title "T" :body "B"}))]
    (is (= 403 (:status (create user1-request {:title "Mine" :body "B"}))))
    (is (= 403 (:status (patch user1-request id {:title "Changed"}))))
    (is (= 403 (:status (delete user1-request id))))
    (testing "the refusal comes before the id is looked at"
      (is (= 403 (:status (patch user1-request (psc/new-uuid) {:title "X"}))))
      (is (= 403 (:status (delete user1-request (psc/new-uuid))))))
    (testing "nothing changed"
      (is (= "T" (-> (fetch user1-request id) :body :announcement/title)))
      (is (= ["T"] (titles (list-all admin-request)))))))

(deftest an-unauthenticated-caller-is-refused
  (let [id (made (create admin-request {:title "T" :body "B"}))
        anon (fn [method path] (-> (mock/request method path) (mock/header "accept" "application/edn")))]
    (is (= 401 (status-of anon :get "/api/v1/announcements" nil)))
    (is (= 401 (status-of anon :get (str "/api/v1/announcements/" id) nil)))
    (is (= 401 (status-of anon :post (str "/api/v1/announcements/" id "/read") nil)))
    (is (= 401 (status-of anon :post "/api/v1/announcements" {:title "T" :body "B"})))
    (is (= 401 (status-of anon :delete (str "/api/v1/announcements/" id) nil)))))

(deftest an-unknown-id-is-404-to-everyone
  (let [unknown (psc/new-uuid)]
    (is (= 404 (:status (fetch user1-request unknown))))
    (is (= 404 (:status (mark-read user1-request unknown))))
    (is (= 404 (:status (patch admin-request unknown {:title "X"}))))
    (is (= 404 (:status (delete admin-request unknown))))))

;; ============================================================
;; Validation
;; ============================================================

(deftest title-and-body-are-required-and-capped
  (testing "missing is refused by the schema"
    (is (= 400 (status-of admin-request :post "/api/v1/announcements" {:body "B"})))
    (is (= 400 (status-of admin-request :post "/api/v1/announcements" {:title "T"}))))
  (testing "blank is refused"
    (is (= 400 (:status (create admin-request {:title "" :body "B"}))))
    (is (= 400 (:status (create admin-request {:title "T" :body "  \n"}))))
    (is (= 400 (:status (create admin-request {:title "\u200B" :body "B"})))))
  (testing "past the caps is refused, counted in code points"
    (is (= 201 (:status (create admin-request {:title (apply str (repeat 200 "😀")) :body "B"}))))
    (is (= 400 (:status (create admin-request {:title (apply str (repeat 201 "a")) :body "B"}))))
    (is (= 400 (:status (create admin-request {:title "T" :body (apply str (repeat 20001 "a"))})))))
  (testing "a PATCH is held to the same rules"
    (let [id (made (create admin-request {:title "T" :body "B"}))]
      (is (= 400 (:status (patch admin-request id {:title " "}))))
      (is (= 400 (:status (patch admin-request id {:body ""}))))
      (is (= "T" (-> (fetch admin-request id) :body :announcement/title))))))

(deftest expires-at-must-be-an-instant
  (is (= 400 (:status (create admin-request {:title "T" :body "B" :expires-at "next friday"}))))
  (is (= 400 (:status (create admin-request {:title "T" :body "B" :expires-at "2026-05-28"}))))
  (testing "an offset is taken and stored in UTC"
    (is (= "2026-05-28T07:00:00.000000000Z"
           (-> (create admin-request {:title "T" :body "B" :expires-at "2026-05-28T09:00:00+02:00"})
               :body :announcement/expires-at))))
  (let [id (made (create admin-request {:title "T" :body "B"}))]
    (is (= 400 (:status (patch admin-request id {:expires-at "soon"}))))))

(deftest a-client-minted-id-is-kept-and-a-used-one-is-409
  (let [id (psc/new-uuid)]
    (is (= id (made (create admin-request {:id id :title "T" :body "B"}))))
    (let [again (create admin-request {:id id :title "T" :body "B"})]
      (is (= 409 (:status again)))
      (is (= "id-taken" (-> again :body :error))))))

;; ============================================================
;; 2. Expiry
;; ============================================================

(deftest the-list-hides-expired-unless-asked
  (let [expired (made (create admin-request {:title "Old" :body "B" :expires-at past}))
        _ (made (create admin-request {:title "Later" :body "B" :expires-at future-instant}))
        _ (made (create admin-request {:title "Forever" :body "B"}))]
    (testing "by default only the unexpired, newest first"
      (is (= ["Forever" "Later"] (titles (list-all user1-request)))))
    (testing "include-expired gives every one"
      (is (= ["Forever" "Later" "Old"] (titles (list-all user1-request "?include-expired=true")))))
    (testing "include-expired=false is the default"
      (is (= ["Forever" "Later"] (titles (list-all user1-request "?include-expired=false")))))
    (testing "an expired one is still read by id and marked read"
      (assert-status 200 (fetch user1-request expired))
      (is (true? (-> (mark-read user1-request expired) :body :announcement/read))))))

(deftest the-list-pages-newest-first
  (doseq [i (range 5)]
    (made (create admin-request {:title (str "A" i) :body "B"})))
  (let [first-page (list-all user1-request "?limit=2")
        cursor (-> first-page :body :next-cursor)
        second-page (list-all user1-request (str "?limit=2&cursor=" cursor))
        third-page (list-all user1-request (str "?limit=2&cursor=" (-> second-page :body :next-cursor)))]
    (is (= ["A4" "A3"] (titles first-page)))
    (is (= ["A2" "A1"] (titles second-page)))
    (is (= ["A0"] (titles third-page)))
    (is (nil? (-> third-page :body :next-cursor)))))

;; ============================================================
;; 3. Read state
;; ============================================================

(deftest read-state-is-per-user
  (let [a (made (create admin-request {:title "A" :body "B"}))
        b (made (create admin-request {:title "B" :body "B"}))
        marked (mark-read user1-request a)]
    (testing "marking answers the announcement, now read"
      (assert-status 200 marked)
      (is (true? (-> marked :body :announcement/read)))
      (is (some? (-> marked :body :announcement/read-at))))
    (testing "user1 sees it read, and the other one unread"
      (let [by-title (into {} (map (juxt :announcement/title :announcement/read))
                           (-> (list-all user1-request) :body :entries))]
        (is (= {"A" true "B" false} by-title)))
      (is (true? (-> (fetch user1-request a) :body :announcement/read)))
      (is (false? (-> (fetch user1-request b) :body :announcement/read))))
    (testing "user2 and the admin see both unread"
      (is (every? false? (map :announcement/read (-> (list-all user2-request) :body :entries))))
      (is (false? (-> (fetch admin-request a) :body :announcement/read))))))

(deftest mark-read-is-idempotent
  (let [id (made (create admin-request {:title "A" :body "B"}))
        first-read (-> (mark-read user1-request id) :body :announcement/read-at)]
    (Thread/sleep 5)
    (let [second (mark-read user1-request id)]
      (assert-status 200 second)
      (is (= first-read (-> second :body :announcement/read-at)) "the first time is kept"))
    (is (= 1 (count (read-rows id))))))

;; ============================================================
;; 4. PATCH
;; ============================================================

(deftest patch-changes-only-what-it-names
  (let [id (made (create admin-request {:title "T" :body "B" :expires-at future-instant}))
        before (:body (fetch admin-request id))]
    (Thread/sleep 5)
    (let [after (:body (patch admin-request id {:body "New body" :important true}))]
      (is (= "T" (:announcement/title after)))
      (is (= "New body" (:announcement/body after)))
      (is (true? (:announcement/important after)))
      (is (= (:announcement/expires-at before) (:announcement/expires-at after)))
      (is (pos? (compare (:announcement/updated-at after) (:announcement/updated-at before))))
      (is (= (:announcement/created-at before) (:announcement/created-at after))))
    (testing "a PATCH that changes nothing leaves updated-at alone"
      (let [now (:body (fetch admin-request id))]
        (Thread/sleep 5)
        (is (= (:announcement/updated-at now)
               (-> (patch admin-request id {:title "T"}) :body :announcement/updated-at)))))))

(deftest patch-clears-the-expiry
  (let [id (made (create admin-request {:title "Old" :body "B" :expires-at past}))]
    (is (= [] (titles (list-all user1-request))))
    (let [resp (patch admin-request id {:expires-at nil})]
      (assert-status 200 resp)
      (is (nil? (-> resp :body :announcement/expires-at))))
    (is (= ["Old"] (titles (list-all user1-request))) "no longer expired")
    (testing "and sets it again"
      (patch admin-request id {:expires-at past})
      (is (= [] (titles (list-all user1-request)))))))

(deftest patch-keeps-read-state
  (let [id (made (create admin-request {:title "T" :body "B"}))]
    (mark-read user1-request id)
    (patch admin-request id {:body "Changed"})
    (is (true? (-> (fetch user1-request id) :body :announcement/read)))))

;; ============================================================
;; 5. DELETE
;; ============================================================

(deftest delete-removes-the-read-rows
  (let [id (made (create admin-request {:title "T" :body "B"}))
        other (made (create admin-request {:title "Other" :body "B"}))]
    (mark-read user1-request id)
    (mark-read user2-request id)
    (mark-read user1-request other)
    (is (= 2 (count (read-rows id))))
    (assert-status 204 (delete admin-request id))
    (is (= [] (read-rows id)))
    (is (= 1 (count (read-rows other))) "another announcement's rows stay")
    (is (= 404 (:status (fetch user1-request id))))
    (is (= ["Other"] (titles (list-all user1-request))))))

;; ============================================================
;; 6. Not audited
;; ============================================================

(deftest writes-are-not-audited
  (let [ops-before (count (psc/q db {:select [:id] :from [:operations]}))
        id (made (create admin-request {:title "T" :body "B"}))]
    (patch admin-request id {:title "U"})
    (mark-read user1-request id)
    (delete admin-request id)
    (is (= ops-before (count (psc/q db {:select [:id] :from [:operations]}))))
    (is (= [] (psc/q db {:select [:*] :from [:audit_writes]
                         :where [:in :target_table ["announcements" "announcement_reads"]]})))))

;; ============================================================
;; Idempotency-Key
;; ============================================================

(deftest a-keyed-create-sent-twice-lands-once
  (let [send (fn [] (let [resp (rest-handler (-> (admin-request :post "/api/v1/announcements")
                                                 (mock/header "Idempotency-Key" "announce-key-1")
                                                 (mock/json-body {:title "T" :body "B"})))]
                      {:status (:status resp)
                       :replayed (get-in resp [:headers "Idempotent-Replayed"])}))]
    (is (= {:status 201 :replayed nil} (send)))
    (is (= {:status 201 :replayed "true"} (send)))
    (is (= ["T"] (titles (list-all admin-request))))))
