(ns plaid.sql.query.compile
  "Core compiler: a resolved query AST -> one HoneySQL map. Pure; no DB access.

  Structure: tables go in `:from` as a comma-join and every condition goes in a
  single AND-ed `:where` (SQLite/Postgres plan this identically to explicit INNER
  JOINs, and it keeps the compiler from juggling ON-clause placement). The one
  exceptions are a FROM that a `related*` closure leads, one whose parts are
  told by regexes alone and one of tokens side by side in a container: their
  tables are held in join order by CROSS JOIN (see from-clause).

  Three passes:
    A. scan entity clauses -> per-var constraints (layer-ids, value, doc, begin/end)
    B. for every var (incl. ones introduced only by relationships): allocate a table
       alias, emit its base table, and emit its SCOPE predicate: an `IN <layer-ids>`
       filter on its layer column, with the ids the clause names or else a
       subquery for every in-scope layer of its kind, and for a document or
       text a project filter. THE ACL INVARIANT: no entity alias is
       emitted without a scope predicate (asserted at the end; a miss is a 500).
    C. relationship clauses + inline relation source/target -> join predicates.

  Token precedence is the canonical total order on `(begin, precedence, end, id)`,
  with `precedence` sorting NULLS LAST (precedence outranks extent). `:precedes*` is
  a row-value `<` on that key; `:precedes` binds the right token to the left's
  immediate successor via a correlated `ORDER BY … LIMIT 1` subquery — ~30× faster
  than a `NOT EXISTS`-between guard and correct for the composite key. The `end`/`id`
  tail makes the order total, so adjacency is well-defined even among tokens that
  share a begin offset."
  (:require [clojure.set :as set]
            [clojure.string :as str]
            [plaid.query.ast :as ast]
            [plaid.query.clauses :as clauses]
            [plaid.sql.common :as psc]
            [plaid.sql.query.lead :as lead]
            [plaid.sql.query.resolve :as qr]
            [plaid.util.canonical :as canonical]))

(def ^:private entity-table
  {:span :spans :token :tokens :relation :relations :vocab :vocab_items
   :document :documents :text :texts :link :vocab_links})

(def ^:private alias-prefix
  {:span "s" :token "t" :relation "r" :vocab "v" :document "d" :text "tx" :link "lk"})

(def ^:private layer-fk
  {:span :span_layer_id :token :token_layer_id :relation :relation_layer_id :vocab :vocab_layer_id})

;; Layer variables: a var in an entity's :layer position is a node of a LAYER
;; kind, joined to the entity's `*_layer_id`. (Same-layer joins + projection.)
;; Its table is `qr/layer-table`'s.
(def ^:private layer-alias-prefix
  {:text-layer "txlv" :span-layer "slv" :token-layer "tlv" :relation-layer "rlv" :vocab-layer "vlv"})

(defn- layer-kind? [k] (contains? clauses/layer-clauses k))

(defn- err-500! [msg data]
  (throw (ex-info msg (merge {:code 500 :query-error/stage :compile} data))))

;; ---------------------------------------------------------------------------
;; Mutable-ish compile state (a local atom; contained within compile-query)
;; ---------------------------------------------------------------------------

