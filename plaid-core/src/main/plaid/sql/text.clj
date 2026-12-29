(ns plaid.sql.text
  "Texts: one per (document, text layer) pair, a UNIQUE constraint in the
  `texts` table.

  The interesting function here is `update-body`, which saves a new body
  and moves, shrinks or deletes the tokens over it (see `plaid.algos.text`)
  in one write transaction. Its plan is worked out before the transaction
  and written only when no write that could change what it read has
  committed in between. Deleting the tokens a save leaves with no letter
  and refilling the partitions are `plaid.sql.token`'s
  `multi-delete!` and `compensate-partition-layers!`."
  (:require [clojure.string :as str]
            [plaid.algos.text :as ta]
            [plaid.sql.audit-write :as psaw]
            [plaid.sql.common :as psc]
            [plaid.sql.crud :as crud]
            [plaid.sql.metadata :as metadata]
            [plaid.sql.operation :as op :refer [submit-operation!]]
            [plaid.sql.token :as token]
            [plaid.util.canonical :as canonical]
            [plaid.util.codepoint :as cp]
            [plaid.util.digest :as digest]
            [plaid.util.storable-text :as storable])
  (:refer-clojure :exclude [get]))

;; ============================================================
;; Row mapper
;; ============================================================

(defn- row->text
  "Translate a `texts` row to the namespaced shape, with the body's digest
  (see `plaid.util.digest`). Returns nil on nil input."
  [row]
  (when row
    {:text/id       (:id row)
     :text/body     (:body row)
     :text/document (:document_id row)
     :text/layer    (:text_layer_id row)
     :text/digest   (digest/text-digest (:body row))}))

;; ============================================================
;; Reads
;; ============================================================

(defn get
  "Look up a text by ID, with metadata attached."
  [db id]
  (when-let [raw (row->text (psc/fetch-by-id db :texts id))]
    (metadata/add-metadata-to-response db raw "text" id)))

(defn get-many
  "`{id text}` for the texts `ids` that exist, each as `get` gives it, read
  together."
  [db ids]
  (metadata/with-metadata-of db "text"
    (update-vals (crud/rows-by-id db :texts ids) row->text)))

(defn project-id
  "Find the project id for a text. Goes through its text-layer."
  [db id]
  (when-let [txtl-id (:text_layer_id (psc/fetch-by-id db :texts id))]
    (:project_id (psc/fetch-by-id db :text_layers txtl-id))))

(defn get-token-ids
  "Return the IDs of all tokens for this text."
  [db text-id]
  (->> (psc/q db {:select [:id]
                  :from [:tokens]
                  :where [:= :text_id text-id]})
       (mapv :id)))

(defn- project-id-from-text-layer
  [db text-layer-id]
  (:project_id (psc/fetch-by-id db :text_layers text-layer-id)))

