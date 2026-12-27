(ns plaid.sql.file-test
  "Files as operations: what each writes to the table, the disk and the audit
  log, what a refused one leaves, and two at once."
  (:require [clojure.string :as str]
            [clojure.test :refer [deftest is testing use-fixtures]]
            [plaid.fixtures :refer [admin-request api-call db with-admin with-clean-db with-db
                                    with-mount-states with-rest-handler with-test-users]]
            [plaid.media.storage :as media]
            [plaid.rest-api.v1.media :as rest-media]
            [plaid.sql.common :as psc]
            [plaid.sql.constraints.layer]
            [plaid.sql.document :as doc]
            [plaid.sql.file :as pfile]
            [plaid.sql.operation :as op]
            [plaid.test-helpers :refer [create-test-document create-test-project mp3-file put-file!
                                        staged-names stored-names with-temp-media]])
  (:import [java.io File]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

(def ^:private me "admin@example.com")

(defn- text-file ^File [s]
  (doto (File/createTempFile "plaid-file-" ".tmp") (.deleteOnExit) (spit s)))

(defn- create! [p filename content & {:keys [id]}]
  (pfile/create db p {:id id :filename filename :temp-file (text-file content)} me))

(defn- file-ops []
  (mapv (juxt :op_type :description :project_id :document_id)
        (psc/q db {:select [:op_type :description :project_id :document_id] :from [:operations]
                   :where [:or [:like :op_type "file/%"] [:like :op_type "media/%"]] :order-by [:ts :id]})))

(deftest a-file-is-stored-renamed-and-deleted
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            id (:extra (create! p "style guide.txt" "abc"))]
        (is (= {:file/id id :file/project p :file/name "style guide.txt" :file/type "text/plain" :file/size 3
                :file/sha256 "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
                :file/created-by me}
               (dissoc (pfile/get db id) :file/created-at)))
        (is (= "abc" (slurp (media/bytes-of id))))
        (is (true? (:success (pfile/rename db id "guide.txt" me))))
        (is (= "guide.txt" (:file/name (pfile/get db id))))
        (testing "the name it has already writes nothing"
          (is (true? (:success (pfile/rename db id "guide.txt" me)))))
        (is (true? (:success (pfile/delete db id me))))
        (is (nil? (pfile/get db id)))
        (is (empty? (stored-names)))
        (is (= [["file/create" "Upload file \"style guide.txt\"" p nil]
                ["file/rename" "Rename file \"style guide.txt\" to \"guide.txt\"" p nil]
                ["file/delete" "Delete file \"guide.txt\"" p nil]]
               (file-ops)))
        (is (empty? (psc/q db {:select [:*] :from [:audit_writes] :where [:= :target_table "files"]}))
            "no row images, so no time travel")
        (testing "what is gone is 404"
          (is (= 404 (:code (pfile/rename db id "x" me))))
          (is (= 404 (:code (pfile/delete db id me)))))))))

(deftest a-recording-is-a-file-in-use
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            d (create-test-document admin-request p "Story")]
        (is (true? (:success (rest-media/upload! db d (mp3-file "x") "folder/take 1.mp3" me))))
        (let [row (media/recording db d)
              f (pfile/get db (:id row))]
          (is (= {:id d :name "Story"} (:file/document f)))
          (is (= ["take 1.mp3" "audio/mpeg" 5 me p]
                 ((juxt :file/name :file/type :file/size :file/created-by :file/project) f)))
          (testing "deleting it as a file is refused, with the document"
            (let [r (pfile/delete db (:id row) me)]
              (is (= 409 (:code r)))
              (is (= {:in-use true :document {:id d :name "Story"}} (:error-body r)))
              (is (.exists (media/bytes-of (:id row))))))
          (testing "renaming it is not, and its media-url stays"
            (let [url (media/media-url db d)]
              (is (true? (:success (pfile/rename db (:id row) "other.mp3" me))))
              (is (= url (media/media-url db d)))))
          (is (true? (:success (rest-media/delete! db d me))))
          (is (empty? (stored-names)))
          (is (= [["media/upload" (str "Upload media file \"folder/take 1.mp3\" to document " d) p d]
                  ["file/rename" "Rename file \"take 1.mp3\" to \"other.mp3\"" p nil]
                  ["media/delete" (str "Delete media file \"other.mp3\" of document " d) p d]]
                 (file-ops))))))))

(deftest a-recording-is-never-refused-for-its-name
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            mic "\ud83c\udfa4"
            stored (fn [filename]
                     (let [d (create-test-document admin-request p (str (random-uuid)))]
                       (is (true? (:success (rest-media/upload! db d (mp3-file "x") filename me))))
                       (:name (media/recording db d))))]
        (is (= "recording.mp3" (stored "  ")))
        (is (= (str (str/join (repeat 251 mic)) ".mp3")
               (stored (str (str/join (repeat 300 mic)) ".mp3")))
            "cut at 255 characters, none in half, with its ending")))))

