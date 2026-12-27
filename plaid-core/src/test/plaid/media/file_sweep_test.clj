(ns plaid.media.file-sweep-test
  "What a server killed between two steps of storing, copying or deleting a
  file leaves behind: a file whole, with its row, or something the sweep at
  the next start removes. And what the sweep must leave alone.

  A kill is an Error thrown at the step, with every clean-up of the process
  taken away: a dead process cleans nothing up."
  (:require [clojure.java.io :as io]
            [clojure.test :refer [deftest is testing use-fixtures]]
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

(deftest a-kill-while-storing-leaves-nothing-after-the-sweep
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
            (is (not (whole?)))
            (is (= {:found 1 :deleted 1 :failed 0} (sweep!)))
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

(deftest the-sweep-takes-only-what-no-row-names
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
            orphan (media/bytes-of (psc/new-uuid))
            staged (io/file (media/files-dir) ".staging" "123")
            envelope-of (envelope/envelope-file media-dir d true)
            envelope-orphan (envelope/envelope-file media-dir (psc/new-uuid) true)]
        (io/make-parents staged)
        (io/make-parents envelope-of)
        (doseq [f (concat old [unnamed orphan staged envelope-of envelope-orphan])]
          (spit f "x"))
        (sweep!)
        (is (= (into #{"README.txt"} (map str) [kept recording]) (stored-names)))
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
      (let [orphan (media/bytes-of (psc/new-uuid))]
        (io/make-parents orphan)
        (spit orphan "x")
        (with-redefs [psd/with-tx* (fn [& _] (throw (org.sqlite.SQLiteException.
                                                     "busy" org.sqlite.SQLiteErrorCode/SQLITE_BUSY)))]
          (is (= {:found 0 :deleted 0 :failed 0} (sweep!))))
        (is (.exists orphan))
        (sweep!)
        (is (not (.exists orphan)))))))
