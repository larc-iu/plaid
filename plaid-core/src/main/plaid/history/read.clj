(ns plaid.history.read
  "Time-travel document reads served DIRECTLY from the audit log.

  Every audit_writes row carries a full post-image of the
  row it touched (RETURNING *), `operations.ts` is strictly monotonic
  and audit rows inherit it, so `(ts, seq)` totally orders the log and
  the state of any entity at time T is the key-merge of its post-images
  at-or-before T (absent after a `delete`). No replica, no replication
  lag, no staleness — a read is always served from the same database
  the write committed to.

  Scoping:
   - document-scoped entities (texts/tokens/spans/relations/vocab_links
     + the documents row itself) via the denormalized
     `audit_writes.document_id` (stamped from the row's own image, so
     cascade rows under NULL-document ops are included);
   - layer tables are reconstructed WHOLESALE at T and filtered by
     project — layers are low-cardinality by design (hundreds of audit
     rows total), so this is cheap and avoids a second denormalized
     scoping column;
   - vocab items/layers by target id (only the ones the doc's links
     reference).

  Batch atomicity: OLTP batches are all-or-nothing, and their sub-ops'
  timestamps are CONTIGUOUS (the batch holds the single-writer lock for
  its whole duration). A T that lands strictly inside a batch is
  clamped to just before the batch began, so as-of reads can never
  observe an intermediate state OLTP never exposed.

  Result shapes are the contract of `plaid.sql.document/get` /
  `get-with-layer-data` — REST consumers and the parity test depend on
  the exact key set."
  (:require [clojure.data.json :as json]
            [clojure.string :as str]
            [plaid.media.duration :as duration]
            [plaid.media.storage :as media]
            [plaid.sql.audit-write :as psaw]
            [plaid.sql.common :as psc]
            [plaid.sql.document-rows :as drows]
            [plaid.sql.project :as prj])
  (:import (java.time Instant ZonedDateTime)
           (java.util Date))
  (:refer-clojure :exclude [get]))

;; ============================================================
;; Timestamp handling
;; ============================================================

(defn ->ts-iso
  "Coerce a caller-supplied `ts` (Instant, ISO-8601 string, Date, or
  ZonedDateTime) to the canonical fixed-width ISO string used by
  `operations.ts` / `audit_writes.ts`, so lexicographic comparison is
  temporal comparison."
  ^String [ts]
  (psc/instant->iso
   (cond
     (instance? Instant ts) ts
     (string? ts) (Instant/parse ts)
     (instance? Date ts) (.toInstant ^Date ts)
     (instance? ZonedDateTime ts) (.toInstant ^ZonedDateTime ts)
     :else (throw (ex-info (str "Cannot coerce to a timestamp: "
                                (if (nil? ts) "nil" (.getName (class ts))))
                           {:type :history/invalid-timestamp :value ts})))))

;; ============================================================
;; Retention gate
;; ============================================================

(defn- check-retention!
  "Audit rows below the `audit_retention` marker have been pruned —
  reconstruction at or before that point would silently produce partial
  documents. Refuse with a typed error the REST layer maps to a
  structured 4xx. (No prune code exists yet; this honors the contract
  installed with the marker table.)"
  [db ts-iso]
  (when-let [marker (:pruned_below_ts
                     (psc/q1 db {:select [:pruned_below_ts]
                                 :from [:audit_retention]
                                 :where [:= :id 1]}))]
    (when (neg? (compare ts-iso (str marker)))
      (throw (ex-info "as-of timestamp predates pruned audit history"
                      {:type :history/pruned
                       :pruned-below-ts (str marker)
                       :requested-ts ts-iso})))))

;; ============================================================
;; Batch clamp
;; ============================================================

