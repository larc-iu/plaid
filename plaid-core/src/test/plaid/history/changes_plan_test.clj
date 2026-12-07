(ns plaid.history.changes-plan-test
  "The Changes view reads a unit's own audit rows by its operations' ids
  whatever the planner statistics say. On production's sampled statistics
  (one audit row per operation, thousands per table) SQLite read the
  documents' rows of the whole log for the created documents, and a
  document's whole history once per chunk for the capped count narrowed to
  it, 11 to 35 s each (SQLPERF 2a). Each query is planned here under such
  statistics, in a transaction that is rolled back, and read on a real unit
  with and without the index named, for the same rows."
  (:require [clojure.string :as str]
            [clojure.test :refer :all]
            [next.jdbc :as jdbc]
            [plaid.fixtures :refer [db with-db with-mount-states with-rest-handler
                                    admin-request with-admin with-clean-db]]
            [plaid.history.changes :as changes]
            [plaid.sql.common :as psc]
            [plaid.test-helpers :refer :all]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin)
(use-fixtures :each with-clean-db)

(def ^:private sampled-stats
  "Sampled statistics of the kind `analysis_limit=400` leaves on a large
  log: one row per operation, and per-key figures capped near the sample.
  They are chosen to give here the two plans production's log shows, not
  copied from production."
  [["audit_writes" "idx_audit_writes_op_seq" "3000000 1 1"]
   ["audit_writes" "idx_audit_writes_target" "3000000 400 2 1 1"]
   ["audit_writes" "idx_audit_writes_document_ts" "3000000 400 1 1"]
   ["audit_writes" "idx_audit_writes_vocab_layer_ts" "3000000 400 1 1"]
   ["audit_writes" "idx_audit_writes_deleted" "3000000 9000 2"]])

(defn- plan [tx query]
  (let [[sql & params] (psc/format-sql query)]
    (str/join " | " (map :detail (psc/q tx (into [(str "EXPLAIN QUERY PLAN " sql)] params))))))

(defn- with-sampled-stats [f]
  (jdbc/with-transaction [tx db {:rollback-only true}]
    (psc/execute! tx ["ANALYZE audit_writes"])
    (psc/execute! tx ["DELETE FROM sqlite_stat1 WHERE tbl = 'audit_writes'"])
    (doseq [[tbl idx stat] sampled-stats]
      (psc/execute! tx ["INSERT INTO sqlite_stat1 (tbl, idx, stat) VALUES (?, ?, ?)" tbl idx stat]))
    ;; Reload the statistics on this connection.
    (psc/execute! tx ["ANALYZE sqlite_schema"])
    (f tx)))

(def ^:private ids (mapv #(str "00000000-0000-7000-8000-" (format "%012d" %)) (range 200)))
(def ^:private one "00000000-0000-7000-8000-999999999999")

(defn- unpinned [query] (assoc query :from [:audit_writes]))

(defn- capped [query] {:select [[[:count :*] :n]] :from [[(assoc query :limit 10001) :c]]})

(def ^:private narrows
  "Every narrowing `over?` gives the capped count."
  {"none" nil
   "a document" [:= :document_id one]
   "a vocabulary" [:= :vocab_layer_id one]
   "the readable documents and vocabularies" [:or [:in :document_id [one]] [:in :vocab_layer_id [one]]]
   "the readable documents" [:or [:in :document_id [one]]]
   "the readable vocabularies" [:or [:in :vocab_layer_id [one]]]})

(def ^:private walk-narrows
  "Every narrowing the page's walk is given (`changes-page`, `unit-rows`)."
  {"none" nil
   "a document" [:= :document_id one]
   "a vocabulary" [:= :vocab_layer_id one]})

(deftest the-unit-is-read-by-its-operations
  (with-sampled-stats
    (fn [tx]
      (testing "the statistics reproduce the misplans of the shapes as they were"
        (is (re-find #"idx_audit_writes_target"
                     (plan tx (unpinned (#'changes/created-documents-chunk ids)))))
        (is (re-find #"idx_audit_writes_document_ts"
                     (plan tx (capped (unpinned (#'changes/unit-rows-chunk ids [:= :document_id one])))))))
      (testing "the created documents"
        (let [p (plan tx (#'changes/created-documents-chunk ids))]
          (is (re-find #"SEARCH audit_writes USING INDEX idx_audit_writes_op_seq \(op_id=\?" p) p)))
      (doseq [[label narrow] narrows]
        (testing (str "the capped count, narrowed to " label)
          (let [p (plan tx (capped (#'changes/unit-rows-chunk ids narrow)))]
            (is (re-find #"SEARCH audit_writes USING INDEX idx_audit_writes_op_seq \(op_id=\?" p) p)
            (is (not (re-find #"idx_audit_writes_(target|document_ts|vocab_layer_ts|deleted)" p)) p))))
      (testing "the page's walk, as it was, narrowed to a document or a vocabulary"
        (is (re-find #"idx_audit_writes_document_ts"
                     (plan tx (unpinned (#'changes/walk-rows-query ids nil [:= :document_id one])))))
        (is (re-find #"idx_audit_writes_vocab_layer_ts"
                     (plan tx (unpinned (#'changes/walk-rows-query ids nil [:= :vocab_layer_id one]))))))
      (doseq [[label narrow] walk-narrows
              pos [nil ["2026-12-07T00:00:00.000000000Z" 3]]]
        (testing (str "the page's walk, narrowed to " label (when pos ", from a cursor"))
          (let [p (plan tx (#'changes/walk-rows-query ids pos narrow))]
            (is (re-find #"SEARCH audit_writes USING INDEX idx_audit_writes_op_seq \(op_id=\?" p) p)
            (is (re-find #"USE TEMP B-TREE FOR ORDER BY" p) "the order is the ORDER BY's")
            (is (not (re-find #"idx_audit_writes_(target|document_ts|vocab_layer_ts|deleted)" p)) p)))))))

(deftest the-same-rows-with-the-index-named
  (let [proj (create-test-project admin-request "Pinned")
        tl (id (create-text-layer admin-request proj "Text"))
        word (id (create-token-layer admin-request tl "Words"))
        vocab (id (create-vocab-layer admin-request proj "Lexicon"))
        g (str (random-uuid))
        r (fn [method path]
            (admin-request method (str path (if (str/includes? path "?") "&" "?") "group-id=" g)))
        docs (vec (for [i (range 3)]
                    (let [d (create-test-document r proj (str "Doc" i))
                          text (id (create-text r tl d "a b c"))]
                      (bulk-create-tokens r (mapv (fn [k] {:token-layer-id word :text text :begin (* 2 k) :end (inc (* 2 k))})
                                                  (range 3)))
                      (when (zero? i) (update-text r text "a b c d"))
                      d)))
        _ (create-vocab-item r vocab "kai")
        ;; a document made outside the unit, with rows the unit then writes
        other (create-test-document admin-request proj "Other")
        other-text (id (create-text admin-request tl other "x y"))
        _ (update-text r other-text "x y z")
        _ (update-text r other-text "x y z w")
        op-ids (mapv (comp str :id) (changes/unit-ops db g))
        is-id (fn [x] (fn [y] (= (str x) (str y))))
        same (fn [query] (= (set (psc/q db query)) (set (psc/q db (unpinned query)))))]
    (is (< 5 (count op-ids)))
    (testing "the created documents"
      (let [q (#'changes/created-documents-chunk op-ids)]
        (is (= (set (map str docs)) (set (map (comp str :target_id) (psc/q db q)))))
        (is (same q))))
    (doseq [[label narrow] (assoc narrows
                                  "the first document" [:= :document_id (str (first docs))]
                                  "the other document" [:= :document_id (str other)]
                                  "the lexicon" [:= :vocab_layer_id (str vocab)]
                                  "two readable documents and the lexicon"
                                  [:or [:in :document_id [(str (first docs)) (str other)]]
                                   [:in :vocab_layer_id [(str vocab)]]])]
      (testing (str "the rows the count reads, narrowed to " label)
        (let [q (#'changes/unit-rows-chunk op-ids narrow)]
          (is (same q))
          (is (= (:n (psc/q1 db (capped q))) (:n (psc/q1 db (capped (unpinned q)))))))))
    (testing "the unit's rows have one (ts, seq) each, the order the walk keeps"
      (let [rows (psc/q db {:select [:ts :seq] :from [:audit_writes]
                            :where [:and [:in :op_id op-ids] [:>= :seq 0]]})]
        (is (< 10 (count rows)))
        (is (= (count rows) (count (distinct (map (juxt (comp str :ts) :seq) rows)))))))
    (doseq [[label narrow] {"none" nil
                            "the first document" [:= :document_id (str (first docs))]
                            "the other document" [:= :document_id (str other)]
                            "the lexicon" [:= :vocab_layer_id (str vocab)]}]
      (testing (str "the page's walk, narrowed to " label ", in the same order, step by step")
        ;; one row a step, so the walk goes on from a cursor as a long unit's does
        (with-redefs [changes/rows-per-step 1]
          (let [steps (atom 0)
                walk (fn [unpin?]
                       (loop [pos nil out []]
                         (let [q (#'changes/walk-rows-query op-ids pos narrow)
                               rows (psc/q db (if unpin? (unpinned q) q))
                               out (into out rows)]
                           (swap! steps inc)
                           (if (= 1 (count rows))
                             (recur [(str (:ts (peek rows))) (:seq (peek rows))] out)
                             out))))
                pinned (walk false)]
            (is (seq pinned))
            (when-not (= label "the lexicon")
              (is (< 1 (count pinned)))
              (is (< (count pinned) @steps) "the walk went on from a cursor"))
            (is (= pinned (walk true)))
            (is (= pinned (sort-by (juxt (comp str :ts) :seq) pinned)))))))
    (testing "the rows are there to be read"
      (is (seq (psc/q db (#'changes/unit-rows-chunk op-ids [:= :document_id (str other)]))))
      (is (seq (psc/q db (#'changes/unit-rows-chunk op-ids [:= :vocab_layer_id (str vocab)])))))
    (testing "over? and the page through every narrowing"
      (let [n (count (:rows (changes/unit-rows db g {})))]
        (is (pos? n))
        (is (true? (changes/over? db g {:ceiling (dec n)})))
        (is (false? (changes/over? db g {:ceiling (+ n 10)})))
        (is (true? (changes/over? db g {:ceiling 0 :document-id (first docs)})))
        (is (true? (changes/over? db g {:ceiling 0 :vocab-id vocab})))
        (is (true? (changes/over? db g {:ceiling 0 :readable-document? (is-id (first docs))
                                        :readable-vocab? (constantly false)})))
        (is (true? (changes/over? db g {:ceiling 0 :readable-document? (constantly false)
                                        :readable-vocab? (is-id vocab)})))
        (is (false? (changes/over? db g {:ceiling 0 :readable-document? (constantly false)
                                         :readable-vocab? (constantly false)})))
        (is (= 9 (count (filter #(= "tokens" (:table %)) (:rows (changes/unit-rows db g {}))))))
        (is (= 3 (count (filter #(= "tokens" (:table %))
                                (:rows (changes/unit-rows db g {:document-id (first docs)}))))))))))
