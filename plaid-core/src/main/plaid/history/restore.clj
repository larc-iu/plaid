(ns plaid.history.restore
  "Restore a document to its state at an earlier time, on the server, as
  one operation.

  The state at T is what the audit log folds for the document
  (`plaid.history.read/document-rows-at`): every document-scoped row
  with the id it had, plus the `:tokens` junction fold on spans and
  vocab links and the `:metadata` fold on everything. The current state
  is read from the OLTP tables. The two are diffed BY ID, table by
  table, and the differences are applied inside one transaction:

    - a row present now and absent at T is deleted, bottom-up
      (relations, vocab links, spans, tokens, texts), each with its own
      audit row, since a foreign-key cascade would sweep dependents
      without one;
    - a row present at T and absent now is inserted again UNDER ITS OLD
      ID, top-down, so anything that still names that id (a comment, a
      bookmark, another app's reference) finds it again;
    - a row present on both sides is set back where its columns, its
      token list or its metadata differ.

  The order is what keeps every change audited. A row to delete that a
  row which stays still names (a span a kept relation now joins, a token
  a kept span or link now covers, a text a kept token is on) waits until
  the inserts and the updates have moved that row off it. Every other
  row to delete goes first, so a text that stands in a text layer's one
  place gives it up before the text of T comes back. Each delete checks
  that nothing outside the rows it removes still names them, and refuses
  the whole operation otherwise, so a cascade never removes a row
  without its audit row.

  Every write goes through the audited helpers with a full post-image,
  so history after a restore reads correctly (the as-of fold rebuilds a
  resurrected id from its new insert row) and the restore is itself
  restorable. What cannot come back is skipped and reported, never
  guessed: a row whose layer was deleted since T, a link whose
  vocabulary entry is gone or whose vocabulary left the project, and
  whatever depends on those. A link whose entry is gone but which lives
  now under the same id (moved by a merge) is kept as it is now and
  reported under `kept`. The final state is validated once, layer
  by layer (bounds, overlap mode, nesting); a violation rolls the whole
  operation back with a 409 naming the layer by its name.

  A dry run builds the same plan from a plain read and reports what
  would change without opening an operation."
  (:require [plaid.history.read :as hread]
            [plaid.sql.audit-write :as psaw]
            [plaid.sql.cascade-statistics :as cascade-stats]
            [plaid.sql.common :as psc]
            [plaid.sql.crud :as crud]
            [plaid.sql.constraints.token :as tc]
            [plaid.sql.document-names :as names]
            [plaid.sql.document-rows :as drows]
            [plaid.sql.metadata :as metadata]
            [plaid.sql.operation :refer [submit-operation!]]
            [plaid.util.canonical :as canonical]
            [plaid.util.codepoint :as cp]
            [taoensso.timbre :as log])
  (:import (clojure.lang ExceptionInfo)))

;; ============================================================
;; What can come back
;; ============================================================

(defn- prune-target
  "Drop from the target what has nothing to attach to any more, closed
  under dependency, and say what was dropped. Returns `[target skipped
  kept]`.

  A link whose entry of that time no longer exists is dropped, except
  where a link lives now under the same id (a merge moves a loser's links
  to the survivor and keeps their ids): that link is kept as it is now,
  in the target, and counted under `kept` instead of `skipped`. It still
  goes when a token it covers now does not stay, since then the restore
  removes that token (SEAM-1, Luke 2026-11-11)."
  [db tgt cur]
  (let [prj (:project_id (:document tgt))
        ids-of (fn [rows] (set (map :id rows)))
        text-layer-ids (ids-of (psc/q db {:select [:id] :from [:text_layers] :where [:= :project_id prj]}))
        token-layer-ids (ids-of (drows/q-in db :token_layers :text_layer_id text-layer-ids))
        span-layer-ids (ids-of (drows/q-in db :span_layers :token_layer_id token-layer-ids))
        relation-layer-ids (ids-of (drows/q-in db :relation_layers :span_layer_id span-layer-ids))
        project-vocab-ids (set (map :vocab_layer_id
                                    (psc/q db {:select [:vocab_layer_id]
                                               :from [:project_vocabs]
                                               :where [:= :project_id prj]})))
        live-item-ids (->> (drows/q-in db :vocab_items :id (map :vocab_item_id (:vocab-links tgt)))
                           (filter #(contains? project-vocab-ids (:vocab_layer_id %)))
                           ids-of)
        texts (filterv #(contains? text-layer-ids (:text_layer_id %)) (:texts tgt))
        text-ids (ids-of texts)
        tokens (filterv #(and (contains? token-layer-ids (:token_layer_id %))
                              (contains? text-ids (:text_id %)))
                        (:tokens tgt))
        token-ids (ids-of tokens)
        spans (filterv #(and (contains? span-layer-ids (:span_layer_id %))
                             (every? token-ids (:tokens %)))
                       (:spans tgt))
        span-ids (ids-of spans)
        relations (filterv #(and (contains? relation-layer-ids (:relation_layer_id %))
                                 (contains? span-ids (:source_span_id %))
                                 (contains? span-ids (:target_span_id %)))
                           (:relations tgt))
        entry-gone (into #{} (comp (remove #(contains? live-item-ids (:vocab_item_id %))) (map :id))
                         (:vocab-links tgt))
        kept-links (filterv #(and (contains? entry-gone (:id %))
                                  (every? token-ids (:tokens %)))
                            (:vocab-links cur))
        links (into (filterv #(and (contains? live-item-ids (:vocab_item_id %))
                                   (every? token-ids (:tokens %)))
                             (:vocab-links tgt))
                    kept-links)
        skipped (->> [{:kind "text" :count (- (count (:texts tgt)) (count texts))
                       :reason "its layer no longer exists"}
                      {:kind "token" :count (- (count (:tokens tgt)) (count tokens))
                       :reason "its layer or text no longer exists"}
                      {:kind "span" :count (- (count (:spans tgt)) (count spans))
                       :reason "its layer no longer exists, or a token it covers cannot come back"}
                      {:kind "relation" :count (- (count (:relations tgt)) (count relations))
                       :reason "its layer no longer exists, or a span it joins cannot come back"}
                      {:kind "vocab-link" :count (- (count (:vocab-links tgt)) (count links))
                       :reason "the vocabulary entry no longer exists, or a token it covers cannot come back"}]
                     (remove #(zero? (:count %)))
                     vec)]
    [(assoc tgt :texts texts :tokens tokens :spans spans :relations relations :vocab-links links)
     skipped
     (if (seq kept-links)
       [{:kind "vocab-link" :count (count kept-links)
         :reason "the vocabulary entry it had then no longer exists"}]
       [])]))

