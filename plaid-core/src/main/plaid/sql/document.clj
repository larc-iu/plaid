(ns plaid.sql.document
  "Documents: the `documents` table. Optimistic concurrency uses its
  `version` INTEGER column. `time-created` and `time-modified` come from
  the `created_at` and `modified_at` columns."
  (:require [clojure.data.json :as json]
            [clojure.string]
            [taoensso.timbre :as log]
            [plaid.sql.cascade-statistics :as cascade-stats]
            [plaid.sql.common :as psc]
            [plaid.sql.crud :as crud]
            [plaid.sql.operation :as op :refer [submit-operation!]]
            [plaid.sql.document-rows :as drows]
            [plaid.sql.document-names :as names]
            [plaid.sql.file :as pfile]
            [plaid.sql.metadata :as metadata]
            [plaid.media.storage :as media])
  (:refer-clojure :exclude [get merge]))

;; ============================================================
;; Row mapper
;; ============================================================

(defn- row->document
  "Translate a `documents` row (snake_case keys) to the namespaced
  shape. Returns nil on nil input."
  [row]
  (when row
    {:document/id            (:id row)
     :document/name          (:name row)
     :document/project       (:project_id row)
     :document/version       (:version row)
     :document/time-created  (:created_at row)
     :document/time-modified (:modified_at row)}))

;; ============================================================
;; Reads
;; ============================================================

(defn get
  "Get a document by ID, formatted for external consumption.
  Attaches :document/media-url when a media file is present, with
  :document/media-duration (seconds) when its length is known, and
  :metadata when entity_metadata has rows for the document."
  [db id]
  (when-let [doc (row->document (psc/fetch-by-id db :documents id))]
    (metadata/add-metadata-to-response db (into doc (media/document-fields db id)) "document" id)))

(defn project-id
  "Look up the project ID for a given document. Used by metadata + REST
  middleware. Returns nil if the doc doesn't exist."
  [db id]
  (:project_id (psc/fetch-by-id db :documents id)))

;; ============================================================
;; Deep read: get-with-layer-data
;;
;; The result is document + text-layers →
;; token-layers → span-layers → relation-layers within the document's
;; project, with the document-scoped rows (texts, tokens, spans,
;; relations, vocab-links) attached under each layer.
;;
;; PERF (2026-05-27): rewrites the previous recursive
;; per-layer / per-row walker to a small fixed set of batched queries
;; (~11 round trips regardless of layer count / row count), with one
;; entity_metadata fetch per kind. The previous shape ran
;; O(layers × kinds) layer SELECTs plus an entity_metadata SELECT per
;; row, which was the 1m+ latency the SQL port was created to fix.
;;
;; The rows this namespace fetches are the shape
;; `plaid.sql.document-rows/read-rows` returns, and it is that
;; namespace's `assemble` that turns them into the response — the same
;; function the as-of read (`plaid.history.read`) hands its rows to, so
;; neither read can drift from the other.
;;
;; SQLite-specific note: span/vocab-link token-id arrays are aggregated
;; with `json_group_array(token_id ORDER BY order_idx)` then decoded
;; Clojure-side. Postgres would use `json_agg(token_id ORDER BY
;; order_idx)` (or `array_agg(...)`); portability is deferred for
;; this task.
;; ============================================================

(defn- decode-token-id-array
  "Parse the JSON array string produced by `json_group_array(token_id ORDER BY ...)`.
  SQLite returns the raw JSON string; we parse to a vector. The
  values inside are TEXT-encoded UUIDs (this layer pre-stores UUIDs
  as TEXT — see plaid.sql.common/coerce-id-cols); coerce each back
  to java.util.UUID to match the row-shape produced by the
  single-id read path (e.g. `(:token_id row)` over span_tokens)."
  [s]
  (when (some? s)
    (mapv psc/->uuid (json/read-str s))))

(declare deep-read)