(defn- new-state [scope kinds]
  (atom {:n 0
         :scope (vec scope)
         :kinds kinds
         :var->alias {}
         :scalar-col {}   ; scalar var -> {:sql <col-ref> :enc <fn>}: its bound column
         :from []
         :where []
         ;; junction alias -> the two aliases whose ids key its rows (see
         ;; distinct-redundant?)
         :keyed-junctions {}
         ;; each `vocab-link` shorthand: its two aliases and the token and
         ;; vocab aliases they join (see distinct-redundant? and first-link-only)
         :shorthand-links []
         ;; vars bound by an enclosing query: inside a `:not`, the outer ones
         :outside #{}
         ;; the alias of the `related*` closure that leads this FROM, if any
         ;; (see from-clause)
         :drive nil
         ;; span vars whose exact value no index may serve (plaid.sql.query.lead)
         :held #{}
         ;; the parts to read in turn (plaid.sql.query.lead/regex-parts and
         ;; bare-parts), and the token var each `covers` junction alias belongs to
         :parts nil
         ;; whether a contained token is reached by its `begin` alone (bare-parts)
         :by-begin? false
         ;; the vars whose container is only a check (plaid.sql.query.lead/checked-vars)
         :checked #{}
         :junction-token {}
         :scoped #{}}))   ; entity vars that have received a scope predicate

(defn- next-alias! [st prefix]
  (let [n (:n (swap! st update :n inc))]
    (keyword (str prefix "_" n))))

(defn- col
  "Qualified column keyword: (col :s_1 :value) => :s_1.value"
  [alias c]
  (keyword (str (name alias) "." (name c))))

(defn- add-from! [st entry] (swap! st update :from conj entry))
(defn- add-where! [st pred] (when pred (swap! st update :where conj pred)))

;; ---------------------------------------------------------------------------
;; Pass A: collect per-var entity constraints
;; ---------------------------------------------------------------------------

(defn- collect-entity-constraints
  "Map of var -> VECTOR of the constraint maps from each entity clause at THIS
  clause level. It does NOT descend into `:not` groups: a negated clause's
  constraints belong inside its own NOT EXISTS subquery (built by `compile-not!`
  from the body's own constraints), never ANDed onto the outer alias. Folding a
  `:not` body's constraint onto the outer var would both corrupt the outer
  predicate and lose the negation — e.g. `[:token ?t {:value NOUN}]` plus
  `[:not [:token ?t {:begin 0}]]` would wrongly become `value=NOUN AND begin=0`.
  Two entity clauses naming the same var at one level still AND (same-layer join):
  `value NOUN` AND `value VERB` must be unsatisfiable, not last-wins."
  [clauses]
  (reduce
   (fn [acc clause]
     (let [[head v cmap] clause]
       (cond
         (contains? entity-table head) (update acc v (fnil conj []) (or cmap {}))
         (layer-kind? head) (update acc v (fnil conj []) (or cmap {}))
         :else acc)))
   {} clauses))

;; ---------------------------------------------------------------------------
;; Pass B: ensure every var has a table + scope predicate + filters
;; ---------------------------------------------------------------------------

(defn- canonical?
  "Whether an equality with literal `v` has to compare canonically equivalent
  text: a text with another spelling of it (`pʰá` composed or as a and
  U+0301). Any other literal compares the stored form, by its index."
  [v]
  (and (string? v) (not (canonical/only-spelling? v))))

(defn- fn-arg
  "`x` as the argument of a SQL function. A subquery (a metadata path's scalar
  subquery) goes in its own parentheses: HoneySQL renders `f(<map>)` as
  `F (SELECT ...)`, which SQLite reads as a call with a bare SELECT in it."
  [x]
  (if (map? x) [:nest x] x))

(defn- canonical-text
  "`text` (the column's text, decoded) read in NFC, to compare with a literal
  in NFC. PLAID_NFC is a UDF registered with REGEXP (exec.clj)."
  [text]
  [:plaid_nfc (fn-arg text)])

(def ^:private numeric-columns #{"begin" "end_" "precedence"})

(defn- column-class
  "The type a table column holds, for a column reference: `:numeric` for an
  integer column (begin, end, precedence), `:text` for any other column (a
  name, a form, a body, an id, a stored JSON text). Nil for any other
  expression (a decoded JSON value, a token's surface, a metadata path),
  which SQLite compares with no conversion."
  [x]
  (when (keyword? x)
    (if (numeric-columns (peek (str/split (name x) #"\."))) :numeric :text)))

(defn- literal-class
  "The type of literal `v` as SQLite compares it: a boolean is the number 1
  or 0."
  [v]
  (cond (string? v) :text
        (or (number? v) (boolean? v)) :numeric))

(defn- typeless
  "Column `x` read with no column affinity, so a comparison with it converts
  neither side: a string never equals a number. SQLite converts a literal to
  the column's type before comparing (`begin = '3'` is true at 3), against
  the rule that a string never equals a number. Used only where the types
  differ, since it keeps an index from serving the comparison."
  [x]
  (case (column-class x)
    :numeric [:+ x [:inline 0]]
    :text [:|| x [:inline ""]]
    x))

(def ^:private never [:= [:inline 1] [:inline 0]])

(defn- holds-class
  "Expression `x`, which has no type of its own (a decoded JSON value, a
  metadata path, a token's surface), holds a value of type `cls`. Beside an
  equality with a typed column it keeps SQLite from converting `x` to the
  column's type, and leaves the column bare, so its index still serves the
  equality (`typeless` would not)."
  [x cls]
  (case cls
    :numeric [:in [:typeof (fn-arg x)] [[:inline "integer"] [:inline "real"]]]
    :text [:= [:typeof (fn-arg x)] [:inline "text"]]))

(defn- atomic-pred
  "`= literal` for a scalar value, `IN (…)` for a vector (value alternation).
  `enc` encodes each literal to its stored form. A text literal compares
  canonically equivalent text as equal, as a regex does: a literal with
  another spelling (`canonical?`) is compared in NFC with `text`, the column's
  decoded text, and every other literal with the stored form. A literal of
  another type than a typed column holds (`\"3\"` on `begin`, `3` on `form`)
  equals no row there."
  [col v enc text]
  (let [cls (column-class col)
        fits? (fn [x] (let [c (literal-class (enc x))] (or (nil? cls) (nil? c) (= c cls))))
        ;; A JSON column keeps to the type: a text literal equals a stored
        ;; string, never an array whose JSON reads the same.
        canon-pred (fn [op lits]
                     (cond->> [op (canonical-text text) lits]
                       (identical? enc psc/write-json) (conj [:and [:= [:json_type (fn-arg col)] [:inline "text"]]])))]
    (cond
      (vector? v)
      (let [v (filterv fits? v)
            {canon true plain false} (group-by canonical? v)
            canon (when (seq canon) (canon-pred :in (mapv canonical/nfc canon)))]
        (cond
          (empty? v) never
          (nil? canon) [:in col (mapv enc v)]
          (empty? plain) canon
          :else [:or [:in col (mapv enc plain)] canon]))
      (not (fits? v)) never
      (canonical? v) (canon-pred := (canonical/nfc v))
      :else [:= col (enc v)])))

(defn- regex-pred
  "Portable case-(in)sensitive regex match of `col` against `pattern`.
  *** Dialect seam *** — the ONE place a regex predicate is emitted:
    SQLite:   REGEXP(pattern, col) — a UDF registered per query connection in
              exec.clj (Java Pattern under the hood). Case-insensitivity is an
              inline `(?iu)` on the pattern — `u` adds UNICODE_CASE so folding
              works for non-ASCII letters too (e.g. Cyrillic Ц/ц), not just ASCII.
    Postgres: would be `col ~ pattern` / `col ~* pattern` — change THIS fn only."
  [col pattern case-insensitive?]
  ;; HoneySQL renders :regexp as the infix `col REGEXP pattern`, which SQLite
  ;; maps to `regexp(pattern, col)` — exactly our UDF's (pattern, value) arg order.
  [:regexp col (if case-insensitive? (str "(?iu)" pattern) pattern)])

(defn- value-pred
  "The predicate for one text-match spec: a regex spec `{:regex .. :flags}` ->
  REGEXP against `regex-col`; a literal spec `{:literal ..}` -> the same `=` / IN
  a bare value gets, which is how a metadata value beginning with `?` is written
  (a bare one reads as a variable and is a 400); a vector -> IN; a scalar -> `=`
  (against `col`, with literals `enc`oded). `regex-col` may differ from `col` so a
  regex can run on the decoded text (e.g. JSON-extracted value) while equality
  compares the stored form."
  [col v enc regex-col]
  (cond
    (and (map? v) (contains? v :regex))
    (regex-pred regex-col (:regex v) (boolean (some-> (:flags v) (str/includes? "i"))))

    (and (map? v) (contains? v :literal))
    (atomic-pred col (:literal v) enc regex-col)

    :else
    (atomic-pred col v enc regex-col)))

(defn- emit-match! [st col v enc regex-col]
  (add-where! st (value-pred col v enc regex-col)))

;; --- entity metadata (entity_metadata wide-narrow table) -------------------
;; A QL kind -> the entity_type string the metadata table keys on. Metadata
;; values are stored JSON-encoded (write-json), like :value.
(def ^:private kind->meta-type
  {:span "span" :token "token" :relation "relation"
   :document "document" :text "text" :vocab "vocab-item" :link "vocab-link"})

(defn- metadata-exists-pred
  "EXISTS a entity_metadata row for (kind, `a`.id, `mk`) whose value matches
  `spec`. Correlates to the already-scoped entity `a`, and rides the table's
  PRIMARY KEY (entity_type, entity_id, key), so it's an indexed lookup."
  [st kind a mk spec]
  (let [em (next-alias! st "em")
        et (or (kind->meta-type kind)
               (err-500! (str "kind " kind " has no metadata entity-type") {:kind kind}))]
    [:exists {:select [1]
              :from [[:entity_metadata em]]
              :where [:and
                      [:= (col em :entity_type) et]
                      [:= (col em :entity_id) (col a :id)]
                      [:= (col em :key) mk]
                      (value-pred (col em :value) spec psc/write-json
                                  [:json_extract (col em :value) [:inline "$"]])]}]))

(defn- scalar-class
  "How SQLite treats a bound scalar's column in a comparison: `:json` for a
  decoded JSON value (no affinity, its own type), `:numeric` for an integer
  column, `:text` for a text column or a token's surface expression."
  [col-ref json?]
  (cond
    json? :json
    (and (keyword? col-ref) (numeric-columns (peek (str/split (name col-ref) #"\.")))) :numeric
    :else :text))

(defn- storage-class
  "`typeof(x)` with integer and real folded into one class."
  [x]
  [:case [:= [:typeof x] [:inline "real"]] [:inline "integer"] :else [:typeof x]])

(defn- bind-scalar!
  "Bind scalar var `v` to column `col-ref` (with literal-encoder `enc`; `json?`
  marks a JSON-encoded column so aggregation can decode it). The first binding
  records the column; a later binding of the SAME var emits a column-equality
  join — that is how `{:value {:var ?x}}` on two clauses means \"same value\".
  (Inside a `:not`, sub-st inherits the outer :scalar-col, so a re-use there joins
  to the outer column as a correlated predicate.)"
  [st v col-ref enc json?]
  (if-let [bound (get-in @st [:scalar-col v])]
    ;; join the two columns by VALUE. A JSON-encoded column (:value on span/relation)
    ;; stores the text "cat" (with quotes); a plain column (:form/:name/:body/:doc/
    ;; begin/end) stores cat. Decode whichever side is JSON-encoded before comparing —
    ;; mirroring resolve-term — else a value<->form join is `"cat" = cat` and silently
    ;; never matches. (value<->value: both decode, still equal.)
    (let [decode (fn [sql j?] (if j? [:json_extract sql [:inline "$"]] sql))
          a (decode (:sql bound) (:json? bound))
          b (decode col-ref json?)]
      (add-where! st [:= a b])
      ;; SQLite's column affinity converts one side before comparing when the
      ;; other side is a column: a decoded "3" equals an integer `begin` of 3,
      ;; a decoded number 3 equals a text column holding "3". Two decoded
      ;; values or two columns of one kind are never converted. So across
      ;; kinds the join also asks for one storage class, numbers counted as
      ;; one (3 still joins 3.0). The `=` above stays as it was, so an index
      ;; on either column still serves the join.
      (when (not= (scalar-class (:sql bound) (:json? bound)) (scalar-class col-ref json?))
        (add-where! st [:= (storage-class a) (storage-class b)])))
    (swap! st assoc-in [:scalar-col v] {:sql col-ref :enc enc :json? json?})))

(defn- emit-field!
  "One scalar-key constraint: a `{:var ?v}` value BINDS a scalar var (join);
  otherwise it filters via `emit-match!` (= / IN / regex). `regex-col` is the
  expression a regex runs against (may differ from `col`, e.g. the decoded value);
  `json?` marks `col` as JSON-encoded (for a bound scalar's later aggregation)."
  [st col v enc regex-col json?]
  (if (and (map? v) (contains? v :var))
    (bind-scalar! st (:var v) col enc json?)
    (emit-match! st col v enc regex-col)))

;; --- token surface form (the domain's :token/value) -----------------------
;; A token carries only offsets; its surface is the substring of its text body.
;; There is no `value` column, so slice it: join the token's text (once, cached by
;; alias) and cut it with PLAID_SLICE (exec.clj), which gives what
;; `substr(body, begin+1, end-begin)` gives but reads each body once per
;; statement: the body is read only where PLAID_HAS says the statement has not
;; kept that text yet (a CASE reads its ELSE only when it gets there).
(defn- token-text-alias!
  [st a]
  (or (get-in @st [:token-text a])
      (let [tx (next-alias! st "txt")]
        (add-from! st [:texts tx])
        (add-where! st [:= (col a :text_id) (col tx :id)])
        (swap! st assoc-in [:token-text a] tx)
        tx)))

(defn- token-surface-sql
  [st a]
  (let [tx (token-text-alias! st a)]
    [:plaid_slice (col tx :id)
     [:case [:plaid_has (col tx :id)] nil :else (col tx :body)]
     (col a :begin) (col a :end_)]))

(defn- surface-field?
  "Whether field `k` of an entity of `kind` is a token's surface, which has no
  column and is sliced from its text."
  [kind k]
  (and (= kind :token) (= k :value)))

(defn- surface-length-guard
  "For token alias `a` whose surface must equal literal `v` (a string, or a
  vector of them for `in`), the term `end - begin` = the literal's length in
  code points, or nil when no such term is sound.

  Slicing every token's surface to compare it with a literal reads every
  text (SCL6-4, measured when that was SUBSTR, which walked each text once per
  token). The guard reads only the token's row, so the slice runs for the
  tokens of the right length alone. It can drop no match: a surface is cut by
  code points, as offsets count, and a token lies inside its text. A literal
  with another spelling (`canonical?`) is compared in NFC, where a stored
  decomposed letter has more code points than the literal, so any such
  literal leaves the guard off."
  [a v]
  (let [lits (if (vector? v) v [v])]
    (when (and (seq lits) (every? string? lits) (not-any? canonical? lits))
      (let [span [:- (col a :end_) (col a :begin)]
            lens (vec (distinct (map #(.codePointCount ^String % 0 (count %)) lits)))]
        (if (= 1 (count lens))
          [:= span (first lens)]
          [:in span lens])))))

(defn- value-column
  "Column `value` of span or relation alias `a`, bound to var `v`. For a held
  span (`plaid.sql.query.lead`) it is written `+value`, which equals the same
  rows and which SQLite serves by no index."
  [st v a]
  (if (contains? (:held @st) v) [:+ (col a :value)] (col a :value)))

(defn- emit-entity-filters!
  "Emit the value/form/doc/begin/end/name/body/id/metadata predicates from one
  entity constraint map (`kind` is the host entity's kind, for metadata's
  entity_type). Kept separate from `ensure-var!` (which only allocates the table +
  scope predicate, idempotently) so these filters can be emitted in the RIGHT
  query scope: a constraint that re-states an outer var inside a `:not` must land
  inside that NOT EXISTS subquery as a correlated predicate, not on the outer alias."
  [st kind v a cmap]
  ;; Each field's column is `clauses/field-columns`'. A JSON-encoded column (a
  ;; span's or relation's :value) is matched as stored, its literal encoded the
  ;; same, and its regex runs on the DECODED scalar. A token's :value is its
  ;; SURFACE (`surface-field?`), sliced from the text body, so match and regex
  ;; run on the slice expression directly.
  (doseq [[k {:keys [column json? id?]}] clauses/field-column-list
          :when (contains? cmap k)
          :let [host v
                v (get cmap k)]]
    (cond
      (surface-field? kind k)
      (let [surf (token-surface-sql st a)]
        ;; a map is a regex or a variable, which no length bounds
        (when-not (map? v)
          (add-where! st (surface-length-guard a v)))
        (emit-field! st surf v identity surf false))
      ;; a link's :item by id(s); a vocab VARIABLE there is a join, emitted by
      ;; compile-relation-inline! (it needs the constraints to ensure the var)
      (and (= k :item) (symbol? v)) nil
      ;; only an equality with a literal has an index to keep from
      (and json? (not (map? v)))
      (emit-field! st (value-column st host a) v psc/write-json [:json_extract (col a column) [:inline "$"]] true)
      json?
      (emit-field! st (col a column) v psc/write-json [:json_extract (col a column) [:inline "$"]] true)
      :else
      (emit-field! st (col a column) v (if id? str identity) (col a column) false)))
  ;; metadata: one correlated EXISTS per key (indexed on the PK)
  (when (contains? cmap :metadata)
    (doseq [[mk spec] (:metadata cmap)]
      (add-where! st (metadata-exists-pred st kind a mk spec)))))

(declare ensure-var!)

(defn- in-scope-layers
  "A subquery for the id of every in-scope layer of layer `table`: a layer of
  an in-scope project, or for a vocabulary, one granted to an in-scope project.

  A subquery rather than the ids as a list: SQLite plans the two alike (it
  reads the subquery once and probes the layer index with it), but a list
  costs one bound parameter per layer, once per variable and per `:or`
  branch, and an admin query over a big instance could pass SQLite's cap."
  [st table]
  (if (= table :vocab_layers)
    {:select [:vocab_layer_id] :from [:project_vocabs] :where [:in :project_id (:scope @st)]}
    {:select [:id] :from [table] :where [:in :project_id (:scope @st)]}))

(defn- ensure-layer-var!
  "Allocate a layer-table alias for a LAYER variable `v` of `kind` and emit its
  SCOPE predicate (its id is one of the in-scope layers of its kind, which for
  vocab layers means granted to an in-scope project), registering it in
  :scoped. Its FILTERS — `:name`
  and the structural-slot joins — are emitted SEPARATELY, per clause, by
  `emit-layer-filters!` (like `emit-entity-filters!` for entity clauses), so a layer
  var re-stated inside a `:not` gets its predicates INSIDE that NOT EXISTS subquery
  rather than dropped on the outer alias. Because a layer name is not unique across
  projects, an unconstrained-by-id layer var ranges over EVERY matching layer in
  scope — the sanctioned intentional multi-layer match."
  [st v kind]
  (let [a (next-alias! st (layer-alias-prefix kind))
        table (qr/layer-table kind)]
    (swap! st assoc-in [:var->alias v] a)
    (add-from! st [table a])
    (add-where! st [:in (col a :id) (in-scope-layers st table)])
    (swap! st update :scoped conj v)))

(defn- ensure-var!
  "Allocate (once) a table alias for var v, emit its base table, scope predicate,
  and the value/doc/begin/end filters from ALL its entity constraint maps (ANDed).
  `constraints` maps var -> vector of constraint maps. Idempotent. A LAYER var is
  handled by `ensure-layer-var!`; an entity var whose `:layer` is itself a var is
  also joined to that (scoped) layer node."
  [st v constraints]
  (let [kind (get-in @st [:kinds v])]
    (when (nil? kind)
      (err-500! (str "No inferred kind for var " v) {:var v}))
    ;; scalar vars are NOT tables — they bind a column of their host entity
    ;; clause (emit-entity-filters! does the binding/join). Skip allocation.
    (when (and (not= :scalar kind) (not (get-in @st [:var->alias v])))
      (if (layer-kind? kind)
        (ensure-layer-var! st v kind)
        (let [a (next-alias! st (alias-prefix kind))]
          (swap! st assoc-in [:var->alias v] a)
          (add-from! st [(entity-table kind) a])
          ;; --- scope predicate (THE ACL invariant) ---
          (let [cmaps (get constraints v)                 ; vector of constraint maps (may be nil)
                layer-id-sets (keep ::qr/layer-ids cmaps)  ; one per layer-named clause
                ;; EVERY layer var the entity names, not the first: each is this
                ;; entity's layer. One left unjoined ranges over every layer of its
                ;; kind in scope, and the match comes back once per layer.
                layer-vars (distinct (keep #(let [l (:layer %)] (when (symbol? l) l)) cmaps))]
            ;; a layer-named clause pins scope AND filters the layer; emit one IN per
            ;; such clause UNCONDITIONALLY, so a literal layer still applies even when
            ;; the same var ALSO names a layer variable (the two are not exclusive —
            ;; the cond below would otherwise drop the literal under the layer-var arm).
            (doseq [ids layer-id-sets]
              (add-where! st [:in (col a (layer-fk kind)) (vec ids)]))
            ;; No layer id of its own: the entity's layer is one of the in-scope
            ;; layers of its kind. That goes in as an IN rather than as a join
            ;; to the layer table filtered by project, which SQLite planned by
            ;; walking every row of the kind on the instance (a 408 on a project
            ;; of three spans) or by putting the tiny layer table outermost and
            ;; repeating the whole walk per layer. A layer variable scopes the
            ;; entity through its join instead (the variable's own id is in
            ;; scope): the IN again on the entity would be tested against every
            ;; one of its rows, and made the project list's per-layer token
            ;; count three times slower.
            (when (and (empty? layer-id-sets) (empty? layer-vars) (layer-fk kind))
              (add-where! st [:in (col a (layer-fk kind))
                              (in-scope-layers st (qr/layer-table kind))]))
            ;; :layer is a VARIABLE -> also join to the (scoped) layer node it names
            (doseq [lv layer-vars]
              (add-where! st [:= (col a (layer-fk kind)) (col (ensure-var! st lv constraints) :id)]))
            (case kind
              ;; a document carries project_id directly
              :document
              (add-where! st [:in (col a :project_id) (:scope @st)])
              ;; a text is in a document, and so is a vocab link (its item may be
              ;; global, but the link is the project's annotation)
              (:text :link)
              (add-where! st [:in (col a :document_id)
                              {:select [:id] :from [:documents] :where [:in :project_id (:scope @st)]}])
              (when-not (layer-fk kind)
                (err-500! (str "No scope predicate registered for kind " kind
                               " — keep entity-table/alias-prefix/layer-fk/qr/layer-table in sync")
                          {:kind kind})))
            ;; Attribute filters (value/form/doc/begin/end) are NOT emitted here —
            ;; `compile-query` Pass B and `compile-not!` emit them per-clause via
            ;; `emit-entity-filters!` so a re-stated outer var inside a `:not`
            ;; gets its predicate in the subquery, not on the outer alias.
            (swap! st update :scoped conj v)))))
    (get-in @st [:var->alias v])))

(defn- emit-layer-filters!
  "Emit one layer clause's `:name` filter and structural-slot joins
  against the layer var's alias `a` (`kind` = the clause head). Separated from
  `ensure-layer-var!` (which only allocates the table + scope) so a correlated layer
  var re-stated inside a `:not` gets these predicates INSIDE the NOT EXISTS subquery
  — mirroring `emit-entity-filters!`. A var-valued structural slot joins to the
  (already-ensured, scoped) parent layer node; a scalar slot filters the FK to the
  in-scope id(s) resolve attached."
  [st a kind cs constraints]
  (when (contains? cs :name)
    (add-where! st (atomic-pred (col a :name) (:name cs) identity (col a :name))))
  ;; structural slots: join this layer's FK to its referenced parent layer
  (doseq [[slot _parent-kind] (clauses/layer-slots-for kind)
          :when (contains? cs slot)]
    (let [fk (clauses/layer-slot-column kind slot)
          ref (get cs slot)]
      (if (symbol? ref)
        (add-where! st [:= (col a fk) (col (ensure-var! st ref constraints) :id)])
        (add-where! st [:in (col a fk) (vec (get-in cs [::qr/slot-layer-ids slot]))])))))

;; ---------------------------------------------------------------------------
;; Pass C: relationship predicates
;; ---------------------------------------------------------------------------

(defn- token-key
  "Row-value for the canonical token order `(begin, precedence, end, id)` with
  precedence NULLS LAST. The NULLS-LAST rank is encoded as a leading null-flag
  column (0 = present, 1 = NULL) so the whole tuple is non-NULL and SQL row-value
  comparison is well-defined; the `end`/`id` tail makes the order total.

  LOCKSTEP: `successor-subquery`'s ORDER BY expresses this SAME order with native
  `:asc-nulls-last`. The two encodings (this null-flag composite for the `>`
  filter, that ORDER BY for the `LIMIT 1` pick) must stay equivalent or
  `:precedes` selects the wrong successor — change them together."
  [a]
  [:composite
   (col a :begin)
   [:case [:is (col a :precedence) nil] 1 :else 0]
   [:coalesce (col a :precedence) 0]
   (col a :end_)
   (col a :id)])

(defn- precedes*-pred
  "Row-value `<` on (begin, precedence) within the same text+layer: t1 is
  strictly earlier than t2 in canonical token order."
  [t1 t2]
  [:and
   [:= (col t1 :text_id) (col t2 :text_id)]
   [:= (col t1 :token_layer_id) (col t2 :token_layer_id)]
   [:< (token-key t1) (token-key t2)]])

(defn- within-pred
  "Offset containment: `child`'s extent sits inside `parent`'s, same text, and
  they are distinct tokens. This is the token-hierarchy relation (derived purely
  from offsets). Containment is non-strict on the offsets so an equal-extent
  child (e.g. a full-width morpheme) still counts as within its parent; the
  `id <> id` guard keeps a token from being `within` (or `first-in`, `last-in`) itself when
  child and parent resolve to the same layer.

  The document equality is a planning hint and changes no row (a text is in
  one document). With the text alone SQLite finds the child through
  `idx_tokens_text_begin_end`, every layer's tokens of the text up to the
  parent's end, once per parent: a one-condition Grew search over 5,000
  sentences took 1.8 to 2.3 s in SQL. With the document it seeks the child's own
  layer through `idx_tokens_layer_doc_end`: 0.3 s, and every Grew and
  assistant query measured got faster or stayed (SCL7-2). That holds on
  SAMPLED token statistics: read whole, a two-relation pattern is 25 times
  slower (`plaid.server.sql/tables-analysed-whole` says how much and why).

  `child.begin <= parent.end` follows from the other bounds (a token begins no
  later than it ends) and changes no row either. SQLite cannot derive it, and
  without it the way from a container to the tokens inside it reads every
  token of the document from the container on: 6 s for the sentences without a
  given gloss on 22,500 words, 0.2 s with it. Left out where `unhinted?`
  (`plaid.sql.query.lead/unhinted-not?`).

  Where `by-begin?` (`plaid.sql.query.lead/bare-parts`) the last bound is
  written `+child.end_`, which no index serves and which changes no row. Where
  `check?` (`plaid.sql.query.lead/checked-vars`) every column of the child is
  written so, which leaves SQLite the way from the child to its container."
  [child parent unhinted? & [by-begin? check?]]
  (let [of-child (fn [c] (cond->> (col child c) check? (conj [:+])))]
    (cond-> [:and
             [:<> (col child :id) (col parent :id)]
             [:= (of-child :text_id) (col parent :text_id)]
             [:= (of-child :document_id) (col parent :document_id)]
             [:<= (col parent :begin) (of-child :begin)]]
      (not unhinted?) (conj [:<= (of-child :begin) (col parent :end_)])
      true (conj [:<= (cond->> (col child :end_) (or by-begin? check?) (conj [:+])) (col parent :end_)]))))

(defn- successor-subquery
  "Correlated subquery returning the id of the token immediately after `t1` in
  (begin, precedence) order within the same text+layer."
  [st t1]
  (let [pt (next-alias! st "pt")]
    {:select [(col pt :id)]
     :from [[:tokens pt]]
     :where [:and
             [:= (col pt :text_id) (col t1 :text_id)]
             [:= (col pt :token_layer_id) (col t1 :token_layer_id)]
             [:> (token-key pt) (token-key t1)]]
     :order-by [[(col pt :begin) :asc]
                [(col pt :precedence) :asc-nulls-last]
                [(col pt :end_) :asc]
                [(col pt :id) :asc]]
     :limit 1}))

(defn- end-in-subquery
  "Correlated EXISTS body: a token of `t`'s own layer that is also within
  `container` and comes before `t` (`end` is :first-in) or after it
  (:last-in) in canonical token order. The clause asserts NOT EXISTS of this."
  [st end t container]
  (let [o (next-alias! st (case end :first-in "fi" :last-in "la"))]
    {:select [1]
     :from [[:tokens o]]
     :where [:and
             [:= (col o :token_layer_id) (col t :token_layer_id)]
             (within-pred o container (:unhinted? @st))
             (case end
               :first-in (precedes*-pred o t)
               :last-in (precedes*-pred t o))]}))

;; --- span↔span topology (token-set semantics) -----------------------------
;; A span is the SET of tokens it covers (possibly discontinuous). So:
;;   overlaps     A,B share a covered token
;;   contains     every token B covers is also covered by A (B ⊆ A)
;;   coextensive  A and B cover exactly the same tokens (A ⊆ B and B ⊆ A)
;; All carry an id<>id guard (like `within`) so a span isn't trivially related to
;; itself. The span_tokens helper aliases correlate to already-scoped span ids,
;; so they need no scope predicate of their own.

(defn- span-overlap-pred
  "EXISTS a token covered by both spans `a-id` and `b-id`."
  [st a-id b-id]
  (let [sta (next-alias! st "sta")
        stb (next-alias! st "stb")]
    [:exists {:select [1]
              :from [[:span_tokens sta] [:span_tokens stb]]
              :where [:and
                      [:= (col sta :span_id) a-id]
                      [:= (col stb :span_id) b-id]
                      [:= (col sta :token_id) (col stb :token_id)]]}]))

(defn- span-superset-pred
  "`super-id` covers every token `sub-id` covers (super ⊇ sub): NOT EXISTS a token
  of `sub` that `super` does not also cover."
  [st super-id sub-id]
  (let [sub (next-alias! st "stsub")
        sup (next-alias! st "stsup")]
    [:not [:exists {:select [1]
                    :from [[:span_tokens sub]]
                    :where [:and
                            [:= (col sub :span_id) sub-id]
                            [:not [:exists {:select [1]
                                            :from [[:span_tokens sup]]
                                            :where [:and
                                                    [:= (col sup :span_id) super-id]
                                                    [:= (col sup :token_id) (col sub :token_id)]]}]]]}]]))

;; --- related*: reachability over a relation layer --------------------------
;; The closure is a recursive CTE of (src, rid) pairs, src reaching rid in one
;; or more hops. Correlated on both ends it ran once per candidate pair of
;; spans, 16.5 s on 2,000 words (H6-CORE-API-2). Each step names its index
;; (INDEXED BY) and its loop order (CROSS JOIN): on statistics taken while the
;; tables were nearly empty, SQLite walked the whole relation table once per
;; pair reached (FX5-SCALE).
;;
;; How the closure meets the rest of the query, by what is already bound:
;;   - both ends bound outside (a `:not`): a membership test on the pair, an
;;     IN that SQLite builds once into a keyed table and probes.
;;   - one end bound outside (a `:not`): the closure from that one span
;;     (forward from a source, backward from a target) leads the subquery's
;;     FROM, so each outer row costs its own subtree.
;;   - neither end bound outside, inside a `:not`: a membership from the end
;;     the body ties nearer to the outer row (`anchor-end`), the closure from
;;     or to that span. The layer's closure leading the subquery ran once per
;;     outer row: Grew's `without { X ->> Y }` passed the 30 s limit (REV-FX6).
;;   - the top-level query: the closure is a table joined to both ends. It
;;     leads the FROM in a fixed order (see from-clause) when it starts from an
;;     end pinned to an id, or when no other clause narrows the query, so the
;;     plan holds whatever the statistics say. When a clause does narrow it
;;     (a UPOS value, a lemma), the closure goes where SQLite puts it, which
;;     starts from that clause: leading with the closure there was slower on
;;     production's own statistics (REV-FX6 F3).

(def ^:private relation-index
  "The relations indexes a closure walks, from the schema
  (20260527120000-initial-schema)."
  {:layer "idx_relations_layer_doc" :source "idx_relations_source" :target "idx_relations_target"})

(defn- relations-by
  "A FROM item for `relations` under alias `r`, read through the index on `k`."
  [r k]
  [[:raw (str "relations AS " (name r) " INDEXED BY " (relation-index k))]])

(defn- closure-subquery
  "The (src, rid) closure of relation layers `layer-ids` (and the clause's
  `:value`), as a HoneySQL subquery. `from` is nil for the whole layer, or
  `[:source col]` / `[:target col]` for the closure from (or to) the one span
  `col` names."
  ([st cmap layer-ids from] (closure-subquery st cmap layer-ids from [:src :rid]))
  ([st cmap layer-ids from cols]
   (let [r0 (next-alias! st "rc0")
         r1 (next-alias! st "rc1")
         backward? (= :target (first from))
        ;; the span a hop reaches: its target going forward, its source going back
         reached (if backward? :source_span_id :target_span_id)
         hop (fn [r]
               (let [s (next-alias! st "rcs")]
                 (cond-> [:and [:in (col r :relation_layer_id) layer-ids]
                         ;; defense-in-depth: the span this hop reaches must
                         ;; itself live in a span layer within scope, so
                         ;; reachability can't cross into an unreadable project
                         ;; even if a relation's endpoints ever did. (Today the
                         ;; relation write-path forbids that, so this is belt &
                         ;; braces — but it makes :related* self-sufficient.)
                          [:exists {:select [1]
                                    :from [[:spans s]]
                                    :where [:and [:= (col s :id) (col r reached)]
                                            [:in (col s :span_layer_id) (in-scope-layers st :span_layers)]]}]]
                   (contains? cmap :value)
                   (conj (atomic-pred (col r :value) (:value cmap) psc/write-json
                                      [:json_extract (col r :value) [:inline "$"]])))))
         base (case (first from)
                nil {:select [(col r0 :source_span_id) (col r0 :target_span_id)]
                     :from [(relations-by r0 :layer)]
                     :where (hop r0)}
                :source {:select [(col r0 :source_span_id) (col r0 :target_span_id)]
                         :from [(relations-by r0 :source)]
                         :where (conj (hop r0) [:= (col r0 :source_span_id) (second from)])}
                :target {:select [(col r0 :source_span_id) (col r0 :target_span_id)]
                         :from [(relations-by r0 :target)]
                         :where (conj (hop r0) [:= (col r0 :target_span_id) (second from)])})
        ;; the recursive step reads one row of `reach` at a time, so `reach`
        ;; is the outer loop and the next hop is a seek on the index
         step (if backward?
                {:select [(col r1 :source_span_id) :reach.rid]
                 :from [:reach]
                 :cross-join [(relations-by r1 :target)]
                 :where (conj (hop r1) [:= (col r1 :target_span_id) :reach.src])}
                {:select [:reach.src (col r1 :target_span_id)]
                 :from [:reach]
                 :cross-join [(relations-by r1 :source)]
                 :where (conj (hop r1) [:= (col r1 :source_span_id) :reach.rid])})]
    ;; UNION keeps each pair once, which ends a cycle and keeps one row per match.
     {:with-recursive [[[:reach {:columns [:src :rid]}] {:union [base step]}]]
      :select cols
      :from [:reach]})))

(defn- clause-distances
  "var -> its distance, in clauses, from the nearest of `seeds`, over the
  positive clauses `clauses` other than `related*` (whose two ends it is used
  to choose between)."
  [clauses seeds]
  (let [edges (keep (fn [c] (when-not (#{:not :related*} (first c))
                              (seq (clauses/clause-vars c))))
                    clauses)
        nbrs (reduce (fn [m vs] (reduce (fn [m v] (update m v (fnil into #{}) vs)) m vs)) {} edges)]
    (loop [dist (zipmap seeds (repeat 0)) frontier (set seeds) d 0]
      (if (empty? frontier)
        dist
        (let [nxt (set (remove dist (mapcat nbrs frontier)))]
          (recur (into dist (map (fn [v] [v (inc d)])) nxt) nxt (inc d)))))))

(defn- narrowing-vars
  "The vars a clause of `clauses` narrows by a literal an index can start
  from: a value, form, body or metadata on an entity, or a literal in a
  comparison or a regex (`?a.id` pinned to an id is one). A relation clause's
  value, or a `related*` clause's own, is not counted: a dependency label
  matches a large share of the layer."
  [clauses]
  (let [literal? (fn [x] (not (or (symbol? x) (map? x))))
        narrowing-key? (fn [[k v]] (and (#{:value :form :body :metadata} k)
                                        (not (and (map? v) (contains? v :var)))))]
    (into #{}
          (mapcat (fn [[head & args]]
                    (cond
                      (#{:span :token :vocab :document :text :link} head)
                      (when (and (symbol? (first args)) (some narrowing-key? (second args)))
                        [(first args)])
                      (#{:= :in :< :> :<= :>= clauses/op-match} head)
                      (when (some literal? args)
                        (keep #(get-in % [::clauses/field :var]) args)))))
          clauses)))

(defn- pinned-id
  "The id literal a clause of `clauses` pins var `v` to, by an `=` on `?v.id`."
  [clauses v]
  (some (fn [[head x y]]
          (when (= := head)
            (let [ref? (fn [r] (= {:var v :path ["id"]} (::clauses/field r)))]
              (cond (and (ref? x) (string? y)) y
                    (and (ref? y) (string? x)) x))))
        clauses))

(defn- anchor-end
  "Which end of `[:related* a b]` the rows before it fix: the one nearer, in
  clauses, to one of `seeds` (inside a `not`, the vars bound outside it), :a
  on a tie, nil when neither end reaches one."
  [st a b seeds]
  (let [dist (clause-distances (:clauses @st) seeds)
        da (get dist a) db (get dist b)]
    (cond
      (and da db) (if (<= da db) :a :b)
      da :a
      db :b)))

(defn- alias-refs
  "The FROM aliases `term` names in its column references."
  [aliases term]
  (into #{}
        (keep (fn [x]
                (when (keyword? x)
                  (let [[a c] (str/split (name x) #"\." 2)]
                    (when c (aliases (keyword a)))))))
        (tree-seq coll? #(if (map? %) (vals %) (seq %)) term)))

(defn- join-order
  "The FROM entries in the order the closure aliased `drive` leads: the
  closure, then repeatedly the first entry joined by an equality to one already
  placed (a seek), else the first one any condition ties to them, else the
  first left. Every other table is so found from the rows before it."
  [from where drive]
  (let [aliases (set (map second from))
        terms (map (fn [t] {:refs (alias-refs aliases t)
                            :eq? (and (vector? t) (= := (first t))
                                      (= 2 (count (alias-refs aliases t))))})
                   where)
        tied? (fn [placed eq-only? a]
                (some (fn [{:keys [refs eq?]}]
                        (and (or eq? (not eq-only?))
                             (contains? refs a)
                             (some placed (disj refs a))))
                      terms))]
    (loop [placed #{drive}
           order (vec (filter #(= drive (second %)) from))
           left (remove #(= drive (second %)) from)]
      (if (empty? left)
        order
        (let [e (or (first (filter #(tied? placed true (second %)) left))
                    (first (filter #(tied? placed false (second %)) left))
                    (first left))]
          (recur (conj placed (second e)) (conj order e) (remove #(= (second e) (second %)) left)))))))

(defn- from-clause
  "The FROM of state `st`: a comma join, or, when a `related*` closure leads
  it, that closure first and every other table after it in `join-order`, held
  there by CROSS JOIN, which SQLite never reorders. Where `:parts` are to be
  read in turn, all outside the parts (their container, the spans over it and
  its document) is a comma join, and each part's token, junctions, spans and
  text follow by CROSS JOIN."
  [st]
  (let [{:keys [from where drive parts var->alias junction-token token-text]} @st
        crossed (fn [es] (vec (mapcat (fn [e] [:cross-join [e]]) es)))]
    (cond
      drive
      (let [[lead & more] (join-order from where drive)]
        (cond-> {:from [lead]}
          (seq more) (assoc :join-by (crossed more))))

      parts
      (let [entry (into {} (map (juxt second identity)) from)
            later (for [[token & spans] parts
                        a (concat [(var->alias token)]
                                  (keep (fn [[_ e]] (when (= token (junction-token e)) e)) from)
                                  (map var->alias spans)
                                  (some-> (get token-text (var->alias token)) vector))]
                    (entry a))]
        {:from (vec (remove (set later) from))
         :join-by (crossed later)})

      :else {:from from})))

(defn- compile-rel!
  [st constraints clause]
  (let [[head a b] clause
        av #(ensure-var! st % constraints)]
    (case head
      :covers   (let [s (av a) t (av b)
                      stj (next-alias! st "st")]
                  (add-from! st [:span_tokens stj])
                  (swap! st assoc-in [:junction-token stj] b)
                  (add-where! st [:= (col stj :span_id) (col s :id)])
                  (add-where! st [:= (col stj :token_id) (col t :id)]))
      :precedes  (let [t1 (av a) t2 (av b)]
                   (add-where! st [:= (col t2 :id) (successor-subquery st t1)]))
      :precedes* (let [t1 (av a) t2 (av b)]
                   (add-where! st (precedes*-pred t1 t2)))
      :within    (let [c (av a) p (av b)]
                   (add-where! st (within-pred c p (:unhinted? @st) (:by-begin? @st) (contains? (:checked @st) a))))
      (:first-in :last-in)
      (let [t (av a) cont (av b)]
        (add-where! st (within-pred t cont (:unhinted? @st)))
        (add-where! st [:not [:exists (end-in-subquery st head t cont)]]))
      :overlaps    (let [sa (av a) sb (av b)]
                     (add-where! st [:<> (col sa :id) (col sb :id)])
                     (add-where! st (span-overlap-pred st (col sa :id) (col sb :id))))
      :contains    (let [sa (av a) sb (av b)]
                     (add-where! st [:<> (col sa :id) (col sb :id)])
                     (add-where! st (span-superset-pred st (col sa :id) (col sb :id))))
      :coextensive (let [sa (av a) sb (av b)]
                     (add-where! st [:<> (col sa :id) (col sb :id)])
                     (add-where! st (span-superset-pred st (col sa :id) (col sb :id)))
                     (add-where! st (span-superset-pred st (col sb :id) (col sa :id))))
      :related*    (let [sa (av a) sb (av b)
                         cmap (nth clause 3)
                         layer-ids (vec (::qr/layer-ids cmap))
                         outside (:outside @st)
                         a-out? (contains? outside a)
                         b-out? (contains? outside b)]
                     (cond
                       (or (and a-out? b-out?) (and (or a-out? b-out?) (:drive @st)))
                       ;; both ends bound already, or one is and another closure
                       ;; leads this FROM: a membership test on the pair
                       (add-where! st [:in [:composite (col sa :id) (col sb :id)]
                                       (closure-subquery st cmap layer-ids nil)])
                       ;; one end bound by the query outside: the closure from it
                       ;; leads this FROM (see from-clause)
                       (or a-out? b-out?)
                       (let [from (if a-out? [:source (col sa :id)] [:target (col sb :id)])
                             rch (next-alias! st "rch")]
                         (add-from! st [(closure-subquery st cmap layer-ids from) rch])
                         (swap! st assoc :drive rch)
                         (swap! st assoc-in [:keyed-junctions rch] [sa sb])
                         (add-where! st [:= (col rch :src) (col sa :id)])
                         (add-where! st [:= (col rch :rid) (col sb :id)]))
                       ;; neither end bound outside, inside a `not`: the other end
                       ;; is one of the spans the closure from (or to) the end
                       ;; the outer row fixes reaches. Leading with the layer's
                       ;; closure here ran it once per outer row.
                       (seq (:outside @st))
                       (case (anchor-end st a b (:outside @st))
                         :a (add-where! st [:in (col sb :id) (closure-subquery st cmap layer-ids [:source (col sa :id)] [:rid])])
                         :b (add-where! st [:in (col sa :id) (closure-subquery st cmap layer-ids [:target (col sb :id)] [:src])])
                         nil (add-where! st [:in [:composite (col sa :id) (col sb :id)]
                                             (closure-subquery st cmap layer-ids nil)]))
                       :else
                       ;; the top-level query: the closure as one more table
                       ;; joined to both ends. It leads the FROM, in a fixed
                       ;; order (see from-clause), when it starts from an end
                       ;; pinned to an id, or when nothing else in the query
                       ;; narrows it. Otherwise it goes where SQLite puts it,
                       ;; which then starts from the narrowing clause.
                       (let [rch (next-alias! st "rch")
                             lead? (not (:drive @st))
                             pa (when lead? (pinned-id (:clauses @st) a))
                             pb (when (and lead? (not pa)) (pinned-id (:clauses @st) b))
                             from (cond pa [:source pa] pb [:target pb])]
                         (add-from! st [(closure-subquery st cmap layer-ids from) rch])
                         (when (and lead? (or from (empty? (narrowing-vars (:clauses @st)))))
                           (swap! st assoc :drive rch))
                         (swap! st assoc-in [:keyed-junctions rch] [sa sb])
                         (add-where! st [:= (col rch :src) (col sa :id)])
                         (add-where! st [:= (col rch :rid) (col sb :id)]))))
      :source   (let [r (av a) s (av b)]
                  (add-where! st [:= (col r :source_span_id) (col s :id)]))
      :target   (let [r (av a) s (av b)]
                  (add-where! st [:= (col r :target_span_id) (col s :id)]))
      :vocab-link (let [t (av a) v (av b)
                        vl (next-alias! st "vl")
                        vlt (next-alias! st "vlt")]
                    (add-from! st [:vocab_links vl])
                    (add-from! st [:vocab_link_tokens vlt])
                    (swap! st update :shorthand-links conj {:vl vl :vlt vlt :keys [t v]})
                    (add-where! st [:= (col vlt :token_id) (col t :id)])
                    (add-where! st [:= (col vlt :vocab_link_id) (col vl :id)])
                    (add-where! st [:= (col vl :vocab_item_id) (col v :id)]))
      ;; the link as an entity: its tokens through the junction, its item by FK
      :link-token (let [l (av a) t (av b)
                        vlt (next-alias! st "lkt")]
                    (add-from! st [:vocab_link_tokens vlt])
                    ;; A link names a token at most once: create refuses a
                    ;; repeated token and a token merge moves a row only where
                    ;; the link lacks the survivor (token/reparent-junction!).
                    ;; So one link and one token are one junction row.
                    (swap! st assoc-in [:keyed-junctions vlt] [l t])
                    (add-where! st [:= (col vlt :vocab_link_id) (col l :id)])
                    (add-where! st [:= (col vlt :token_id) (col t :id)]))
      :link-item  (let [l (av a) v (av b)]
                    (add-where! st [:= (col l :vocab_item_id) (col v :id)]))
      (err-500! (str "Compiler reached unknown relationship clause :" (name head)) {:clause clause}))))

(defn- compile-relation-inline!
  "A :relation entity clause may carry inline :source/:target span vars, and a
  :link clause an inline :item vocab var — compile them as relationship
  predicates."
  [st constraints clause]
  (let [[head r cmap] clause]
    (when (= head :relation)
      (let [ra (ensure-var! st r constraints)]
        (when-let [s (:source cmap)]
          (add-where! st [:= (col ra :source_span_id) (col (ensure-var! st s constraints) :id)]))
        (when-let [t (:target cmap)]
          (add-where! st [:= (col ra :target_span_id) (col (ensure-var! st t constraints) :id)]))))
    (when (and (= head :link) (symbol? (:item cmap)))
      (let [la (ensure-var! st r constraints)]
        (add-where! st [:= (col la :vocab_item_id) (col (ensure-var! st (:item cmap) constraints) :id)])))))

;; ---------------------------------------------------------------------------
;; Implicit document co-location
;;
;; The relationship operators (covers / precedes / within / first-in / last-in /
;; source / target / span topology / related*) are PHYSICALLY document-internal: a token
;; only precedes a token in the same text, a span only covers its own tokens, a
;; relation only links spans in its document. So entities connected by them share
;; a document — but the planner doesn't know that, so a relation matched in a
;; `:not` (or a relation self-join) gets SCANNED in full for every candidate
;; sentence before the within/covers joins reveal which document it's in. The
;; client shouldn't have to spell out a `doc` correlation to fix that; we do it
;; here.
;;
;; For each RELATION var we add `relation.document_id = container.document_id`,
;; where the container is the within/first-in/last-in parent (the sentence/word spine) in
;; the relation's connected component. Only relations get the extra predicate:
;; pinning the token/span join spine instead (a dense web of document_id
;; equalities) measurably perturbs the planner into worse join orders, whereas a
;; single relation->container edge lets it use idx_relations_layer_doc and keeps
;; the existing token/span plan. The equality is always true for valid data
;; (document_id is a non-null denormalized column on every annotation table), so
;; results never change — this is purely a planning hint. Vocab links are
;; excluded (vocab items are global, legitimately cross-document).
;; ---------------------------------------------------------------------------

(def ^:private doc-local-rel-ops
  #{:covers :precedes :precedes* :within :first-in :last-in
    :overlaps :contains :coextensive :related* :source :target :link-token})

(defn- doc-local-edges
  "Var pairs that document-local relationship clauses force into one document."
  [clauses]
  (mapcat (fn [c]
            (let [h (first c)]
              (cond
                (doc-local-rel-ops h) [[(nth c 1) (nth c 2)]]
                (= :relation h) (let [cmap (nth c 2 nil)]
                                  (keep (fn [k] (when-let [s (get cmap k)] [(nth c 1) s]))
                                        [:source :target]))
                :else nil)))
          clauses))

(defn- container-vars
  "Token vars used as the within/first-in/last-in PARENT — the spine to anchor onto."
  [clauses]
  (into #{} (keep #(case (first %) (:within :first-in :last-in) (nth % 2) nil)) clauses))

(defn- anchor-relations!
  "Pin each relation var to the document of a container token in its connected
  component, so the planner can localize the relation by document (see the block
  comment above). A no-op when a relation's component has no container token."
  [st clauses]
  (let [kinds (:kinds @st)
        v->alias (:var->alias @st)
        entity-var? (fn [v] (contains? entity-table (get kinds v)))
        evars (filter entity-var? (keys v->alias))
        root (lead/union-find evars (filter (fn [[a b]] (and (entity-var? a) (entity-var? b)))
                                            (doc-local-edges clauses)))
        conts (filter #(and (entity-var? %) (= :token (get kinds %))) (container-vars clauses))]
    (doseq [r evars
            :when (= :relation (get kinds r))
            :let [rr (root r)
                  anchor (first (filter #(= rr (root %)) conts))]
            :when anchor]
      (add-where! st [:= (cond->> (col (v->alias r) :document_id) (contains? (:checked @st) r) (conj [:+]))
                      (col (v->alias anchor) :document_id)]))))

(declare compile-clauses!)

(defn- compile-not!
  "Compile a `[:not & inner-clauses]` clause to a correlated `NOT EXISTS`. A var
  already bound in the outer query is CORRELATED (the subquery references its
  outer alias); a var appearing ONLY inside the :not is existential and gets a
  fresh alias + scope predicate INSIDE the subquery. The subquery is built in a
  sub-state that shares the outer var->alias / kinds / scope / alias-counter but
  has its own :from/:where."
  [outer-st constraints clause]
  (let [reads? (fn [[head]] (or (clauses/pred-ops head) (clauses/attr-pred-ops head) (= :not head)))
        ;; predicates and nested :nots last, after the clause that binds a value
        ;; they read
        inner (sort-by (comp boolean reads?) (rest clause))
        ;; the :not body's OWN constraints (used to scope inner-only vars). Outer
        ;; vars re-stated inside the body are correlated, so their predicates are
        ;; emitted against the outer alias INSIDE this subquery (see below).
        inner-cons (collect-entity-constraints inner)
        ;; the entity vars bound OUTSIDE this :not (correlated when re-stated in it)
        outer-vars (set (keys (:var->alias @outer-st)))
        bound (into outer-vars (keys (:scalar-col @outer-st)))
        unhinted? (lead/unhinted-not? inner bound (:value-rows @outer-st))
        sub-st (atom (assoc @outer-st :from [] :where [] :scoped #{}
                            :drive nil :parts nil :outside outer-vars :clauses inner :unhinted? unhinted?
                            :by-begin? (boolean (and (not unhinted?) (lead/bare-parts inner bound)))
                            :checked (if unhinted? #{} (lead/checked-vars inner bound))
                            :held (if unhinted? #{} (lead/held-spans inner bound (constantly nil)))))]
    ;; existential (inner-only) vars get a table + scope here; correlated (outer)
    ;; vars are already in var->alias, so ensure-var! no-ops for them. (A nested
    ;; :not's own vars are handled by its recursive compile-not! call, not here.)
    (doseq [v (distinct (mapcat clauses/clause-vars inner))]
      (ensure-var! sub-st v inner-cons))
    ;; each clause's filters go INSIDE the subquery: for a correlated outer var
    ;; this is the negated predicate's correct home.
    (compile-clauses! sub-st inner {:cons inner-cons :rel-cons constraints
                                    :correlated outer-vars :per-clause? true})
    (anchor-relations! sub-st inner)
    (let [subq (cond-> {:select [1] :where (into [:and] (:where @sub-st))}
                 (seq (:from @sub-st)) (merge (from-clause sub-st)))]
      (add-where! outer-st [:not [:exists subq]]))
    ;; advance the outer alias counter past the subquery's, and record the inner
    ;; vars (scoped in the subquery) as scoped so the ACL assert is satisfied.
    (swap! outer-st assoc :n (:n @sub-st))
    (swap! outer-st update :scoped into (:scoped @sub-st))))

;; ---------------------------------------------------------------------------
;; Predicate clauses: [op a b] over already-bound terms
;; ---------------------------------------------------------------------------

(def ^:private pred-honeysql-op
  {:=  :=
   :!= :<>
   :<  :<
   :>  :>
   :<= :<=
   :>= :>=})

;; --- field references (dot paths): ?t.begin / ?s.metadata.k / ?sl.config.k ----
(defn- json-path-key
  "One key segment as a quoted SQLite JSON-path label, so every character in it
  is part of the key: `x[0]` names the key `x[0]` rather than indexing an array
  named `x`, and a space, `$`, `\"` or `\\` no longer makes SQLite refuse the
  path. The quoting is a JSON string's, which SQLite unescapes before it
  compares the label with the stored keys.

  A segment that is only a bracketed index (`[0]`, what `.x.[0]` asks for) is a
  400: a dot path reads object keys, and indexing into an array is not part of
  the language. Read as a key it would match nothing, silently."
  [seg]
  (when (re-matches #"\[.*\]" seg)
    (clauses/err! :compile
                  (str "Field path segment " (pr-str seg) " indexes into an array. A dot path "
                       "reads object keys only. To match an array's contents, regex-match the "
                       "whole value (its serialized JSON), e.g. [\"~\", \"?d.metadata.genre\", \"\\\"news\\\"\"].")
                  {:segment seg}))
  (str "\"" (-> seg (str/replace "\\" "\\\\") (str/replace "\"" "\\\"")) "\""))

(defn- json-path
  "A SQLite `$`-path string from verbatim (case-sensitive) key segments, each
  quoted (`json-path-key`). Used as a BOUND parameter to json_extract (never
  inlined), so user keys can't inject SQL."
  [segs]
  (str "$" (apply str (map #(str "." (json-path-key %)) segs))))

(defn- metadata-lookup
  "The scalar subquery that reads metadata field `res` (a `field-resolve`
  result of type :metadata) of the `kind` entity whose id is `id-expr`."
  [st kind id-expr res]
  (let [em (next-alias! st "emf")
        et (or (kind->meta-type kind) (err-500! (str "kind " kind " has no metadata entity-type") {:kind kind}))]
    {:select [[[:json_extract (col em :value) (json-path (:subpath res))] :v]]
     :from   [[:entity_metadata em]]
     :where  [:and
              [:= (col em :entity_type) et]
              [:= (col em :entity_id) id-expr]
              [:= (col em :key) (:key res)]]
     :limit  1}))

(defn- field-expr
  "Resolve a field-ref term to {:sql expr :enc enc}. `clauses/field-resolve` interprets
  the path against the host var's kind; this builds the column / decoded column /
  config json_extract / correlated metadata scalar-subquery on the var's alias."
  [st fr]
  (let [v    (clauses/field-var fr)
        kind (get-in @st [:kinds v])
        a    (or (get-in @st [:var->alias v])
                 (err-500! (str "Field path " (clauses/field->str fr) " head var was never bound") {:var v}))
        res  (clauses/field-resolve kind (clauses/field-path fr))]
    (when (:error res)
      (err-500! (str "Field path " (clauses/field->str fr) " reached the compiler unvalidated: " (:error res)) {:fr fr}))
    (case (:type res)
      (:core :layer-attr)
      (cond
        ;; a token's :value is the surface substring (no column), not a JSON annotation
        (surface-field? kind (:attr res))
        {:sql (token-surface-sql st a) :enc identity :surface-of a}
        :else
        (let [{:keys [column json? id?]} (clauses/field-columns (:attr res))]
          {:sql (if json? [:json_extract (col a column) [:inline "$"]] (col a column))
           :enc (if id? str identity)}))
      :ref
      ;; a FK reference column: ?s.layer -> the kind-aware *_layer_id; a relation's
      ;; ?r.source/?r.target -> source_span_id/target_span_id; a link's ?l.item ->
      ;; vocab_item_id. Opaque ids (enc str), so `["=" "?s.layer" "?sl"]` joins to
      ;; the layer var's id exactly like {:layer ?sl}.
      {:sql (col a (case (:attr res)
                     :layer  (layer-fk kind)
                     :source :source_span_id
                     :target :target_span_id
                     :item   :vocab_item_id))
       :enc str}
      :config
      {:sql [:json_extract (col a :config) (json-path (:subpath res))] :enc identity}
      :metadata
      {:sql (metadata-lookup st kind (col a :id) res) :enc identity})))

(defn- resolve-term
  "Resolve a predicate term to {:sql expr :enc enc} (a field path -> its column/
  subquery, a bound var: entity -> its .id, scalar -> its bound column) or
  {:lit v} (a literal)."
  [st t]
  (cond
    (clauses/field-ref? t) (field-expr st t)
    (clauses/var? t)
    (let [kind (get-in @st [:kinds t])]
      (if (= :scalar kind)
        (let [{:keys [sql enc json?]} (or (get-in @st [:scalar-col t])
                                          (err-500! (str "Scalar var " t " used in a predicate was never bound") {:var t}))]
          ;; a JSON-encoded scalar (:value) is DECODED for comparison, so e.g.
          ;; `[< ?v 5]` is a numeric compare, not a lexical one on quoted JSON;
          ;; the other-side literal is then taken raw (enc identity).
          (if json?
            {:sql [:json_extract sql [:inline "$"]] :enc identity}
            {:sql sql :enc enc}))
        {:sql (col (or (get-in @st [:var->alias t])
                       (err-500! (str "Entity var " t " in a predicate was never bound") {:var t}))
                   :id)
         :enc str}))
    :else {:lit t}))

(defn- compile-pred!
  "Compile `[op a b]` to a WHERE comparison. A literal is encoded with the OTHER
  term's encoder, so a literal compared to a JSON-encoded :value column is itself
  JSON-encoded; comparing two entity vars compares their ids."
  [st clause]
  (let [[op a b] clause
        ta (resolve-term st a)
        tb (resolve-term st b)
        side (fn [t other] (if (contains? t :lit) ((or (:enc other) identity) (:lit t)) (:sql t)))
        ;; `=` and `!=` with a text literal that has another spelling compare
        ;; canonically equivalent text as equal (`atomic-pred`).
        [lit other] (cond (contains? ta :lit) [ta tb] (contains? tb :lit) [tb ta])
        ;; the type a term holds: a typed column's, a literal's (encoded as
        ;; the other side encodes it), nil for an expression with no type
        cls (fn [t other] (if (contains? t :lit)
                            (literal-class ((or (:enc other) identity) (:lit t)))
                            (column-class (:sql t))))
        ;; a typed column compared with a term of another type, or of no
        ;; type, is read with no affinity, so a string never equals a number
        ;; (`["=", "?t.begin", "3"]` matches nothing)
        typed (fn [t other] (let [s (side t other)]
                              (if (and (not (contains? t :lit))
                                       (column-class s)
                                       (not= (cls t other) (cls other t)))
                                (typeless s)
                                s)))]
    (when (and (= op :=) lit (:surface-of other))
      (add-where! st (surface-length-guard (:surface-of other) (:lit lit))))
    (cond
      (and (#{:= :!=} op) lit (:sql other) (canonical? (:lit lit)))
      (add-where! st [(pred-honeysql-op op) (canonical-text (typed other lit)) (canonical/nfc (:lit lit))])

      ;; an equality of a typed column with an expression of no type
      ;; (`["=", "?h.id", "?e.metadata.parent"]`): the column stays bare, so
      ;; its index serves the join, and the expression must hold the column's
      ;; type, so a string still never equals a number
      (and (= op :=) (not lit)
           (not= (some? (column-class (:sql ta))) (some? (column-class (:sql tb)))))
      (let [[c x] (if (column-class (:sql ta)) [ta tb] [tb ta])]
        (add-where! st [:and [:= (:sql c) (:sql x)] (holds-class (:sql x) (column-class (:sql c)))]))

      :else
      (add-where! st [(pred-honeysql-op op) (typed ta tb) (typed tb ta)]))))

(defn- compile-regex-pred!
  "Compile `[:~ field-path regex-spec]` to a REGEXP match. The LHS is always a
  field-ref (ast enforces a text field); `field-expr` decodes a JSON :value / slices
  a token surface, so the regex runs on the same text the constraint-map regex does."
  [st clause]
  (let [[_ lhs spec] clause
        {:keys [sql]} (field-expr st lhs)]
    (add-where! st (regex-pred sql (:regex spec)
                               (boolean (some-> (:flags spec) (str/includes? "i")))))))

(defn- compile-in-pred!
  "Compile `[:in term [literal ..]]` to `term IN (..)`. Resolves the term (a field
  path or a bound var) and encodes the members with ITS encoder via `atomic-pred`.
  For a `:value` term `resolve-term`/`field-expr` decode the column (json_extract,
  enc=identity), so members compare raw against the decoded text — the same rows as
  the constraint-map path's raw-column-vs-JSON-encoded-members `IN`."
  [st clause]
  (let [[_ lhs members] clause
        {:keys [sql enc surface-of]} (resolve-term st lhs)]
    (when surface-of
      (add-where! st (surface-length-guard surface-of (vec members))))
    (add-where! st (atomic-pred sql (vec members) (or enc identity) sql))))

;; ---------------------------------------------------------------------------
;; Assemble
;; ---------------------------------------------------------------------------

(defn find-column
  "The SQL alias of the `i`th :find var. By position, so no var's name becomes
  an SQL identifier: exec names the result's columns."
  [i]
  (keyword (str "__f_" i)))

(defn- find-select
  "The id of each :find var, null for one in `absent` (an :optional's that has
  no match in this branch)."
  [st find-vars absent]
  (vec (map-indexed
        (fn [i v]
          (let [a (get-in @st [:var->alias v])]
            (when-not (or a (absent v)) (err-500! (str "Find var " v " was never bound to a table") {:var v}))
            [(when-not (absent v) (col a :id)) (find-column i)]))
        find-vars)))

;; ORDER BY: an :order-by attribute -> the column it sorts on (ast validated the
;; attribute is legal for the var's kind). The sort column is projected as a
;; hidden `__ord_N` so it survives the UNION; exec applies the ORDER BY at
;; assembly (outside any compound SELECT). NULLS LAST throughout (only
;; :precedence is nullable) so missing values sort to the end either direction.
(defn order-directive
  "The ORDER BY directive ([[col dir] ...]) compile-query attached as metadata,
  or nil. exec reads it from the head branch and applies it once at assembly."
  [hq]
  (::order-by (meta hq)))

(defn- order-projection
  "For each :order-by spec `[field-ref dir]`, a [hidden-select-pair order-by-pair].
  The select pair exposes the sort expression (`field-expr`, e.g. a decoded :value
  or a metadata subquery) under `:__ord_N`; the order-by pair references it."
  [st order-by absent]
  (map-indexed
   (fn [i [fr dir]]
     (let [ord-kw (keyword (str "__ord_" i))]
       [[(when-not (absent (clauses/field-var fr)) (:sql (field-expr st fr))) ord-kw]
        [ord-kw (if (= dir :desc) :desc-nulls-last :asc-nulls-last)]]))
   order-by))

;; --- aggregate projection ($:return {:group .. :aggregates ..}) -------------
;; The match query projects (DISTINCT) the group columns, the aggregate source
;; columns, and every entity/layer var's id — so DISTINCT counts true matches
;; (every distinct binding of all variables), not raw join rows. Over `or`
;; alternatives it projects the vars EVERY alternative binds, so a row two
;; alternatives both match counts once. exec then wraps this in
;; `SELECT <group>, <agg fns> ... GROUP BY <group>`. `distinct-redundant?` drops
;; the DISTINCT when the projection cannot repeat a row anyway.

(defn aggregate-plan
  "The aggregate plan compile-query attached as metadata (or nil): :group-cols,
  :labels (every result column's), per-aggregate {:op :cols}, and :match-cols
  (see `match-cols`). exec builds the outer query."
  [hq]
  (::aggregate (meta hq)))

(defn- group-expr
  "SQL for a group key or an aggregate's source: a field path -> its (decoded)
  expression; a scalar var -> its bound column (json_extract-decoded if
  JSON-encoded, e.g. :value); an entity/layer var -> its id."
  [st g]
  (cond
    (clauses/field-ref? g) (:sql (field-expr st g))
    (= :scalar (get-in @st [:kinds g]))
    (let [{:keys [sql json?]} (or (get-in @st [:scalar-col g])
                                  (err-500! (str "Aggregate/group var " g " was never bound to a column") {:var g}))]
      (if json? [:json_extract sql [:inline "$"]] sql))
    :else (col (or (get-in @st [:var->alias g])
                   (err-500! (str "Group var " g " was never bound to a table") {:var g}))
               :id)))

(def aggregate-alias
  "The alias exec gives the distinct-match query inside its GROUP BY. A
  deferred group key (`deferred-group-keys`) reads its entity's id from it."
  :_agg)

(defn- deferred-group-keys
  "The group keys that are a METADATA field of an entity var which is itself a
  group key, as {group-index <the lookup, run once per group>}. Such a key is
  a function of the grouped id, so it cannot split a group and need not be read
  for every match: `[\"?v\", ..., \"?v.metadata.morphType\"]` reads the
  entry's morph type once per group instead of once per link. On igt's
  project-wide link count that is 94k lookups instead of 346k."
  [st group-vars padded]
  (let [;; entity or layer var -> the index of its (first) group key. A padded
        ;; var is left out: it is bound in some branches only, and every
        ;; branch of the union must defer the same keys.
        entity-group-index (reduce (fn [m [i g]]
                                     (if (and (clauses/var? g)
                                              (get-in @st [:var->alias g])
                                              (not (contains? padded g))
                                              (not (contains? m g)))
                                       (assoc m g i)
                                       m))
                                   {}
                                   (map-indexed vector group-vars))]
    (into {}
          (keep-indexed
           (fn [i g]
             (when (clauses/field-ref? g)
               (let [v (clauses/field-var g)
                     k (get entity-group-index v)
                     kind (get-in @st [:kinds v])
                     res (clauses/field-resolve kind (clauses/field-path g))]
                 (when (and k (= :metadata (:type res)))
                   [i (metadata-lookup st kind (col aggregate-alias (str "__g_" k)) res)])))))
          group-vars)))

(defn- match-cols
  "The projected columns that tell one match from another, or nil when every
  projected row is a match of its own.

  A named count must not change the aggregates beside it, but over `or`
  alternatives the column it reads can split a match: a var only some of them
  bind, or a value each of them binds on an entity of its own. So the matches
  are told apart by the columns there would be without the named counts. nil
  too when no aggregate beside them reads each match (`min` and `max` read the
  same values from the split rows). `a-cols` and `e-cols` give each aggregate
  source and each entity var its column, `g-cols` holds the group keys'."
  [ret align padded g-cols a-cols e-cols]
  (when (and (some? align)
             (some (fn [[op & srcs]] (or (#{:sum :avg} op) (and (= :count op) (empty? srcs)))) (:aggregates ret)))
    (let [{named true others false} (group-by (fn [[op & srcs]] (boolean (and (= :count op) (seq srcs)))) (:aggregates ret))
          kept (set (mapcat rest others))
          group-vars (set (clauses/aggregate-vars (assoc ret :aggregates [])))
          own-var? (fn [v] (or (not (contains? padded v)) (contains? group-vars v)))
          e-match (filterv (comp own-var? key) e-cols)
          ;; a field of an entity that is in the match anyway splits nothing
          of-match? (fn [src] (contains? (set (keys e-match)) (if (clauses/field-ref? src) (clauses/field-var src) src)))
          extra (set (remove #(or (kept %) (of-match? %)) (mapcat rest named)))]
      (when (or (seq extra) (not= (count e-match) (count e-cols)))
        (-> (vec g-cols)
            (into (keep (fn [[src c]] (when-not (extra src) c))) a-cols)
            (into (map val) e-match))))))

(defn- aggregate-projection
  "Returns {:select <distinct-match projection> :plan <plan for exec>
  :entity-vars <the vars whose ids are projected>}. ALL the internal aliases
  (__g_N / __a_N / __e_N) are POSITIONAL — no user var name ever becomes a SQL
  identifier. The `__e_N` entity-id columns (which make a match distinct) are
  ordered by var name so they align across UNION branches; under a multi-branch
  aggregate `align` names the vars EVERY branch binds, which is what each
  branch projects.

  When that leaves NOTHING to project — a bare `count`, no group key, no
  aggregate source, and alternatives sharing no entity var at all — one
  constant column stands in for the empty distinct-match key. By ruling an
  aggregate over `or` counts only the variables every alternative binds, so
  with none every match has the same (empty) key: the count is 1 where
  anything matches and 0 where nothing does. Without the column the SQL is
  `SELECT DISTINCT FROM …`, which SQLite refuses and the endpoint turned
  into a 500."
  [st ret align padded]
  (let [group-vars (:group ret)
        deferred (deferred-group-keys st group-vars padded)
        g-cols (mapv #(keyword (str "__g_" %)) (range (count group-vars)))
        ;; a key on a var another alternative binds and this one does not
        ;; (`desugar/aggregate-padded-vars`) reads null in this branch
        unbound? (fn [g] (let [v (if (clauses/field-ref? g) (clauses/field-var g) g)]
                           (and (contains? padded v)
                                (not (get-in @st [:var->alias v]))
                                (not (get-in @st [:scalar-col v])))))
        ;; a deferred key is read after the grouping, so the matches never carry it
        g-proj (keep-indexed (fn [i v]
                               (when-not (contains? deferred i)
                                 [(when-not (unbound? v) (group-expr st v)) (g-cols i)]))
                             group-vars)
        agg-srcs (distinct (mapcat rest (:aggregates ret)))
        src->kw (into {} (map-indexed (fn [i v] [v (keyword (str "__a_" i))]) agg-srcs))
        a-proj (mapv (fn [v] [(when-not (unbound? v) (group-expr st v)) (src->kw v)]) agg-srcs)
        ;; every entity/layer var id makes a match distinct; sort by var name so
        ;; column N denotes the SAME variable in every branch of a UNION.
        ;; `align` (possibly empty, see `desugar/aggregate-branch-entities`) is
        ;; what EVERY branch of the union binds: a variable only one
        ;; alternative binds does not split one row into several matches.
        e-vars (if (some? align) (vec align) (sort-by name (keys (:var->alias @st))))
        e-proj (map-indexed
                (fn [i v]
                  (let [alias (get-in @st [:var->alias v])]
                    [(if alias (col alias :id) nil) (keyword (str "__e_" i))]))
                e-vars)
        labels (clauses/aggregate-labels ret)
        plan {:group-cols g-cols
              :deferred-group (into {} (map (fn [[i expr]] [(g-cols i) expr])) deferred)
              :labels (into (:group labels) (:aggregates labels))
              :aggs (mapv (fn [[op & srcs]] {:op op :cols (mapv src->kw srcs)}) (:aggregates ret))
              :match-cols (match-cols ret align padded (map second g-proj) src->kw
                                      (into {} (map vector e-vars (map second e-proj))))}
        select (vec (concat g-proj a-proj e-proj))]
    {:select (if (seq select) select [[[:inline 1] :__e_0]])
     :plan plan
     :entity-vars (vec e-vars)}))

(defn- assert-acl-invariant! [st]
  (let [scoped-kind? #(or (contains? entity-table %) (layer-kind? %))
        entity-vars (->> (:kinds @st) (filter (fn [[_ k]] (scoped-kind? k))) (map key) set)
        unscoped (set/difference entity-vars (:scoped @st))]
    (when (seq unscoped)
      (err-500! (str "ACL invariant violated: entity/layer vars without a scope predicate: " (vec unscoped))
                {:vars (vec unscoped)}))))

(defn- distinct-redundant?
  "True when the aggregate projection is already duplicate-free, so the DISTINCT
  can be dropped. It holds when every alias in the FROM is the alias of a
  PROJECTED entity/layer var: that var's `id` is its table's primary key, so the
  projected tuple identifies at most one row of the join and no two rows can be
  equal. Any OTHER alias may repeat a match — a junction row (`span_tokens`,
  `vocab_link_tokens`), or a var joined but NOT
  projected (a multi-branch aggregate projects only the vars every alternative
  binds) — and keeps the DISTINCT. The test is deliberately by exclusion, so a
  join alias added later is duplicate-generating until someone proves otherwise.

  The one junction proven so far is a `link-token` clause's `vocab_link_tokens`
  (`:keyed-junctions`): it holds one row per link and token, so with both of
  those vars projected it cannot repeat a match either. That is what lets igt's
  per-entry link count, which names the link, skip the DISTINCT (ruled
  perf-entry-link-counts a).

  A `vocab-link` shorthand joins the same table with no link var, so two links
  of one entry to one token are two rows of ONE match. Its two aliases are
  accepted when its token and vocab vars are both projected, on the condition
  that `compile-query` then adds `first-link-only`, which keeps only the row of
  the lowest link id and leaves one row per token and entry. Without that guard
  the shorthand repeats a match, so the guard and the elision go together.

  Worth the care: the DISTINCT is a temp B-tree over every match, and on the alpha
  server the project list's per-layer token count spent 3.8s in it and 0.2s without."
  [st projected-vars]
  (let [projected-aliases (set (keep #(get-in @st [:var->alias %]) projected-vars))
        keyed (:keyed-junctions @st)
        shorthand (into {} (mapcat (fn [{:keys [vl vlt keys]}] [[vl keys] [vlt keys]]))
                        (:shorthand-links @st))
        distinct-alias? (fn [a]
                          (or (contains? projected-aliases a)
                              (some->> (or (get keyed a) (get shorthand a))
                                       (every? projected-aliases))))]
    (every? distinct-alias? (map second (:from @st)))))

(defn- first-link-only
  "The WHERE term that leaves a `vocab-link` shorthand one row per token and
  entry: the row whose link has the lowest id among the entry's links naming
  that token. The id order is arbitrary and only picks one row, and the lowest
  link always exists among the rows, so the set of matches is unchanged. With a
  link naming a token once (see the `link-token` clause), that is one row."
  [st {:keys [vl vlt]}]
  (let [x (next-alias! st "flt")
        y (next-alias! st "fl")]
    [:not [:exists {:select [1]
                    :from [[:vocab_link_tokens x] [:vocab_links y]]
                    :where [:and
                            [:= (col x :token_id) (col vlt :token_id)]
                            [:= (col y :id) (col x :vocab_link_id)]
                            [:= (col y :vocab_item_id) (col vl :vocab_item_id)]
                            [:< (col y :id) (col vl :id)]]}]]))

;; ---------------------------------------------------------------------------
;; Clause dispatch: the one loop over a query's clauses and a :not's
;; ---------------------------------------------------------------------------

(defn- compile-clause-filters!
  "An entity or layer clause's filters against its var's alias, per clause so
  two clauses on one var AND. Layer filters (name, structural slots) are
  emitted here and not in ensure-layer-var!, so a :not can correlate them.
  A var in `correlated` (bound outside the :not being compiled) also gets its
  :layer here: ensure-var! emitted it with the scope predicate for a var of
  the subquery's own, but no-ops for a correlated var (it has its alias
  already), and the layer is not one of the attribute filters. Left out,
  `[:not [:span ?s {:layer L}]]` negated nothing at all: NOT EXISTS (SELECT 1
  WHERE TRUE), and no rows."
  [st clause cons correlated]
  (let [[head v cmap] clause]
    (cond
      (contains? entity-table head)
      (do
        (emit-entity-filters! st head v (get-in @st [:var->alias v]) (or cmap {}))
        (when (contains? correlated v)
          (let [a    (get-in @st [:var->alias v])
                kind (get-in @st [:kinds v])]
            (when-let [ids (::qr/layer-ids cmap)]
              (add-where! st [:in (col a (layer-fk kind)) (vec ids)]))
            (when (symbol? (:layer cmap))
              (add-where! st [:= (col a (layer-fk kind))
                              (col (ensure-var! st (:layer cmap) cons) :id)])))))
      (layer-kind? head)
      (emit-layer-filters! st (get-in @st [:var->alias v]) head (or cmap {}) cons))))

(defn- compile-clause-joins!
  "Pass C for one clause: a relationship, an entity clause's inline relation
  source/target, a predicate, or a nested :not. A layer clause has nothing
  here: ensure-layer-var! and its filters did it all."
  [st clause cons rel-cons]
  (cond
    (= :not (first clause)) (compile-not! st rel-cons clause)
    (layer-kind? (first clause)) nil
    (contains? entity-table (first clause)) (compile-relation-inline! st cons clause)
    (pred-honeysql-op (first clause)) (compile-pred! st clause)
    (= clauses/op-match (first clause)) (compile-regex-pred! st clause)
    (= :in (first clause)) (compile-in-pred! st clause)
    :else (compile-rel! st rel-cons clause)))

(defn- compile-clauses!
  "Compile `clauses` into `st`, every var already allocated. `cons` holds the
  entity constraints the clauses' own vars are scoped by, `rel-cons` those a
  relationship or a nested :not reads (inside a :not, the outer query's), and
  `correlated` the vars bound outside the :not being compiled. The outer query
  emits every clause's filters before any clause's joins, a :not
  (`per-clause?`) each clause's filters and then its joins: the SQL the
  planner has been measured on."
  [st clauses {:keys [cons rel-cons correlated per-clause?] :or {correlated #{}}}]
  (if per-clause?
    (doseq [c clauses]
      (compile-clause-filters! st c cons correlated)
      (compile-clause-joins! st c cons rel-cons))
    (do
      (doseq [c clauses] (compile-clause-filters! st c cons correlated))
      (doseq [c clauses] (compile-clause-joins! st c cons rel-cons)))))

(defn compile-query
  "Resolved AST -> HoneySQL map. Throws 400 on a field path into an array, 500 on
  internal invariant failures."
  [resolved]
  (let [scope (::qr/scope resolved)
        ;; validate already inferred + attached the var-kinds; reuse it (fall back
        ;; to re-inferring if a caller hands us an AST that skipped validate).
        kinds (or (::ast/var-kinds resolved) (clauses/infer-kinds resolved))
        bare (lead/bare-parts (:where resolved) nil)
        st (doto (new-state scope kinds) (swap! assoc :clauses (:where resolved)
                                                :value-rows (or (::qr/value-rows resolved) {})
                                                :parts (or bare (lead/regex-parts (:where resolved)))
                                                :by-begin? (some? bare)
                                                :checked (lead/checked-vars (:where resolved) nil)
                                                :held (lead/held-spans (:where resolved) nil (::qr/value-rows resolved))))
        constraints (collect-entity-constraints (:where resolved))]
    ;; Pass B: every POSITIVELY-bound var (entity + relationship-introduced) gets
    ;; a table + scope. Vars that appear only inside a :not are existential to the
    ;; subquery and are allocated there by compile-not!, not in the outer query.
    (doseq [v (clauses/positive-binding-vars (:where resolved))]
      (ensure-var! st v constraints))
    ;; each positive entity/layer clause's filters against its var's alias, then
    ;; Pass C: relationship clauses, inline relation source/target, and negation.
    (compile-clauses! st (:where resolved) {:cons constraints :rel-cons constraints})
    (anchor-relations! st (:where resolved))
    (assert-acl-invariant! st)
    (if (clauses/aggregate? resolved)
      ;; aggregate mode: project the distinct-match columns; exec wraps in GROUP BY
      ;; projection FIRST: a group key like a token's surface form joins its text,
      ;; and that alias has to be in :from before distinct-redundant? reads it.
      (let [{:keys [select plan entity-vars]} (aggregate-projection
                                               st (:return resolved)
                                               (:plaid.query.ast/align-entities resolved)
                                               (set (:plaid.query.ast/padded-vars resolved)))
            elide? (distinct-redundant? st entity-vars)
            ;; the elision counted on these, see distinct-redundant?
            _ (when elide?
                (doseq [link (:shorthand-links @st)]
                  (add-where! st (first-link-only st link))))
            select-kw (if elide? :select :select-distinct)]
        (vary-meta (merge {select-kw select :where (into [:and] (:where @st))} (from-clause st))
                   assoc ::aggregate plan))
      (let [absent (or (:plaid.query.ast/padded-vars resolved) #{})
            order-pairs (order-projection st (:order-by resolved) absent)
            select (into (find-select st (:find resolved) absent) (map first) order-pairs)
            directive (mapv second order-pairs)
            hq (cond-> (merge {:select-distinct select
                               :where (into [:and] (:where @st))}
                              (from-clause st))
                 (:limit resolved) (assoc :limit (:limit resolved)))]
        (cond-> hq
          (seq directive) (vary-meta assoc ::order-by directive))))))
