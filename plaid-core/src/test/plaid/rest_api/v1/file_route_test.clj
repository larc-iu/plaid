(ns plaid.rest-api.v1.file-route-test
  "The routes over a project's files: who may use them, what they answer, and
  the headers a download carries."
  (:require [clojure.string :as str]
            [clojure.test :refer [deftest is testing use-fixtures]]
            [plaid.fixtures :refer [admin-request api-call db parse-response-body rest-handler user1-request
                                    user2-request with-admin with-clean-db with-db with-mount-states
                                    with-rest-handler with-test-users]]
            [plaid.media.storage :as media]
            [plaid.rest-api.v1.file :as file]
            [plaid.sql.common :as psc]
            [plaid.test-helpers :refer [add-project-reader add-project-writer create-test-document
                                        create-test-project mp3-file staged-names stored-names with-temp-media]])
  (:import [java.io File]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

(defn- text-file ^File [s]
  (doto (File/createTempFile "plaid-file-" ".tmp") (.deleteOnExit) (spit s)))

(defn- upload!
  [who p filename content & [id]]
  (let [file (text-file content)
        r (rest-handler (assoc (who :post (str "/api/v1/projects/" p "/files"))
                               :multipart-params
                               (cond-> {"file" {:filename filename :tempfile file :size (.length file)}}
                                 id (assoc "id" (str id)))))]
    {:status (:status r) :body (parse-response-body r)}))

(defn- upload-recording! [d filename content]
  (let [file (mp3-file content)]
    (:status (rest-handler (assoc (admin-request :put (str "/api/v1/documents/" d "/media"))
                                  :multipart-params {"file" {:filename filename :tempfile file :size (.length file)}})))))

(defn- path-of [f] (str "/api/v1/files/" f))

(defn- content [who f & [headers]]
  (rest-handler (update (who :get (str (path-of f) "/content")) :headers merge headers)))

(defn- text-of [{:keys [body]}]
  (if (instance? java.nio.ByteBuffer body)
    (str (.decode (java.nio.charset.Charset/forName "UTF-8") (.duplicate ^java.nio.ByteBuffer body)))
    (slurp body)))

(defn- listed [who p]
  (:entries (:body (api-call who {:method :get :path (str "/api/v1/projects/" p "/files")}))))

(deftest a-file-through-its-routes
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            r (upload! admin-request p "guide.txt" "a style guide")
            f (:body r)
            id (:file/id f)]
        (is (= 201 (:status r)))
        (is (= #{:file/id :file/project :file/name :file/type :file/size :file/sha256 :file/created-by
                 :file/created-at}
               (set (keys f)))
            "no document and no duration when there are none")
        (is (= f (:body (api-call admin-request {:method :get :path (path-of id)}))))
        (is (= [f] (listed admin-request p)))
        (let [r (api-call admin-request {:method :patch :path (path-of id) :body {:name "cafe\u0301.txt"}})]
          (is (= 200 (:status r)))
          (is (= (assoc f :file/name "caf\u00e9.txt") (:body r))))
        (is (= 400 (:status (api-call admin-request {:method :patch :path (path-of id) :body {:name "a/b"}}))))
        (is (= 204 (:status (api-call admin-request {:method :delete :path (path-of id)}))))
        (is (= 404 (:status (api-call admin-request {:method :get :path (path-of id)}))))
        (is (= 404 (:status (content admin-request id))))
        (is (empty? (listed admin-request p)))))))

(deftest a-reader-reads-and-a-writer-writes
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            id (:file/id (:body (upload! admin-request p "a.txt" "abc")))
            all (fn [who]
                  [(:status (api-call who {:method :get :path (str "/api/v1/projects/" p "/files")}))
                   (:status (api-call who {:method :get :path (path-of id)}))
                   (:status (content who id))
                   (:status (upload! who p "b.txt" "x"))
                   (:status (api-call who {:method :patch :path (path-of id) :body {:name "c.txt"}}))
                   (:status (api-call who {:method :delete :path (path-of id)}))])]
        (add-project-reader admin-request p "user1@example.com")
        (is (= [403 403 403 403 403 403] (all user2-request)))
        (is (= [200 200 200 403 403 403] (all user1-request)))
        (is (= 1 (count (stored-names))))
        (add-project-writer admin-request p "user2@example.com")
        (is (= [200 200 200 201 200 204] (all user2-request)))))))