(defn get-with-layer-data
  "Deep document read: document + text-layers + token-layers + spans +
  relations + vocabs. Rows inside the document do not repeat what the
  nesting already says: a token carries no document or text id, a span
  or relation no document id, and a vocab link names its entry by id,
  layer, and form (the entry's metadata is on the vocab layer read).
  The shape is `plaid.sql.document-rows/assemble`'s, which the as-of
  read (`plaid.history.read`) builds through as well.

  Implementation: ~11 batched queries (vs the previous walker's
  O(layers × kinds + rows) round trips). Token-id arrays for spans
  and vocab-links are aggregated via SQLite `json_group_array` then
  parsed Clojure-side. The layer tree is built in-Clojure from flat
  rows grouped by parent-id.

  The 3-arity takes `named` — a set of layer ids from `?layers=` — and
  narrows the row queries to those layers, so the rows `prune-to-layers`
  would drop are never fetched or metadata-joined. It does NOT prune the
  layer tree; the caller still applies `prune-to-layers`, which is the
  single definition of the response shape."
  ([db id] (get-with-layer-data db id nil))
  ([db id named]
   (deep-read db id (not-empty (some-> named set)))))

(defn- deep-read [db id named]
  (when-let [doc (get db id)]
    (let [prj-id (:document/project doc)
          ;; With `?layers=` active, only NAMED layers contribute rows —
          ;; `prune-to-layers` empties every other layer's content anyway, so
          ;; fetching them (and their entity_metadata) is pure waste. `keep-ids`
          ;; narrows a layer-id list to the named ones; without a filter it is
          ;; the identity.
          keep-ids (if named (fn [ids] (filterv named ids)) identity)
          ;; --- 1. Layer skeleton (4 queries, keyed off project_id). ---
          text-layer-rows (if (nil? prj-id)
                            []
                            (psc/q db {:select [:*]
                                       :from [:text_layers]
                                       :where [:= :project_id prj-id]
                                       :order-by [:order_idx]}))
          tl-ids (mapv :id text-layer-rows)
          token-layer-rows (if (empty? tl-ids)
                             []
                             (psc/q db {:select [:*]
                                        :from [:token_layers]
                                        :where [:in :text_layer_id tl-ids]
                                        :order-by [:order_idx]}))
          tokl-ids (mapv :id token-layer-rows)
          span-layer-rows (if (empty? tokl-ids)
                            []
                            (psc/q db {:select [:*]
                                       :from [:span_layers]
                                       :where [:in :token_layer_id tokl-ids]
                                       :order-by [:order_idx]}))
          sl-ids (mapv :id span-layer-rows)
          relation-layer-rows (if (empty? sl-ids)
                                []
                                (psc/q db {:select [:*]
                                           :from [:relation_layers]
                                           :where [:in :span_layer_id sl-ids]
                                           :order-by [:order_idx]}))
          ;; --- 2. All texts for this doc (typically 1 per text-layer). ---
          text-tl-ids (keep-ids tl-ids)
          text-rows (if (empty? text-tl-ids)
                      []
                      (psc/q db {:select [:id :body :document_id :text_layer_id]
                                 :from [:texts]
                                 :where [:and
                                         [:= :document_id id]
                                         [:in :text_layer_id text-tl-ids]]}))
          ;; --- 3. All tokens for this doc — one query, group Clojure-side.
          ;; Unordered: the assembler puts each layer's tokens in the canonical
          ;; token order, which no SQL ORDER BY here can be a second home for. ---
          token-tokl-ids (keep-ids tokl-ids)
          token-rows (if (empty? token-tokl-ids)
                       []
                       (psc/q db {:select [:*]
                                  :from [:tokens]
                                  :where (cond-> [:and [:= :document_id id]]
                                           named (conj [:in :token_layer_id token-tokl-ids]))}))
          ;; --- 4. All spans + their ordered token-id arrays, one query.
          ;; LEFT JOIN + FILTER keeps spans with no span_tokens rows
          ;; (json_group_array of zero rows would be the literal "[null]"
          ;; without the FILTER). Postgres would write
          ;;   array_agg(st.token_id ORDER BY st.order_idx)
          ;;     FILTER (WHERE st.token_id IS NOT NULL)
          ;; (or json_agg(...)). Unordered, like the tokens above: the
          ;; assembler puts spans in id order. ---
          span-sl-ids (keep-ids sl-ids)
          span-rows (if (empty? span-sl-ids)
                      []
                      (let [in-sql (when named
                                     (str " AND s.span_layer_id IN ("
                                          (clojure.string/join ", " (repeat (count span-sl-ids) "?"))
                                          ")"))]
                        (psc/q db (into [(str "SELECT s.id, s.span_layer_id, s.document_id, s.value,
                                       json_group_array(st.token_id ORDER BY st.order_idx)
                                         FILTER (WHERE st.token_id IS NOT NULL)
                                         AS token_ids
                                  FROM spans s
                                  LEFT JOIN span_tokens st ON st.span_id = s.id
                                  WHERE s.document_id = ?" in-sql "
                                  GROUP BY s.id")
                                         id]
                                        (when named (map str span-sl-ids))))))
          ;; --- 5. All relations for this doc. ---
          relation-rl-ids (keep-ids (mapv :id relation-layer-rows))
          relation-rows (if (empty? relation-rl-ids)
                          []
                          (psc/q db {:select [:*]
                                     :from [:relations]
                                     :where (cond-> [:and [:= :document_id id]]
                                              named (conj [:in :relation_layer_id relation-rl-ids]))}))
          ;; --- 6. Vocab links scoped to this doc + their token arrays,
          ;; one query. Same Postgres-shape note as above. ---
          ;; Vocab links hang off the TOKEN layers their tokens live in, so with
          ;; no fetched tokens there is nothing for them to attach to.
          vl-rows (if (and named (empty? token-rows))
                    []
                    (psc/q db ["SELECT vl.id, vl.vocab_item_id, vl.document_id,
                                     json_group_array(vlt.token_id ORDER BY vlt.order_idx)
                                       FILTER (WHERE vlt.token_id IS NOT NULL)
                                       AS token_ids
                                FROM vocab_links vl
                                LEFT JOIN vocab_link_tokens vlt
                                       ON vlt.vocab_link_id = vl.id
                                WHERE vl.document_id = ?
                                GROUP BY vl.id"
                               id]))
          ;; --- 7. Vocab item / vocab layer hydration. ---
          vi-ids (->> vl-rows (map :vocab_item_id) distinct vec)
          vi-rows (if (empty? vi-ids)
                    []
                    (psc/q db {:select [:*]
                               :from [:vocab_items]
                               :where [:in :id vi-ids]}))
          vlayer-ids (->> vi-rows (map :vocab_layer_id) distinct vec)
          vlayer-rows (if (empty? vlayer-ids)
                        []
                        (psc/q db {:select [:*]
                                   :from [:vocab_layers]
                                   :where [:in :id vlayer-ids]}))
          ;; --- 8. Metadata for every row of the document, one query per
          ;; kind, folded onto the row it belongs to the way the as-of read
          ;; folds it out of the audit images. ---
          with-token-list (fn [r] (assoc r :tokens (decode-token-id-array (:token_ids r))))]
      ;; One assembler, two sources: `plaid.sql.document-rows/assemble` decides
      ;; the whole nested shape and every order in it, here and in the as-of
      ;; read (`plaid.history.read`). Everything above is this read's own job:
      ;; fetching the rows, narrowed to the named layers.
      (drows/assemble
       doc
       {:text-layers text-layer-rows
        :token-layers token-layer-rows
        :span-layers span-layer-rows
        :relation-layers relation-layer-rows
        :texts (drows/with-metadata db "text" text-rows)
        :tokens (drows/with-metadata db "token" token-rows)
        :spans (drows/with-metadata db "span" (mapv with-token-list span-rows))
        :relations (drows/with-metadata db "relation" relation-rows)
        :vocab-links (drows/with-metadata db "vocab-link" (mapv with-token-list vl-rows))
        :vocab-items vi-rows
        :vocab-layers vlayer-rows}))))

;; ============================================================
;; Layer subsetting
;;
;; A deep read normally returns EVERY layer in the document's project.
;; An app that only touches, say, one token layer and one span layer
;; pays for and parses all of it. `?layers=` names the layers it wants.
;;
;; The contract, defined once by `prune-to-layers` below and applied to
;; both the OLTP and the ?as-of= read:
;;
;;   * A layer node survives iff it is NAMED or is an ANCESTOR of a named
;;     layer. Ancestors survive as scaffolding so the response keeps its
;;     usual shape — a token layer still arrives inside its text layer.
;;   * A layer's own content (`text`, `tokens`, `spans`, `relations`,
;;     `vocabs`) survives iff that layer is NAMED. Scaffolding ancestors
;;     come back empty. "Only in those layers" means only their content:
;;     name the text layer too if you also want the text body.
;;
;; `get-with-layer-data` additionally narrows its row queries to the
;; named layers, so the rows the pruner would drop are never fetched.
;; That is a pure optimization: pruning a narrowed read and pruning a
;; full read produce the same tree (asserted in document-layer-subset-test).
;; ============================================================

(defn layer-ids-by-kind
  "Every layer id in `deep-doc` (the result of a deep read), grouped as
  `{:text #{} :token #{} :span #{} :relation #{}}`. Used to validate a
  caller's `?layers=` list and to resolve ancestors."
  [deep-doc]
  (reduce
   (fn [acc txtl]
     (reduce
      (fn [acc tokl]
        (reduce
         (fn [acc sl]
           (-> acc
               (update :span conj (:span-layer/id sl))
               (update :relation into (map :relation-layer/id)
                       (:span-layer/relation-layers sl))))
         (update acc :token conj (:token-layer/id tokl))
         (:token-layer/span-layers tokl)))
      (update acc :text conj (:text-layer/id txtl))
      (:text-layer/token-layers txtl)))
   {:text #{} :token #{} :span #{} :relation #{}}
   (:document/text-layers deep-doc)))

(defn prune-to-layers
  "Restrict a deep-read result to `named` (a set of layer ids of any kind).
  nil/empty `named` returns `deep-doc` untouched. See the block comment
  above for the retention rule."
  [deep-doc named]
  (if (or (empty? named) (nil? deep-doc))
    deep-doc
    (let [named (set named)
          named? #(contains? named %)
          ;; A node is kept when it is named or when some descendant is.
          keep-relation-layer (fn [rl] (named? (:relation-layer/id rl)))
          prune-span-layer
          (fn [sl]
            (let [rls (filterv keep-relation-layer (:span-layer/relation-layers sl))
                  self? (named? (:span-layer/id sl))]
              (when (or self? (seq rls))
                (assoc sl
                       :span-layer/relation-layers rls
                       :span-layer/spans (if self? (:span-layer/spans sl) [])))))
          prune-token-layer
          (fn [tokl]
            (let [sls (into [] (keep prune-span-layer) (:token-layer/span-layers tokl))
                  self? (named? (:token-layer/id tokl))]
              (when (or self? (seq sls))
                (assoc tokl
                       :token-layer/span-layers sls
                       :token-layer/tokens (if self? (:token-layer/tokens tokl) [])
                       :token-layer/vocabs (if self? (:token-layer/vocabs tokl) [])))))
          prune-text-layer
          (fn [txtl]
            (let [tokls (into [] (keep prune-token-layer) (:text-layer/token-layers txtl))
                  self? (named? (:text-layer/id txtl))]
              (when (or self? (seq tokls))
                (assoc txtl
                       :text-layer/token-layers tokls
                       :text-layer/text (when self? (:text-layer/text txtl))))))]
      (assoc deep-doc :document/text-layers
             (into [] (keep prune-text-layer) (:document/text-layers deep-doc))))))

;; ============================================================
;; Writes
;; ============================================================

(defn create
  "Create a new document.

  attrs must include :document/name and :document/project. Optional
  metadata-map maps key->value for entity_metadata population.
  `:document/id` names the new document's id (a client's UUIDv7), else
  the server mints one.

  A name another document of the project holds, ignoring case
  (`plaid.sql.document-names/fold`), is refused (422), unless
  `:document/free-name?`, which takes the first free name instead
  (`plaid.sql.document-names`).

  Returns {:success true :extra <new-id> :name <the name stored>} on success."
  ([db attrs user-id]
   (create db attrs user-id nil))
  ([db attrs user-id metadata-map]
   (let [{:document/keys [name project free-name?]} attrs
         new-id (or (:document/id attrs) (psc/new-uuid))
         now (psc/now-iso)
         stored (volatile! name)
         said-name (if (and free-name? (string? name) project)
                     (names/settle! db project name {:free? true})
                     name)
         result
         (submit-operation! [tx db {:type :document/create
                                    :project project
                                    :document new-id
                                    :description (str "Create document \"" said-name "\" in project " project
                                                      (when (seq metadata-map)
                                                        (str " with " (count metadata-map) " metadata keys")))
                                    :user user-id
                                ;; Body INSERTs at version=1; skip the post-body bump
                                ;; (otherwise fresh documents would start at v2 and the
                                ;; first audit row would be the version-update, not the
                                ;; INSERT).
                                    :skip-doc-version-bump? true}]
                        ;; Validation inside the body so a bad
                        ;; name produces {:success false :code 400} via the
                        ;; outer catch in submit-operation*.
                            (psc/assert-valid-name! name)
                            (psc/claim-ids! tx :documents "document" [(:document/id attrs)])
                            (when (nil? (psc/fetch-by-id tx :projects project))
                              (throw (ex-info (psc/err-msg-not-found "Project" project)
                                              {:id project :code 400})))
                            (let [name (names/settle! tx project name {:free? free-name?})]
                              (psc/assert-valid-name! name)
                              (vreset! stored name)
                              (crud/insert! tx :documents
                                            {:id new-id
                                             :name name
                                             :name_key (names/fold name)
                                             :project_id project
                                             :version 1
                                             :created_at now
                                             :modified_at now}))
                            (when (seq metadata-map)
                              (metadata/insert-metadata! tx "document" new-id metadata-map))
                            new-id)]
     (cond-> result (:success result) (assoc :name @stored)))))

(defn merge
  "Update mutable document fields. Currently supports :document/name, which
  is refused (422) when another document of the project holds it, ignoring case.
  Always bumps `version`, and `modified_at` unless the write is a repair
  (`op/modified-at`)."
  [db eid m user-id]
  (submit-operation! [tx db {:type :document/update
                             :project (project-id db eid)
                             :document eid
                             :description (str "Update document " eid
                                               (when (:document/name m)
                                                 (str " name to \"" (:document/name m) "\"")))
                             :user user-id
                             ;; Body itself sets `:version (inc version)`; skip the
                             ;; post-body bump so we don't double-increment and don't
                             ;; emit a duplicate audit row over the body's update.
                             :skip-doc-version-bump? true}]
                     (when-let [n (:document/name m)]
                       (psc/assert-valid-name! n))
                     (let [existing (psc/fetch-by-id tx :documents eid)]
                       (when (nil? existing)
                         (throw (ex-info (psc/err-msg-not-found "Document" eid) {:code 404 :id eid})))
                       (when-let [n (:document/name m)]
                         (names/settle! tx (:project_id existing) n {:except eid}))
                       (let [attrs (cond-> {:modified_at (op/modified-at tx existing (op/op-ts))
                                            :version (inc (or (:version existing) 1))}
                                     (some? (:document/name m))
                                     (assoc :name (:document/name m)
                                            :name_key (names/fold (:document/name m))))]
                         (crud/update-by-id! tx :documents eid attrs)
                         eid))))

(def metadata-reference-kinds
  "The kinds of row whose id a `copy` rewrites inside metadata, named as
  the keys of a `plaid.sql.document-rows/read-rows` map.

  Apps keep ids of a document's own rows inside metadata (a span that
  names its sentence token, say), so a copy has to rewrite them or the
  copy points back into the source. These are the kinds a copy mints
  fresh ids for, and so the kinds a metadata value can name and still
  name the same thing in the copy: the document itself and the five
  tables that hang off it.

  A kind absent here is project-scoped (a layer, a vocabulary entry) and
  a copy stays inside its project, so those ids already name the right
  thing. plaid-igt rewrites the same list when it imports a native
  archive (`src/import/native/references.js`), and pins it there against
  this one, so a new document-scoped table joins both lists or its
  references dangle on one side. A restore (`plaid.history.restore`)
  re-inserts rows under the ids they already had, so it rewrites nothing
  and needs no list. Pinned by `plaid.sql.document-copy-test`, and held
  to the case file src/test/plaid/sql/metadata_reference_kinds.json, which
  plaid-igt reads, by `plaid.sql.shared-constants-test`."
  [:document :texts :tokens :spans :relations :vocab-links])