(defn- tokenize-spec
  "What \"Tokenize new text\" on token layer `layer-id` reads, for a text of
  text layer `text-layer-id`: the layer, its ignored-tokens rule (see
  `ta/ignored-rule`) and the text layer's partition layers (the
  sentences), which no new word crosses. Throws a 400 when `layer-id` is not
  a token layer of that text layer."
  [db text-layer-id layer-id]
  (let [rows (psc/q db {:select [:id :overlap_mode :config]
                        :from [:token_layers]
                        :where [:= :text_layer_id text-layer-id]})
        row (some #(when (= (str layer-id) (str (:id %))) %) rows)]
    (when-not row
      (throw (ex-info (str "Token layer " layer-id " is not a token layer of this text's layer.")
                      {:code 400 :id layer-id})))
    {:layer (:id row)
     :rule (ta/ignored-rule (some-> (:config row) psc/parse-config))
     :partitions (into #{} (comp (filter #(= "partitioning" (:overlap_mode %))) (map :id)) rows)}))

(defn- tokenize-words
  "The words `spec` (see `tokenize-spec`) makes on `body`, for a save that
  typed `typed` and left `tokens` on it (see `ta/new-words`)."
  [{:keys [layer rule partitions]} body typed tokens]
  (ta/new-words body typed tokens layer partitions rule))

;; ============================================================
;; Create
;; ============================================================

(defn create
  "Create a new text. `attrs` requires :text/body, :text/document, and
  :text/layer. `metadata-map` (optional) populates entity_metadata.

  Validates that the document and text-layer exist, that the text-layer
  belongs to the same project as the document, and that no text already
  exists for the (document, text-layer) pair (the UNIQUE constraint
  enforces this; we pre-check for a clean 409).

  `:text/id` names the new text's id (a client's UUIDv7), else the server
  mints one. `:text/tokenize-layer`, optional, a token layer of the text's
  layer, gets the words of \"Tokenize new text\" over the whole body (see
  `plaid.algos.text/new-words`). `:text/edges`, optional, are the code-point offsets where the
  tokens the caller makes next begin and end: a character one of them falls
  inside stays decomposed (see `canonical/compose`), so a body written with
  a mark of its own token (an archive of such a text) keeps its offsets.

  Returns {:success true :extra <new-id>} on success."
  ([db attrs user-id] (create db attrs user-id nil))
  ([db attrs user-id metadata-map]
   (let [{:text/keys [body document layer]} attrs
         body-str (if (string? body) body "")
         new-id (or (:text/id attrs) (psc/new-uuid))
         prj-id (project-id-from-text-layer db layer)]
     (submit-operation!
      [tx db {:type :text/create
              :project prj-id
              :document document
              :description (str "Create text in layer " layer " for document " document
                                (when (seq metadata-map) (str " with " (count metadata-map) " metadata keys")))
              :user user-id}]
      ;; Body-shape validation inside the body so a non-string
      ;; body surfaces as {:success false :code 400}. `body` is the raw
      ;; caller input; `body-str` is the validated string used for INSERT.
      (when-not (or (nil? body) (string? body))
        (throw (ex-info "Text body must be a string." {:body body :code 400})))
      (storable/assert-storable! "Text body" body-str)
      (psc/claim-ids! tx :texts "text" [(:text/id attrs)])
      (let [doc-row (psc/fetch-by-id tx :documents document)
            txtl-row (psc/fetch-by-id tx :text_layers layer)
            stored (:text (canonical/compose body-str (:text/edges attrs)))]
        (when (nil? doc-row)
          (throw (ex-info (psc/err-msg-not-found "Document" document)
                          {:id document :code 400})))
        (when (nil? txtl-row)
          (throw (ex-info (psc/err-msg-not-found "Text layer" layer)
                          {:id layer :code 400})))
        (when (not= (:project_id doc-row) (:project_id txtl-row))
          (throw (ex-info (str "Text layer " layer " is not in the document's project.")
                          {:text-layer layer
                           :document document :code 400})))
        ;; UNIQUE (document_id, text_layer_id) — pre-check for clean 409.
        (when (psc/q1 tx {:select [:id]
                          :from [:texts]
                          :where [:and
                                  [:= :text_layer_id layer]
                                  [:= :document_id document]]})
          (throw (ex-info (str "Text already exists for document " document)
                          {:document document :code 409})))
        (try
          (crud/insert! tx :texts
                        {:id new-id
                         ;; stored composed, as all text is, except a
                         ;; character the tokens to come will cut (`:text/edges`)
                         :body stored
                         :document_id document
                         :text_layer_id layer})
          (catch Exception e
            ;; Belt-and-suspenders: if a concurrent writer slipped in,
            ;; the UNIQUE constraint will trip here. Re-throw with 409.
            (if (re-find #"(?i)unique" (or (ex-message e) ""))
              (throw (ex-info (str "Text already exists for document " document)
                              {:document document :code 409}))
              (throw e))))
        (when-let [spec (some->> (:text/tokenize-layer attrs) (tokenize-spec tx layer))]
          (doseq [{:token/keys [begin end]} (tokenize-words spec stored [[0 (cp/cp-count stored)]] [])]
            (crud/insert! tx :tokens {:id (psc/new-uuid) :text_id new-id :token_layer_id (:layer spec)
                                      :document_id document :begin begin :end_ end}))
          ;; judged at the end of the transaction as a save's words are
          ;; (`finish-partitions!`)
          (when-let [pending psaw/*pending*]
            (swap! pending vary-meta update ::saved-texts (fnil conj #{}) new-id)))
        (when (seq metadata-map)
          (metadata/insert-metadata! tx "text" new-id metadata-map))
        new-id)))))

;; ============================================================
;; Update body
;; ============================================================

;; Offsets are Unicode code points throughout: the edits, the diff of a body
;; and the token offsets `plaid.algos.text` moves, so no unit conversion is
;; needed here.
(def ^:private text-changed
  "The error of an edit whose `base` is not the stored body's digest."
  "The text was changed since it was read.")

(defn- outside-parents
  "The tokens of `ts` on a layer with a parent layer (`parent-of`, layer to
  parent layer) that no token of the parent layer in `ts` contains (a child
  as long as its parent is inside it), when the parent layer holds one."
  [parent-of ts]
  (let [by-layer (group-by :token/layer ts)]
    (into []
          (mapcat (fn [[layer children]]
                    (when-let [parents (some->> (parent-of layer) by-layer (sort-by :token/begin) seq)]
                      (let [begins (long-array (map :token/begin parents))
                            ;; the furthest end of the parents beginning at or before each
                            reach (long-array (reductions max (map :token/end parents)))
                            inside? (fn [{:token/keys [begin end]}]
                                      (let [i (java.util.Arrays/binarySearch begins (long begin))
                                            ;; the last parent beginning at or before `begin`
                                            i (if (neg? i)
                                                (- (- i) 2)
                                                (loop [i i] (if (and (< (inc i) (alength begins))
                                                                     (= (aget begins (inc i)) begin))
                                                              (recur (inc i)) i)))]
                                        (and (>= i 0) (>= (aget reach i) end))))]
                        (remove inside? children)))))
          by-layer)))

(defn- without-parted-extents
  "`tokens` with each one a join takes away left with no text, at the start of
  the word, so that its edge keeps no letter apart from its mark in the
  joined word: a token under a joined word, short of the word, on a layer
  whose tokens have the extent of a word's (`coextensive`), which that rule
  deletes at the end of the transaction. By then a merge by hand has deleted
  it too, and the text saved after it is composed. `joins` as
  `ta/apply-plain-gaps` gives them, `layer-rows` with their constraints. A
  layer with layers under it is left as it is, since the rule finds the
  tokens under one by its extent."
  [tokens joins layer-rows]
  (let [parents (into #{} (keep :parent_token_layer_id) layer-rows)
        ruled (into {}
                    (keep (fn [{:keys [id constraints] parent :parent_token_layer_id}]
                            (when (and parent (not (parents id))
                                       (some #(= "coextensive" (clojure.core/get % "type"))
                                             (mapcat val (some-> constraints psc/parse-config))))
                              [id parent])))
                    layer-rows)
        joined (into #{} (map :into) joins)
        words (->> tokens
                   (filter #(joined (:token/id %)))
                   (group-by :token/layer))]
    (mapv (fn [{:token/keys [layer begin end] :as t}]
            (if-let [b (some (fn [{b :token/begin e :token/end}]
                               (when (and (<= b begin) (<= end e) (not= [b e] [begin end])) b))
                             (some-> (ruled layer) words))]
              (assoc t :token/begin b :token/end b)
              t))
          tokens)))

(defn- save-plan
  "Work out what a body save writes, from what `db` holds now: the new body,
  the tokens to delete, the new extents of the others, and the tokens that
  survive. Reads only the text row, its tokens and their layers' rows, and
  writes nothing.
  Nil when the text does not exist. Throws what the save should answer when
  the ops or the new body are refused, and a 409 when `base` is given and
  is not the stored body's digest.

  `change` is a new body (a string), ops applied as sent (a vector), or
  `{:edits ops}`, ops from the caret (see `edit-body`). With
  `tokenize-layer`, a token layer of the text, the text the save types gets
  the words of \"Tokenize new text\" on it (see `ta/new-words`)."
  [db eid change base tokenize-layer]
  (when-let [text-row (psc/fetch-by-id db :texts eid)]
    (when (and base (not= base (digest/text-digest (:body text-row))))
      (throw (ex-info text-changed {:code 409 :id eid :text-changed true})))
    (let [old-body (:body text-row)
          tokenize (when tokenize-layer (tokenize-spec db (:text_layer_id text-row) tokenize-layer))
          edits (when (map? change) (vec (:edits change)))
          ;; A whole new body is composed before it is diffed, so a body sent
          ;; decomposed differs from the stored one only where it was changed.
          ;; A character the stored body keeps decomposed (a token edge
          ;; between its letter and its mark) is left as sent, so it is no
          ;; change either.
          new-body-or-ops (cond (map? change) edits
                                (string? change) (canonical/nfc-but change (:body text-row))
                                :else change)
          text-map (row->text text-row)
          token-rows (psc/q db {:select [:*]
                                :from [:tokens]
                                :where [:= :text_id eid]})
          tokens (mapv token/row->token token-rows)            ; code-point offsets
          ;; A new body or edits from the caret take the plain rule (see
          ;; ta/apply-plain-gaps), on every token layer alike: what the layers
          ;; are to it is read from their shape (see ta/layer-roles), and a
          ;; layer setting `splitOnSpace` (ud's words) has a space typed inside
          ;; a word split it, for every word of the text, the tokens under
          ;; the word placed by where they stand, or dealt one to each part
          ;; on a layer of role `syntactic-word`, and a space deleted between
          ;; two words join them (`joins`, written by `token/join-words!`). A character a layer's
          ;; ignored-tokens rule calls letter-like is a letter to the
          ;; punctuation rule (see ta/ignored-rule). Edits are taken as
          ;; their net change (see ta/plain-edit-gaps), a whole body as its
          ;; character diff (see ta/plain-body-gaps), and both are read by
          ;; the same rule (R42). Ops sent as the body are applied as sent.
          layer-rows (when (and (or (string? new-body-or-ops) edits) (seq tokens))
                       (psc/q db {:select [:id :name :overlap_mode :parent_token_layer_id :config :constraints]
                                  :from [:token_layers]
                                  :where [:= :text_layer_id (:text_layer_id text-row)]}))
          roles
          (ta/layer-roles (map (fn [r] (ta/layer-of (:id r) (:overlap_mode r) (:parent_token_layer_id r)
                                                    (some-> (:config r) psc/parse-config)))
                               layer-rows))
          indexed-old (reduce (fn [m t] (assoc m (:token/id t) t)) {} tokens)
          [gaps {new-text :text sent-tokens :tokens deleted-ids :deleted sent-heads :heads sent-made :made
                 joins :joins}]
          (cond
            (or edits (string? new-body-or-ops))
            (let [gaps (if edits
                         (ta/plain-edit-gaps old-body edits (ta/word-extents tokens roles))
                         (ta/plain-body-gaps old-body new-body-or-ops))]
              [gaps (ta/apply-plain-gaps old-body tokens gaps roles)])
            :else [(when tokenize (ta/compose-edits (vec new-body-or-ops) old-body))
                   (ta/apply-text-edits (vec new-body-or-ops) text-map tokens)])
          sent-body (:text/body new-text)
          ;; A diffed body comes out as sent, and edits as they make the body
          ;; applied in turn. Should the rule ever get that wrong, the save
          ;; fails rather than store a body nobody typed.
          _ (when (or (and (string? new-body-or-ops) (not= sent-body new-body-or-ops))
                      (and edits (not= sent-body (ta/edit-ops-body edits old-body))))
              (throw (ex-info "The new body could not be applied." {:code 500 :id eid})))
          ;; Checked on the result, so explicit ops' inserted text is
          ;; covered as well as a whole new body.
          _ (storable/assert-storable! "Text body" sent-body)
          deleted-set (set deleted-ids)
          ;; The token layers of the text: their names, partitions and
          ;; parents, for the two rules below.
          shape (when (seq tokens)
                  (or layer-rows
                      (psc/q db {:select [:id :name :overlap_mode :parent_token_layer_id]
                                 :from [:token_layers]
                                 :where [:= :text_layer_id (:text_layer_id text-row)]})))
          ;; A partition that held a token keeps one over a body with text:
          ;; when the save leaves it none (a paste over every sentence), it
          ;; makes one over the whole body, bare as a head sentence, which the
          ;; words the save makes then sit in. A partition never made stays
          ;; empty, and so does one over an empty body.
          sent-heads (let [n (cp/cp-count sent-body)
                           had (into #{} (map :token/layer) tokens)
                           has (into #{} (comp (remove #(deleted-set (:token/id %))) (map :token/layer))
                                     (concat sent-tokens sent-heads sent-made))]
                       (into (vec sent-heads)
                             (keep (fn [{:keys [id overlap_mode]}]
                                     (when (and (pos? n) (= "partitioning" overlap_mode) (had id) (not (has id)))
                                       {:token/layer id :token/begin 0 :token/end n})))
                             shape))
          ;; `ts` with the partitions as the gap fill leaves them over `n`
          ;; code points
          partition? (into #{} (keep #(when (= "partitioning" (:overlap_mode %)) (:id %))) shape)
          filled (fn [ts n]
                   (->> (group-by #(partition? (:token/layer %)) ts)
                        (mapcat (fn [[p? ts]]
                                  (if p?
                                    (mapcat #(token/partition-cover (vec (sort-by :token/begin %)) n)
                                            (vals (group-by :token/layer ts)))
                                    ts)))))
          ;; "Tokenize new text": the words of the text the save typed, made
          ;; on the tokens as the save leaves them (see `ta/new-words`).
          sent-made (cond-> (vec sent-made)
                      tokenize (into (tokenize-words tokenize sent-body (ta/typed-ranges gaps)
                                                     (filled (concat (remove #(deleted-set (:token/id %)) sent-tokens)
                                                                     sent-heads sent-made)
                                                             (cp/cp-count sent-body)))))
          sent-tokens (cond-> sent-tokens
                        (and (seq joins) (not= sent-body (canonical/nfc sent-body)))
                        (without-parted-extents joins layer-rows))
          ;; The body is stored composed. Text an edit inserted that composes
          ;; with a letter beside it becomes one character with it, except
          ;; where a token edge falls between them: there the character stays
          ;; decomposed, so each token keeps its own characters and none is
          ;; left with no text (see `canonical/compose`). Every token's
          ;; offsets go through the same map, which keeps their order, so
          ;; nothing is refused for it.
          {new-body :text at :at} (canonical/compose
                                   sent-body
                                   (into #{} (comp (remove #(deleted-set (:token/id %)))
                                                   (mapcat (juxt :token/begin :token/end)))
                                         (concat sent-tokens sent-heads sent-made)))
          move (fn [t] (-> t (update :token/begin at) (update :token/end at)))
          new-tokens (mapv move sent-tokens)
          heads (mapv move sent-heads)
          made (mapv move sent-made)
          ;; Never a token outside every token of its parent layer that was
          ;; not so before the save: should a rule above ever leave one, the
          ;; save is refused rather than stored, as the token routes refuse
          ;; it. A parent layer holding no token here (a partition not made
          ;; yet, which a batch may make after the save) is judged at the end
          ;; of the transaction instead (`finish-partitions!`).
          _ (let [parent-of (into {} (keep (fn [r] (when-let [p (:parent_token_layer_id r)] [(:id r) p]))) shape)
                  was-out (into #{} (map :token/id) (outside-parents parent-of tokens))
                  after (filled (concat (remove #(deleted-set (:token/id %)) new-tokens) heads made)
                                (cp/cp-count new-body))]
              (when-let [t (first (remove #(was-out (:token/id %)) (outside-parents parent-of after)))]
                (let [named (fn [l] (or (some #(when (= l (:id %)) (:name %)) shape) l))]
                  (throw (ex-info (str "The change would leave a token of layer \"" (named (:token/layer t))
                                       "\" outside every token of layer \"" (named (parent-of (:token/layer t)))
                                       "\", which the layer does not allow.")
                                  {:code 409 :id eid :layer (:token/layer t)})))))]
      {:new-body new-body
       ;; Code-point length: feeds compensate-partition-layers! /
       ;; validate-partition!, which compare it against (code-point)
       ;; token offsets, so the unit must match.
       :new-text-length (cp/cp-count new-body)
       :deleted-ids deleted-ids
       ;; the words the save joins, whose merged-away tokens are among
       ;; neither the survivors nor `:deleted-ids`
       :joins joins
       ;; Surviving tokens whose extent changed, as [id attrs] in source
       ;; order, so the audit_writes rows follow the document.
       :survivor-updates (->> new-tokens
                              (keep (fn [{:token/keys [id begin end]}]
                                      (when-not (deleted-set id)
                                        (let [orig (clojure.core/get indexed-old id)]
                                          (when (or (not= begin (:token/begin orig))
                                                    (not= end (:token/end orig)))
                                            [id {:begin begin :end_ end}])))))
                              (sort-by (fn [[_ {:keys [begin]}]] begin))
                              vec)
       ;; the tokens the save makes, written in this order: the sentences
       ;; made over a line typed before the first one, and the parts of a
       ;; word a typed space split, each before the tokens under it
       :heads (mapv #(assoc % :token/id (psc/new-uuid)) (concat heads made))
       :survivors (let [survivors (into [] (remove #(contains? deleted-set (:token/id %))) new-tokens)]
                    ;; never two tokens of a layer that forbids overlap on one
                    ;; stretch: should a rule above ever leave them, the save
                    ;; is refused rather than stored. The layers come from
                    ;; `shape`, read for every save of a text with tokens:
                    ;; `exclusive` comes from layer rows read only for edits
                    ;; and a whole body, so ops sent as the body were never
                    ;; checked, and a word \"Tokenize new text\" made around a
                    ;; zero-width token was stored (REV-C8 F2).
                    (doseq [:let [no-overlap (into #{} (keep #(when (= "non-overlapping" (:overlap_mode %)) (:id %))) shape)]
                            [layer ts] (group-by :token/layer (filter #(no-overlap (:token/layer %))
                                                                      (into survivors made)))
                            [x y] (partition 2 1 (sort-by (juxt :token/begin :token/end) ts))]
                      (when (> (:token/end x) (:token/begin y))
                        (throw (ex-info (str "The change would leave two tokens of layer \""
                                             (or (some #(when (= layer (:id %)) (:name %)) shape) layer)
                                             "\" over the same text, which the layer does not allow.")
                                        {:code 409 :id eid :layer layer}))))
                    survivors)})))

(declare ^:private save!*)

(defn- save!
  "The write of `update-body` and `edit-body`: `change` as `save-plan` takes
  it, worked out under the write lock (see `update-body`). The answer
  carries the operation's id and ts as `:op`, so the route can read what it
  wrote (see `reshape`)."
  [db eid change base tokenize-layer user-id description]
  (if (and (map? change) (sequential? (:edits change)) (empty? (:edits change)))
    ;; An empty edits list changes nothing, so it writes nothing: no
    ;; operation, no audit row and no version bump (REV8-CORE-8). It is
    ;; still answered as the save would be: 404 for no text, 409 for a
    ;; stale `base`.
    (let [pre (psc/fetch-by-id db :texts eid)]
      (cond
        (nil? pre) {:success false :code 404 :error (psc/err-msg-not-found "Text" eid)}
        (and base (not= base (digest/text-digest (:body pre))))
        {:success false :code 409 :error text-changed :text-changed true}
        :else {:success true :extra eid :op {:id nil :ts nil :document nil :body (:body pre)}}))
    (save!* db eid change base tokenize-layer user-id description)))

(defn- save!*
  [db eid change base tokenize-layer user-id description]
  (let [pre (psc/fetch-by-id db :texts eid)
        project (when pre (project-id db eid))
        valid? (or (string? change)
                   (sequential? change)
                   (and (map? change) (sequential? (:edits change))))
        op (volatile! nil)
        result
        (submit-operation!
         [tx db {:type :text/update-body
                 :project project
                 :document (:document_id pre)
                 :description (str description eid)
                 :user user-id}]
         ;; Validation inside the body.
         (when-not valid?
           (throw (ex-info (if (map? change)
                             "Text edits must be a list of edit operations."
                             "Text body must be a string.")
                           {:body change :code 400})))
         (when (nil? pre)
           (throw (ex-info (psc/err-msg-not-found "Text" eid) {:code 404 :id eid})))
         (vreset! op (assoc (select-keys psaw/*op* [:id :ts]) :document (:document_id pre)))
         (let [{:keys [new-body new-text-length deleted-ids joins survivor-updates survivors heads]}
               (or (save-plan tx eid change base tokenize-layer)
                   (throw (ex-info (psc/err-msg-not-found "Text" eid) {:code 404 :id eid})))
               multi-delete! token/multi-delete!
               compensate-partition-layers! token/compensate-partition-layers!]
           ;; 1. Cascade-delete tokens that collapsed into a deletion range.
           (when (seq deleted-ids)
             (multi-delete! tx deleted-ids))
           ;;    The words it joins, merged as the merge of two tokens merges
           ;;    them. The layer rules then settle what they gathered, at the
           ;;    end of the transaction.
           (doseq [join joins]
             (token/join-words! tx join))
           ;; 2. One bulk UPDATE for the surviving tokens whose extent changed.
           ;;    The audit-skip semantics inside bulk-update-by-id! (pre ==
           ;;    post) match the per-row helper's behavior.
           (when (seq survivor-updates)
             (crud/bulk-update-by-id! tx :tokens survivor-updates))
           ;; 3. Update the text body. The answer carries the body this
           ;; transaction wrote, not one read after it.
           (crud/update-by-id! tx :texts eid {:body new-body})
           (vswap! op assoc :body new-body)
           ;; 4. The tokens the save makes (a sentence over a line typed before
           ;; the first one, the parts of a split word, the new words of
           ;; \"Tokenize new text\"), then the
           ;; partitioning-mode gap-fill on the surviving tokens.
           (doseq [{:token/keys [id layer begin end from] :as t} heads]
             ;; A part of a word a typed space split, or a token cut under
             ;; it, takes the precedence of the token it was cut from and
             ;; what its layer's preserveOnSplit names, as a split's new half
             ;; does. A token made as long as a new part names its precedence.
             (crud/insert! tx :tokens {:id id :text_id eid :token_layer_id layer
                                       :document_id (:document_id pre) :begin begin :end_ end
                                       :precedence (if (contains? t :token/precedence)
                                                     (:token/precedence t)
                                                     (some->> from (psc/fetch-by-id tx :tokens) :precedence))})
             (when from
               (token/inherit-preserved! tx id from layer)))
           (compensate-partition-layers! tx (into survivors heads) new-text-length)
           ;; checked again at the end of the transaction (`finish-partitions!`)
           (when-let [pending psaw/*pending*]
             (swap! pending vary-meta update ::saved-texts (fnil conj #{}) eid))
           eid))]
    (cond-> result
      (and (:success result) @op) (assoc :op @op)
      (and (= 409 (:code result)) (= text-changed (:error result))) (assoc :text-changed true))))

(defn finish-partitions!
  "The end of a transaction that saved a text body (`save!*` names the
  texts): a partitioning layer of such a text over a body with text that
  holds no token while a token stands on a layer under it gets one token over
  the whole body, bare, made in one `layer/apply-constraints` operation per
  document, so the save's `reshape` names it. A batch that makes the
  partition itself after the save (a first save that sends its sentences
  with the edit) leaves nothing to make. Then a token the transaction made
  that no token of its parent layer contains is refused (409), as the token
  routes refuse it. Returns the documents the operations bumped.
  `batch-id` gives the batch the operations join, the save's, so History
  shows the save and the token as one step."
  [tx user batch-id]
  (reduce
   (fn [bumped eid]
     (if-let [row (psc/fetch-by-id tx :texts eid)]
       (let [n (cp/cp-count (:body row))
             doc (:document_id row)
             layers (psc/q tx {:select [:id :name :overlap_mode :parent_token_layer_id]
                               :from [:token_layers]
                               :where [:= :text_layer_id (:text_layer_id row)]})
             parent-of (into {} (keep (fn [r] (when-let [p (:parent_token_layer_id r)] [(:id r) p]))) layers)
             under? (fn [layer p] (loop [l (parent-of layer)]
                                    (cond (nil? l) false (= l p) true :else (recur (parent-of l)))))
             held (into #{} (map :token_layer_id)
                        (psc/q tx {:select-distinct [:token_layer_id] :from [:tokens] :where [:= :text_id eid]}))
             make (when (pos? n)
                    (filterv (fn [{:keys [id overlap_mode]}]
                               (and (= "partitioning" overlap_mode) (not (held id)) (some #(under? % id) held)))
                             layers))
             named (fn [l] (or (some #(when (= l (:id %)) (:name %)) layers) l))
             result (when (seq make)
                      (binding [op/*current-batch-id* (batch-id)
                                psaw/*expected-document-version* nil
                                psaw/*batch-validated-document-versions* nil
                                op/*custom-description* nil]
                        (op/submit-operation*
                         tx
                         {:type :layer/apply-constraints
                          :project (:project_id (psc/q1 tx {:select [:project_id] :from :documents :where [:= :id doc]}))
                          :document doc
                          :user user
                          :skip-lock-check? true
                          :description (str "Made a token over the whole text on "
                                            (str/join ", " (map #(str "\"" (:name %) "\"") make)))}
                         (fn [tx]
                           (doseq [{:keys [id]} make]
                             (crud/insert! tx :tokens {:id (psc/new-uuid) :text_id eid :token_layer_id id
                                                       :document_id doc :begin 0 :end_ n}))
                           eid))))
             _ (when (and result (not (:success result)))
                 (throw (ex-info (str "Making a partition token for text " eid " failed: " (:error result))
                                 {:code 500})))
             ;; the tokens the transaction made on layers with a parent,
             ;; judged against the parent layers as they now stand
             made (keep (fn [{:keys [table pre deleted? layer id] :as info}]
                          (when (and (= "tokens" table) (nil? pre) (not deleted?)
                                     (= doc (:doc info)) (parent-of layer))
                            [(str id) layer]))
                        (vals @psaw/*pending*))
             made-ids (into #{} (map first) made)
             layers (into #{} (mapcat (fn [[_ l]] [l (parent-of l)])) made)
             outside (when (seq made)
                       (->> (psc/q tx {:select [:*] :from [:tokens]
                                       :where [:and [:= :text_id eid] [:in :token_layer_id layers]]})
                            (mapv token/row->token)
                            ((fn [ts]
                               ;; a parent layer holding no token holds no child
                               (let [held (into #{} (map :token/layer) ts)]
                                 (concat (outside-parents parent-of ts)
                                         (filter #(when-let [p (parent-of (:token/layer %))] (not (held p))) ts)))))
                            (filter #(made-ids (str (:token/id %))))))]
         (when-let [l (:token/layer (first outside))]
           (throw (ex-info (str "The change would leave a token of layer \"" (named l)
                                "\" outside every token of layer \"" (named (parent-of l))
                                "\", which the layer does not allow.")
                           {:code 409 :id eid :layer l})))
         (into bumped (:documents result)))
       bumped))
   #{}
   (sort-by str (some-> psaw/*pending* deref meta ::saved-texts))))

(defn update-body
  "Change the textual content of `eid`, reindexing tokens to match.

  `new-body-or-ops` is either a string (the full new body, diffed
  against the current body and taken by the plain rule, see
  `plaid.algos.text/apply-plain-gaps`) or a vector of edit-ops in the shape
  that `plaid.algos.text/apply-text-edits` accepts, applied as sent. With
  `base`, the save applies only when it is the digest of the stored body
  (see `plaid.util.digest`), and answers 409 with `:text-changed` otherwise.
  With `tokenize-layer`, a token layer of the text, the text the save types
  gets the words of \"Tokenize new text\" on that layer, made after the old
  tokens are placed (see `plaid.algos.text/new-words`).

  The diff and the token arithmetic (`save-plan`) run once, inside the
  operation's `BEGIN IMMEDIATE`, on what the database holds under the write
  lock. A keyed write (every client write) and an atomic batch hold the lock
  for the whole route already (`plaid.rest-api.v1.idempotency/keyed-write`).

  Writes, all inside the transaction:
    1. Tokens whose extent falls entirely inside a deletion range are
       deleted via plaid.sql.token/multi-delete! (audited cascade
       through spans/relations/vocab_links), and the words the save joins
       are merged (plaid.sql.token/join-words!).
    2. Tokens whose extent shifts get their new extent.
    3. The texts row's body is updated.
    4. The tokens the save makes are inserted (among them one over the
       whole body for a partitioning layer the save left with none over a
       body with text), and partitioning-mode
       token layers get gap-filled by
       plaid.sql.token/compensate-partition-layers! — the LAST step so
       it sees the final post-edit token positions.
  The audit rows and the document version bump come with them.

  Returns {:success true :extra <text-id> :op {:id :ts :document}}."
  ([db eid new-body-or-ops user-id] (update-body db eid new-body-or-ops user-id nil))
  ([db eid new-body-or-ops user-id base] (update-body db eid new-body-or-ops user-id base nil))
  ([db eid new-body-or-ops user-id base tokenize-layer]
   (save! db eid new-body-or-ops base tokenize-layer user-id "Update body of text ")))

(defn edit-body
  "Change the textual content of `eid` by `edits`, ops made at the caret
  (running code-point coordinates, each op's index in the body the ops
  before it left, in the shapes `update-body` takes). The ops are composed
  into their net change, each gap of it standing where it was made, and the
  tokens take it by the plain rule a whole-body save takes (see
  `plaid.algos.text/plain-edit-gaps` and `apply-plain-gaps`).

  With `base`, the edit applies only when it is the digest of the stored
  body, and answers 409 with `:text-changed` otherwise: the edit's places
  are places in that body. The core never moves them onto another. Without
  it the edit applies to whatever is stored, for a caller that holds the
  document's lock. Same operation type as `update-body`, so History and
  restore read it as a body save. Returns what `update-body` returns."
  [db eid {:keys [edits base tokenize-layer]} user-id]
  (save! db eid {:edits edits} base tokenize-layer user-id "Edit body of text "))

(defn reshape
  "What a body save wrote besides the body, for the apps to patch a read
  from: the extents of the tokens it moved, the token lists of the spans
  and vocabulary links it trimmed, and every row the cascade deleted, read
  from the audit rows of operation `op` (`{:id :ts :document}` as
  `update-body` answers it) and of the layer rules applied right after it in its
  transaction (see `plaid.sql.constraints.layer/finish!`). Ids are plain;
  extents are code points."
  [db op]
  (let [;; the operations right after it that apply layer rules: those
        ;; run in its transaction, before any other writer's
        after (when (:document op)
                (->> (psc/q db {:select [:id :op_type]
                                :from [:operations]
                                :where [:and [:= :document_id (:document op)] [:> :ts (:ts op)]]
                                :order-by [[:ts :asc]]
                                :limit 50})
                     (take-while #(= "layer/apply-constraints" (str (:op_type %))))
                     (map :id)))
        rows (psc/q db {:select [:target_table :target_id :change_type :post_image]
                        :from [:audit_writes]
                        :where [:in :op_id (into [(:id op)] after)]
                        :order-by [[:ts :asc] [:seq :asc]]})
        ;; the last image of each row, and whether it went
        last-of (reduce (fn [m {:keys [target_table target_id change_type post_image]}]
                          (let [was (clojure.core/get m [target_table target_id])
                                post (some-> post_image psc/read-json)]
                            (assoc m [target_table target_id]
                                   {:deleted? (= "delete" change_type)
                                    :inserted? (or (= "insert" change_type) (:inserted? was))
                                    ;; only a write of a row's metadata has it in
                                    ;; its image, and only one of its tokens those,
                                    ;; and a joined word's spans can take both
                                    :restamped? (or (contains? post :metadata) (:restamped? was))
                                    :post (when post (merge (select-keys (:post was) [:tokens]) post))})))
                        {}
                        rows)
        ordered (distinct (map (juxt :target_table :target_id) rows))
        of (fn [table] (filter #(= table (first %)) ordered))
        gone (fn [table] (vec (keep (fn [k] (when (:deleted? (last-of k)) (second k))) (of table))))
        live (fn [table f] (vec (keep (fn [k] (let [{:keys [deleted? inserted? restamped? post]} (last-of k)]
                                                (when (and (not deleted?) post)
                                                  (f (second k) (cond-> post
                                                                  inserted? (assoc ::inserted true)
                                                                  restamped? (assoc ::restamped true))))))
                                      (of table))))]
    ;; a token the save made (a sentence over a line typed before the first
    ;; one, a part of a split word) comes with its layer, text, precedence
    ;; and metadata (what preserveOnSplit gave it), for a read to take it in,
    ;; and a token or a span whose metadata the save wrote (the provenance of
    ;; a joined word and of a value joined on it) with its metadata
    {:tokens (live "tokens" (fn [id p] (cond-> {:id id :begin (:begin p) :end (:end_ p)}
                                         (::inserted p)
                                         (assoc :layer (:token_layer_id p) :text (:text_id p)
                                                :precedence (:precedence p))
                                         (or (::inserted p) (::restamped p))
                                         (assoc :metadata (or (metadata/get-metadata db "token" id) {})))))
     ;; with the value, which a layer rule's remedy may have rewritten
     :spans (live "spans" (fn [id p] (when (or (some? (:tokens p)) (contains? p :value))
                                       (cond-> {:id id}
                                         (some? (:tokens p)) (assoc :tokens (vec (:tokens p)))
                                         (contains? p :value) (assoc :value (some-> (:value p) psc/read-json))
                                         (::restamped p) (assoc :metadata (or (metadata/get-metadata db "span" id) {}))))))
     :vocab-links (live "vocab_links" (fn [id p] (when (some? (:tokens p)) {:id id :tokens (vec (:tokens p))})))
     :deleted {:tokens (gone "tokens")
               :spans (gone "spans")
               :relations (gone "relations")
               :vocab-links (gone "vocab_links")}}))

;; ============================================================
;; Delete
;; ============================================================

(defn delete
  "Delete a text.

  The schema's FK ON DELETE CASCADE from tokens.text_id would clean up
  tokens at the DB level, but FK cascades bypass audit_writes. To
  preserve audit fidelity (and to fire the visible-entity cascade
  through spans/relations/vocab_links), we fetch the text's tokens
  first and delete them through plaid.sql.token/multi-delete!, then
  delete the text row. Entity metadata for the text itself has no FK
  and is cleaned up explicitly."
  [db eid user-id]
  (let [pre (psc/fetch-by-id db :texts eid)]
    (submit-operation!
     [tx db {:type :text/delete
             :project (project-id db eid)
             :document (:document_id pre)
             :description (str "Delete text " eid)
             :user user-id}]
     (when (nil? (psc/fetch-by-id tx :texts eid))
       (throw (ex-info (psc/err-msg-not-found "Text" eid) {:code 404 :id eid})))
     (let [token-ids (get-token-ids tx eid)]
       (when (seq token-ids)
         (token/multi-delete! tx token-ids))
       ;; The row first (recording a lazily imported text whole, with its
       ;; metadata), then its metadata, swept unaudited like every other
       ;; parent's (plaid.sql.metadata's parent-owned :delete contract).
       (crud/delete-by-id! tx :texts eid)
       (crud/delete-entity-metadata! tx "text" [eid])
       eid))))

;; ============================================================
;; Metadata
;; ============================================================

(def ^:private metadata-fns
  (metadata/metadata-fns {:table :texts
                          :entity-type "text"
                          :noun "text"
                          :project-fn project-id
                          :doc-id-fn (fn [db eid] (:document_id (psc/fetch-by-id db :texts eid)))}))

(def ^{:doc "Replace all metadata for the text."
       :arglists '([db eid metadata-map user-id])}
  set-metadata (:set-metadata metadata-fns))

(def ^{:doc "Shallow-merge a metadata patch on the text: keys present set/overwrite,
  a null value deletes that key, omitted keys are untouched. See
  `plaid.sql.metadata/patch-metadata!`."
       :arglists '([db eid patch user-id])}
  patch-metadata (:patch-metadata metadata-fns))

(def ^{:doc "Remove all metadata from the text."
       :arglists '([db eid user-id])}
  delete-metadata (:delete-metadata metadata-fns))
