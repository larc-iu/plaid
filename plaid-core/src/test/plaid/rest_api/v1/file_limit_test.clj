(ns plaid.rest-api.v1.file-limit-test
  "How much a project's files may take together: every way a file gets into a
  project is held to it, only an admin sets a project's own, and nothing
  already stored is touched by one."
  (:require [clojure.test :refer [deftest is testing use-fixtures]]
            [plaid.fixtures :refer [admin-request api-call db parse-response-body rest-handler user1-request
                                    user2-request with-admin with-clean-db with-db with-mount-states
                                    with-rest-handler with-test-users]]
            [plaid.media.storage :as media]
            [plaid.rest-api.v1.auth :as auth]
            [plaid.server.config :as config]
            [plaid.sql.common :as psc]
            [plaid.sql.file :as file]
            [plaid.sql.project :as prj]
            [ring.mock.request :as mock]
            [plaid.test-helpers :refer [add-project-reader add-project-writer
                                        create-test-document create-test-project mp3-file put-file! staged-names
                                        stored-names with-temp-media]])
  (:import [java.io File]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

(defn- send-file [who method path filename ^File file]
  (let [r (rest-handler (assoc (who method path)
                               :multipart-params {"file" {:filename filename :tempfile file :size (.length file)}}))]
    {:status (:status r) :body (parse-response-body r)}))

(defn- upload! [who p content]
  (send-file who :post (str "/api/v1/projects/" p "/files") "a.txt"
             (doto (File/createTempFile "plaid-file-" ".tmp") (.deleteOnExit) (spit content))))

(defn- record! [d content]
  (send-file admin-request :put (str "/api/v1/documents/" d "/media") "take.mp3" (mp3-file content)))

(defn- set-limit! [who p n]
  (api-call who {:method :put :path (str "/api/v1/projects/" p "/files-limit") :body {:max-bytes n}}))

(defn- project [who p]
  (:body (api-call who {:method :get :path (str "/api/v1/projects/" p)})))

(def ^:private usage (comp :project/file-usage project))

(defn- refusal
  "The status of `r` and the numbers its refusal gives."
  [r]
  [(:status r) (select-keys (:body r) [:project-full :project-max-bytes :project-used-bytes :size :max-bytes])])

(deftest an-upload-that-would-take-the-project-over-its-limit
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            f (:file/id (:body (upload! admin-request p "abcdef")))]
        (is (= {:used-bytes 6 :max-bytes nil :own-limit false} (usage admin-request p)))
        (is (= 200 (:status (set-limit! admin-request p 10))))
        (is (= {:used-bytes 6 :max-bytes 10 :own-limit true} (usage admin-request p)))
        (testing "one byte over is refused with the numbers, and nothing of it is kept"
          (let [r (upload! admin-request p "12345")]
            (is (= [413 {:project-full true :project-max-bytes 10 :project-used-bytes 6 :size 5}] (refusal r)))
            (is (string? (:error (:body r)))))
          (is (= 1 (count (stored-names))))
          (is (empty? (staged-names))))
        (testing "exactly at it is stored"
          (is (= 201 (:status (upload! admin-request p "1234"))))
          (is (= 10 (:used-bytes (usage admin-request p))))
          (is (= 413 (:status (upload! admin-request p "1")))))
        (testing "a limit below what is there removes nothing, and refuses more until enough is deleted"
          (is (= 200 (:status (set-limit! admin-request p 5))))
          (is (= {:used-bytes 10 :max-bytes 5 :own-limit true} (usage admin-request p)))
          (is (= 2 (count (stored-names))))
          (is (= 413 (:status (upload! admin-request p "1"))))
          (is (= 200 (:status (api-call admin-request {:method :patch :path (str "/api/v1/files/" f)
                                                       :body {:name "b.txt"}}))))
          (is (= 204 (:status (api-call admin-request {:method :delete :path (str "/api/v1/files/" f)}))))
          (is (= 201 (:status (upload! admin-request p "1")))))
        (testing "0 is no limit"
          (is (= 200 (:status (set-limit! admin-request p 0))))
          (is (= {:used-bytes 5 :max-bytes nil :own-limit true} (usage admin-request p)))
          (is (= 201 (:status (upload! admin-request p "a longer one")))))))))

