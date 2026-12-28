(ns plaid.media.file-sweep-test
  "What a server killed between two steps of storing, copying or deleting a
  file leaves behind: a file whole, with its row, or something the sweep at
  the next start removes, or bytes no row names, which stay. And what else the
  sweep must leave alone, above all in a database put back from a backup.

  A kill is an Error thrown at the step, with every clean-up of the process
  taken away: a dead process cleans nothing up."
  (:require [clojure.java.io :as io]
            [clojure.test :refer [deftest is testing use-fixtures]]
            [next.jdbc :as jdbc]
            [plaid.fixtures :refer [admin-request api-call db with-admin with-clean-db with-db
                                    with-mount-states with-rest-handler with-test-users]]
            [plaid.media.envelope :as envelope]
            [plaid.media.storage :as media]
            [plaid.rest-api.v1.media :as rest-media]
            [plaid.server.project-removal :as removal]
            [plaid.sql.common :as psc]
            [plaid.sql.datasource :as psd]
            [plaid.sql.document :as doc]
            [plaid.sql.file :as pfile]
            [plaid.test-helpers :refer [create-test-document create-test-project mp3-file put-file!
                                        staged-names stored-names with-temp-media]])
  (:import [java.io File]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

(def ^:private me "admin@example.com")

(defn- text-file ^File [s]
  (doto (File/createTempFile "plaid-file-" ".tmp") (.deleteOnExit) (spit s)))

(defn- rows [] (psc/q db {:select [:*] :from [:files]}))

(defn- whole?
  "Every row has its bytes, of its size, and nothing else is stored or staged."
  []
  (and (= (stored-names) (set (map (comp str :id) (rows))))
       (every? #(= (:size %) (.length (media/bytes-of (:id %)))) (rows))
       (empty? (staged-names))))

(defn- kill [& _] (throw (Error. "killed")))

(defn- killed?
  "Whether `f` died of the kill."
  [f]
  (try (f) false
       (catch Throwable e (= "killed" (ex-message (last (take-while some? (iterate ex-cause e))))))))

(defn- sweep! [] (media/sweep-orphaned-media! db :test))

(def ^:private nothing {:found 0 :deleted 0 :failed 0})

(defn- recorded
  "The ids the database records as deleted files."
  []
  (set (map (comp str :id) (psc/q db {:select [:id] :from [:deleted_files]}))))

(defn- create! [p file-name & {:as more}]
  (pfile/create db p (merge {:filename file-name :temp-file (text-file "abc")} more) me))

(def ^:private writes
  "Each way bytes are stored, on a project and a document with no recording."
  [["a project file" (fn [p _ _] (pfile/create db p {:filename "a.txt" :temp-file (text-file "abc")} me))]
   ["a recording" (fn [_ d _] (rest-media/upload! db d (mp3-file "x") "a.mp3" me))]
   ["a document's copy" (fn [_ d source] (pfile/copy-recording! db source d me))]])

(defn- world []
  (let [p (create-test-project admin-request "P")
        with-one (create-test-document admin-request p "Recorded")
        _ (put-file! p {:document with-one :type "audio/mpeg" :name "s.mp3"})]
    [p (create-test-document admin-request p "Bare") (media/recording db with-one)]))

(deftest a-kill-while-storing-leaves-no-row-and-no-staged-copy
  (with-temp-media
    (fn []
      (doseq [[what write!] writes
              :let [[p d source] (world)
                    before (count (rows))
                    put! media/put-in-place!]]
        (testing what
          (testing "killed with the bytes staged and the row not committed"
            (with-redefs [media/unstage! (constantly nil)
                          media/put-in-place! kill]
              (is (killed? #(write! p d source))))
            (is (= before (count (rows))))
            (is (= 1 (count (staged-names))))
            (sweep!)
            (is (whole?)))
          (testing "killed with the bytes in place and the row not committed"
            (with-redefs [media/unstage! (constantly nil)
                          media/delete-bytes! (constantly false)
                          media/put-in-place! (fn [& args] (apply put! args) (kill))]
              (is (killed? #(write! p d source))))
            (is (= before (count (rows))))
            (testing "leaves bytes nothing tells from those of a lost row, so they stay"
              (let [[unclaimed :as all] (remove (set (map (comp str :id) (rows))) (stored-names))]
                (is (= 1 (count all)))
                (is (= nothing (sweep!) (sweep!)))
                (is (contains? (stored-names) unclaimed))
                (is (= 1 (:unclaimed (media/stats db))))
                (is (empty? (staged-names)))
                (io/delete-file (media/bytes-of unclaimed))))
            (is (whole?)))
          (testing "then it can be done"
            (is (true? (:success (write! p d source))))
            (is (= (inc before) (count (rows))))
            (is (whole?))
            (is (= {:found 0 :deleted 0 :failed 0} (sweep!)))
            (is (whole?))))))))

(deftest a-kill-before-the-envelope-leaves-the-recording-whole
  (with-temp-media
    (fn []
      (let [[_ d] (world)]
        (with-redefs [envelope/compute! kill]
          (is (killed? #(rest-media/upload! db d (mp3-file "x") "a.mp3" me))))
        (sweep!)
        (is (some? (media/media-url db d)))
        (is (whole?))))))

(deftest a-kill-while-deleting-leaves-the-file-or-something-swept
  (with-temp-media
    (fn []
      (doseq [[what delete!] [["a project file" (fn [_ f] (pfile/delete db f me))]
                              ["a recording" (fn [d _] (rest-media/delete! db d me))]
                              ["a document with one" (fn [d _] (doc/delete db d me))]]
              :let [p (create-test-project admin-request what)
                    d (create-test-document admin-request p "D")
                    f (put-file! p {})
                    r (put-file! p {:document d :type "audio/mpeg"})
                    gone (if (= what "a project file") f r)]]
        (testing what
          (testing "killed before the commit"
            (with-redefs [pfile/remove-bytes-after-commit! (constantly nil)
                          plaid.sql.constraints.layer/finish! kill]
              (is (killed? #(delete! d f))))
            (is (contains? (stored-names) (str gone)))
            (is (whole?)))
          (testing "killed after it, before the bytes go"
            (with-redefs [media/delete-bytes! kill]
              (is (killed? #(delete! d f))))
            (is (contains? (stored-names) (str gone)))
            (is (= {:found 1 :deleted 1 :failed 0} (sweep!)))
            (is (not (contains? (stored-names) (str gone))))
            (is (whole?))))))))

(deftest a-kill-while-removing-a-project-is-finished-at-the-next-start
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            other (put-file! (create-test-project admin-request "Other") {})
            d (create-test-document admin-request p "D")]
        (put-file! p {})
        (put-file! p {:document d :type "audio/mpeg"})
        (psc/execute! db {:update :projects :set {:deleted_at (psc/now-iso)} :where [:= :id p]})
        (testing "killed with some bytes gone and every row there"
          (let [delete! media/delete-bytes!
                n (atom 0)]
            (with-redefs [media/delete-bytes! (fn [id] (if (= 2 (swap! n inc)) (kill) (delete! id)))]
              (is (killed? #(removal/remove-project! db p)))))
          (is (= 2 (count (stored-names))))
          (is (= 3 (count (rows))))
          (sweep!)
          (removal/remove-project! db p)
          (is (= #{(str other)} (stored-names)))
          (is (whole?)))))))

(deftest the-sweep-takes-only-what-was-deleted
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            d (create-test-document admin-request p "D")
            kept (put-file! p {})
            recording (put-file! p {:document d :type "audio/mpeg"})
            media-dir (io/file (media/get-media-dir))
            ;; The layout before files had rows: the backfill reads these, and
            ;; going back to an older server needs them.
            old [(io/file media-dir (str d ".mp3")) (io/file media-dir (str (psc/new-uuid) ".wav"))
                 (io/file media-dir "README.txt")]
            unnamed (io/file (media/files-dir) "README.txt")
            unclaimed (media/bytes-of (psc/new-uuid))
            orphan-id (psc/new-uuid)
            orphan (media/bytes-of orphan-id)
            staged (io/file (media/files-dir) ".staging" "123")
            envelope-of (envelope/envelope-file media-dir d true)
            envelope-orphan (envelope/envelope-file media-dir (psc/new-uuid) true)]
        (io/make-parents staged)
        (io/make-parents envelope-of)
        (doseq [f (concat old [unnamed unclaimed orphan staged envelope-of envelope-orphan])]
          (spit f "x"))
        (psc/execute! db {:insert-into :deleted_files :values [{:id orphan-id}]})
        (is (= {:files 5 :orphans 1 :orphan-bytes 1 :unclaimed 1 :unclaimed-bytes 1}
               (dissoc (media/stats db) :directory :bytes)))
        (is (= {:found 1 :deleted 1 :failed 0} (sweep!)))
        (is (= (into #{"README.txt" (.getName unclaimed)} (map str) [kept recording]) (stored-names)))
        (is (empty? (staged-names)))
        (is (every? #(.exists ^File %) old) "the old layout is left alone")
        (is (.exists ^File envelope-of))
        (is (not (.exists ^File envelope-orphan)))
        (testing "an envelope is judged by its document, not by a files row"
          (psc/execute! db {:delete-from :files :where [:= :document_id d]})
          (sweep!)
          (is (.exists ^File envelope-of)))))))

(deftest the-sweep-waits-for-an-upload-that-has-not-committed
  ;; It lists the files and reads the rows under the write lock, which an
  ;; upload holds from its rename to its commit.
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            put! media/put-in-place!
            sweeping (atom nil)]
        (with-redefs [media/put-in-place! (fn [& args]
                                            (apply put! args)
                                            (reset! sweeping (future (sweep!)))
                                            (Thread/sleep 300))]
          (is (true? (:success (pfile/create db p {:filename "a.txt" :temp-file (text-file "abc")} me)))))
        (is (= {:found 0 :deleted 0 :failed 0} @@sweeping))
        (is (= 1 (count (rows))))
        (is (whole?))))))

(deftest a-sweep-that-finds-the-database-busy-is-skipped
  (with-temp-media
    (fn []
      (let [id (psc/new-uuid)
            orphan (media/bytes-of id)]
        (io/make-parents orphan)
        (spit orphan "x")
        (psc/execute! db {:insert-into :deleted_files :values [{:id id}]})
        (with-redefs [psd/with-tx* (fn [& _] (throw (org.sqlite.SQLiteException.
                                                     "busy" org.sqlite.SQLiteErrorCode/SQLITE_BUSY)))]
          (is (= {:found 0 :deleted 0 :failed 0} (sweep!))))
        (is (.exists orphan))
        (sweep!)
        (is (not (.exists orphan)))))))

(deftest a-database-put-back-from-a-backup-costs-no-file-its-bytes
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            d (create-test-document admin-request p "Before")
            before (put-file! p {:document d :type "audio/mpeg"})
            deleted-before (put-file! p {})
            _ (with-redefs [media/delete-bytes! (constantly false)]
                (is (true? (:success (pfile/delete db deleted-before me)))))
            backup (io/file (media/get-media-dir) ".." "backup.db")
            _ (jdbc/execute! db ["VACUUM INTO ?" (.getPath backup)])
            _ (create! p "a.txt")
            _ (is (true? (:success (rest-media/upload! db (create-test-document admin-request p "After")
                                                       (mp3-file "x") "a.mp3" me))))
            stored (stored-names)]
        (is (= 4 (count stored)))
        (with-open [older (psd/build-datasource (.getPath backup))]
          (testing "starts and stops, twice"
            (is (= {:found 1 :deleted 1 :failed 0} (media/sweep-orphaned-media! older :test)))
            (is (= [nothing nothing nothing]
                   (repeatedly 3 #(media/sweep-orphaned-media! older :test)))))
          (testing "only what the backup itself records as deleted went"
            (is (= (disj stored (str deleted-before)) (stored-names))))
          (is (= {:orphans 0 :unclaimed 2} (select-keys (media/stats older) [:orphans :unclaimed])))
          (testing "a delete made after it was put back still takes the bytes"
            (is (true? (:success (rest-media/delete! older d me))))
            (is (not (contains? (stored-names) (str before))))))
        (testing "and the newer one finds its files again"
          (is (every? #(.isFile (media/bytes-of (:id %))) (remove #(= before (:id %)) (rows)))))))))

(deftest every-way-a-row-goes-is-recorded
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            doc! #(create-test-document admin-request p %)
            kept (put-file! p {})]
        ;; The filesystem refuses every delete, so the record is all there is.
        (with-redefs [media/delete-bytes! (constantly false)]
          (testing "as a file, as a recording, with its document"
            (let [d1 (doc! "1") d2 (doc! "2")
                  f (put-file! p {})
                  r1 (put-file! p {:document d1 :type "audio/mpeg"})
                  r2 (put-file! p {:document d2 :type "audio/mpeg"})]
              (is (true? (:success (pfile/delete db f me))))
              (is (true? (:success (rest-media/delete! db d1 me))))
              (is (true? (:success (doc/delete db d2 me))))
              (is (= (set (map str [f r1 r2])) (recorded)))))
          (testing "with the creation of its document undone"
            (let [d (doc! "3")
                  r (put-file! p {:document d :type "audio/mpeg"})
                  entry (:id (psc/q1 db {:select [:id] :from [:operations]
                                         :where [:and [:= :op_type "document/create"] [:= :document_id d]]}))]
              (is (= 200 (:status (api-call admin-request {:method :post
                                                           :path (str "/api/v1/audit/entries/" entry "/undo")}))))
              (is (nil? (media/recording db d)))
              (is (contains? (recorded) (str r)))))
          (testing "with its project, whose history goes too"
            (let [q (create-test-project admin-request "Q")
                  files [(put-file! q {}) (put-file! q {:document (create-test-document admin-request q "D")
                                                        :type "audio/mpeg"})]]
              (reset! removal/purge-history? true)
              (try
                (is (= 204 (:status (api-call admin-request {:method :delete :path (str "/api/v1/projects/" q)}))))
                (finally (reset! removal/purge-history? false)))
              (is (nil? (psc/fetch-by-id db :projects q)))
              (is (every? (recorded) (map str files))))))
        (is (= 7 (count (stored-names))))
        (is (= {:found 6 :deleted 6 :failed 0} (sweep!)))
        (is (= #{(str kept)} (stored-names)))
        (is (whole?))
        (is (= nothing (sweep!)))))))

(deftest a-write-that-fails-records-no-deletion
  (with-temp-media
    (fn []
      (let [f (put-file! (create-test-project admin-request "P") {})]
        (with-redefs [plaid.sql.constraints.layer/finish! kill]
          (is (killed? #(pfile/delete db f me))))
        (is (empty? (recorded)))
        (is (whole?))))))

(deftest a-replacement-cut-short-leaves-the-old-recording-swept
  ;; A replacement is a delete and an upload.
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            d (create-test-document admin-request p "D")
            old (put-file! p {:document d :type "audio/mpeg"})]
        (with-redefs [media/delete-bytes! kill]
          (is (killed? #(rest-media/delete! db d me))))
        (is (= #{(str old)} (stored-names)))
        (testing "with the new one stored before the next start"
          (is (true? (:success (rest-media/upload! db d (mp3-file "new") "b.mp3" me))))
          (is (= {:found 1 :deleted 1 :failed 0} (sweep!)))
          (is (not (contains? (stored-names) (str old))))
          (is (some? (media/media-url db d)))
          (is (whole?)))
        (testing "a recording whose bytes were missing, replaced, stays gone when they come back"
          (let [lost (:id (media/recording db d))]
            (io/delete-file (media/bytes-of lost))
            (is (true? (:success (rest-media/upload! db d (mp3-file "newer") "c.mp3" me))))
            (spit (media/bytes-of lost) "from a copy of the media folder")
            (sweep!)
            (is (whole?))))))))

(deftest the-id-of-a-deleted-file-is-not-given-again
  ;; Or the backup below, put back, would have the sweep remove the only copy
  ;; of the later file.
  (with-temp-media
    (fn []
      (let [p (create-test-project admin-request "P")
            id (put-file! p {})]
        (is (true? (:success (pfile/delete db id me))))
        (let [again (create! p "again.txt" :id id)]
          (is (= 409 (:code again)))
          (is (= {:error "id-taken" :deleted true} (select-keys (:error-body again) [:error :deleted]))))
        (is (empty? (rows)))
        (is (empty? (stored-names)))
        (is (empty? (staged-names)))
        (testing "nor that of a deleted recording, or of a file gone with its project"
          (let [d (create-test-document admin-request p "D")
                recording (put-file! p {:document d :type "audio/mpeg"})
                q (create-test-project admin-request "Q")
                with-project (put-file! q {})]
            (is (true? (:success (rest-media/delete! db d me))))
            (is (= 204 (:status (api-call admin-request {:method :delete :path (str "/api/v1/projects/" q)}))))
            (doseq [id [recording with-project]]
              (is (= 409 (:code (create! p "again.txt" :id id)))))))))))

(deftest a-file-with-a-row-is-never-swept
  (with-temp-media
    (fn []
      (let [id (put-file! (create-test-project admin-request "P") {})]
        (psc/execute! db {:insert-into :deleted_files :values [{:id id}]})
        (is (= nothing (sweep!)))
        (is (= {:orphans 0 :unclaimed 0} (select-keys (media/stats db) [:orphans :unclaimed])))
        (is (whole?))))))
