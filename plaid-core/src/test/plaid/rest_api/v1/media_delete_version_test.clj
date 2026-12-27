(ns plaid.rest-api.v1.media-delete-version-test
  "A delete of a document's recording names the recording it means
  (`?media-version=`, the `?v=` of the `media-url` the caller holds). A page
  still showing a recording someone else has since replaced used to delete
  the newer one, which nothing brings back (H36-SETTINGS-LIVE-1). The delete
  is refused 409 with the current `media-url` instead, on its own and inside
  a batch. Uploads take no such check."
  (:require [clojure.test :refer [deftest is testing use-fixtures]]
            [plaid.fixtures :refer [with-db with-mount-states with-rest-handler
                                    rest-handler with-admin with-test-users
                                    admin-request api-call
                                    with-clean-db parse-response-body]]
            [plaid.server.config :as config]
            [plaid.sql.operation]
            [plaid.test-helpers :refer [delete-tree! create-test-project create-test-document mp3-file]])
  (:import [java.nio.file FileVisitOption Files]
           [java.nio.file.attribute FileAttribute]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

(defn- with-media-dir [f]
  (let [tmp (Files/createTempDirectory "plaid-media-delver-" (make-array FileAttribute 0))]
    (try
      (with-redefs [config/config {:plaid.server.sql/config {:main-db-path (str (.resolve tmp "plaid.db"))}
                                   :plaid.media/config {:max-file-size-mb 200}}]
        (f))
      (finally (delete-tree! tmp)))))

(defn- upload! [did content]
  (let [file (mp3-file content)]
    (rest-handler (-> (admin-request :put (str "/api/v1/documents/" did "/media"))
                      (assoc :multipart-params {"file" {:filename "clip.mp3"
                                                        :tempfile file
                                                        :size (.length file)}})))))

(defn- media-url [did]
  (:document/media-url (parse-response-body
                        (rest-handler (admin-request :get (str "/api/v1/documents/" did))))))

(defn- version-of [url]
  (second (re-find #"\?v=([^&]+)$" (or url ""))))

(defn- delete! [did media-version]
  (rest-handler (admin-request :delete (str "/api/v1/documents/" did "/media"
                                            (when media-version
                                              (str "?media-version=" media-version))))))

(deftest a-delete-naming-a-replaced-recording-is-refused
  (with-media-dir
    (fn []
      (let [pid (create-test-project admin-request "Media delete version")
            did (create-test-document admin-request pid "Story")]
        (is (= 201 (:status (upload! did "first"))))
        (let [old (version-of (media-url did))]
          (is (some? old))
          ;; Someone else replaces it.
          (is (= 204 (:status (delete! did old))))
          (is (= 201 (:status (upload! did "second, and longer"))))
          (let [current (media-url did)]
            (testing "the stale page's delete is refused and names the current recording"
              (let [r (delete! did old)
                    body (parse-response-body r)]
                (is (= 409 (:status r)))
                (is (true? (:media-changed body)))
                (is (= current (:media-url body)))
                (is (= current (media-url did)) "the newer recording stays")))
            (testing "inside a batch too, and the batch rolls back"
              (let [path (str "/api/v1/documents/" did "/media?media-version=" old)
                    r (api-call admin-request {:method :post :path "/api/v1/batch"
                                               :body [{:path path :method "delete"}]})]
                (is (= 409 (:status r)))
                (is (= current (media-url did)))))
            (testing "a delete naming the stored recording goes through"
              (is (= 204 (:status (delete! did (version-of current)))))
              (is (nil? (media-url did))))))))))

(deftest a-delete-without-a-version-takes-what-is-stored
  (with-media-dir
    (fn []
      (let [pid (create-test-project admin-request "Media delete bare")
            did (create-test-document admin-request pid "Story")]
        (is (= 201 (:status (upload! did "first"))))
        (is (= 204 (:status (delete! did nil))))
        (is (nil? (media-url did)))
        (testing "with nothing stored, a delete naming a version is 404"
          (is (= 404 (:status (delete! did "1-1")))))))))

(deftest a-delete-removes-only-the-recording-it-checked
  ;; The file goes after the commit. If, in between, someone else uploads
  ;; another, the first delete's file removal must leave the new one alone.
  (with-media-dir
    (fn []
      (let [pid (create-test-project admin-request "Media delete after commit")
            did (create-test-document admin-request pid "Story")
            real-after-commit plaid.sql.operation/after-commit!
            intercepted (atom false)]
        (is (= 201 (:status (upload! did "first"))))
        (with-redefs [plaid.sql.operation/after-commit!
                      (fn [f]
                        (if (compare-and-set! intercepted false true)
                          (do
                            ;; Between this delete's commit and its file removal
                            ;; the document has no recording to delete.
                            (is (= 404 (:status (delete! did nil))))
                            (is (= 201 (:status (upload! did "second, and longer"))))
                            (f))
                          (real-after-commit f)))]
          (is (= 204 (:status (delete! did nil)))))
        (is @intercepted)
        (is (some? (media-url did)) "the recording uploaded since is still there")))))

(deftest a-batch-inside-a-refused-batch-keeps-the-recording
  ;; core-batch-idempotency-r1#1: the inner batch removed the deleted
  ;; document's recording from the disk when it ended, before the outer one
  ;; was durable, so a refused outer batch brought back a document whose
  ;; recording was gone
  (with-media-dir
    (fn []
      (let [pid (create-test-project admin-request "Nested")
            did (create-test-document admin-request pid "Story")
            media #(rest-handler (admin-request :get (str "/api/v1/documents/" did "/media")))
            inner {:path "/api/v1/batch" :method "post"
                   :body [{:path (str "/api/v1/documents/" did) :method "delete"}]}
            outer (fn [ops] (:status (api-call admin-request {:method :post :path "/api/v1/batch" :body ops})))]
        (is (= 201 (:status (upload! did "first"))))
        (is (= 404 (outer [inner {:path (str "/api/v1/documents/" (random-uuid)) :method "get"}])))
        (is (some? (media-url did)))
        (is (= 200 (:status (media))) "the refused batch left the file")
        (is (= 200 (outer [inner])))
        (is (= 404 (:status (media))))))))
