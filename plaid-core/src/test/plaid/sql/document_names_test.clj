(ns plaid.sql.document-names-test
  "Document names are unique in a project (plaid.sql.document-names).

  The invariant: after any write, no two documents of a project share a
  name, ignoring case (`fold`), and each document's `name_key` is its name
  folded. Create and rename refuse a taken name with 422 and `name-taken`;
  a create or copy with `free-name` takes the first free \"Name (n)\"; a
  restore keeps the current name when the old one is taken; and the
  migration renames the documents that already shared a name, the oldest
  keeping it."
  (:require [clojure.string :as str]
            [clojure.test :refer [deftest is testing use-fixtures]]
            [migratus.core :as migratus]
            [next.jdbc :as jdbc]
            [next.jdbc.result-set :as rs]
            [plaid.fixtures :refer [db with-db with-mount-states with-rest-handler
                                    admin-request with-admin api-call
                                    assert-created assert-ok assert-status with-clean-db]]
            [plaid.sql.datasource :as psd]
            [plaid.sql.document-names :as names]
            [plaid.test-helpers :refer [create-test-project create-test-document temp-db-path
                                        latest-op-ts]]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin)
(use-fixtures :each with-clean-db)

(defn- create! [project name & {:as more}]
  (api-call admin-request {:method :post :path "/api/v1/documents"
                           :body (merge {:project-id project :name name} more)}))

(defn- rename! [doc-id name]
  (api-call admin-request {:method :patch :path (str "/api/v1/documents/" doc-id) :body {:name name}}))

(defn- copy! [doc-id name & {:as more}]
  (api-call admin-request {:method :post :path (str "/api/v1/documents/" doc-id "/copy")
                           :body (merge {:name name} more)}))

(defn- restore! [doc-id ts]
  (api-call admin-request {:method :post
                           :path (str "/api/v1/documents/" doc-id "/restore?as-of="
                                      (java.net.URLEncoder/encode (str ts) "UTF-8"))}))

(defn- names-in [project]
  (sort (map :name (jdbc/execute! db ["SELECT name FROM documents WHERE project_id = ?" project]
                                  {:builder-fn rs/as-unqualified-maps}))))

(defn- unique? [project]
  (let [rows (jdbc/execute! db ["SELECT name, name_key FROM documents WHERE project_id = ?" project]
                            {:builder-fn rs/as-unqualified-maps})]
    (and (every? #(= (names/fold (:name %)) (:name_key %)) rows)
         (apply distinct? nil (map :name_key rows)))))

(deftest fold-is-full-case-folding
  (is (= "story" (names/fold "STORY") (names/fold "Story") (names/fold "story")))
  (is (= (names/fold "STRASSE") (names/fold "Straße") (names/fold "STRAẞE")) "ß, ẞ and ss are one")
  (is (= (names/fold "ΣΟΦΟΣ") (names/fold "σοφος") (names/fold "σοφοσ")) "final sigma")
  (is (= (names/fold "ǅ") (names/fold "Ǆ") (names/fold "ǆ")) "a titlecase digraph")
  (is (= (names/fold "Ꭰ") (names/fold "ꭰ")) "Cherokee")
  (is (= (names/fold "Kafe\u0301") (names/fold "KAFÉ")) "composed")
  (is (not= (names/fold "Story") (names/fold "Story ")) "nothing but case"))

(deftest fold-is-python-casefold
  ;; REV7-CORE-2: the folded name is NFC(casefold(NFC(name))), value for
  ;; value, as Python's str.casefold gives it (the assistant's comparison).
  (testing "dotless i stays apart, as Turkic orthographies need"
    (is (not= (names/fold "kır") (names/fold "kir")))
    (is (not= (names/fold "KIR") (names/fold "kır")))
    (is (not= (names/fold "ı") (names/fold "I")))
    (is (= "k\u0131r" (names/fold "kır")))
    (is (= "kir" (names/fold "KIR"))))
  (testing "values as Python gives them"
    (is (= "\u13a0\u13a0" (names/fold "Ꭰꭰ")) "Cherokee folds to its capitals")
    (is (= "ffi" (names/fold "ﬃ")))
    (is (= "i\u0307stanbul" (names/fold "İstanbul")))
    (is (= "\u01f0" (names/fold "ǰ")))
    (is (= "\u03b1\u03b9" (names/fold "ᾼ")))
    (is (= "ss" (names/fold "ẞ")))
    (is (= "k" (names/fold "\u212a")) "Kelvin sign")
    (is (= "\u03c3\u03b1\u03c3" (names/fold "ΣΑΣ")))))

(deftest free-name-takes-the-first-free-candidate
  (is (= "A" (names/free-name #{} "A")))
  (is (= "A (2)" (names/free-name #{"A"} "A")))
  (is (= "A (4)" (names/free-name #{"A" "A (2)" "A (3)"} "A")))
  (is (= "A (2)" (names/free-name #{"A" "A (3)"} "A")) "the first free, not one past the highest")
  (is (= "A (2) (2)" (names/free-name #{"A (2)"} "A (2)")) "a name ending in a number is a name like any other"))

(deftest renames-ignore-case-when-asked
  (let [docs [{:id "d1" :name "Story" :created_at "2026-01-01"}
              {:id "d2" :name "story" :created_at "2026-01-02"}
              {:id "d3" :name "STORY (2)" :created_at "2026-01-03"}
              {:id "d4" :name "Other" :created_at "2026-01-04"}]]
    (is (= [] (names/renames docs)) "exactly, nothing is shared")
    (is (= [["d2" "story (3)"]] (names/renames docs names/fold))
        "the later one takes the first free name, skipping one that is taken but for case")))

(deftest renames-keep-the-oldest-and-avoid-every-name
  (let [docs [{:id "d3" :name "A" :created_at "2026-01-03"}
              {:id "d1" :name "A" :created_at "2026-01-01"}
              {:id "d2" :name "A" :created_at "2026-01-02"}
              {:id "d4" :name "A (2)" :created_at "2026-01-04"}
              {:id "d5" :name "B" :created_at "2026-01-05"}
              {:id "d6" :name "B" :created_at "2026-01-05"}]
        rs (into {} (names/renames docs))]
    (is (= {"d2" "A (3)" "d3" "A (4)" "d6" "B (2)"} rs)
        "the oldest keeps the name, a tie goes by id, and a name already held is skipped")
    (is (apply distinct? (map #(get rs (:id %) (:name %)) docs)))))

(deftest create-and-rename-refuse-a-taken-name
  (let [p (create-test-project admin-request "P")
        q (create-test-project admin-request "Q")
        a (create-test-document admin-request p "Story")
        b (create-test-document admin-request p "Other")]
    (testing "a create under a taken name is refused, naming it"
      (let [r (create! p "Story")]
        (assert-status 422 r)
        (is (= "Story" (get-in r [:body :name-taken])))
        (is (str/includes? (get-in r [:body :error]) "“Story”"))))
    (testing "another project may use the name"
      (assert-created (create! q "Story")))
    (testing "case does not tell names apart"
      (let [r (create! p "STORY")]
        (assert-status 422 r)
        (is (= "Story" (get-in r [:body :name-taken])) "the name as the document holding it spells it")
        (is (str/includes? (get-in r [:body :error]) "“Story”")))
      (assert-created (create! p "Straße"))
      (let [r (create! p "STRASSE")]
        (assert-status 422 r)
        (is (= "A document named “Straße” already exists in this project." (get-in r [:body :error])))
        (is (= "Straße" (get-in r [:body :name-taken]))))
      (assert-status 422 (create! p "strasse")))
    (testing "a rename to a taken name is refused, and changes nothing"
      (let [r (rename! b "story")]
        (assert-status 422 r)
        (is (= "Story" (get-in r [:body :name-taken])))
        (is (= ["Other" "Story" "Straße"] (names-in p)))))
    (testing "a rename to its own name in another case, or a free one, goes through"
      (assert-ok (rename! a "STORY"))
      (assert-ok (rename! a "Story"))
      (assert-ok (rename! b "Other tale")))
    (testing "free-name takes the first free name, and the answer says which"
      (let [r (create! p "Story" :free-name true)]
        (assert-created r)
        (is (= "Story (2)" (get-in r [:body :name]))))
      (is (= "story (3)" (get-in (create! p "story" :free-name true) [:body :name]))
          "free of names taken but for case")
      (is (= "Fresh" (get-in (create! p "Fresh" :free-name true) [:body :name]))
          "a free name is kept as it is"))
    (is (unique? p))))

(deftest copy-refuses-or-takes-the-first-free-name
  (let [p (create-test-project admin-request "P")
        a (create-test-document admin-request p "Story")
        _ (create-test-document admin-request p "STORY (2)")]
    (testing "a copy under a taken name is refused, in any case"
      (is (= "STORY (2)" (get-in (copy! a "story (2)") [:body :name-taken])))
      (let [r (copy! a "Story")]
        (assert-status 422 r)
        (is (= "Story" (get-in r [:body :name-taken])))))
    (testing "with free-name the copy takes the first free name and says so"
      (let [r (copy! a "Story" :free-name true)]
        (assert-created r)
        (is (= "Story (3)" (get-in r [:body :name])))))
    (testing "a free name asked for is the copy's name"
      (is (= "Copy" (get-in (copy! a "Copy") [:body :name]))))
    (is (unique? p))))

(deftest restore-keeps-the-current-name-when-the-old-one-is-taken
  (let [p (create-test-project admin-request "P")
        a (create-test-document admin-request p "Story")
        _ (assert-ok (rename! a "Story renamed"))
        t (latest-op-ts)
        _ (assert-ok (rename! a "Story later"))
        b (create-test-document admin-request p "STORY RENAMED")]
    (testing "the summary names the name kept and the document holding the old one (REV7-CORE-3)"
      (let [r (api-call admin-request {:method :post
                                       :path (str "/api/v1/documents/" a "/restore?dry-run=true&as-of="
                                                  (java.net.URLEncoder/encode (str t) "UTF-8"))})]
        (is (= {:name "Story later" :taken "STORY RENAMED"} (get-in r [:body :name-kept])))
        (is (false? (get-in r [:body :name])))))
    (assert-ok (restore! a t))
    (is (= "Story later" (:name (jdbc/execute-one! db ["SELECT name FROM documents WHERE id = ?" a]
                                                   {:builder-fn rs/as-unqualified-maps}))))
    (testing "with the name free again, a restore takes it back"
      (api-call admin-request {:method :delete :path (str "/api/v1/documents/" b)})
      (let [r (restore! a t)]
        (assert-ok r)
        (is (nil? (get-in r [:body :name-kept]))))
      (is (= ["Story renamed"] (names-in p))))
    (is (unique? p))))

(deftest a-restore-to-no-date-is-refused
  (let [doc (create-test-document admin-request (create-test-project admin-request "P") "Story")]
    (doseq [suffix ["" "&dry-run=true"]]
      (let [r (api-call admin-request {:method :post :path (str "/api/v1/documents/" doc "/restore?as-of=yesterday" suffix)})]
        (assert-status 400 r)
        (is (re-find #"Invalid as-of value .*: yesterday" (get-in r [:body :error])))))))

(defn- cfg [ds] {:store :database :migration-dir "migrations" :db {:datasource ds}})

(deftest the-migration-renames-shared-names-and-the-database-refuses-them-after
  (let [path (temp-db-path)
        ds (psd/build-datasource path)
        q (fn [sql & args] (jdbc/execute! ds (into [sql] args) {:builder-fn rs/as-unqualified-maps}))]
    (try
      (migratus/migrate-until-just-before (cfg ds) 20261016120000)
      (q "INSERT INTO projects (id, name) VALUES ('p1', 'P1'), ('p2', 'P2')")
      (doseq [[id p name created] [["d1" "p1" "A" "2026-01-02T00:00:00Z"]
                                   ["d2" "p1" "A" "2026-01-01T00:00:00Z"]
                                   ["d3" "p1" "A" "2026-01-03T00:00:00Z"]
                                   ["d4" "p1" "A (2)" "2026-01-04T00:00:00Z"]
                                   ["d5" "p1" "B" "2026-01-05T00:00:00Z"]
                                   ["d6" "p2" "A" "2026-01-06T00:00:00Z"]
                                   ["d7" "p1" "b" "2026-01-07T00:00:00Z"]
                                   ["d8" "p1" "a (5)" "2026-01-08T00:00:00Z"]]]
        (q "INSERT INTO documents (id, name, project_id, version, created_at, modified_at) VALUES (?, ?, ?, 1, ?, ?)"
           id name p created created))
      ;; Up to the vocabulary homes, whose migration cannot be rolled back.
      (migratus/migrate-until-just-before (cfg ds) 20261112120000)
      (let [by-id (into {} (map (juxt :id identity)) (q "SELECT * FROM documents"))]
        (testing "the oldest keeps the name, the others take the first free one"
          (is (= {"d1" "A (3)" "d2" "A" "d3" "A (4)" "d4" "A (2)" "d5" "B" "d6" "A"
                  "d7" "b (2)" "d8" "a (5)"}
                 (update-vals by-id :name))
              "the exact pass, then case: the later of B and b takes the first free name"))
        (testing "every name_key is the name folded"
          (is (every? #(= (names/fold (:name %)) (:name_key %)) (vals by-id))))
        (testing "a renamed document's version moves, its modification time does not"
          (is (= 2 (:version (by-id "d1"))))
          (is (= "2026-01-02T00:00:00Z" (:modified_at (by-id "d1"))))
          (is (= 1 (:version (by-id "d2"))))))
      (testing "each rename is an operation with an audited post-image"
        (let [ops (q "SELECT * FROM operations WHERE op_type = 'document/update' ORDER BY ts")]
          (is (= #{"d1" "d3" "d7"} (set (map :document_id ops))))
          (is (every? #(nil? (:user_id %)) ops))
          (is (every? #(= "p1" (:project_id %)) ops))
          (is (= #{"A (3)" "A (4)" "b (2)"}
                 (set (for [w (q "SELECT post_image FROM audit_writes WHERE target_table = 'documents'")]
                        (second (re-find #"\"name\":\"([^\"]*)\"" (:post_image w)))))))))
      (testing "the database refuses a duplicate from then on"
        (is (thrown? Exception
                     (q "INSERT INTO documents (id, name, name_key, project_id, version, created_at, modified_at) VALUES ('d9', 'Bx', 'b', 'p1', 1, 'x', 'x')"))))
      (testing "down takes the folded key away and puts the exact index back"
        (migratus/rollback-until-just-after (cfg ds) 20261016120000)
        (is (empty? (q "SELECT name FROM sqlite_master WHERE name = 'idx_documents_project_name_key'")))
        (is (seq (q "SELECT name FROM sqlite_master WHERE name = 'idx_documents_project_name_unique'"))))
      (finally
        (.close ds)
        (doseq [suffix ["" "-wal" "-shm"]]
          (.delete (java.io.File. (str path suffix))))))))

(deftest the-casefold-migration-folds-every-name-again
  ;; REV7-CORE-2: keys the earlier fold wrote (ı with i, Cherokee in small
  ;; letters) are folded again as str.casefold folds them.
  (let [path (temp-db-path)
        ds (psd/build-datasource path)
        q (fn [sql & args] (jdbc/execute! ds (into [sql] args) {:builder-fn rs/as-unqualified-maps}))]
    (try
      (migratus/migrate-until-just-before (cfg ds) 20261016140000)
      (q "INSERT INTO projects (id, name) VALUES ('p1', 'P1')")
      (doseq [[id name key-before] [["d1" "kır" "kir"] ["d2" "Ꭰ" "ꭰ"] ["d3" "Story" "story"]]]
        (q "INSERT INTO documents (id, name, name_key, project_id, version, created_at, modified_at) VALUES (?, ?, ?, 'p1', 1, 'x', 'x')"
           id name key-before))
      (migratus/migrate (cfg ds))
      (is (= {"d1" "k\u0131r" "d2" "\u13a0" "d3" "story"}
             (into {} (map (juxt :id :name_key)) (q "SELECT id, name_key FROM documents"))))
      (testing "kir and kır are two names now"
        (q "INSERT INTO documents (id, name, name_key, project_id, version, created_at, modified_at) VALUES ('d4', 'kir', 'kir', 'p1', 1, 'x', 'x')")
        (is (= 4 (count (q "SELECT id FROM documents")))))
      (testing "the index still refuses one name twice"
        (is (thrown? Exception
                     (q "INSERT INTO documents (id, name, name_key, project_id, version, created_at, modified_at) VALUES ('d5', 'STORY', 'story', 'p1', 1, 'x', 'x')"))))
      (finally
        (.close ds)
        (doseq [suffix ["" "-wal" "-shm"]]
          (.delete (java.io.File. (str path suffix))))))))