;; ============================================================
;; Composed, as all stored text is
;; ============================================================

(defn compose-json-text
  "A JSON column's text (a span's or relation's value) with every string in
  it composed, written as every write stores JSON (an earlier time's rows may
  hold `\\u` escapes)."
  [s]
  (if-not (string? s)
    s
    (let [v (try (psc/read-json s) (catch Exception _ ::unreadable))]
      (if (= ::unreadable v)
        s
        (psc/write-json (canonical/compose-data v (constantly false)))))))

(defn- compose-meta [row]
  (cond-> row
    (map? (:metadata row)) (update :metadata canonical/compose-data (constantly false))))

(defn- compose-target
  "The rows of an earlier time composed, as every write stores text: each
  body with the offsets of the tokens on it moved by `canonical/compose`,
  which keeps a character decomposed where one of those tokens begins or
  ends inside it, values, metadata and the document's name. A time before
  the stored text was composed comes back composed."
  [tgt]
  (let [edges (reduce (fn [m t] (update m (:text_id t) (fnil conj #{}) (:begin t) (:end_ t)))
                      {} (:tokens tgt))
        composed (into {} (map (fn [t] [(:id t) (canonical/compose (:body t) (get edges (:id t)))]))
                       (:texts tgt))
        at-of (fn [text-id] (or (:at (get composed text-id)) identity))]
    (-> tgt
        (update :document #(-> % compose-meta (update :name canonical/nfc)))
        (assoc :texts (mapv (fn [t] (compose-meta (assoc t :body (:text (get composed (:id t))))))
                            (:texts tgt)))
        (assoc :tokens (mapv (fn [t] (let [at (at-of (:text_id t))]
                                       (-> t compose-meta (update :begin at) (update :end_ at))))
                             (:tokens tgt)))
        (assoc :spans (mapv #(-> % compose-meta (update :value compose-json-text)) (:spans tgt)))
        (assoc :relations (mapv #(-> % compose-meta (update :value compose-json-text)) (:relations tgt)))
        (assoc :vocab-links (mapv compose-meta (:vocab-links tgt))))))

;; ============================================================
;; The diff
;; ============================================================

(def ^:private layer-column
  {:tokens :token_layer_id :spans :span_layer_id :relations :relation_layer_id})

(defn- meta-of [row] (or (:metadata row) {}))

(defn diff-table
  "Rows to delete (current rows), insert (target rows), and update
  (`{:id :row :attrs? :tokens? :meta?}` with the target row). Undo
  (`plaid.history.undo`) diffs the rows it puts back here too."
  [table cur tgt]
  (let [cur-by-id (into {} (map (juxt :id identity)) cur)
        tgt-by-id (into {} (map (juxt :id identity)) tgt)
        cols (get drows/columns table)
        junction? (contains? crud/junction table)]
    {:delete (vec (remove #(contains? tgt-by-id (:id %)) cur))
     :insert (vec (remove #(contains? cur-by-id (:id %)) tgt))
     :update (vec (for [t tgt
                        :let [c (get cur-by-id (:id t))]
                        :when c
                        :let [attrs? (boolean (some #(not= (get t %) (get c %)) cols))
                              tokens? (and junction? (not= (drows/tokens-of t) (drows/tokens-of c)))
                              meta? (not= (meta-of t) (meta-of c))]
                        :when (or attrs? tokens? meta?)]
                    {:id (:id t) :row t :attrs? attrs? :tokens? tokens? :meta? meta?}))}))

(defn- plan
  "Everything the restore would do, from the target rows at T (already
  pruned) and the current rows."
  [tgt cur]
  {:name (let [n (:name (:document tgt))]
           (when (not= n (:name (:document cur))) n))
   :document-metadata? (not= (meta-of (:document tgt)) (meta-of (:document cur)))
   :texts (diff-table :texts (:texts cur) (:texts tgt))
   :tokens (diff-table :tokens (:tokens cur) (:tokens tgt))
   :spans (diff-table :spans (:spans cur) (:spans tgt))
   :relations (diff-table :relations (:relations cur) (:relations tgt))
   :vocab_links (diff-table :vocab_links (:vocab-links cur) (:vocab-links tgt))})

(defn- counts
  "`{:inserted :updated :deleted}` for one table's diff, plus `:by-layer`
  (a vector of `{:layer-id ...}` entries) for the layered tables."
  [table d]
  (let [base {:inserted (count (:insert d))
              :updated (count (:update d))
              :deleted (count (:delete d))}]
    (if-let [col (get layer-column table)]
      (let [tally (fn [k rows] (frequencies (map col rows)))
            ins (tally :inserted (:insert d))
            upd (tally :updated (map :row (:update d)))
            del (tally :deleted (:delete d))]
        (assoc base :by-layer
               (->> (distinct (concat (keys ins) (keys upd) (keys del)))
                    (mapv (fn [lid]
                            {:layer-id lid
                             :inserted (get ins lid 0)
                             :updated (get upd lid 0)
                             :deleted (get del lid 0)})))))
      base)))

(defn summarize
  "The counts a person confirms, from a plan. `:total` is zero only when
  nothing at all would change."
  [p skipped]
  (let [per-table (into {} (map (fn [t] [t (counts t (get p t))])) (keys drows/columns))
        n (fn [t] (let [c (get per-table t)] (+ (:inserted c) (:updated c) (:deleted c))))]
    {:name (some? (:name p))
     :document-metadata (boolean (:document-metadata? p))
     :texts (:texts per-table)
     :tokens (:tokens per-table)
     :spans (:spans per-table)
     :relations (:relations per-table)
     :vocab-links (:vocab_links per-table)
     :skipped skipped
     :total (+ (if (:name p) 1 0)
               (if (:document-metadata? p) 1 0)
               (reduce + (map n (keys drows/columns))))}))

;; ============================================================
;; Applying it
;; ============================================================

(def ^:private dependents
  "For each table, the rows a foreign key cascade would delete with its
  rows, as `[table column]`. A span's and a vocab link's own junction rows
  go with it and are not listed: its audit row covers them."
  {:spans [[:relations :source_span_id] [:relations :target_span_id]]
   :tokens [[:span_tokens :token_id] [:vocab_link_tokens :token_id]]
   :texts [[:tokens :text_id]]})

(defn- refuse-cascade!
  "Throw when a row of `table` among `ids` is still named by a row that
  would be deleted with it, unaudited, by a foreign key cascade."
  [tx table ids]
  (doseq [[dtable col] (get dependents table)]
    (when-let [row (first (drows/q-in tx dtable col ids))]
      (log/error "Restore refused: deleting" (name table) (get row col)
                 "would cascade into" (name dtable))
      (throw (ex-info "The restore could not be applied, and nothing was changed."
                      {:code 500 :table table :id (get row col) :dependent dtable})))))

(defn- delete-rows!
  "Delete `rows` of `table`, audited, by the primary key in chunks, and their
  metadata. Refuses (see `refuse-cascade!`) when a row that stays still names
  one of them. A span's own junction rows go with it, so the statistics are
  made safe for that cascade first."
  [tx table rows]
  (when (seq rows)
    (let [ids (mapv :id rows)]
      (refuse-cascade! tx table ids)
      (cascade-stats/prepare! tx)
      (crud/delete-ids! tx table ids)
      (doseq [chunk (partition-all drows/chunk-size ids)]
        (metadata/sweep-metadata! tx (get drows/entity-type table) (vec chunk))))))

(defn- update-rows! [tx table updates]
  (when (seq updates)
    (let [etype (get drows/entity-type table)
          j (get crud/junction table)
          cols (get drows/columns table)]
      (doseq [chunk (partition-all 1000 (for [u updates :when (:attrs? u)]
                                          [(:id u) (select-keys (:row u) cols)]))]
        (crud/bulk-update-by-id! tx table (vec chunk)))
      ;; A token list is rewritten in the junction table and audited as one
      ;; synthetic row on the parent carrying the new list (span/set-tokens).
      (psaw/ensure-recorded! tx table (keep #(when (:tokens? %) (:id %)) updates))
      (doseq [u updates :when (:tokens? u)]
        (let [row (psc/fetch-by-id tx table (:id u))
              pre (crud/junction-token-ids tx table (:id u))]
          (psc/execute! tx {:delete-from (first j) :where [:= (second j) (:id u)]})
          (drows/insert-junction! tx j [(:row u)])
          (psaw/record-audit-write! tx table (:id u) :update
                                    (assoc row :tokens pre)
                                    (assoc row :tokens (drows/tokens-of (:row u))))))
      (doseq [u updates :when (:meta? u)]
        (metadata/replace-metadata! tx etype (:id u) (meta-of (:row u)))))))

(defn- held-deletes
  "The rows to delete that a row which stays still names, as
  `{table #{id}}`: they wait for the updates. A row that is deleted later
  holds what it names too (a span that waits holds its tokens)."
  [p cur]
  (let [kept (fn [table cur-rows]
               (let [gone (set (map :id (get-in p [table :delete])))]
                 (remove #(contains? gone (:id %)) cur-rows)))
        doomed (fn [table] (set (map :id (get-in p [table :delete]))))
        rels (kept :relations (:relations cur))
        spans-held (into #{} (comp (mapcat (juxt :source_span_id :target_span_id))
                                   (filter (doomed :spans)))
                         rels)
        holders (concat (kept :spans (:spans cur))
                        (filter #(contains? spans-held (:id %)) (:spans cur))
                        (kept :vocab_links (:vocab-links cur)))
        tokens-held (into #{} (comp (mapcat drows/tokens-of) (filter (doomed :tokens))) holders)
        token-holders (concat (kept :tokens (:tokens cur))
                              (filter #(contains? tokens-held (:id %)) (:tokens cur)))
        texts-held (into #{} (comp (map :text_id) (filter (doomed :texts))) token-holders)]
    {:spans spans-held :tokens tokens-held :texts texts-held}))

(defn apply-plan!
  "Deletes bottom-up of what nothing that stays names, inserts top-down,
  updates, then deletes bottom-up of what waited for the updates. No
  delete is swept by a foreign key cascade (`delete-rows!` refuses one).
  `p` is a plan of document `doc-id` (`plan`'s shape: `:name`,
  `:document-metadata?` with `:document-metadata`, and a `diff-table` per
  table), `cur` the current rows its deletes and updates are among, in
  `plaid.sql.document-rows/read-rows`'s shape. Undo applies its rows of a
  document with it too."
  [tx doc-id p cur]
  (let [held (held-deletes p cur)
        deletes (fn [table pred] (filterv #(pred (contains? (get held table #{}) (:id %)))
                                          (get-in p [table :delete])))]
    (doseq [table [:relations :vocab_links :spans :tokens :texts]]
      (delete-rows! tx table (deletes table not)))
    ;; The document row.
    (when-let [n (:name p)]
      (crud/update-by-id! tx :documents doc-id {:name n :name_key (names/fold n)}))
    (when (:document-metadata? p)
      (metadata/replace-metadata! tx "document" doc-id (:document-metadata p)))
    (doseq [table [:texts :tokens :spans :relations :vocab_links]]
      (drows/insert-rows! tx table (get-in p [table :insert])))
    (doseq [table [:texts :tokens :spans :relations :vocab_links]]
      (update-rows! tx table (get-in p [table :update])))
    (doseq [table [:spans :tokens :texts]]
      (delete-rows! tx table (deletes table identity)))))

;; ============================================================
;; Validating the result
;; ============================================================

(defn- code-points [s]
  (if s (cp/cp-count s) 0))

(defn- violation
  "The 409 a misfit rolls back with. The restore dialog shows its message
  as it stands, so the message names the layer only by its own name
  (\"Morphemes\"), and what exactly does not fit (offsets, overlap mode,
  the parent layer) goes to the log and the ex-data."
  [layer detail]
  (log/info "Restore refused: layer" (:id layer) (pr-str (:name layer)) "no longer fits:" detail)
  (ex-info (str "The state at that time no longer fits " (pr-str (:name layer)) " as it is now.")
           {:code 409 :layer (:id layer) :detail detail}))

(defn- containment
  "A predicate on a token: does one of `parents` contain it? Parents sorted
  by begin with the greatest end so far, so each question is one binary
  search, not a scan of every parent."
  [parents]
  (let [sorted (vec (sort-by :begin parents))
        begins (long-array (map :begin sorted))
        max-ends (long-array (reductions max Long/MIN_VALUE (map :end_ sorted)))
        n (count sorted)]
    (fn [t]
      ;; the number of parents beginning at or before t
      (let [k (loop [lo 0 hi n]
                (if (< lo hi)
                  (let [mid (quot (+ lo hi) 2)]
                    (if (<= (aget begins mid) (long (:begin t))) (recur (inc mid) hi) (recur lo mid)))
                  lo))]
        (and (pos? k) (<= (long (:end_ t)) (aget max-ends k)))))))

(defn final-state-violation
  "The first misfit of document `doc-id`'s token layers as they stand in
  `tx`, as the ex-info of a 409, or nil when every layer fits: each token
  layer checked in memory against its text for bounds, overlap mode, and
  containment in the parent layer. A restored state was valid when it was
  live, so this catches what changed around it since, and whatever the
  plan itself got wrong."
  [tx doc-id]
  (let [texts (psc/q tx {:select [:id :body] :from [:texts] :where [:= :document_id doc-id]})
        length-of (into {} (map (fn [t] [(:id t) (code-points (:body t))])) texts)
        tokens (psc/q tx {:select [:*] :from [:tokens] :where [:= :document_id doc-id]})
        layers (into {} (map (juxt :id identity))
                     (drows/q-in tx :token_layers :id (map :token_layer_id tokens)))
        by-layer-text (group-by (juxt :token_layer_id :text_id) tokens)]
    (some
     (fn [[[lid tid] toks]]
       (let [layer (get layers lid)
             len (get length-of tid 0)
             mode (keyword (or (:overlap_mode layer) "any"))
             sorted (sort-by (juxt :begin :end_) toks)]
         (or (some (fn [t]
                     (when-not (<= 0 (:begin t) (:end_ t) len)
                       (violation layer (str "token " (:begin t) "-" (:end_ t)
                                             " falls outside the text of " len " code points"))))
                   toks)
             (case mode
               :partitioning
               (try
                 (tc/validate-partition! (map (fn [t] {:token/id (:id t) :token/begin (:begin t) :token/end (:end_ t)})
                                              toks)
                                         len)
                 nil
                 (catch ExceptionInfo e
                   (violation layer (ex-message e))))
               :non-overlapping
               (some (fn [[a b]]
                       (when (< (:begin b) (:end_ a))
                         (violation layer (str "tokens " (:begin a) "-" (:end_ a) " and "
                                               (:begin b) "-" (:end_ b) " overlap"))))
                     (partition 2 1 sorted))
               nil)
             (when-let [pid (:parent_token_layer_id layer)]
               (let [contained? (containment (get by-layer-text [pid tid]))]
                 (some (fn [t]
                         (when-not (contained? t)
                           (violation layer (str "token " (:begin t) "-" (:end_ t)
                                                 " has no containing token in its parent layer"))))
                       toks))))))
     by-layer-text)))

(defn- validate-final-state!
  "Throw `final-state-violation`'s 409 when document `doc-id` has one."
  [tx doc-id]
  (when-let [e (final-state-violation tx doc-id)]
    (throw e)))

;; ============================================================
;; Public API
;; ============================================================

(defn- target-rows!
  "The document's rows at `ts`, or a structured throw the REST layer maps."
  [db doc-id ts]
  (when (nil? (psc/fetch-by-id db :documents doc-id))
    (throw (ex-info (psc/err-msg-not-found "Document" doc-id) {:code 404 :id doc-id})))
  (or (hread/document-rows-at db doc-id ts)
      (throw (ex-info "The document did not exist at that time." {:code 400 :id doc-id}))))

(defn- build
  "Target (pruned), current, plan and skips, from one connection."
  [db doc-id ts]
  (let [raw (compose-target (target-rows! db doc-id ts))
        cur (drows/read-rows db doc-id)
        [tgt skipped kept] (prune-target db raw cur)
        p (assoc (plan tgt cur) :document-metadata (meta-of (:document tgt)))
        ;; Names are unique in a project: a name another document has taken
        ;; since stays with it, and this document keeps the name it has. The
        ;; summary says so, so a restore that changes nothing else does not
        ;; read as "nothing differs" while the old state shows another name.
        h (when (:name p) (names/held db (:project_id (:document cur)) (:name p) doc-id))
        p (cond-> p h (assoc :name nil))]
    {:plan p :current cur :skipped skipped
     :summary (cond-> (assoc (summarize p skipped) :kept kept)
                h (assoc :name-kept {:name (:name (:document cur)) :taken (:name h)}))}))

(defn preview
  "What restoring `doc-id` to `ts` would change, without writing. Throws
  ex-info with `:code` 404 (no such document now) or 400 (none at ts)."
  [db doc-id ts]
  (:summary (build db doc-id ts)))

(defn restore
  "Restore `doc-id` to its state at `ts` as one audited operation.
  Returns `{:success true :extra summary}` or `{:success false :code
  :error}` like every other operation."
  [db doc-id ts user-id]
  (let [prj-id (:project_id (psc/fetch-by-id db :documents doc-id))]
    (submit-operation!
     [tx db {:type :document/restore
             :project prj-id
             :document doc-id
             :description (str "Restore document to " (hread/->ts-iso ts))
             :user user-id}]
     (let [{:keys [plan current summary]} (build tx doc-id ts)]
       (apply-plan! tx doc-id plan current)
       (validate-final-state! tx doc-id)
       summary))))
