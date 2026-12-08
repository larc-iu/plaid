(ns plaid.sql.claim-ids-one-statement-test
  "`psc/claim-ids!` asks which table first holds one of the ids in one
  statement, where it ran one SELECT per table, 17 per 500 ids (PERF-WRITE
  C3). The answer must be the same in every case: no refusal, or the same
  400 or 409 naming the same id, kind and `deleted`. The claim as it was is
  kept here and both are run over the same databases and the same lists."
  (:require [clojure.string :as str]
            [clojure.test :refer [deftest is testing use-fixtures]]
            [next.jdbc :as jdbc]
            [plaid.fixtures :as fix :refer [with-db]]
            [plaid.sql.common :as psc]
            [plaid.sql.datasource :as psd]
            [plaid.test-helpers :refer [cleanup! temp-db-path]])
  (:import (java.util UUID)))

(use-fixtures :once with-db)

(def ^:private id-tables @#'psc/id-tables)

(defn- old-claim-ids!
  "`claim-ids!` as it was before 2026-12-08."
  [tx table kind ids]
  (let [ids (vec (remove nil? ids))]
    (when (seq ids)
      (when-let [dup (some (fn [[id n]] (when (> n 1) id)) (frequencies ids))]
        (throw (ex-info (str "id " dup " is named twice in one request") {:code 400 :id dup})))
      (run! psc/client-id! ids)
      (let [strs (mapv str ids)
            tables (cons [table kind] (dissoc id-tables table))]
        (doseq [chunk (partition-all 500 strs)]
          (doseq [[t k] tables]
            (when-let [row (psc/q1 tx {:select [:id] :from [t] :where [:in :id (vec chunk)]})]
              (throw (psc/id-taken k (:id row) false))))
          (when-let [row (psc/q1 tx (into [(str "SELECT a.target_table, a.target_id FROM json_each(?) AS j "
                                                "CROSS JOIN audit_writes AS a INDEXED BY idx_audit_writes_deleted "
                                                "WHERE a.change_type = 'delete' AND a.target_id = j.value "
                                                "AND a.target_table IN ("
                                                (str/join ", " (repeat (count tables) "?")) ") LIMIT 1")
                                           (psc/write-json (vec chunk))]
                                          (map (comp name first) tables)))]
            (throw (psc/id-taken (get id-tables (keyword (:target_table row)) kind)
                                 (:target_id row) true))))))))

(defn- outcome
  "What a claim answered: :ok, or the refusal's message and data."
  [f tx table kind ids]
  (try (f tx table kind ids)
       :ok
       (catch clojure.lang.ExceptionInfo e
         [(ex-message e) (ex-data e)])))

(defn- build!
  "The tables a claim reads, cut down to the columns it reads."
  [db-path]
  (with-open [c (jdbc/get-connection (str "jdbc:sqlite:" db-path))]
    (doseq [sql (concat
                 ["PRAGMA journal_mode=WAL"]
                 (for [t (keys id-tables)] (str "CREATE TABLE " (name t) " (id TEXT PRIMARY KEY)"))
                 [(str "CREATE TABLE audit_writes (id INTEGER PRIMARY KEY, target_table TEXT NOT NULL, "
                       "target_id TEXT NOT NULL, change_type TEXT NOT NULL)")
                  (str "CREATE INDEX idx_audit_writes_deleted ON audit_writes (target_table, target_id) "
                       "WHERE change_type = 'delete'")])]
      (jdbc/execute! c [sql]))))

(defn- seed!
  "Put `n` live ids in random tables and `n` deleted ones (an audit delete
  row each, the row gone) in random tables. Returns {:live [[table id]]
  :deleted [[table id]]}."
  [ds rng n]
  (let [tables (vec (keys id-tables))
        pick #(nth tables (.nextInt ^java.util.Random rng (count tables)))
        live (vec (repeatedly n #(vector (pick) (psc/new-uuid))))
        deleted (vec (repeatedly n #(vector (pick) (psc/new-uuid))))]
    (doseq [[t id] live]
      (jdbc/execute! ds [(str "INSERT INTO " (name t) " (id) VALUES (?)") (str id)]))
    (doseq [[t id] deleted]
      (jdbc/execute! ds ["INSERT INTO audit_writes (target_table, target_id, change_type) VALUES (?, ?, 'delete')"
                         (name t) (str id)]))
    {:live live :deleted deleted}))

(defn- same-outcome? [ds table kind ids]
  (let [old (psd/with-tx [tx ds] (outcome old-claim-ids! tx table kind ids))
        new (psd/with-tx [tx ds] (outcome psc/claim-ids! tx table kind ids))]
    (is (= old new) (str table " " (count ids) " ids"))
    old))

(deftest the-same-answer-as-before
  (let [db-path (temp-db-path)]
    (try
      (build! db-path)
      (let [ds (psd/build-datasource db-path {:max-pool-size 1})
            rng (java.util.Random. 20261208)]
        (try
          (let [{:keys [live deleted]} (seed! ds rng 200)
                fresh (fn [n] (vec (repeatedly n psc/new-uuid)))
                pick (fn [v k] (vec (take k (shuffle v))))
                answers (atom {})
                note! (fn [o] (swap! answers update (cond (= :ok o) :ok
                                                          (true? (get-in o [1 :plaid/body :deleted])) :deleted
                                                          (= 409 (get-in o [1 :code])) :live
                                                          :else (get-in o [1 :code]))
                                     (fnil inc 0)))]
            (doseq [[table kind] id-tables]
              (testing (name table)
                (doseq [ids [[]
                             [nil]
                             [nil nil]
                             (fresh 1)
                             (fresh 499)
                             (fresh 500)
                             (fresh 501)
                             (fresh 1001)
                             ;; an id of this kind, and of every other kind
                             [(second (first (filter #(= table (first %)) live)))]
                             (mapv second (pick live 1))
                             (mapv second (pick deleted 1))
                             ;; an id named twice, alone and beside a taken one
                             (let [a (psc/new-uuid)] [a (psc/new-uuid) a])
                             (let [a (psc/new-uuid)] (into [a] (concat (mapv second (pick live 2)) [a])))
                             ;; not a UUIDv7, alone and after a taken id
                             [(UUID/randomUUID)]
                             (into (mapv second (pick live 1)) [(UUID/randomUUID)])]]
                  (note! (same-outcome? ds table kind (vec ids))))
                ;; Several taken ids at once, in every position of chunks at
                ;; and past 500: which one is named, and whether live or
                ;; deleted wins, must not change.
                (dotimes [_ 12]
                  (let [n (rand-nth [3 40 499 500 501 999 1000 1001])
                        taken (into (pick live (inc (.nextInt rng 4))) (pick deleted (.nextInt rng 4)))
                        ids (shuffle (into (fresh (- n (count taken))) (map second taken)))]
                    (note! (same-outcome? ds table kind (vec ids)))))
                (dotimes [_ 6]
                  (let [ids (shuffle (into (fresh 600) (map second (pick deleted (inc (.nextInt rng 3))))))]
                    (note! (same-outcome? ds table kind (vec ids)))))))
            (testing "every kind of answer was seen"
              (is (every? pos? (map #(get @answers % 0) [:ok :live :deleted 400]))
                  (str @answers))))
          (finally (.close ds))))
      (finally (cleanup! db-path)))))

(deftest a-claim-rolled-back-takes-nothing
  ;; A batch that fails after its creates claimed their ids rolls them back
  ;; with everything else, so the same ids are free on the next try.
  (let [db-path (temp-db-path)]
    (try
      (build! db-path)
      (let [ds (psd/build-datasource db-path {:max-pool-size 1})]
        (try
          (let [ids (vec (repeatedly 3 psc/new-uuid))]
            (is (thrown? clojure.lang.ExceptionInfo
                         (psd/with-tx [tx ds]
                           (psc/claim-ids! tx :spans "span" ids)
                           (doseq [id ids] (jdbc/execute! tx ["INSERT INTO spans (id) VALUES (?)" (str id)]))
                           (throw (ex-info "a later op of the batch failed" {:code 422})))))
            (is (= :ok (psd/with-tx [tx ds] (outcome psc/claim-ids! tx :spans "span" ids))))
            (psd/with-tx [tx ds]
              (doseq [id ids] (jdbc/execute! tx ["INSERT INTO spans (id) VALUES (?)" (str id)])))
            (is (= 409 (-> (psd/with-tx [tx ds] (outcome psc/claim-ids! tx :tokens "token" ids)) second :code))))
          (finally (.close ds))))
      (finally (cleanup! db-path)))))

(deftest the-statement-seeks-each-table-by-its-key
  ;; On the real schema: every table is searched by its primary key (or the
  ;; unique index on id), with the ids' JSON array as the outer loop, and none
  ;; is scanned.
  (doseq [[table kind] id-tables]
    (let [tables (cons [table kind] (dissoc id-tables table))
          plan (psc/q fix/db [(str "EXPLAIN QUERY PLAN " (@#'psc/first-holder-sql tables))
                              (psc/write-json [(str (psc/new-uuid))])])
          details (map :detail plan)]
      (testing (name table)
        (doseq [[t _] tables]
          (is (some #(re-find (re-pattern (str "^SEARCH t USING (PRIMARY KEY|(COVERING )?INDEX sqlite_autoindex_"
                                               (name t) "_1) \\(id=\\?\\)$")) %)
                    details)
              (str (name t) " is not sought by its key: " (vec details))))
        (is (= (count tables) (count (filter #(str/starts-with? % "SEARCH t ") details))))
        (is (not-any? #(re-find #"^SCAN t\b" %) details) (str (vec details)))))))
