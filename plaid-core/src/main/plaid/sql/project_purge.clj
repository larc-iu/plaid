(ns plaid.sql.project-purge
  "Removing what is under a deleted project, a document and a vocabulary at a
  time, and purging its history. `plaid.sql.project/delete` marks the project,
  and `plaid.server.project-removal` runs these in the background."
  (:require [plaid.sql.cascade-statistics :as cascade-stats]
            [plaid.sql.common :as psc]
            [plaid.sql.crud :as crud]
            [plaid.sql.datasource :as psd]))

(defn- sweep-metadata!
  "Delete the `entity_metadata` rows of the `etype` entities `table` holds
  under `where`. The one table no FK cascade reaches (it is polymorphic), so
  each removal step clears it BEFORE dropping the rows that own it, while
  the subquery still finds them. Unaudited, per the parent-owned-metadata
  contract."
  [tx etype table where]
  (psc/execute! tx {:delete-from :entity_metadata
                    :where [:and
                            [:= :entity_type etype]
                            [:in :entity_id {:select [:id] :from [table] :where where}]]}))

(defn remove-hidden-document!
  "Remove ONE document of project `pid`, which must be being deleted, and
  everything under it, in one transaction: its metadata, then the document
  row, whose FK cascade takes its texts, tokens, spans, relations and vocab
  links. Returns the removed document's id, or nil when the project has no
  documents left (or is not being deleted, so nothing is touched). Raw and
  unaudited: the project's one `:delete` audit row already recorded it."
  [datasource pid]
  (psd/with-tx [tx datasource]
    (when-let [doc-id (:id (psc/q1 tx {:select [:d.id]
                                       :from [[:documents :d]]
                                       :join [[:projects :p] [:= :p.id :d.project_id]]
                                       :where [:and [:= :d.project_id pid] [:<> :p.deleted_at nil]]
                                       :limit 1}))]
      (cascade-stats/prepare! tx)
      (sweep-metadata! tx "text" :texts [:= :document_id doc-id])
      ;; The document's rows of each table read by its document_id index,
      ;; then their metadata by the metadata's key.
      (doseq [[etype table index] [["token" :tokens "idx_tokens_document"]
                                   ["span" :spans "idx_spans_document"]
                                   ["relation" :relations "idx_relations_document"]
                                   ["vocab-link" :vocab_links "idx_vocab_links_document"]]]
        (crud/delete-entity-metadata! tx etype (map :id (crud/select-in tx table "id" :document_id index [doc-id]))))
      (crud/delete-entity-metadata! tx "document" [doc-id])
      (psc/execute! tx {:delete-from :documents :where [:= :id doc-id]})
      doc-id)))

(defn remove-hidden-vocabulary!
  "Remove ONE vocabulary of project `pid`, which must be being deleted and
  hold no documents, in one transaction: its entries' metadata, then the
  vocabulary row, whose FK cascade takes its entries, their links (none are
  left in its own documents, and the delete refused while another project
  linked it) and the comments on them. Raw and unaudited: the project's one
  `:delete` audit row covers it. Returns the removed vocabulary's id, or nil
  when there is none left (or the project is not in that state)."
  [datasource pid]
  (psd/with-tx [tx datasource]
    (when (and (psc/q1 tx {:select [:id] :from [:projects]
                           :where [:and [:= :id pid] [:<> :deleted_at nil]]})
               (nil? (psc/q1 tx {:select [:id] :from [:documents]
                                 :where [:= :project_id pid] :limit 1})))
      (when-let [vid (:id (psc/q1 tx {:select [:id] :from [:vocab_layers]
                                      :where [:= :project_id pid] :limit 1}))]
        (cascade-stats/prepare! tx)
        (sweep-metadata! tx "vocab-item" :vocab_items [:= :vocab_layer_id vid])
        (psc/execute! tx {:delete-from :vocab_layers :where [:= :id vid]})
        vid))))

(defn remove-hidden-project!
  "The last step of removing project `pid`, once `remove-hidden-document!`
  has taken every document: its vocabularies, one transaction each
  (`remove-hidden-vocabulary!`), then the layers' and the project's own
  metadata, then the project row, whose FK cascade takes its layers,
  comments, guidelines and whatever else still names it. One transaction,
  and a short one with the documents gone. Returns true when it removed the
  row. Does nothing to a project that is not being deleted or still has
  documents."
  [datasource pid]
  (while (remove-hidden-vocabulary! datasource pid))
  (psd/with-tx [tx datasource]
    (when (and (psc/q1 tx {:select [:id] :from [:projects]
                           :where [:and [:= :id pid] [:<> :deleted_at nil]]})
               (nil? (psc/q1 tx {:select [:id] :from [:documents]
                                 :where [:= :project_id pid] :limit 1})))
      (let [in-project [:= :project_id pid]]
        (sweep-metadata! tx "text-layer" :text_layers in-project)
        (sweep-metadata! tx "token-layer" :token_layers in-project)
        (sweep-metadata! tx "span-layer" :span_layers in-project)
        (sweep-metadata! tx "relation-layer" :relation_layers in-project))
      (crud/delete-entity-metadata! tx "project" [pid])
      (psc/execute! tx {:delete-from :projects :where [:= :id pid]})
      true)))