(defn- effective-bound
  "The upper ts bound for reconstruction at `ts-iso`: `{:lte ts}`
  normally, or `{:lt <batch-start>}` when ts lands strictly inside an
  atomic batch (see ns docstring)."
  [db ts-iso]
  (let [last-op (psc/q1 db {:select [:batch_id]
                            :from [:operations]
                            :where [:<= :ts ts-iso]
                            :order-by [[:ts :desc]]
                            :limit 1})]
    (if-let [bid (:batch_id last-op)]
      (if (some? (psc/q1 db {:select [:id]
                             :from [:operations]
                             :where [:and [:= :batch_id bid] [:> :ts ts-iso]]
                             :limit 1}))
        {:lt (str (:ts (psc/q1 db {:select [[[:min :ts] :ts]]
                                   :from [:operations]
                                   :where [:= :batch_id bid]})))}
        {:lte ts-iso})
      {:lte ts-iso})))

;; A request that reads at one time can resolve the bound once and hand the
;; result to every read it makes. The document GET does: its permission
;; check reconstructs a deleted document's project at T, and the handler
;; then reads the document at the same T. The batch clamp's queries are a
;; seek on `idx_operations_ts` now, but there is no reason to pay them twice.
(defrecord ^:private ResolvedTime [bound])

(defn resolve-time
  "`ts` checked against the retention marker and clamped out of any batch
  it lands inside, ready to pass to the reads below in place of a
  timestamp. The work runs on first use, so a request that never reads
  history never pays for it, and a pruned time throws where it is read."
  [db ts]
  (let [ts-iso (->ts-iso ts)]
    (->ResolvedTime (delay (check-retention! db ts-iso)
                           (effective-bound db ts-iso)))))

(defn- bound-at
  "The read bound for `ts`, a timestamp or a `resolve-time` result."
  [db ts]
  (if (instance? ResolvedTime ts)
    @(:bound ts)
    (let [ts-iso (->ts-iso ts)]
      (check-retention! db ts-iso)
      (effective-bound db ts-iso))))

(defn- ts-clause [{:keys [lt lte]}]
  (if lt [:< :ts lt] [:<= :ts lte]))

(defn- after-clause
  "The rows `ts-clause` leaves out."
  [{:keys [lt lte]}]
  (if lt [:>= :ts lt] [:> :ts lte]))

;; ============================================================
;; Fetch + fold
;; ============================================================

(defn parse-image
  "The image of audit row `row` → map with keyword TOP-LEVEL keys only; value
  subtrees (the `:metadata` fold) keep STRING keys — keywordizing them
  is lossy for keys containing '/' (the 8cc3ef3 contract). An image is
  stored without the row's `:id` and `:document_id`
  (`plaid.sql.audit-write/slim`): the id comes back from `target_id`, and
  the document from the row's `document_id` on the tables of a document's
  rows (never on `documents` itself, whose row has no such column)."
  [{:keys [target_table target_id document_id post_image]}]
  (when (and post_image (not= "" post_image))
    (cond-> (assoc (update-keys (json/read-str post_image) keyword) :id target_id)
      (psaw/document-table? target_table) (assoc :document_id document_id))))

(def ^:private audit-cols
  [:target_table :target_id :change_type :post_image :document_id])

(defn- q-doc-rows
  [db doc-id bound]
  (psc/q db {:select audit-cols
             :from [:audit_writes]
             :where [:and [:= :document_id doc-id] (ts-clause bound)]
             :order-by [:ts :seq]}))

(defn- q-doc-row-only
  "Just the documents-row audit rows for `doc-id` — the cheap fetch
  behind `get-at`/`exists-at?`."
  [db doc-id bound]
  (psc/q db {:select audit-cols
             :from [:audit_writes]
             :where [:and
                     [:= :document_id doc-id]
                     [:= :target_table "documents"]
                     (ts-clause bound)]
             :order-by [:ts :seq]}))

(def ^:private layer-target-tables
  ["text_layers" "token_layers" "span_layers" "relation_layers"])

