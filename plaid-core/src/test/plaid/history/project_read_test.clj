(ns plaid.history.project-read-test
  "A project read as of a time (`plaid.history.read/get-project-at` and
  `get-project-documents-at`) against what the live read returned at that
  time: parity at now after a scenario touching every part of a project,
  and parity at a point in the middle whose live read was kept."
  (:require [clojure.test :refer :all]
            [plaid.fixtures :refer [db with-db with-mount-states with-rest-handler
                                    admin-request with-admin api-call
                                    with-test-users assert-ok assert-no-content
                                    assert-status with-clean-db]]
            [plaid.history.read :as hread]
            [plaid.sql.project :as prj]
            [plaid.test-helpers :refer :all]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

(defn- live-documents [project]
  (set (:entries (prj/get-documents-page db project {:limit 1000}))))

;; What the files take is counted now, so a read of a past time leaves it out.
(defn- live-project [project]
  (dissoc (prj/get db project) :project/file-usage))

(defn- documents-at [project ts]
  (set (hread/get-project-documents-at db project ts)))

(defn- get-json [path]
  (api-call admin-request {:method :get :path path}))

(deftest a-project-as-of-a-time-is-what-it-was
  (let [proj (create-test-project admin-request "Then")
        other (create-test-project admin-request "Other")
        t-before-layers (latest-op-ts)
        tl (-> (create-text-layer admin-request proj "Text") :body :id)
        tkl (-> (create-token-layer admin-request tl "Words") :body :id)
        sl (-> (create-span-layer admin-request tkl "Gloss") :body :id)
        sl2 (-> (create-span-layer admin-request tkl "Note") :body :id)
        _ (create-relation-layer admin-request sl "Deps")
        _ (assert-no-content (api-call admin-request
                                       {:method :put
                                        :path (str "/api/v1/token-layers/" tkl "/config/ed/color")
                                        :body "teal"}))
        own (-> (create-vocab-layer admin-request proj "Own") :body :id)
        borrowed (-> (create-vocab-layer admin-request other "Borrowed") :body :id)
        _ (assert-status 204 (link-vocab-to-project admin-request proj borrowed))
        _ (assert-status 204 (add-project-reader admin-request proj "user1@example.com"))
        kept (create-test-document admin-request proj "Kept")
        gone (create-test-document admin-request proj "Gone")
        _ (create-test-document admin-request other "Elsewhere")
        _ (assert-ok (update-document-metadata admin-request gone {"lang" "en"}))

        t-mid (latest-op-ts)
        project-mid (live-project proj)
        documents-mid (live-documents proj)
        rest-mid (dissoc (:body (get-json (str "/api/v1/projects/" proj))) :project/file-usage)

        ;; ---- every part of the project changes after the snapshot ----
        _ (assert-ok (api-call admin-request {:method :patch :path (str "/api/v1/projects/" proj)
                                              :body {:name "Now"}}))
        _ (assert-status 204 (add-project-writer admin-request proj "user1@example.com"))
        _ (assert-status 204 (add-project-reader admin-request proj "user2@example.com"))
        _ (assert-status 204 (unlink-vocab-from-project admin-request proj borrowed))
        _ (assert-no-content (api-call admin-request {:method :delete :path (str "/api/v1/span-layers/" sl2)}))
        _ (create-span-layer admin-request tkl "Later")
        _ (assert-ok (update-vocab-layer admin-request own {:name "Own, renamed"}))
        _ (assert-no-content (api-call admin-request {:method :delete :path (str "/api/v1/documents/" gone)}))
        _ (assert-ok (api-call admin-request {:method :patch :path (str "/api/v1/documents/" kept)
                                              :body {:name "Kept, renamed"}}))
        _ (create-test-document admin-request proj "New")
        t-now (latest-op-ts)]

    (testing "the scenario changed what the reads below must not show"
      (is (not= project-mid (live-project proj)))
      (is (not= documents-mid (live-documents proj))))

    (testing "as of now: the live read"
      (is (= (live-project proj) (hread/get-project-at db proj t-now)))
      (is (= (live-documents proj) (documents-at proj t-now))))

    (testing "as of the middle: the read kept from then"
      (is (= project-mid (hread/get-project-at db proj t-mid)))
      (is (= documents-mid (documents-at proj t-mid)))
      (is (contains? (set (map :document/id (documents-at proj t-mid))) gone)
          "a document deleted since is among them"))

    (testing "before it had layers, and before it existed"
      (is (= [] (:project/text-layers (hread/get-project-at db proj t-before-layers))))
      (is (nil? (hread/get-project-at db proj "2000-01-01T00:00:00Z")))
      (is (= #{} (documents-at proj "2000-01-01T00:00:00Z"))))

    (testing "over REST"
      (let [ok (fn [path] (let [r (get-json path)] (assert-ok r) (:body r)))
            names (fn [body] (mapv :document/name (:entries body)))]
        (is (= rest-mid (ok (str "/api/v1/projects/" proj "?as-of=" t-mid))))
        (is (= ["Gone" "Kept"] (names (ok (str "/api/v1/projects/" proj "/documents?as-of=" t-mid)))))
        (is (= ["Kept, renamed" "New"] (names (ok (str "/api/v1/projects/" proj "/documents")))))
        (let [page (ok (str "/api/v1/projects/" proj "/documents?limit=1&as-of=" t-mid))
              next-page (ok (str "/api/v1/projects/" proj "/documents?limit=1&as-of=" t-mid
                                 "&cursor=" (:next-cursor page)))]
          (is (= ["Gone"] (names page)))
          (is (= ["Kept"] (names next-page)))))
      (assert-status 404 (get-json (str "/api/v1/projects/" proj "?as-of=2000-01-01T00:00:00Z")))
      (assert-status 400 (get-json (str "/api/v1/projects/" proj "?as-of=yesterday")))
      (assert-status 400 (get-json (str "/api/v1/projects/" proj "/documents?as-of=yesterday")))
      (testing "the group's other routes still refuse a time"
        (assert-status 400 (get-json (str "/api/v1/projects?as-of=" t-mid)))
        (assert-status 400 (get-json (str "/api/v1/projects/" proj "/deletion?as-of=" t-mid)))))))

(deftest a-deleted-project-has-no-past
  (let [proj (create-test-project admin-request "Doomed")
        _ (create-test-document admin-request proj "D")
        t-alive (latest-op-ts)]
    (is (some? (hread/get-project-at db proj t-alive)))
    (assert-no-content (delete-test-project admin-request proj))
    (is (nil? (hread/get-project-at db proj t-alive)))
    (is (nil? (hread/get-project-documents-at db proj t-alive)))))