(deftest a-download-is-an-attachment-in-ranges
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            {:file/keys [id sha256]} (:body (upload! admin-request p "page.html" "<html><script>1</script>"))
            whole (content admin-request id)
            etag (str "\"" sha256 "\"")]
        (is (= "<html><script>1</script>" (text-of whole)))
        (doseq [[status res] [[200 whole]
                              [206 (content admin-request id {"range" "bytes=0-5"})]
                              [304 (content admin-request id {"if-none-match" etag})]]]
          (testing status
            (is (= status (:status res)))
            (is (= {"X-Content-Type-Options" "nosniff" "Content-Security-Policy" "sandbox"
                    "Cache-Control" "private, no-cache" "ETag" etag
                    "Content-Disposition" "attachment; filename=\"page.html\"; filename*=UTF-8''page.html"}
                   (select-keys (:headers res) ["X-Content-Type-Options" "Content-Security-Policy" "Cache-Control"
                                                "ETag" "Content-Disposition"])))))
        (is (= 416 (:status (content admin-request id {"range" "bytes=99-"}))))
        (let [ranged (content admin-request id {"range" "bytes=6-13"})]
          (is (= "<script>" (text-of ranged)))
          (is (= "bytes 6-13/24" (get-in ranged [:headers "Content-Range"]))))
        (testing "bytes missing on the server"
          (is (.delete (media/bytes-of id)))
          (is (= 404 (:status (content admin-request id)))))))))

(deftest a-download-keeps-any-name
  (is (= "attachment; filename=\"a__b__.txt\"; filename*=UTF-8''a%22%5Cb%C3%A9%25.txt"
         (file/content-disposition "a\"\\b\u00e9%.txt")))
  (is (= "attachment; filename=\"_ x.pdf\"; filename*=UTF-8''%E2%80%AE%20x.pdf"
         (file/content-disposition "\u202e x.pdf")))
  (is (every? #(<= 0x20 (int %) 0x7e) (file/content-disposition "\ud83c\udfa4 \u05e9.txt"))))

(deftest what-an-upload-is-refused-for
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            post (str "/api/v1/projects/" p "/files")]
        (is (= 400 (:status (upload! admin-request p "a.txt" ""))))
        (is (= 400 (:status (upload! admin-request p "folder/" "x"))))
        (is (= 400 (:status (upload! admin-request p "a.txt" "x" "not-an-id"))))
        (is (= 400 (:status (upload! admin-request p "a.txt" "x" (random-uuid)))) "a v4 id")
        (is (= 400 (:status (rest-handler (assoc (admin-request :post post) :multipart-params {})))))
        (testing "an id sent twice, or as a file"
          (let [file {:filename "a.txt" :tempfile (text-file "x") :size 1}]
            (doseq [id [["a" "b"] file]]
              (is (= 400 (:status (rest-handler (assoc (admin-request :post post)
                                                       :multipart-params {"file" file "id" id}))))))))
        (testing "over the limit, and exactly at it"
          (with-redefs [media/get-max-file-size (constantly 3)]
            (let [r (upload! admin-request p "a.txt" "abcd")]
              (is (= 413 (:status r)))
              (is (= {:max-bytes 3 :size 4} (select-keys (:body r) [:max-bytes :size]))))
            (is (= 201 (:status (upload! admin-request p "a.txt" "abc"))))))
        (is (= 1 (count (listed admin-request p)) (count (stored-names))))
        (is (empty? (staged-names)))
        (testing "a past state of the list is not kept"
          (is (= 400 (:status (api-call admin-request {:method :get :path (str post "?as-of=2026-12-27T00:00:00Z")})))))))))