(deftest what-a-name-becomes
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            mics #(str/join (repeat % "\ud83c\udfa4"))
            named (fn [filename]
                    (let [r (create! p filename "x")]
                      (if (:success r) (:file/name (pfile/get db (:extra r))) (:code r))))]
        (doseq [[sent stored] [["a.txt" "a.txt"]
                               ["C:\\Users\\me\\a.txt" "a.txt"]
                               ["../../etc/passwd" "passwd"]
                               ["a\tb\nc\u0000d\u0085.txt" "a_b_c_d_.txt"]
                               ["cafe\u0301.txt" "caf\u00e9.txt"]
                               ;; how multipart bodies write a double quote
                               ["caf\u00e9 %22q%22.pdf" "caf\u00e9 \"q\".pdf"]
                               ["100%.pdf" "100%.pdf"]
                               ["\u05e9\u05dc\u05d5\u05dd \"x\".pdf" "\u05e9\u05dc\u05d5\u05dd \"x\".pdf"]
                               [(mics 255) (mics 255)]
                               [(mics 256) 400]
                               ["" 400] [nil 400] ["   " 400] ["folder/" 400]]]
          (is (= stored (named sent)) (pr-str sent)))
        (testing "a rename refuses what an upload repairs"
          (let [id (:extra (create! p "a.txt" "x"))]
            (doseq [bad ["a/b" "a\\b" "a\nb" "a\u0000b" "" "  " (mics 256) (str (char 0xD83C))]]
              (is (= 400 (:code (pfile/rename db id bad me))) (pr-str bad)))
            (is (= "a.txt" (:file/name (pfile/get db id))))))
        (is (empty? (staged-names)))))))

(deftest two-files-may-share-a-name-and-pages-are-by-name-then-id
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            ids (vec (for [n ["b" "a" "b" "c" "a"]] (:extra (create! p n "x"))))
            all (:entries (pfile/list-in-project db p {:limit 100}))]
        (is (= (sort-by (juxt first (comp str second)) (map vector ["b" "a" "b" "c" "a"] ids))
               (map (juxt :file/name :file/id) all)))
        (testing "a page at a time"
          (let [path (str "/api/v1/projects/" p "/files?limit=2")
                pages (loop [cursor nil seen []]
                        (let [{:keys [entries next-cursor]}
                              (:body (api-call admin-request {:method :get
                                                              :path (cond-> path cursor (str "&cursor=" cursor))}))
                              seen (conj seen entries)]
                          (if next-cursor (recur next-cursor seen) seen)))]
            (is (= [2 2 1] (map count pages)))
            (is (= (map :file/id all) (map :file/id (apply concat pages))))))))))

(deftest a-refused-write-leaves-nothing-behind
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            d (create-test-document admin-request p "D")
            clean? #(and (empty? (stored-names)) (empty? (staged-names))
                         (empty? (psc/q db {:select [:id] :from [:files]})))]
        (testing "refused before anything is staged"
          (is (= 400 (:code (create! p "a.txt" ""))))
          (is (clean?)))
        (testing "refused in the transaction, before the bytes are put in place"
          (is (= 400 (:code (create! (psc/new-uuid) "a.txt" "x"))))
          (is (= 400 (:code (create! p "a.txt" "x" :id (random-uuid)))) "a v4 id")
          (is (clean?)))
        (testing "failed after they were, on the way to the commit"
          (with-redefs [plaid.sql.constraints.layer/finish!
                        (fn [& _]
                          (is (= 1 (count (stored-names))) "the bytes are there")
                          (throw (ex-info "no" {:code 422})))]
            (is (= 422 (:code (create! p "a.txt" "x"))))
            (is (clean?))
            (is (= 422 (:code (rest-media/upload! db d (mp3-file "x") "a.mp3" me))))
            (is (clean?))))
        (testing "a folder that takes no file"
          (with-redefs [media/put-in-place! (fn [& _] (throw (java.nio.file.NoSuchFileException. "/srv/secret")))]
            (let [r (create! p "a.txt" "x")]
              (is (= 500 (:code r)))
              (is (not (str/includes? (:error r) "secret")))))
          (with-redefs [media/stage! (fn [& _] (throw (java.nio.file.NoSuchFileException. "/srv/secret")))]
            (is (= {:success false :error "Could not store the file." :code 500} (create! p "a.txt" "x")))
            (is (= "Could not store the media file."
                   (:error (rest-media/upload! db d (mp3-file "x") "a.mp3" me)))))
          (is (clean?)))
        (is (empty? (file-ops)) "and no entry")))))

(deftest a-write-that-failed-but-landed-keeps-its-bytes
  ;; A COMMIT can fail and yet be durable. The row then stands, so its bytes must.
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            real op/submit-operation*]
        (with-redefs [op/submit-operation* (fn [& args]
                                             (apply real args)
                                             {:success false :code 500 :error "Internal error"})]
          (is (= 500 (:code (create! p "a.txt" "abc")))))
        (let [all (:entries (pfile/list-in-project db p {:limit 10}))]
          (is (= 1 (count all)))
          (is (= "abc" (slurp (media/bytes-of (:file/id (first all)))))))))))