(defn- q-layer-rows
  "ALL layer-table audit rows at-or-before the bound. Layers are
  low-cardinality (a project has tens of layers; layer config edits are
  rare), so wholesale reconstruction is cheap and needs no extra
  scoping column. Uses the (target_table, target_id) index prefix.

  One query per table, each one range of the target index. The fold keys
  entities by table, so reading the tables one after another folds the
  same as reading them interleaved."
  [db bound]
  (into []
        (mapcat (fn [table]
                  (psc/q db {:select audit-cols
                             :from [:audit_writes]
                             :where [:and
                                     [:= :target_table table]
                                     (ts-clause bound)]
                             :order-by [:ts :seq]})))
        layer-target-tables))

(defn- q-target-rows
  "Audit rows for specific entities of one table (vocab items/layers,
  fetched by the ids the doc's links reference)."
  [db table ids bound]
  (if (empty? ids)
    []
    (psc/q db {:select audit-cols
               :from [:audit_writes]
               :where [:and
                       [:= :target_table table]
                       [:in :target_id (mapv str ids)]
                       (ts-clause bound)]
               :order-by [:ts :seq]})))

(defn coerce-entity
  "Image maps carry UUIDs as JSON strings; coerce :id / *_id columns and
  the `:tokens` junction fold back to UUIDs so the assembled shape
  matches the OLTP row shape exactly. `psc/->uuid` keeps non-UUID
  strings (user ids) as-is."
  [m]
  (reduce-kv
   (fn [acc k v]
     (cond
       (and (string? v)
            (or (= k :id) (str/ends-with? (name k) "_id")))
       (assoc acc k (psc/->uuid v))

       (and (= k :tokens) (sequential? v))
       (assoc acc k (mapv psc/->uuid v))

       :else acc))
   m m))

(defn- fold-rows
  "Reduce audit rows (already in (ts, seq) order) into
  `{[table id-string] <entity map>}`: key-merge of post-images, absent
  after a delete. Full-row images mean intrinsic columns fully replace
  on every update (and explicit JSON nulls null correctly); junction
  folds (`:tokens`, `:metadata`, ...) appear only on synthetic rows and
  last-write-wins-merge across them."
  [rows]
  (reduce (fn [m {:keys [target_table target_id change_type] :as row}]
            (let [k [target_table (str target_id)]]
              (if (= change_type "delete")
                (dissoc m k)
                (update m k clojure.core/merge (parse-image row)))))
          {} rows))