(def purge-chunking
  "How `purge-deleted-project-history!` sizes its DELETEs. Each is one
  autocommit statement, so each holds the write lock for as long as it runs,
  and the number that matters is that time, not the row count: a 5000-row
  DELETE on `operations` took 0.1 s on fresh planner statistics and 34 to
  138 s on stale ones (a table analysed while nearly empty plans the FK
  cascade into `audit_writes` as a scan per deleted row), and every save
  answered 503 meanwhile. So a chunk starts small, and the next one is sized
  from how long the last took, to stay near `:budget-ms`, growing at most
  twofold, never past `:max-rows` and never below one row."
  {:initial-rows 50 :max-rows 5000 :budget-ms 100})

(defn next-purge-chunk
  "The row count of the chunk after one of `rows` rows that took `ms`."
  [rows ms]
  (let [{:keys [max-rows budget-ms]} purge-chunking
        fit (long (* rows (/ (double budget-ms) (max (double ms) 1.0))))]
    (-> fit (min (* 2 rows)) (min max-rows) (max 1))))

(def ^:private purge-attempts
  "How many times one chunk is tried when it cannot get the write lock (a
  long write elsewhere, SQLITE_BUSY past busy_timeout) before the purge
  gives up."
  10)

(defn- purge-chunk!
  "Run one chunk's DELETE, trying again a second later while it is busy."
  [datasource sql]
  (psd/retry-busy datasource "A history purge chunk" purge-attempts
                  #(psc/execute! datasource sql)))

(def ^:private delete-op-type
  "The `op_type` of the operation `delete` writes, the one a purge keeps."
  "project/delete")

(defn- history-to-purge
  "The operations of project `project-id` a purge removes: all but the
  delete's own, and all but those that wrote a row of another project's past:
  - a row of a vocabulary that belongs to another project now. A vocabulary
    moved away from the project keeps the history it made there.
  - a row of a vocabulary another project that still exists wrote a row of
    itself. Moved away and deleted since, its entries are still read in the
    past of that project's documents.
  - a row in a document of another project, one deleted since included, whose
    past is still read. Renaming, merging or deleting an entry is an operation
    of the vocabulary's home, and writes the documents of every project that
    links it.
  The project's own vocabularies still exist during the purge (they go just
  before the project row) or are gone, and either way their history goes with
  the project."
  [project-id]
  [:and
   [:= :project_id project-id]
   [:<> :op_type delete-op-type]
   ;; Read through the operation's own audit rows by their index whatever
   ;; the planner statistics say: on stale ones it planned a scan of
   ;; `audit_writes` per operation (see `purge-chunking`).
   [:raw ["NOT EXISTS (SELECT 1 FROM audit_writes aw INDEXED BY idx_audit_writes_op_seq "
          "WHERE aw.op_id = operations.id AND ("
          "aw.vocab_layer_id IN (SELECT id FROM vocab_layers WHERE project_id <> " [:lift (str project-id)] ") "
          ;; read once per statement, from the few rows of vocabularies
          "OR aw.vocab_layer_id IN (SELECT x.target_id FROM audit_writes x INDEXED BY idx_audit_writes_target "
          "CROSS JOIN operations o ON o.id = x.op_id CROSS JOIN projects p ON p.id = o.project_id "
          "WHERE x.target_table = 'vocab_layers' AND p.id <> " [:lift (str project-id)] ") "
          "OR EXISTS (SELECT 1 FROM documents d WHERE d.id = aw.document_id AND d.project_id <> "
          [:lift (str project-id)] ") "
          ;; the documents other projects deleted, read once per statement too
          "OR aw.document_id IN (SELECT x.target_id FROM audit_writes x INDEXED BY idx_audit_writes_deleted "
          "CROSS JOIN operations o ON o.id = x.op_id CROSS JOIN projects p ON p.id = o.project_id "
          "WHERE x.target_table = 'documents' AND x.change_type = 'delete' AND p.id <> " [:lift (str project-id)] ")))"]]])

(defn- own-documents
  "The ids of the documents project `project-id` ever had. Every one was made
  by an operation of the project that names it."
  [db project-id]
  (map :document_id (psc/q db {:select-distinct [:document_id] :from [:operations]
                               :where [:and [:= :project_id project-id] [:<> :document_id nil]]})))

(defn purge-deleted-project-history!
  "Reclaim the `operations` + `audit_writes` a project accumulated over its
  lifetime, all but the record of its deletion. Project delete is
  intentionally cheap: it does NOT audit its descendants and leaves the
  project's whole op/audit history in place. A deleted project is not
  time-travelable (`plaid.history.read/project-live?`), so that history is
  unreadable dead weight, and this purges it. The `project/delete` operation,
  its one `:projects` `:delete` audit row and its operation group stay: the
  ruling is a true delete with exactly one audit row.

  Meant to run in the BACKGROUND, from `plaid.server.project-removal`, once
  the project's documents are gone and before its row is: a purge cut short
  leaves the project marked deleted, and startup takes it up again. History
  stranded some other way (a project removed with the purge off) is found by
  `stranded-history-project-ids`. What goes is read first, once, outside any
  write: `history-to-purge` reads every audit row of the project, which in
  each chunk's DELETE held the write lock for that long whatever the chunk's
  size, and past some 200,000 rows left the chunks one row long. Then it is
  deleted by id in chunks, each its own autocommit statement on `datasource`,
  so the single SQLite writer lock is released between them. A chunk is sized
  by how long the last one held the lock (`purge-chunking`), and with
  `:pause-ms` the purge stands off the database after each chunk for that
  long or for as long as the chunk took, whichever is more, so a writer
  parked in its busy_timeout retry loop (which polls at most 100 ms apart) is
  certain to find the lock free. The rows in the project's own documents go
  first, whatever operation wrote them: one that stays, a rename of an entry
  linked here and in another project, wrote the name of this project's
  documents too. Then a chunk of operations loses its other audit rows and
  goes itself, so a purge cut short leaves operations to find again. Last go
  the operation_groups no operation names.

  Raw + unaudited: operations/audit_writes ARE the audit infrastructure, not
  audited entities, so this does not go through `submit-operation!`.

  Only for a project that is being deleted or gone: nothing here checks.
  Returns `{:audit-rows n :operations n :operation-groups n :longest-ms n}`,
  the last the longest one chunk held the lock."
  ([datasource project-id]
   (purge-deleted-project-history! datasource project-id nil))
  ([datasource project-id {:keys [pause-ms] :or {pause-ms 0}}]
   (let [longest (atom 0)
         rows (atom (:initial-rows purge-chunking))
         delete! (fn [sql]
                   (let [limit @rows
                         t0 (System/nanoTime)
                         n (purge-chunk! datasource sql)
                         ms (quot (- (System/nanoTime) t0) 1000000)]
                     (swap! longest max ms)
                     (when (pos? n)
                       (reset! rows (next-purge-chunk limit ms))
                       (when (pos? pause-ms)
                         (Thread/sleep (long (max pause-ms ms)))))
                     n))
         ;; `(f chunk)` over `ids`, each chunk as long as the last one's time
         ;; allows, its counts added up
         over (fn [ids f]
                (loop [ids (seq ids) total 0]
                  (if ids
                    (let [[chunk more] (split-at @rows ids)]
                      (recur (seq more) (+ total (f (vec chunk)))))
                    total)))
         audit-rows (atom 0)
         ;; every audit row whose `col` is one of `ids`, which can be more
         ;; than a chunk, read through `index`
         delete-rows! (fn [col index ids]
                        (loop []
                          (let [n (delete! {:delete-from :audit_writes
                                            :where [:in :id
                                                    {:select [:id]
                                                     :from [[[:raw (str "audit_writes INDEXED BY " index)]]]
                                                     :where [:in col ids]
                                                     :limit @rows}]})]
                            (swap! audit-rows + n)
                            (if (pos? n) (recur) 0))))
         _ (over (own-documents datasource project-id)
                 #(delete-rows! :document_id "idx_audit_writes_document_ts" %))
         operations (over (map :id (psc/q datasource {:select [:id] :from [:operations]
                                                      :where (history-to-purge project-id)}))
                          (fn [ops]
                            (delete-rows! :op_id "idx_audit_writes_op_seq" ops)
                            (delete! {:delete-from :operations :where [:in :id ops]})))
         ;; The operation_groups rows no operation names any more. The
         ;; grouped audit read folds FROM operations, so an orphan would never
         ;; surface anyway; this just keeps the table tidy.
         unnamed [:not [:exists {:select [1] :from [:operations]
                                 :where [:= :operations.group_id :operation_groups.id]}]]
         groups (over (map :id (psc/q datasource {:select [:id] :from [:operation_groups] :where unnamed}))
                      (fn [ids]
                        (delete! {:delete-from :operation_groups :where [:and [:in :id ids] unnamed]})))]
     {:audit-rows @audit-rows :operations operations :operation-groups groups
      :longest-ms @longest})))

(defn stranded-history-project-ids
  "The ids of projects that are gone (no row in `projects`) but still have
  history a purge removes: a purge cut short before the purge resumed from
  the project row, or a project removed with the purge off. Walks the
  distinct `operations.project_id` values one index seek at a time, so it
  costs a seek per project ever made, not a scan of the operations."
  [db]
  (loop [after "", out []]
    (if-let [pid (:project_id (psc/q1 db [(str "SELECT project_id FROM operations "
                                               "INDEXED BY idx_operations_project_ts "
                                               "WHERE project_id > ? ORDER BY project_id LIMIT 1")
                                          after]))]
      (recur (str pid)
             (if (and (nil? (psc/q1 db {:select [:id] :from [:projects] :where [:= :id pid]}))
                      (psc/q1 db {:select [1] :from [:operations]
                                  :where (history-to-purge pid) :limit 1}))
               (conj out pid)
               out))
      out)))