(deftest a-recording-counts-and-is-held-to-the-limit
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            [d other] (map #(create-test-document admin-request p %) ["One" "Two"])
            _ (is (= 201 (:status (record! d "x"))))
            size (:used-bytes (usage admin-request p))]
        (is (pos? size))
        (set-limit! admin-request p (inc size))
        (let [r (record! other "x")]
          (is (= [413 {:project-full true :project-max-bytes (inc size) :project-used-bytes size :size size}]
                 (refusal r))))
        (is (= 1 (count (stored-names))))
        (testing "a document that has a recording is refused for that, as before"
          (is (= 409 (:status (record! d "x")))))
        (testing "one replaced counts for the difference"
          (is (= 204 (:status (api-call admin-request {:method :delete
                                                       :path (str "/api/v1/documents/" d "/media")}))))
          (is (= 201 (:status (record! d "xy"))))
          (is (= (inc size) (:used-bytes (usage admin-request p)))))
        (testing "so does one that takes the place of a recording whose bytes are missing"
          (is (.delete (media/bytes-of (:id (media/recording db d)))))
          (is (= 201 (:status (record! d "yz"))))
          (is (= (inc size) (:used-bytes (usage admin-request p)))))))))

(deftest a-copy-of-a-document-is-held-to-the-limit
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            d (create-test-document admin-request p "Recorded")
            _ (put-file! p {:document d :name "talk.mp3" :type "audio/mpeg" :bytes "audio"})
            copy! (fn [body] (api-call admin-request {:method :post :path (str "/api/v1/documents/" d "/copy")
                                                      :body body}))
            documents #(count (:entries (:body (api-call admin-request
                                                         {:method :get
                                                          :path (str "/api/v1/projects/" p "/documents")}))))]
        (set-limit! admin-request p 9)
        (is (= [413 {:project-full true :project-max-bytes 9 :project-used-bytes 5 :size 5}]
               (refusal (copy! {:name "Copy"}))))
        (is (= 1 (documents)) "no copy without its recording")
        (is (= 201 (:status (copy! {:name "Words only" :include-media false}))))
        (set-limit! admin-request p 10)
        (is (= 201 (:status (copy! {:name "Copy"}))))
        (is (= 10 (:used-bytes (usage admin-request p))))
        (testing "in a batch, the whole batch is refused with it"
          (let [before (documents)]
            (is (= 413 (:status (api-call admin-request
                                          {:method :post :path "/api/v1/batch"
                                           :body [{:path "/api/v1/documents" :method "post"
                                                   :body {:project-id p :name "First"}}
                                                  {:path (str "/api/v1/documents/" d "/copy") :method "post"
                                                   :body {:name "Second"}}]}))))
            (is (= before (documents)))))))))

(deftest a-copy-has-its-room-from-the-moment-it-is-made
  ;; The recording is stored after the copy has committed. A project that
  ;; fills in between used to leave the copy without it.
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            d (create-test-document admin-request p "Recorded")
            _ (put-file! p {:document d :name "talk.mp3" :type "audio/mpeg" :bytes "audio"})
            copy-recording! file/copy-recording!
            between (atom nil)
            copy! (fn [name key]
                    (let [r (rest-handler (cond-> (mock/json-body
                                                   (admin-request :post (str "/api/v1/documents/" d "/copy")) {:name name})
                                            key (mock/header "Idempotency-Key" key)))]
                      {:status (:status r) :body (parse-response-body r)}))
            recorded? (fn [r] (some? (media/recording db (:id (:body r)))))]
        (doseq [[name key limit] [["Plain" nil 10] ["Keyed" "copy-key-0001" 15]]]
          (set-limit! admin-request p limit)
          (with-redefs [file/copy-recording! (fn [& args]
                                               (reset! between (upload! admin-request p "1"))
                                               (apply copy-recording! args))]
            (let [r (copy! name key)]
              (is (= 201 (:status r)))
              (is (recorded? r))))
          (is (= [413 {:project-full true :project-max-bytes limit :project-used-bytes limit :size 1}]
                 (refusal @between))
              "the upload in between is the one refused")
          (is (= limit (:used-bytes (usage admin-request p)))))
        (testing "a copy rolled back, or whose recording could not be copied, keeps no room"
          (set-limit! admin-request p 20)
          (is (<= 400 (:status (api-call admin-request
                                         {:method :post :path "/api/v1/batch"
                                          :body [{:path (str "/api/v1/documents/" d "/copy") :method "post"
                                                  :body {:name "Undone"}}
                                                 {:path (str "/api/v1/documents/" (random-uuid)) :method "get"}]}))))
          (with-redefs [media/stage! (fn [_] (throw (java.io.IOException. "disk full")))]
            (is (= 201 (:status (copy! "Silent" nil)))))
          (is (= 201 (:status (upload! admin-request p "12345"))))
          (is (= 20 (:used-bytes (usage admin-request p)))))))))