(deftest an-upload-whose-answer-was-lost
  ;; The clients read the file by the id they sent, or send it again.
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            id (psc/new-uuid)
            read-back #(api-call admin-request {:method :get :path (path-of id)})]
        (is (= 404 (:status (read-back))) "it never arrived")
        (let [stored (upload! admin-request p "a.txt" "abc" id)
              again (upload! admin-request p "a.txt" "abc" id)]
          (is (= [201 id] [(:status stored) (:file/id (:body stored))]))
          (is (= (:body stored) (:body (read-back))))
          (is (= 409 (:status again)))
          (is (= {:id-taken true :id (str id)}
                 (-> (select-keys (:body again) [:id-taken :id]) (update :id str))))
          (is (= [(:body stored)] (listed admin-request p))))))))

(deftest an-upload-as-a-client-sends-it
  ;; The body itself, parsed as the server parses it. A client writes a double
  ;; quote in a file name as %22.
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            id (psc/new-uuid)
            body (str/join "\r\n" ["--B" "Content-Disposition: form-data; name=\"id\"" "" (str id)
                                   "--B" "Content-Disposition: form-data; name=\"file\"; filename=\"caf\u00e9 %22q%22.txt\""
                                   "Content-Type: text/plain" "" "abc" "--B--" ""])
            bytes (.getBytes ^String body "UTF-8")
            r (rest-handler (-> (admin-request :post (str "/api/v1/projects/" p "/files"))
                                (assoc :body (java.io.ByteArrayInputStream. bytes)
                                       :content-type "multipart/form-data; boundary=B"
                                       :content-length (count bytes))
                                (update :headers assoc
                                        "content-type" "multipart/form-data; boundary=B"
                                        "content-length" (str (count bytes)))))]
        (is (= 201 (:status r)))
        (is (= [id "caf\u00e9 \"q\".txt" 3]
               ((juxt :file/id :file/name :file/size) (parse-response-body r))))))))

(deftest a-recording-is-listed-and-deleted-from-its-document
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            d (create-test-document admin-request p "Story")
            _ (is (= 201 (upload-recording! d "take.mp3" "x")))
            [f] (listed admin-request p)
            r (api-call admin-request {:method :delete :path (path-of (:file/id f))})]
        (is (= "Story" (:name (:file/document f))))
        (is (= 409 (:status r)))
        (is (true? (:in-use (:body r))))
        (is (= "Story" (:name (:document (:body r)))))
        (is (string? (:error (:body r))))
        (is (= 200 (:status (content admin-request (:file/id f)))))
        (testing "a refused batch loses nothing, a kept one takes the bytes"
          (let [del-media {:path (str "/api/v1/documents/" d "/media") :method "delete"}
                batch (fn [ops] (:status (api-call admin-request {:method :post :path "/api/v1/batch" :body ops})))
                other (:file/id (:body (upload! admin-request p "a.txt" "abc")))
                del {:path (path-of other) :method "delete"}]
            (is (= 404 (batch [del-media del del])))
            (is (= 2 (count (listed admin-request p)) (count (stored-names))))
            (is (= 200 (batch [del-media del])))
            (is (empty? (listed admin-request p)))
            (is (empty? (stored-names)))))))))

(deftest a-deleted-document-takes-its-recording-with-it
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            d (create-test-document admin-request p "Story")
            _ (upload-recording! d "take.mp3" "x")
            before (str (java.time.Instant/now))]
        (Thread/sleep 5)
        (is (= 204 (:status (api-call admin-request {:method :delete :path (str "/api/v1/documents/" d)}))))
        (is (empty? (listed admin-request p)))
        (is (empty? (stored-names)))
        (testing "read as it was, it has none"
          (is (nil? (:document/media-url
                     (:body (api-call admin-request {:method :get
                                                     :path (str "/api/v1/documents/" d "?as-of=" before)}))))))))))