(defn- rows-of
  "The rows of one kind in a `read-rows` map: the document is one row, the
  other kinds are vectors of them."
  [rows kind]
  (if (= :document kind)
    [(:document rows)]
    (clojure.core/get rows kind)))

(defn- rewrite-refs
  "`v` with every string that is exactly a key of `ids` replaced by its
  value, through nested maps and vectors. Only whole strings count: map
  keys, a string that merely contains an id, and non-strings are kept."
  [ids v]
  (cond
    (string? v) (clojure.core/get ids v v)
    (map? v) (update-vals v #(rewrite-refs ids %))
    (sequential? v) (mapv #(rewrite-refs ids %) v)
    :else v))

(defn copy
  "Copy `src-id` and everything in it into a new document of the same
  project, named `new-name`, as one operation.

  Same project, so every layer the source points at and every
  vocabulary entry its links name are still the right ones: the copy is
  the same rows under fresh ids, and it satisfies the token-layer
  constraints for exactly the reason the source does. Texts, tokens,
  spans, relations and vocab links come across with their ordered token
  lists and their metadata, as does the document's own metadata. Like an
  import's, the rows the copy makes write no audit row of their own
  (`plaid.sql.audit-write`, `unrecorded-document?`).

  Apps keep ids of the document's own rows inside metadata (a span that
  names its sentence token, say). In the copy's metadata, a value that is
  exactly the id of a copied row, or of the source document, becomes the
  id of the copy's row or of the copy, so it names the same thing in the
  copy that it named in the source: `metadata-reference-kinds` is the
  list of kinds that covers. Nested maps and vectors are walked. Map
  keys, strings that merely contain an id, and ids of rows outside the
  document (layers, vocabulary entries) are left as they are.

  What does not come across: comments (the copy's entities are new, so
  an old thread has nothing to be about) and, unless `include-media?`,
  the recording. The recording is copied after the commit, into a file of
  the copy's own, and is best effort: nothing holds the write lock while
  hundreds of megabytes are copied, and nothing writes a file for a document
  a rollback is about to take away.

  Returns `{:success true :extra {:id <new-id>}}`, with `:media-error`
  alongside the id when the source had media the copy could not take.
  INSIDE AN ATOMIC BATCH the copy runs after the outer transaction
  commits, so the response is already out and a failure to copy the file
  is logged and nothing more: the batch's other writes stand and the new
  document simply has no media. A copy sent with an Idempotency-Key runs
  in a transaction of its own (`plaid.rest-api.v1.idempotency`), so its
  media copy waits for that commit too and its answer never carries
  `:media-error`: the copy's `media-url` says whether it has the file.
  Outside both the copy runs inline, as it always did, and `:media-error`
  reports it.

  `:id` in the options names the copy's id (a client's UUIDv7), else the
  server mints one. The rows inside the copy always get server ids.

  Refused (413) with nothing copied when the recording would take the
  project's files over their limit. That is asked once, in the copy's own
  transaction, and the room is kept for the recording from then on
  (`plaid.sql.file/hold-room!`).

  A name another document of the project holds, ignoring case
  (`plaid.sql.document-names/fold`), is refused (422), unless
  `:free-name?` in the options, which takes the first free name instead.
  The result's `:extra` carries the name stored beside the id."
  ([db src-id new-name user-id]
   (copy db src-id new-name user-id nil))
  ([db src-id new-name user-id {:keys [include-media? id free-name?] :or {include-media? true}}]
   (let [new-id (or id (psc/new-uuid))
         now (psc/now-iso)
         recording (volatile! nil)
         ;; The history names the source as a reader knows it, by its name.
         ;; A missing source fails inside the operation, before anything is
         ;; written under this description.
         src (psc/fetch-by-id db :documents src-id)
         src-name (or (:name src) src-id)
         ;; The name the copy will most likely take, for the description. The
         ;; one stored is settled inside the operation.
         said-name (if (and free-name? src (string? new-name))
                     (names/settle! db (:project_id src) new-name {:free? true})
                     new-name)
         result
         (submit-operation! [tx db {:type :document/copy
                                    :project (project-id db src-id)
                                    :document new-id
                                    :description (str "Copy \"" src-name
                                                      "\" as \"" said-name "\"")
                                    :user user-id
                                    ;; The body INSERTs at version=1, as
                                    ;; `create` does; skip the post-body bump so
                                    ;; the copy starts where a new document does.
                                    :skip-doc-version-bump? true}]
                            (psc/assert-valid-name! new-name)
                            (psc/claim-ids! tx :documents "document" [id])
                            (let [src (psc/fetch-by-id tx :documents src-id)]
                              (when (nil? src)
                                (throw (ex-info (psc/err-msg-not-found "Document" src-id)
                                                {:code 404 :id src-id})))
                              (when-let [row (when include-media? (media/recording tx src-id))]
                                (when (media/bytes-version (:id row))
                                  (pfile/hold-room! tx row new-id))
                                (vreset! recording row))
                              (let [new-name (names/settle! tx (:project_id src) new-name {:free? free-name?})
                                    _ (psc/assert-valid-name! new-name)
                                    rows (drows/read-rows tx src-id)
                                    ;; One fresh id per source row of every kind
                                    ;; in `metadata-reference-kinds`, minted up
                                    ;; front: everything that points at a row
                                    ;; (a token at its text, a span at its
                                    ;; tokens, a relation at its spans, a
                                    ;; metadata value naming any of them) is
                                    ;; rewritten through these maps. The
                                    ;; document's fresh id is the copy's own.
                                    fresh-ids (into {}
                                                    (map (fn [kind]
                                                           [kind (into {}
                                                                       (map (fn [r]
                                                                              [(:id r) (if (= :document kind)
                                                                                         new-id
                                                                                         (psc/new-uuid))]))
                                                                       (rows-of rows kind))]))
                                                    metadata-reference-kinds)
                                    text-ids (clojure.core/get fresh-ids :texts)
                                    token-ids (clojure.core/get fresh-ids :tokens)
                                    span-ids (clojure.core/get fresh-ids :spans)
                                    relation-ids (clojure.core/get fresh-ids :relations)
                                    link-ids (clojure.core/get fresh-ids :vocab-links)
                                    ;; Metadata is JSON, so an id in it is a
                                    ;; string. Forward references (a token
                                    ;; naming a span) work because every id
                                    ;; is minted before any row is written.
                                    ref-ids (into {}
                                                  (comp (mapcat val)
                                                        (map (fn [[old new]] [(str old) (str new)])))
                                                  fresh-ids)
                                    with-refs (fn [r]
                                                (cond-> r
                                                  (seq (:metadata r))
                                                  (update :metadata #(rewrite-refs ref-ids %))))
                                    doc-metadata (rewrite-refs ref-ids (:metadata (:document rows)))]
                                (crud/insert! tx :documents
                                              {:id new-id
                                               :name new-name
                                               :name_key (names/fold new-name)
                                               :project_id (:project_id src)
                                               :version 1
                                               :created_at now
                                               :modified_at now})
                                (when (seq doc-metadata)
                                  (metadata/insert-metadata! tx "document" new-id doc-metadata))
                                (drows/insert-rows!
                                 tx :texts
                                 (mapv (fn [r] (assoc (with-refs r) :id (text-ids (:id r))
                                                      :document_id new-id))
                                       (:texts rows)))
                                (drows/insert-rows!
                                 tx :tokens
                                 (mapv (fn [r] (assoc (with-refs r) :id (token-ids (:id r))
                                                      :document_id new-id
                                                      :text_id (text-ids (:text_id r))))
                                       (:tokens rows)))
                                (drows/insert-rows!
                                 tx :spans
                                 (mapv (fn [r] (assoc (with-refs r) :id (span-ids (:id r))
                                                      :document_id new-id
                                                      :tokens (mapv token-ids (drows/tokens-of r))))
                                       (:spans rows)))
                                (drows/insert-rows!
                                 tx :relations
                                 (mapv (fn [r] (assoc (with-refs r) :id (relation-ids (:id r))
                                                      :document_id new-id
                                                      :source_span_id (span-ids (:source_span_id r))
                                                      :target_span_id (span-ids (:target_span_id r))))
                                       (:relations rows)))
                                (drows/insert-rows!
                                 tx :vocab_links
                                 (mapv (fn [r] (assoc (with-refs r) :id (link-ids (:id r))
                                                      :document_id new-id
                                                      :tokens (mapv token-ids (drows/tokens-of r))))
                                       (:vocab-links rows)))
                                {:id new-id :name new-name})))]
     (if-let [recording (when (:success result) @recording)]
       ;; `after-commit!` runs this inline outside an atomic batch (where
       ;; the operation above has already committed), and holds it until
       ;; the outer commit inside one. The atom therefore carries the
       ;; error back only on the inline path — a deferred copy has no
       ;; response left to put it in, and says so in the log.
       (let [media-error (atom nil)
             root-db (op/root-db db)]
         (op/after-commit!
          (fn []
            (let [{:keys [success error]} (pfile/copy-recording! root-db recording new-id user-id)]
              (when-not success
                (log/warn "Failed to copy media file for" src-id "to" new-id ":" error)
                (reset! media-error error)))))
         (if-let [error @media-error]
           (assoc-in result [:extra :media-error] error)
           result))
       result))))

(defn cascade-delete!
  "Tx-level cascade for a document. Walks texts/tokens (via
  token/multi-delete!, which audits spans/relations/vocab_links), then
  sweeps any remaining spans/relations/vocab_links scoped to the
  document (defensive — `multi-delete!` only catches entities whose
  ENTIRE token list lives under the deleted set). Finally cleans up
  entity_metadata for the document and its texts and drops the row."
  [tx eid]
  (cascade-stats/prepare! tx)
  (let [text-ids (->> (psc/q tx {:select [:id]
                                 :from :texts
                                 :where [:= :document_id eid]})
                      (mapv :id))
        multi-delete! (requiring-resolve 'plaid.sql.token/multi-delete!)]
    (when (seq text-ids)
      ;; Delete every token across this document's texts in ONE
      ;; multi-delete! call. multi-delete! partitions spans/relations/
      ;; vocab_links by the deleted token set (audited) regardless of
      ;; which text a token belongs to, so a single call over the full
      ;; set does the same work as one-per-text with far fewer
      ;; round-trips and one batched audit pass.
      (let [tok-ids (mapv :id (crud/select-in tx :tokens "id" :text_id "idx_tokens_text_begin_end" text-ids))]
        (when (seq tok-ids)
          (multi-delete! tx tok-ids)))
      (crud/delete-ids! tx :texts text-ids)
      (crud/delete-entity-metadata! tx "text" text-ids)))
  ;; Defensive sweep: any spans/relations/vocab_links left attached to
  ;; the document but not removed via the token cascade (orphans the
  ;; partition-by-deletion split can't see because their token
  ;; lists were already empty). Each reads the document's rows by its
  ;; document_id index and deletes them in audited chunks by id, not a
  ;; per-row SELECT + delete-by-id! loop.
  (doseq [[table index entity-type] [[:relations "idx_relations_document" "relation"]
                                     [:spans "idx_spans_document" "span"]
                                     [:vocab_links "idx_vocab_links_document" "vocab-link"]]]
    (let [ids (mapv :id (crud/select-in tx table "id" :document_id index [eid]))]
      (crud/delete-ids! tx table ids)
      (crud/delete-entity-metadata! tx entity-type ids)))
  ;; Document's own metadata, swept unaudited like every other parent's
  ;; (plaid.sql.metadata's parent-owned :delete contract), then the row.
  (crud/delete-entity-metadata! tx "document" [eid])
  (crud/delete-by-id! tx :documents eid))

(defn delete
  "Delete a document. Walks the descendant subtree (texts/tokens via
  token/multi-delete!, then any orphan spans/relations/vocab_links
  still attached to the doc by document_id) and audits each row
  deletion through the audited helpers — FK ON DELETE CASCADE would
  otherwise silently sweep them. Its recording goes with it: the row by the
  cascade, the bytes once the delete is durable."
  [db eid user-id]
  (let [prj-id (project-id db eid)
        recording (volatile! nil)
        result (submit-operation! [tx db {:type :document/delete
                                          :project prj-id
                                          :document eid
                                          ;; By name too, as a project's: it is
                                          ;; all that is left of the document.
                                          :description (let [dname (:name (psc/fetch-by-id db :documents eid))]
                                                         (if dname
                                                           (str "Delete document \"" dname "\" (" eid ")")
                                                           (str "Delete document " eid)))
                                          :user user-id
                                          :skip-doc-version-bump? true}]
                                  (let [existing (psc/fetch-by-id tx :documents eid)]
                                    (when (nil? existing)
                                      (throw (ex-info (psc/err-msg-not-found "Document" eid)
                                                      {:code 404 :id eid})))
                                    (vreset! recording (media/recording tx eid))
                                    (cascade-delete! tx eid)
                                    eid))]
    (when-let [row (when (:success result) @recording)]
      (pfile/remove-bytes-after-commit! db row))
    result))

;; ============================================================
;; Metadata
;; ============================================================

(def ^:private metadata-fns
  (metadata/metadata-fns {:table :documents
                          :entity-type "document"
                          :noun "document"
                          :project-fn project-id
                          :doc-id-fn (fn [_db eid] eid)}))

(def ^{:doc "Replace all metadata on the document with metadata-map."
       :arglists '([db eid metadata-map user-id])}
  set-metadata (:set-metadata metadata-fns))

(def ^{:doc "Shallow-merge a metadata patch on the document: keys present set/overwrite,
  a null value deletes that key, omitted keys are untouched. See
  `plaid.sql.metadata/patch-metadata!`."
       :arglists '([db eid patch user-id])}
  patch-metadata (:patch-metadata metadata-fns))

(def ^{:doc "Remove all metadata for the document."
       :arglists '([db eid user-id])}
  delete-metadata (:delete-metadata metadata-fns))