(deftest copies-in-one-batch-count-each-other
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            d (create-test-document admin-request p "Recorded")
            _ (put-file! p {:document d :name "talk.mp3" :type "audio/mpeg" :bytes "audio"})
            batch! (fn [names]
                     (:status (api-call admin-request
                                        {:method :post :path "/api/v1/batch"
                                         :body (mapv (fn [n] {:path (str "/api/v1/documents/" d "/copy")
                                                              :method "post" :body {:name n}})
                                                     names)})))]
        (set-limit! admin-request p 14)
        (is (= 413 (batch! ["A" "B"])))
        (is (= 5 (:used-bytes (usage admin-request p))))
        (set-limit! admin-request p 15)
        (is (= 200 (batch! ["A" "B"])))
        (is (= 15 (:used-bytes (usage admin-request p))))))))

(deftest what-replaces-a-recording-may-be-smaller-while-the-project-is-over
  ;; A recording whose bytes are missing is replaced in one write.
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            d (create-test-document admin-request p "One")
            lose! #(.delete (media/bytes-of (:id (media/recording db d))))
            _ (is (= 201 (:status (record! d "xyz"))))
            size (:used-bytes (usage admin-request p))]
        (set-limit! admin-request p 1)
        (lose!)
        (is (= 413 (:status (record! d "wxyz"))) "a larger one")
        (is (= 201 (:status (record! d "xy"))))
        (is (= (dec size) (:used-bytes (usage admin-request p))))))))

(deftest two-uploads-at-once-do-not-pass-the-limit-together
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")]
        (set-limit! admin-request p 10)
        (let [statuses (->> (range 12)
                            (mapv (fn [_] (future (:status (upload! admin-request p "1234")))))
                            (mapv deref))]
          (is (= {201 2 413 10} (frequencies statuses)))
          (is (= 8 (:used-bytes (usage admin-request p))))
          (is (= 2 (count (stored-names)))))))))

(deftest an-upload-sent-again-counts-once
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            id (str (psc/new-uuid))
            send! #(:status (rest-handler
                             (assoc (admin-request :post (str "/api/v1/projects/" p "/files"))
                                    :multipart-params
                                    {"id" id
                                     "file" {:filename "a.txt" :size 4
                                             :tempfile (doto (File/createTempFile "plaid-file-" ".tmp")
                                                         (.deleteOnExit) (spit "1234"))}})))]
        (set-limit! admin-request p 4)
        (is (= [201 409 409] (repeatedly 3 send!)) "named as taken, and not as over the limit")
        (is (= 4 (:used-bytes (usage admin-request p))))))))

(deftest the-servers-limit-holds-until-a-project-has-its-own
  (with-temp-media
    (fn []
      (with-redefs [config/config (assoc-in config/config [:plaid.media/config :max-project-files-mb] 1)]
        (let [p (create-test-project admin-request "P")
              filler (put-file! p {:name "big" :type "text/plain" :bytes (apply str (repeat 1000000 "x"))})]
          (is (some? filler))
          (is (= {:used-bytes 1000000 :max-bytes 1000000 :own-limit false} (usage admin-request p)))
          (is (= 413 (:status (upload! admin-request p "1"))))
          (testing "raised, then cleared"
            (is (= {:used-bytes 1000000 :max-bytes 2000000 :own-limit true}
                   (:project/file-usage (:body (set-limit! admin-request p 2000000)))))
            (is (= 201 (:status (upload! admin-request p "1"))))
            (is (= {:used-bytes 1000001 :max-bytes 1000000 :own-limit false}
                   (:project/file-usage (:body (set-limit! admin-request p nil))))))
          (testing "0 in the server's setting is no limit"
            (with-redefs [config/config (assoc-in config/config [:plaid.media/config :max-project-files-mb] 0)]
              (is (= {:used-bytes 1000001 :max-bytes nil :own-limit false} (usage admin-request p)))
              (is (= 201 (:status (upload! admin-request p "1")))))))))))