(deftest a-resent-upload-never-touches-the-first-ones-bytes
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            id (psc/new-uuid)]
        (is (true? (:success (create! p "a.txt" "first" :id id))))
        (is (= 409 (:code (create! p "a.txt" "second" :id id))))
        (is (= "first" (slurp (media/bytes-of id))))
        (testing "nor does one whose id another kind of row holds"
          (is (= 409 (:code (create! p "a.txt" "x" :id p)))))
        (testing "nor one sent between a delete's commit and the removal of its bytes"
          (let [after! op/after-commit!
                resent (atom nil)]
            (with-redefs [op/after-commit! (fn [f]
                                             (reset! resent (create! p "a.txt" "third" :id id))
                                             (after! f))]
              (is (true? (:success (pfile/delete db id me)))))
            (is (= 409 (:code @resent))))
          (is (empty? (stored-names)))
          (is (nil? (pfile/get db id))))
        (is (empty? (staged-names)))))))

(defn- at-once [n f]
  (let [go (promise)
        all (mapv (fn [i] (future @go (f i))) (range n))]
    (deliver go true)
    (mapv deref all)))

(deftest two-uploads-at-once
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            d (create-test-document admin-request p "D")]
        (testing "of one document's recording: one is stored, the others are told of it"
          (let [rs (at-once 4 (fn [i] (rest-media/upload! db d (mp3-file (str "take " i)) (str i ".mp3") me)))
                lost (remove :success rs)
                row (media/recording db d)]
            (is (= 3 (count lost)))
            (is (every? #(= 409 (:code %)) lost))
            (is (every? #(= {:media-exists true :media-url (media/media-url db d)} (:error-body %)) lost))
            (is (= #{(str (:id row))} (stored-names)))
            (is (str/ends-with? (slurp (media/bytes-of (:id row))) (str "take " (first (:name row))))
                "the bytes are its own")))
        (testing "under one id: one is stored"
          (let [id (psc/new-uuid)
                rs (at-once 4 (fn [i] (create! p (str i) (str "body " i) :id id)))]
            (is (= 1 (count (filter :success rs))))
            (is (= (str "body " (:file/name (pfile/get db id))) (slurp (media/bytes-of id))))))
        (is (empty? (staged-names)))))))

(deftest a-recording-whose-bytes-are-missing-is-no-recording
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            d (create-test-document admin-request p "D")
            gone (put-file! p {:document d :type "audio/mpeg" :bytes nil})]
        (is (nil? (:document/media-url (doc/get db d))))
        (testing "an upload takes its place"
          (is (true? (:success (rest-media/upload! db d (mp3-file "x") "a.mp3" me))))
          (is (nil? (pfile/get db gone)))
          (is (some? (:document/media-url (doc/get db d)))))))))

(deftest a-copy-has-bytes-of-its-own
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            d (create-test-document admin-request p "D")
            _ (rest-media/upload! db d (mp3-file "x") "a.mp3" me)
            source (media/recording db d)
            c (:id (:body (api-call admin-request {:method :post :path (str "/api/v1/documents/" d "/copy")
                                                   :body {:name "C"}})))
            row (media/recording db c)
            same (juxt :project_id :name :type :size :sha256 :duration)]
        (is (= (same source) (same row)))
        (is (not= (:id source) (:id row)))
        (is (true? (:success (doc/delete db d me))))
        (is (= #{(str (:id row))} (stored-names)) "deleting the source leaves the copy's")
        (testing "refused when the copy is gone, has one by now, or its project is being deleted"
          (let [bare (create-test-document admin-request p "Bare")]
            (is (false? (:success (pfile/copy-recording! db row (psc/new-uuid) me))))
            (is (= "Media file already exists. Delete existing file first."
                   (:error (pfile/copy-recording! db row c me))))
            (psc/execute! db {:update :projects :set {:deleted_at (psc/now-iso)} :where [:= :id p]})
            (is (false? (:success (pfile/copy-recording! db row bare me))))
            (is (= #{(str (:id row))} (stored-names)))
            (is (empty? (staged-names)))))))))

(deftest an-undone-creation-takes-the-recording
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            other (put-file! p {})
            d (create-test-document admin-request p "D")
            entry (:id (psc/q1 db {:select [:id] :from [:operations] :where [:= :op_type "document/create"]}))
            undo! (fn [query] (:status (api-call admin-request
                                                 {:method :post
                                                  :path (str "/api/v1/audit/entries/" entry "/undo" query)})))]
        (put-file! p {:document d :type "audio/mpeg"})
        (is (= 200 (undo! "?dry-run=true")))
        (is (= 2 (count (stored-names))) "a preview takes nothing")
        (is (= 200 (undo! "")))
        (is (nil? (doc/get db d)))
        (is (= #{(str other)} (stored-names)))))))

(deftest a-project-that-is-not-being-deleted-keeps-its-bytes
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            f (put-file! p {})]
        (is (zero? (pfile/delete-project-bytes! db p)))
        (is (= #{(str f)} (stored-names)))
        (is (= 204 (:status (api-call admin-request {:method :delete :path (str "/api/v1/projects/" p)}))))
        (is (empty? (stored-names)))
        (is (empty? (psc/q db {:select [:id] :from [:files]})))))))