(defn- with-unrecorded
  "`folded`, the fold of `rows` (the rows of document `doc-id` up to
  `bound`), plus every row the document owns now that no audit row names at
  any time, read live. An import writes no audit row for the rows it makes
  in a document it created (`plaid.sql.audit-write`, \"Lazy rows\"), and
  such a row is recorded whole before anything changes it, so one with no
  audit row has been as it is now since the document was created. The
  caller adds them only when the document exists at the bound."
  [db doc-id bound rows folded]
  (let [recorded (into #{}
                       (map (fn [r] [(:target_table r) (str (:target_id r))]))
                       (concat rows
                               (psc/q db {:select [:target_table :target_id]
                                          :from [:audit_writes]
                                          :where [:and [:= :document_id doc-id] (after-clause bound)]})))]
    (reduce (fn [folded table]
              (let [live (map :id (psc/q db {:select [:id] :from [(keyword table)]
                                             :where [:= :document_id doc-id]}))
                    missing (remove #(contains? recorded [table (str %)]) live)]
                (reduce-kv (fn [m id image] (assoc m [table (str id)] image))
                           folded
                           (if (seq missing) (psaw/entity-images db table missing) {}))))
            folded
            (keys psaw/document-tables))))

(defn- entities-of
  "All folded entities of `table`, coerced, as a vector."
  [folded table]
  (->> folded
       (keep (fn [[[t _] m]] (when (= t table) m)))
       (mapv coerce-entity)))

;; ============================================================
;; Builders for the document row itself. The layer tree under it is
;; assembled by `plaid.sql.document-rows/assemble`, the one the live
;; read uses too.
;; ============================================================

(defn- attach-meta
  "Folded `:metadata` (string-keyed map) → `:metadata` on the result iff
  non-empty, mirroring the OLTP attach (absent, not nil, when empty)."
  [result entity]
  (let [meta-map (:metadata entity)]
    (if (and (map? meta-map) (seq meta-map))
      (assoc result :metadata meta-map)
      result)))

(defn- attach-media-url
  "Media files are not versioned (one file on disk per doc-id), so this
  is a current-filesystem probe — same as the OLTP read, and so is the
  recording's stored length. For a doc
  deleted from OLTP the URL is omitted: the media route's auth resolves
  the project from OLTP and would 403/404."
  [m db doc-id]
  (let [doc-deleted? (nil? (psc/fetch-by-id db :documents doc-id))
        url (when-not doc-deleted? (media/media-url doc-id))
        secs (when url (duration/stored db doc-id))]
    (cond-> m
      url (assoc :document/media-url url)
      secs (assoc :document/media-duration secs))))

(defn- build-document
  [db entity]
  (-> {:document/id (:id entity)
       :document/name (:name entity)
       :document/project (:project_id entity)
       :document/version (:version entity)
       :document/time-created (:created_at entity)
       :document/time-modified (:modified_at entity)}
      (attach-meta entity)
      (attach-media-url db (:id entity))))

;; ============================================================
;; Public API
;; ============================================================

(defn project-live?
  "True iff `project-id` still exists in OLTP. A deleted project is truly
  gone and is NOT time-travelable: once its row is dropped (see
  `plaid.sql.project/delete`) the descendant deletions are intentionally
  left un-audited, so reconstructing those documents would serve a 'ghost'
  whose deletion the log never recorded. Gating every as-of read on the
  document's (immutable) project still existing makes deleted projects
  uniformly unreadable, while deleted documents in a LIVE project remain
  time-travelable. A nil project-id reads as not-live, and so does a project
  being deleted (`deleted_at` set, its rows not all removed yet)."
  [db project-id]
  (and (some? project-id)
       (some? (psc/q1 db {:select [:id]
                          :from [:projects]
                          :where [:and [:= :id project-id] [:= :deleted_at nil]]}))))

(defn get-at
  "Shape of `plaid.sql.document/get` at time `ts`. Returns nil if the
  document didn't exist at `ts`, or if its project has since been deleted
  (deleted projects are not time-travelable — see `project-live?`)."
  [db doc-id ts]
  (let [bound (bound-at db ts)
        folded (fold-rows (q-doc-row-only db doc-id bound))
        entity (some-> (clojure.core/get folded ["documents" (str doc-id)])
                       coerce-entity)]
    (when (and entity (project-live? db (:project_id entity)))
      (build-document db entity))))

(defn exists-at?
  "Cheap presence probe: did `doc-id` exist at `ts` (in a still-live
  project)?"
  [db doc-id ts]
  (let [bound (bound-at db ts)
        entity (some-> (clojure.core/get (fold-rows (q-doc-row-only db doc-id bound))
                                         ["documents" (str doc-id)])
                       coerce-entity)]
    (boolean (and entity (project-live? db (:project_id entity))))))

(defn document-rows-at
  "The document-scoped rows at time `ts`, as the audit log folds them and
  keyed the way the OLTP tables are: `{:document row :texts [row ...]
  :tokens [...] :spans [...] :relations [...] :vocab-links [...]}`. Each
  row is column-keyed with ids coerced, plus the `:tokens` fold on spans
  and vocab links and a string-keyed `:metadata` fold where the entity
  had any. This is the row-level view `plaid.history.restore` diffs
  against the current tables; `get-with-layer-data-at` is the same fold
  built into the nested read shape. nil when the document did not exist
  at `ts`, or when its project has since been deleted."
  [db doc-id ts]
  (let [bound (bound-at db ts)
        rows (q-doc-rows db doc-id bound)
        folded (fold-rows rows)
        doc-entity (some-> (clojure.core/get folded ["documents" (str doc-id)])
                           coerce-entity)]
    (when (and doc-entity (project-live? db (:project_id doc-entity)))
      (let [folded (with-unrecorded db doc-id bound rows folded)]
        {:document doc-entity
         :texts (entities-of folded "texts")
         :tokens (entities-of folded "tokens")
         :spans (entities-of folded "spans")
         :relations (entities-of folded "relations")
         :vocab-links (entities-of folded "vocab_links")}))))

(defn get-with-layer-data-at
  "Deep document read at time `ts`. Result shape mirrors
  `plaid.sql.document/get-with-layer-data` — same top-level keys, same
  nested layer tree, same junction folding. Returns nil if the document
  didn't exist at `ts`.

  Coherence: the entire read derives from one totally-ordered prefix of
  the audit log (rows with ts at-or-before the bound), so every entity
  reflects the same logical moment by construction."
  [db doc-id ts]
  (let [bound (bound-at db ts)
        rows (q-doc-rows db doc-id bound)
        recorded (fold-rows rows)
        doc-entity (some-> (clojure.core/get recorded ["documents" (str doc-id)])
                           coerce-entity)
        folded (when doc-entity (with-unrecorded db doc-id bound rows recorded))]
    ;; A deleted project is not time-travelable (see `project-live?`): refuse
    ;; the read so reconstruction never serves a document whose project — and
    ;; thus the document itself — has been truly deleted.
    (when (and doc-entity (project-live? db (:project_id doc-entity)))
      (let [doc (build-document db doc-entity)
            prj-id (:project_id doc-entity)
            ;; --- the layer skeleton at T, filtered to this project ---
            layer-folded (fold-rows (q-layer-rows db bound))
            text-layer-rows (->> (entities-of layer-folded "text_layers")
                                 (filterv #(= prj-id (:project_id %))))
            tl-ids (set (map :id text-layer-rows))
            token-layer-rows (->> (entities-of layer-folded "token_layers")
                                  (filterv #(contains? tl-ids (:text_layer_id %))))
            tokl-ids (set (map :id token-layer-rows))
            span-layer-rows (->> (entities-of layer-folded "span_layers")
                                 (filterv #(contains? tokl-ids (:token_layer_id %))))
            sl-ids (set (map :id span-layer-rows))
            ;; --- the vocabulary the document's links name, by referenced id ---
            vl-rows (entities-of folded "vocab_links")
            vi-ids (->> vl-rows (map :vocab_item_id) distinct (remove nil?) vec)
            vi-rows (entities-of (fold-rows (q-target-rows db "vocab_items" vi-ids bound))
                                 "vocab_items")
            vlayer-ids (->> vi-rows (map :vocab_layer_id) distinct (remove nil?) vec)
            vlayer-rows (entities-of (fold-rows (q-target-rows db "vocab_layers" vlayer-ids bound))
                                     "vocab_layers")]
        ;; The fold above produced the rows; the shape they go into, and every
        ;; order inside it, is the assembler's — the same one the live read
        ;; goes through (`plaid.sql.document/get-with-layer-data`), so the two
        ;; cannot drift apart.
        (drows/assemble
         doc
         {:text-layers text-layer-rows
          :token-layers token-layer-rows
          :span-layers span-layer-rows
          :relation-layers (->> (entities-of layer-folded "relation_layers")
                                (filterv #(contains? sl-ids (:span_layer_id %))))
          :texts (->> (entities-of folded "texts")
                      (filterv #(contains? tl-ids (:text_layer_id %))))
          :tokens (entities-of folded "tokens")
          :spans (entities-of folded "spans")
          :relations (entities-of folded "relations")
          :vocab-links vl-rows
          :vocab-items vi-rows
          :vocab-layers vlayer-rows})))))

;; ============================================================
;; Vocabularies
;;
;; A vocabulary's rows (the vocabulary itself and every entry in it) carry
;; `audit_writes.vocab_layer_id`, so its history is one index range, the
;; way a document's is. The same fold rebuilds it. Its links are not part
;; of it: a link is annotation on a document, and comes back with the
;; document's own history.
;; ============================================================

(defn- q-vocab-rows
  [db vocab-id bound]
  (psc/q db {:select audit-cols
             :from [:audit_writes]
             :where [:and [:= :vocab_layer_id vocab-id] (ts-clause bound)]
             :order-by [:ts :seq]}))

(defn- insertion-order
  "`{[table id-string] n}`: where each entity's latest insert falls in
  `rows`. The live entry list is in rowid order, which is the order the
  rows were inserted, and an entry put back after a delete takes a new
  rowid, so it is the LATEST insert that places an entity."
  [rows]
  (into {}
        (keep-indexed (fn [i {:keys [target_table target_id change_type]}]
                        (when (= change_type "insert")
                          [[target_table (str target_id)] i])))
        rows))

(defn vocab-rows-at
  "The vocabulary `vocab-id` at time `ts`, as the audit log folds it:
  `{:vocab-layer row :vocab-items [row ...]}`, the layer row (its
  `project_id` absent before the migration that gave vocabularies a home,
  and a `:maintainers` fold from before it, which nothing reads), each entry row with its `:metadata` fold where it
  had any, entries in the order the live list gives them. nil when the
  vocabulary did not exist at `ts`."
  [db vocab-id ts]
  (let [bound (bound-at db ts)
        rows (q-vocab-rows db vocab-id bound)
        folded (fold-rows rows)
        layer (some-> (clojure.core/get folded ["vocab_layers" (str vocab-id)])
                      coerce-entity)]
    (when layer
      (let [order (insertion-order rows)]
        {:vocab-layer layer
         :vocab-items (->> folded
                           (keep (fn [[[t id] m]]
                                   (when (= t "vocab_items")
                                     [(clojure.core/get order [t id] -1) m])))
                           (sort-by first)
                           (mapv (comp coerce-entity second)))}))))

(defn- build-vocab-item
  "The shape of `plaid.sql.vocab-item/get` from a folded entry row."
  [entity]
  (attach-meta {:vocab-item/id (:id entity)
                :vocab-item/layer (:vocab_layer_id entity)
                :vocab-item/form (:form entity)}
               entity))

(defn get-vocab-at
  "Shape of `plaid.sql.vocab-layer/get` at time `ts`, with `:vocab/items`
  when `include-items?`. nil when the vocabulary did not exist at `ts`."
  [db vocab-id ts include-items?]
  (when-let [{:keys [vocab-layer vocab-items]} (vocab-rows-at db vocab-id ts)]
    (cond-> {:vocab/id (:id vocab-layer)
             :vocab/name (:name vocab-layer)
             :vocab/time-created (:created_at vocab-layer)
             :vocab/time-modified (:modified_at vocab-layer)
             :vocab/project (:project_id vocab-layer)
             :config (psc/parse-config (:config vocab-layer))}
      include-items? (assoc :vocab/items (mapv build-vocab-item vocab-items)))))

(defn vocab-item-row-at
  "The folded row of entry `item-id` of vocabulary `vocab-id` at time `ts`,
  with its `:metadata` fold where it had any, or nil when the entry did not
  exist then, or was in another vocabulary."
  [db vocab-id item-id ts]
  (let [bound (bound-at db ts)
        entity (some-> (fold-rows (q-target-rows db "vocab_items" [item-id] bound))
                       (clojure.core/get ["vocab_items" (str item-id)])
                       coerce-entity)]
    (when (and entity (= (str vocab-id) (str (:vocab_layer_id entity))))
      entity)))

(defn get-vocab-item-at
  "Shape of `plaid.sql.vocab-item/get` at time `ts`, or nil (see
  `vocab-item-row-at`)."
  [db vocab-id item-id ts]
  (some-> (vocab-item-row-at db vocab-id item-id ts) build-vocab-item))

;; ============================================================
;; Projects
;;
;; A project at a time is its own row (with the ACL and the linked
;; vocabularies folded onto it), its layers, the rows of its vocabularies,
;; and the document rows that were in it. Every one of those tables is
;; audited whole, so nothing here is read live. What a document held at the
;; time is the document's own read (`document-rows-at`).
;; ============================================================

(defn- entity-at
  [db table id bound]
  (some-> (fold-rows (q-target-rows db table [id] bound))
          (clojure.core/get [table (str id)])
          coerce-entity))

(defn project-rows-at
  "Project `project-id` at time `ts`, as the audit log folds it:
  `{:project row :acl {:readers [...] :writers [...] :maintainers [...]}
  :text-layers [...] :token-layers [...] :span-layers [...]
  :relation-layers [...] :vocab-layers [...]}`, the vocabularies being those
  the project had linked then, its own and borrowed. A column added after
  `ts` is absent from the rows. nil when the project did not exist at `ts`,
  or has since been deleted (see `project-live?`)."
  [db project-id ts]
  (let [bound (bound-at db ts)
        project (entity-at db "projects" project-id bound)]
    (when (and project (project-live? db project-id))
      (let [pid (str project-id)
            layers (fold-rows (q-layer-rows db bound))
            children (fn [table fk parents]
                       (let [ids (into #{} (map (comp str :id)) parents)]
                         (filterv #(contains? ids (str (fk %))) (entities-of layers table))))
            text-layers (filterv #(= pid (str (:project_id %))) (entities-of layers "text_layers"))
            token-layers (children "token_layers" :text_layer_id text-layers)
            span-layers (children "span_layers" :token_layer_id token-layers)]
        {:project (dissoc project :readers :writers :maintainers :vocabs)
         :acl (select-keys project [:readers :writers :maintainers])
         :text-layers text-layers
         :token-layers token-layers
         :span-layers span-layers
         :relation-layers (children "relation_layers" :span_layer_id span-layers)
         :vocab-layers (entities-of (fold-rows (q-target-rows db "vocab_layers" (:vocabs project) bound))
                                    "vocab_layers")}))))

(defn get-project-at
  "Shape of `plaid.sql.project/get` at time `ts`, or nil (see
  `project-rows-at`)."
  [db project-id ts]
  (when-let [{:keys [project] :as rows} (project-rows-at db project-id ts)]
    (prj/assemble project rows)))

(defn project-document-rows-at
  "The `documents` rows that were in project `project-id` at time `ts`, each
  with its `:metadata` fold where it had any, in no order. Documents deleted
  since are among them. Empty when the project did not exist then, nil when
  it has since been deleted (see `project-live?`).

  The candidates are the project's documents now and every document ever
  deleted, of any project (one range of the partial index on deletes): a
  document never changes project, so one that was in this project at `ts`
  is one or the other."
  [db project-id ts]
  (when (project-live? db project-id)
    (let [bound (bound-at db ts)
          pid (str project-id)
          ids (distinct
               (concat (map (comp str :id)
                            (psc/q db {:select [:id] :from [:documents] :where [:= :project_id project-id]}))
                       (map :target_id
                            (psc/q db {:select [:target_id]
                                       :from [:audit_writes]
                                       :where [:and [:= :target_table "documents"]
                                               [:= :change_type "delete"]]}))))
          ;; The fold keys by id, so the chunks fold in any order.
          folded (fold-rows (mapcat #(q-target-rows db "documents" % bound) (partition-all 500 ids)))]
      (filterv #(= pid (str (:project_id %))) (entities-of folded "documents")))))

(defn get-project-documents-at
  "The entries of `plaid.sql.project/get-documents-page` at time `ts`, every
  one of them, in no order: the documents project `project-id` held then.
  nil when the project has since been deleted."
  [db project-id ts]
  (some->> (project-document-rows-at db project-id ts)
           (mapv (fn [r] {:document/id            (:id r)
                          :document/name          (:name r)
                          :document/version       (:version r)
                          :document/time-created  (:created_at r)
                          :document/time-modified (:modified_at r)}))))