(deftest only-an-admin-sets-it
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")]
        (is (= 403 (:status (set-limit! user1-request p 10))) "no member")
        (add-project-reader admin-request p "user1@example.com")
        (add-project-writer admin-request p "user2@example.com")
        (is (= [403 403] (map #(:status (set-limit! % p 10)) [user1-request user2-request])))
        (is (= {:used-bytes 0 :max-bytes nil :own-limit false} (usage user1-request p)) "a reader reads it")
        (api-call admin-request {:method :post :path (str "/api/v1/projects/" p "/maintainers/user1@example.com")})
        (is (= 403 (:status (set-limit! user1-request p 0))) "a maintainer")
        (testing "nor through anything else a maintainer writes"
          (api-call user1-request {:method :patch :path (str "/api/v1/projects/" p)
                                   :body {:name "Mine" :files-max-bytes 0 :files_max_bytes 0}})
          (api-call user1-request {:method :put :path (str "/api/v1/projects/" p "/config/files/max-bytes") :body 0})
          (is (false? (:own-limit (usage admin-request p)))))
        (testing "nor an admin's token that is scoped to the project, or one handed to a job"
          (let [token (auth/issue-delegated-token! db "fake-secret" "admin@example.com" [p])
                with-token (fn [method path] (-> (mock/request method path)
                                                 (mock/header "accept" "application/edn")
                                                 (mock/header "Authorization" (str "Bearer " token))))]
            (is (= 200 (:status (api-call with-token {:method :get :path (str "/api/v1/projects/" p)}))))
            (is (= 403 (:status (set-limit! with-token p 0))))
            (is (= 403 (:status (api-call with-token {:method :post :path "/api/v1/batch"
                                                      :body [{:path (str "/api/v1/projects/" p "/files-limit")
                                                              :method "put" :body {:max-bytes 0}}]}))))
            (is (false? (:own-limit (usage admin-request p))))))
        (testing "a project that is not there: 403, and 404 to an admin"
          (is (= [403 404] (map #(:status (set-limit! % (random-uuid) 10)) [user1-request admin-request]))))
        (testing "what is not a limit"
          (is (= [400 400 400] (map #(:status (set-limit! admin-request p %)) [-1 1.5 "10"])))
          (is (= 400 (:status (api-call admin-request {:method :put :path (str "/api/v1/projects/" p "/files-limit")
                                                       :body {}})))))))))

(deftest the-project-list-says-what-the-project-says
  (with-temp-media
    (fn []
      (let [[p q] (map #(create-test-project admin-request %) ["P" "Q"])]
        (upload! admin-request p "abc")
        (set-limit! admin-request p 10)
        (is (= {p {:used-bytes 3 :max-bytes 10 :own-limit true}
                q {:used-bytes 0 :max-bytes nil :own-limit false}}
               (into {} (map (juxt :project/id :project/file-usage)) (prj/get-accessible db "admin@example.com"))))
        (is (= (usage admin-request p)
               (:project/file-usage (:body (api-call admin-request {:method :patch :path (str "/api/v1/projects/" p)
                                                                    :body {:name "Renamed"}})))))))))

(deftest a-change-of-the-limit-is-in-the-projects-activity
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            said (fn [] (->> (:body (api-call admin-request {:method :get :path (str "/api/v1/projects/" p "/audit")}))
                             :entries
                             (mapcat :audit/ops)
                             (filter #(= :project/set-files-limit (keyword (:op/type %))))
                             (mapv :op/description)))]
        (doseq [n [20000000000 20000000000 0 nil nil 1500000]]
          (is (= 200 (:status (set-limit! admin-request p n)))))
        (is (= ["Set the limit on the project's files to 20000 MB"
                "Remove the limit on the project's files"
                "Set the limit on the project's files to the server's"
                "Set the limit on the project's files to 1.5 MB"]
               (said))
            "one entry for each change, none for the limit it had")))))
