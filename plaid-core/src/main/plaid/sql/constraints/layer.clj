(ns plaid.sql.constraints.layer
  "Layer constraints: rules an app declares on the token, span and relation
  layers it owns, enforced by core inside every write transaction.

  A layer row's `constraints` column holds a JSON object from the declaring
  app's namespace to a list of constraint objects. Core enforces the union of
  every namespace's list. Seven types exist:

    max-in-degree  (relation layer)  a span is the target of at most `max`
                                     relations of the layer
    acyclic        (relation layer)  the layer's relations in a document form
                                     no cycle
    same-ancestor  (relation layer)  the two ends of a relation lie in no
                                     two different tokens of `token-layer`
                                     (an end in none crosses nothing)
    single-span    (span layer)      a token is in at most one span of the
                                     layer
    value-set      (span or relation) a value is in a closed list
    coextensive    (token layer)     a token has the extent of a token of its
                                     parent layer
    single-link    (token layer)     a token is the only token of at most one
                                     vocabulary link

  The audit helpers note every row a transaction writes
  (`plaid.sql.audit-write/*pending*`). At the end of the transaction
  `finish!` checks the constraints those rows could break and classes each
  violation. A row written by an operation on its own kind (a `relation/*`
  op for a relation) is a direct violation, and the transaction is refused
  with 422. Any other violation was caused by a write elsewhere (a sentence
  split, a word merge, a text save, a restore), and core applies the type's
  remedy in the same transaction, as its own audited operation, or refuses
  when the type has none. The remedies only delete rows, except
  single-span's join of values.

  Core reads one metadata family here, provenance (`prov`, `provConfirmed`),
  which Plaid itself owns: an unverified machine value is exempt from
  value-set. So is a value written by an import (an operation group of kind
  `import`), since importers keep off-list values and warn, and a value a
  document copy or a restore from history writes, since those write back
  values already stored."
  (:require [clojure.string :as str]
            [plaid.sql.audit-write :as psaw]
            [plaid.sql.cascade-statistics :as cascade-stats]
            [plaid.sql.common :as psc]
            [plaid.sql.constraints.token :as tc]
            [plaid.sql.crud :as crud]
            [plaid.sql.metadata :as metadata]
            [plaid.sql.operation :as op]
            [plaid.sql.relation :as relation]
            [plaid.sql.span :as span]
            [plaid.sql.token :as token]
            [plaid.server.locks :as locks]
            [taoensso.timbre :as log])
  (:import (clojure.lang ExceptionInfo)
           (java.util UUID)))

;; ============================================================
;; Types and their declarations
;; ============================================================

(declare registry)

(def max-listed
  "The most violations an answer lists. `violation-count` gives the total."
  100)

(def ^:private namespace-pattern #"^[a-z][a-zA-Z0-9]*$")

(def reserved-namespaces
  "Names the constraint routes use for themselves."
  #{"check" "repair"})

(def ^:private max-values 10000)

(defn- u
  "An id as a UUID, whatever shape it came in."
  [x]
  (cond
    (uuid? x) x
    (string? x) (try (UUID/fromString x) (catch IllegalArgumentException _ x))
    :else x))

(defn- stringify-keys [m]
  (into {} (map (fn [[k v]] [(if (keyword? k) (name k) (str k)) v])) m))

(defn- bad [msg]
  (throw (ex-info msg {:code 400})))

(defn- string-list? [x]
  (and (sequential? x) (every? string? x)))

(defn- validate-one
  "The constraint `c` (string keys) checked against the layer it is declared
  on. Throws 400 naming the entry. Returns it with `values` deduplicated."
  [tx kind layer-row i c]
  (let [where (str "Constraint " (inc i))
        t (get c "type")]
    (when-not (string? t)
      (bad (str where " has no type.")))
    (when-not (contains? (:kinds (registry t)) kind)
      (bad (str where ": a " (name kind) " layer cannot carry a " t " constraint"
                (when-not (contains? registry t) " (unknown type)") ".")))
    (when-let [unknown (seq (remove (conj (:params (registry t)) "type") (keys c)))]
      (bad (str where " (" t ") has unknown keys: " (str/join ", " (sort unknown)) ".")))
    ((:validate (registry t)) tx layer-row where c)))

(defn validate-list
  "Check a declared list for the layer `layer-row` of `kind` (:token, :span,
  :relation) and return it with string keys, as it is stored. Throws 400."
  [tx kind layer-row constraints]
  (when-not (sequential? constraints)
    (bad "constraints must be a list."))
  (let [cs (mapv (fn [c]
                   (when-not (map? c) (bad "Each constraint must be an object."))
                   (stringify-keys c))
                 constraints)]
    (when-let [dup (some (fn [[t n]] (when (> n 1) t)) (frequencies (map #(get % "type") cs)))]
      (bad (str "The list names " dup " twice.")))
    (vec (map-indexed (fn [i c] (validate-one tx kind layer-row i c)) cs))))

(defn validate-namespace!
  [ns]
  (when-not (and (string? ns) (re-matches namespace-pattern ns) (not (reserved-namespaces ns)))
    (bad (str "Namespace \"" ns "\" must start with a lowercase letter and hold only letters and digits"
              " (and may not be \"check\" or \"repair\")."))))

(defn normalize-list
  "A list as a client sent it (keyword or string keys), in the stored shape,
  for comparing with what is stored."
  [constraints]
  (when (some? constraints)
    (mapv (fn [c] (if (map? c) (stringify-keys c) c)) constraints)))

;; ============================================================
;; The constrained layers
;; ============================================================

(def table-of
  "The table of the layers of each kind."
  {:token :token_layers :span :span_layers :relation :relation_layers})

(defn- layer-name [tx kind id]
  (:name (psc/q1 tx {:select [:name] :from (table-of kind) :where [:= :id id]})))

(defn parse-constraints
  "The `constraints` column read back, namespaces with no entries left out."
  [s]
  (into {} (filter (fn [[_ v]] (and (sequential? v) (seq v)))) (psc/parse-config s)))

(defn- layer-record [kind row]
  (-> row
      (assoc :kind kind
             :id (u (:id row))
             :constraints (parse-constraints (:constraints row)))
      (update :parent_token_layer_id u)
      (update :span_layer_id u)
      (update :token_layer_id u)
      (update :text_layer_id u)))

(defn- layer-queries
  "The three reads of the constrained layers, restricted by `where` (a clause
  on the layer's `project_id`)."
  [project-clause]
  {:token {:select [:id :name :constraints :parent_token_layer_id :text_layer_id :overlap_mode]
           :from :token_layers
           :where [:and [:<> :constraints "{}"] project-clause]}
   :span {:select [:id :name :constraints :token_layer_id]
          :from :span_layers
          :where [:and [:<> :constraints "{}"] project-clause]}
   :relation {:select [:rl.id :rl.name :rl.constraints :rl.span_layer_id [:sl.token_layer_id :token_layer_id]]
              :from [[:relation_layers :rl]]
              :join [[:span_layers :sl] [:= :sl.id :rl.span_layer_id]]
              :where [:and [:<> :rl.constraints "{}"]
                      (if (= :in (first project-clause))
                        [:in :rl.project_id (nth project-clause 2)]
                        project-clause)]}})

(defn- constrained-layers
  "Every layer carrying a declaration in the projects of `doc-ids`: three
  reads (one per layer table) for up to 4,000 documents."
  [tx doc-ids]
  (->> (partition-all 4000 (distinct doc-ids))
       (mapcat (fn [chunk]
                 (let [qs (layer-queries [:in :project_id {:select [:project_id]
                                                           :from :documents
                                                           :where [:in :id (vec chunk)]}])]
                   (for [kind [:token :span :relation]
                         row (psc/q tx (get qs kind))]
                     (layer-record kind row)))))
       (reduce (fn [m l] (assoc m (:id l) l)) {})
       vals
       (filter (comp seq :constraints))
       vec))

(defn layer-record-by-id
  "One layer of `kind` as the checks read it, or nil."
  [tx kind id]
  (when-let [row (case kind
                   :relation (psc/q1 tx {:select [:rl.id :rl.name :rl.constraints :rl.project_id :rl.span_layer_id
                                                  [:sl.token_layer_id :token_layer_id]]
                                         :from [[:relation_layers :rl]]
                                         :join [[:span_layers :sl] [:= :sl.id :rl.span_layer_id]]
                                         :where [:= :rl.id id]})
                   (psc/fetch-by-id tx (table-of kind) id))]
    (layer-record kind row)))

(defn- instances
  "Each (namespace, constraint) of `layers` as one map."
  [layers]
  (for [l layers
        [ns cs] (sort-by key (:constraints l))
        c cs
        :when (map? c)]
    {:ns ns :type (get c "type") :params c :layer l}))

;; ============================================================
;; Notes: what the transaction wrote
;; ============================================================

(defn- normalize-notes
  "The collector's map keyed by UUID ids, with layer and document ids as
  UUIDs. The audit helpers pass UUIDs nearly always, so a row is rebuilt
  only when one of its ids is a string."
  [notes]
  (persistent!
   (reduce-kv (fn [m [t id] info]
                (let [uid (u id)
                      k [t uid]
                      info (if (and (identical? uid id)
                                    (not (string? (:layer info)))
                                    (not (string? (:doc info))))
                             (assoc info :id uid)
                             (-> info (assoc :id uid) (update :layer u) (update :doc u)))]
                  (if-let [prev (get m k)]
                    (assoc! m k (merge-with (fn [a b]
                                              (cond (map? a) (merge-with into a b)
                                                    (set? a) (into a b)
                                                    :else b))
                                            prev info))
                    (assoc! m k info))))
              (transient {}) notes)))

(defn- notes-of
  "Noted rows of `table` on layer `layer-id`."
  [ctx table layer-id]
  (get-in ctx [:by-table-layer table layer-id]))

(defn- live-with
  "Noted rows of `table` on `layer-id` still present, changed in one of `cats`."
  [ctx table layer-id cats]
  (filter (fn [n] (and (not (:deleted? n)) (some #(seq (get (:kinds n) %)) cats)))
          (notes-of ctx table layer-id)))

(defn- index-notes [notes]
  (reduce (fn [m n] (update-in m [(:table n) (:layer n)] (fnil conj []) n)) {} (vals notes)))

(defn- make-ctx [tx notes & {:as opts}]
  (let [notes (normalize-notes notes)]
    (merge {:tx tx :mode :notes :notes notes :by-table-layer (index-notes notes)} opts)))

(defn- restrict-to-doc
  "The context with only the noted rows of document `doc`."
  [ctx doc]
  (if (= :all (:mode ctx))
    (assoc ctx :only-doc doc)
    (let [notes (into {} (filter (fn [[_ n]] (= doc (:doc n)))) (:notes ctx))]
      (assoc ctx :notes notes :by-table-layer (index-notes notes)))))

(defn- touched?
  "Whether the transaction changed `cat` of the row, by any operation."
  [ctx table id cat]
  (boolean (seq (get-in ctx [:notes [table (u id)] :kinds cat]))))

;; ============================================================
;; Helpers
;; ============================================================

(defn- q-chunks
  "Run `(query-fn chunk)` over `ids` in chunks of 4,000 and concatenate."
  [tx query-fn ids]
  (into [] (mapcat #(psc/q tx (query-fn (vec %)))) (partition-all 4000 (distinct ids))))

(defn- unindexed
  "`col` written `+col`, which keeps SQLite from using an index for a term on
  it. A chunk query that pairs a layer equality with an IN list of ids must
  look the ids up by their own index. Under sampled planner statistics every
  layer looks about 400 rows big, so an IN list longer than that would
  otherwise walk the whole layer."
  [col]
  [:raw (str "+" (name col))])

(defn- in-degree-chunk
  "The relations of layer `lid` into the spans `ch`."
  [lid ch]
  {:select [:id :source_span_id :target_span_id :document_id]
   :from :relations
   :where [:and [:= (unindexed :relation_layer_id) lid] [:in :target_span_id ch]]})

(defn- span-relations-chunk
  "The relations of layer `lid` from or into the spans `ch`."
  [lid ch]
  {:select [:id :document_id] :from :relations
   :where [:and [:= (unindexed :relation_layer_id) lid]
           [:or [:in :source_span_id ch] [:in :target_span_id ch]]]})

(defn- single-span-chunk
  "The spans of layer `lid` on the tokens `ch`."
  [lid ch]
  {:select [:st.token_id :st.span_id :s.document_id]
   :from [[:span_tokens :st]]
   :join [[:spans :s] [:= :s.id :st.span_id]]
   :where [:and [:= (unindexed :s.span_layer_id) lid] [:in :st.token_id ch]]})

(def ^:private single-only
  "A vocab link whose only token is `vlt`'s."
  [:not [:exists {:select [1] :from [[:vocab_link_tokens :o]]
                  :where [:and [:= :o.vocab_link_id :vlt.vocab_link_id]
                          [:<> :o.token_id :vlt.token_id]]}]])

(defn- single-link-chunk
  "The single-token vocab links on the tokens `ch` of token layer `lid`."
  [lid ch]
  {:select [:vlt.token_id :vlt.vocab_link_id :t.document_id]
   :from [[:vocab_link_tokens :vlt]]
   :join [[:tokens :t] [:= :t.id :vlt.token_id]]
   :where [:and [:in :vlt.token_id ch] [:= (unindexed :t.token_layer_id) lid] single-only]})

(defn- doc-clause
  "A `document_id` filter for `col` when the check is restricted to one document."
  [ctx col]
  (when-let [d (:only-doc ctx)] [:= col d]))

(defn- where-and [& clauses]
  (let [cs (remove nil? clauses)]
    (if (= 1 (count cs)) (first cs) (into [:and] cs))))

(defn- violation
  [{:keys [ns type layer params]} doc at ids & {:as extra}]
  (merge {:ns ns :type type :layer layer :params params :document (u doc) :at (some-> at u)
          :ids (vec (sort-by str (distinct (map u (seq ids)))))}
         extra))

(defn- read-value [s]
  (when (some? s)
    (try (psc/read-json s) (catch Exception _ s))))

;; ============================================================
;; max-in-degree
;; ============================================================

(defn- validate-max-in-degree [_tx _layer-row where c]
  (let [m (get c "max")]
    (when-not (and (integer? m) (>= m 1))
      (bad (str where " (max-in-degree) needs max, an integer of at least 1.")))
    c))

(defn- phrase-max-in-degree [_tx {:keys [params] :as v} ln _q]
  (str "A span is the target of " (:count v) " relations in " ln
       " (at most " (get params "max") " " (if (= 1 (get params "max")) "is" "are") " allowed)."))

(declare import-groups import-set-ids)

(defn- reproduced-ids
  "The ids among the noted rows `notes` that only an import, a copy or a
  restore wrote in this transaction: every group noted under `group-keys`
  is of kind import, or is `:reproduced`."
  [tx notes group-keys]
  (let [groups-of (fn [n] (mapcat #(get n %) group-keys))
        imports (import-groups tx (mapcat groups-of notes))]
    (set (keep (fn [n]
                 (let [gs (groups-of n)]
                   (when (and (seq gs)
                              (every? #(or (= :reproduced %) (and % (contains? imports (u %)))) gs))
                     (u (:id n)))))
               notes))))

(defn- ends-key
  "A relation's endpoints, off a row or an audit image."
  [m]
  [(str (:source_span_id m)) (str (:target_span_id m))])

(defn- check-max-in-degree
  "A span is the target of at most `max` relations of the layer. As for a
  value list, a relation an import, a copy or a restore wrote (its endpoints
  as that write left them) is exempt: a span such a write gave a second
  head keeps it. A person's write is refused when it leaves a span over
  `max` with more heads than it had before the transaction, or with more
  than `max` heads that people wrote (read by their ends, as a declaration
  reads them). So replacing one of the heads an import gave a span is
  taken (H35-CORE-4), and adding one, or replacing all of them with
  people's, is not. A declaration counts only the relations people wrote."
  [{:keys [tx mode] :as ctx} {:keys [layer params] :as c}]
  (let [lid (:id layer)
        mx (get params "max")
        all? (= :all mode)
        noted (when-not all? (notes-of ctx "relations" lid))
        exempt (when-not all?
                 (reproduced-ids tx (remove :deleted? noted) [:edge-groups]))
        rows (if all?
               (psc/q tx {:select [:id :source_span_id :target_span_id :value :document_id]
                          :from :relations
                          :where (where-and [:= :relation_layer_id lid]
                                            (doc-clause ctx :document_id)
                                            [:in :target_span_id {:select [:target_span_id]
                                                                  :from :relations
                                                                  :where (where-and [:= :relation_layer_id lid]
                                                                                    (doc-clause ctx :document_id))
                                                                  :group-by [:target_span_id]
                                                                  :having [:> [:count :*] mx]}])})
               (let [cands (->> (live-with ctx "relations" lid [:edge])
                                (remove #(exempt (u (:id %))))
                                (map :id))]
                 (when (seq cands)
                   (let [targets (map :target_span_id
                                      (q-chunks tx (fn [ch] {:select [:target_span_id] :from :relations
                                                             :where [:in :id ch]})
                                                cands))]
                     (q-chunks tx (partial in-degree-chunk lid) targets)))))
        over (filter (fn [[_ rs]] (> (count rs) mx)) (group-by (comp u :target_span_id) rows))
        ;; A declaration counts only the relations people wrote: a span an
        ;; import, a copy or a restore gave its extra heads keeps them.
        imported (if (and all? (seq over))
                   ;; By the ends only: a relabel of an imported head
                   ;; leaves it imported (REV-FX-CORE F3).
                   (import-set-ids tx :relations (mapcat second over) :key-of ends-key)
                   #{})
        note-of (into {} (map (fn [n] [(u (:id n)) n])) noted)
        pre-target (fn [n] (some-> (get-in n [:pre :target_span_id]) u))
        ;; How many heads the span had before the transaction: those it has
        ;; now, less the ones a person's write in it brought, plus the ones
        ;; the transaction deleted or moved away. A write left unnoted makes
        ;; the count smaller, so the write is refused as before.
        before (fn [t rs]
                 (let [ids (set (map (comp u :id) rs))
                       brought (count (filter (fn [r]
                                                (let [id (u (:id r))
                                                      n (note-of id)]
                                                  (and n (not (exempt id)) (not= t (pre-target n)))))
                                              rs))
                       gone (count (filter (fn [n] (and (= t (pre-target n))
                                                        (or (:deleted? n) (not (ids (u (:id n)))))))
                                           noted))]
                   (+ (- (count rs) brought) gone)))
        ;; The heads people wrote, by their ends as a declaration reads
        ;; them: a relation whose ends this transaction set is the import's
        ;; only when an import, a copy or a restore set them, and any other
        ;; is read from the log.
        edge-noted (set (keep (fn [n] (when (seq (get-in n [:kinds :edge])) (u (:id n)))) noted))
        people (fn [rs]
                 (let [imp (into (set exempt)
                                 (import-set-ids tx :relations (remove #(edge-noted (u (:id %))) rs)
                                                 :key-of ends-key))]
                   (count (remove #(imp (u (:id %))) rs))))]
    (for [[t rs] over
          :when (if all?
                  (> (count (remove #(imported (u (:id %))) rs)) mx)
                  (or (> (count rs) (before t rs))
                      (> (people rs) mx)))]
      (violation c (:document_id (first rs)) t (map :id rs) :count (count rs)))))

;; ============================================================
;; acyclic
;; ============================================================

(defn- validate-acyclic [_tx _layer-row where c]
  (when (and (contains? c "self-loops") (not (boolean? (get c "self-loops"))))
    (bad (str where " (acyclic): self-loops must be true or false.")))
  (when (and (contains? c "except-values") (not (string-list? (get c "except-values"))))
    (bad (str where " (acyclic): except-values must be a list of strings.")))
  c)

(defn- phrase-acyclic [_tx _v ln _q]
  (str "Relations in " ln " form a cycle."))

(defn- path-ids
  "The edge ids of a path from `from` to `to` among `edges`, or nil."
  [edges from to]
  (let [adj (group-by :s edges)]
    (loop [queue (conj clojure.lang.PersistentQueue/EMPTY from)
           via {from nil}]
      (when-let [n (peek queue)]
        (if (= n to)
          (loop [n to acc ()]
            (if-let [e (get via n)]
              (recur (:s e) (conj acc (:id e)))
              (vec acc)))
          (let [next-edges (remove #(contains? via (:t %)) (get adj n))]
            (recur (into (pop queue) (map :t next-edges))
                   (reduce (fn [m e] (if (contains? m (:t e)) m (assoc m (:t e) e))) via next-edges))))))))

(defn- relation-edges
  "The edges of layer `lid` in document `doc` that count for acyclic."
  [tx lid doc excepted?]
  (->> (psc/q tx {:select [:id :source_span_id :target_span_id :value]
                  :from :relations
                  :where [:and [:= :relation_layer_id lid] [:= :document_id doc]]})
       (keep (fn [r]
               (let [s (u (:source_span_id r)) t (u (:target_span_id r))]
                 (when (and (not= s t) (not (excepted? (read-value (:value r)))))
                   {:id (u (:id r)) :s s :t t}))))
       vec))

(defn- reaches?
  "Whether span `from` reaches span `to` along the counted edges of layer `lid`."
  [tx lid excepted-json from to]
  (let [ex (vec excepted-json)
        sql (str "WITH RECURSIVE reach(span) AS (SELECT ?"
                 " UNION SELECT r.target_span_id FROM relations r JOIN reach ON r.source_span_id = reach.span"
                 " WHERE r.relation_layer_id = ? AND r.source_span_id <> r.target_span_id"
                 (when (seq ex)
                   (str " AND (r.value IS NULL OR r.value NOT IN (" (str/join "," (repeat (count ex) "?")) "))"))
                 ") SELECT 1 AS hit FROM reach WHERE span = ? LIMIT 1")]
    (some? (psc/q1 tx (-> [sql (str from) (str lid)] (into ex) (conj (str to)))))))

(defn- components
  "Each node's strongly connected component among `edges` ({:s :t}), as a
  map of node to component number. Tarjan's algorithm, iterative, so it is
  linear in the edges and holds no stack frame per node."
  [edges]
  (let [adj (group-by :s edges)
        index (java.util.HashMap.)
        low (java.util.HashMap.)
        on-stack (java.util.HashSet.)
        stack (java.util.ArrayDeque.)
        comp (java.util.HashMap.)
        counter (long-array 2)]
    (doseq [root (distinct (map :s edges))
            :when (not (.containsKey index root))]
      (let [work (java.util.ArrayDeque.)
            visit! (fn [v]
                     (.put index v (aget counter 0))
                     (.put low v (aget counter 0))
                     (aset counter 0 (inc (aget counter 0)))
                     (.push stack v)
                     (.add on-stack v)
                     (.push work (object-array [v (seq (get adj v))])))]
        (visit! root)
        (while (not (.isEmpty work))
          (let [^objects top (.peek work)
                v (aget top 0)]
            (if-let [e (first (aget top 1))]
              (let [w (:t e)]
                (aset top 1 (next (aget top 1)))
                (cond
                  (not (.containsKey index w)) (visit! w)
                  (.contains on-stack w) (.put low v (min (.get low v) (.get index w)))))
              (do
                (.pop work)
                (when-let [^objects parent (.peek work)]
                  (let [p (aget parent 0)]
                    (.put low p (min (.get low p) (.get low v)))))
                (when (= (.get low v) (.get index v))
                  (loop []
                    (let [w (.pop stack)]
                      (.remove on-stack w)
                      (.put comp w (aget counter 1))
                      (when-not (= w v) (recur))))
                  (aset counter 1 (inc (aget counter 1))))))))))
    (into {} comp)))

(defn- on-cycles
  "The edges among `edges` ({:id :s :t}, no self-loops) that lie on a cycle
  and that `flag?` takes, each as `{:id :ids}`, `ids` being a cycle through
  it. An edge on a cycle already reported is left out, and past the first
  hundred cycles an edge stands for its own, which is all a refusal lists."
  [edges flag?]
  (let [comp (components edges)
        cyclic (filter (fn [e] (= (get comp (:s e)) (get comp (:t e)))) edges)
        by-comp (group-by #(get comp (:s %)) cyclic)]
    (loop [es (filter flag? cyclic) covered #{} n 0 out []]
      (if-let [e (first es)]
        (if (contains? covered (:id e))
          (recur (rest es) covered n out)
          (let [ids (if (< n 100)
                      (conj (or (path-ids (by-comp (get comp (:s e))) (:t e) (:s e)) []) (:id e))
                      [(:id e)])]
            (recur (rest es) (into covered ids) (inc n) (conj out {:id (:id e) :ids ids}))))
        out))))

(defn- check-acyclic
  "No cycle among the relations of the layer, but through a value in
  `except-values`, and no self-loop unless `self-loops`. As for a value
  list, a relation an import, a copy or a restore wrote is exempt (its
  endpoints and value as that write left them): a cycle it closes stands,
  and one a person's write closes is refused. A declaration refuses a cycle
  made only of relations people wrote."
  [{:keys [tx mode] :as ctx} {:keys [layer params] :as c}]
  (let [lid (:id layer)
        self-ok? (true? (get params "self-loops"))
        except (set (get params "except-values"))
        excepted? (fn [v] (and (string? v) (contains? except v)))
        excepted-json (map psc/write-json except)
        self-loop? (fn [r] (and (= (str (:source_span_id r)) (str (:target_span_id r)))
                                (not self-ok?)
                                (not (excepted? (read-value (:value r))))))
        counted? (fn [r] (and (not= (str (:source_span_id r)) (str (:target_span_id r)))
                              (not (excepted? (read-value (:value r))))))
        ->edge (fn [r] {:id (u (:id r)) :s (u (:source_span_id r)) :t (u (:target_span_id r))})
        cycle-violations (fn [doc cycles]
                           (->> cycles
                                (map set)
                                distinct
                                (map #(violation c doc nil %))))]
    (if (= :all mode)
      (let [rows (psc/q tx {:select [:id :source_span_id :target_span_id :value :document_id]
                            :from :relations
                            :where (where-and [:= :relation_layer_id lid] (doc-clause ctx :document_id))})
            loops (filter self-loop? rows)
            by-doc (group-by (comp u :document_id) (filter counted? rows))
            ;; Only relations on a cycle can matter, so only theirs are read
            ;; from the log.
            cyclic-ids (set (mapcat (fn [[_ rs]]
                                      (let [edges (map ->edge rs)
                                            comp (components edges)]
                                        (keep (fn [e] (when (= (get comp (:s e)) (get comp (:t e))) (:id e))) edges)))
                                    by-doc))
            imported (if (or (seq loops) (seq cyclic-ids))
                       (import-set-ids tx :relations
                                       (concat loops (filter #(cyclic-ids (u (:id %))) rows))
                                       ;; By the ends and whether the value is
                                       ;; counted: a relabel between counted
                                       ;; values keeps an imported relation
                                       ;; imported, as the write check lets it.
                                       :key-of (fn [m] (conj (ends-key m) (excepted? (read-value (:value m))))))
                       #{})]
        ;; A declaration refuses a cycle made only of relations people
        ;; wrote: one an import, a copy or a restore had a part in stands.
        (concat
         (for [r loops :when (not (imported (u (:id r))))]
           (violation c (:document_id r) (:source_span_id r) [(:id r)]))
         (mapcat (fn [[doc rs]]
                   (cycle-violations doc (map :ids (on-cycles (map ->edge (remove #(imported (u (:id %))) rs))
                                                              any?))))
                 by-doc)))
      (let [cands (live-with ctx "relations" lid [:edge :value])
            exempt (reproduced-ids tx cands [:edge-groups :value-groups])
            checked (remove #(exempt (u (:id %))) cands)
            note-of (into {} (map (fn [n] [(u (:id n)) n])) checked)
            ;; Only a write that can close a cycle is checked: one that made
            ;; the relation or moved its ends, or moved its value from an
            ;; excepted one to a counted one. A relabel between counted
            ;; values, or a provenance stamp (an Accept), on a relation that
            ;; already lies on a stored cycle is not refused (REV-FX-CORE F2).
            can-close? (fn [r]
                         (let [n (note-of (u (:id r)))
                               pre (:pre n)]
                           (or (nil? pre)
                               (seq (get-in n [:kinds :edge]))
                               (and (excepted? (read-value (:value pre)))
                                    (not (excepted? (read-value (:value r))))))))]
        (when (seq checked)
          (let [rows (filter can-close?
                             (q-chunks tx (fn [ch] {:select [:id :source_span_id :target_span_id :value :document_id]
                                                    :from :relations :where [:in :id ch]})
                                       (map :id checked)))]
            (mapcat
             (fn [[doc rs]]
               (let [counted (filter counted? rs)]
                 (concat
                  (for [r rs :when (self-loop? r)]
                    (violation c doc (:source_span_id r) [(:id r)]))
                  (if (> (count counted) 50)
                    (let [ids (set (map (comp u :id) counted))]
                      (cycle-violations doc (map :ids (on-cycles (relation-edges tx lid doc excepted?)
                                                                 #(contains? ids (:id %))))))
                    (let [edges (delay (relation-edges tx lid doc excepted?))]
                      (cycle-violations
                       doc
                       (for [r counted
                             :let [s (u (:source_span_id r)) t (u (:target_span_id r))]
                             :when (reaches? tx lid excepted-json t s)]
                         (conj (or (path-ids @edges t s) []) (u (:id r))))))))))
             (group-by (comp u :document_id) rows))))))))

;; ============================================================
;; same-ancestor
;; ============================================================

(defn- validate-same-ancestor [tx layer-row where c]
  (let [tl-id (u (get c "token-layer"))
        ancestor (when (uuid? tl-id) (psc/fetch-by-id tx :token_layers tl-id))
        own-tl (when-let [sl (psc/fetch-by-id tx :span_layers (:span_layer_id layer-row))]
                 (psc/fetch-by-id tx :token_layers (:token_layer_id sl)))]
    ;; One answer for an id that names no token layer and one on another
    ;; text layer, which may be another project's (ACL9-2).
    (when-not (and ancestor (= (str (:text_layer_id ancestor)) (str (:text_layer_id own-tl))))
      (bad (str where " (same-ancestor) needs token-layer, the id of a token layer on the text layer "
                "this relation layer's spans are on.")))
    (when-not (#{"partitioning" "non-overlapping"} (:overlap_mode ancestor))
      (bad (str where " (same-ancestor): token layer " tl-id
                " must be partitioning or non-overlapping.")))
    (assoc c "token-layer" (str tl-id))))

(defn- phrase-same-ancestor [tx {:keys [params]} ln q]
  (str "A relation in " ln " connects spans that are not in one "
       (q (layer-name tx :token (u (get params "token-layer")))) "."))

(defn- places
  "Span id -> place (the smallest begin of its tokens) for `span-ids`."
  [tx span-ids]
  (into {}
        (map (fn [r] [(u (:span_id r)) (:place r)]))
        (q-chunks tx (fn [ch] {:select [:st.span_id [[:min :t.begin] :place]]
                               :from [[:span_tokens :st]]
                               :join [[:tokens :t] [:= :t.id :st.token_id]]
                               :where [:in :st.span_id ch]
                               :group-by [:st.span_id]})
                  span-ids)))

(defn- crossing
  "The relations among `rels` whose two places are in two different tokens.
  An end in no token (or a span with no tokens, which has no place) has
  nothing to cross: a document whose sentences are all deleted keeps its
  relations, and a relation is judged again when tokens come back over it."
  [anc place-of rels]
  (filter (fn [r]
            (let [a (anc (place-of (u (:source_span_id r))))
                  b (anc (place-of (u (:target_span_id r))))]
              (and (some? a) (some? b) (not= a b))))
          rels))

(def ^:private crossing-sql
  "The relations of a layer in one document whose two places are in two
  different tokens of the ancestor layer (an end in none crosses nothing,
  as in `crossing`), worked out in SQLite: the layer's relations
  in the document by their index, each end's place (the smallest begin of
  its span's tokens) by an index seek, then the nearest ancestor token
  starting at or before each place by an index seek, and whether it reaches
  past the place. A zero-width ancestor is passed over: it holds no place,
  and at the begin of a real one (a non-overlapping layer allows both) it
  would hide it, so a crossing read as an end in no token. Passing over
  only zero-width tokens keeps the seek to the one row before them, where
  asking for `end_ > place` would walk back over every earlier token when
  the place is in a gap. Both steps are materialized once and every lookup is a
  correlated seek from one relation, so no plan joins two whole sets.
  Joining a materialized set of spans let SQLite, with statistics from a
  tiny document, scan 50,000 spans per relation: 100 s on the nightly
  (37213142098). Only the violations leave the database."
  (let [place (fn [end] (str "(SELECT min(t.begin) FROM span_tokens st JOIN tokens t ON t.id = st.token_id"
                             " WHERE st.span_id = r." end ")"))
        anc (fn [p] (str "(SELECT CASE WHEN a.end_ > e." p " THEN a.id END FROM tokens a"
                         " WHERE a.token_layer_id = ? AND a.document_id = ? AND a.begin <= e." p
                         " AND a.end_ > a.begin"
                         " ORDER BY a.begin DESC LIMIT 1)"))]
    (str "WITH e AS MATERIALIZED ("
         " SELECT r.id AS id, " (place "source_span_id") " AS sp, " (place "target_span_id") " AS tp"
         " FROM relations r INDEXED BY idx_relations_layer_doc"
         " WHERE r.relation_layer_id = ? AND r.document_id = ?),"
         " x AS MATERIALIZED (SELECT e.id AS id, " (anc "sp") " AS sa, " (anc "tp") " AS ta FROM e)"
         " SELECT id FROM x WHERE sa <> ta")))

(defn- crossing-in-sql [tx lid _sl al doc]
  (psc/q tx [crossing-sql (str lid) (str doc) (str al) (str doc) (str al) (str doc)]))

(defn- check-same-ancestor [{:keys [tx mode] :as ctx} {:keys [layer params] :as c}]
  (let [lid (:id layer)
        sl (:span_layer_id layer)
        tl (:token_layer_id layer)
        al (u (get params "token-layer"))
        whole (fn [doc]
                (map #(violation c doc nil [(:id %)]) (crossing-in-sql tx lid sl al doc)))]
    (if (= :all mode)
      (mapcat whole (if-let [d (:only-doc ctx)]
                      [d]
                      (map (comp u :document_id)
                           (psc/q tx {:select-distinct [:document_id] :from :relations
                                      :where [:= :relation_layer_id lid]}))))
      (let [token-docs (set (concat
                             (keep (fn [n] (when (or (:deleted? n) (seq (get-in n [:kinds :extent]))) (:doc n)))
                                   (notes-of ctx "tokens" al))
                             (when (not= al tl)
                               (keep (fn [n] (when (or (:deleted? n) (seq (get-in n [:kinds :extent]))) (:doc n)))
                                     (notes-of ctx "tokens" tl)))))
            ;; A span that was there before and moved to other tokens: its
            ;; relations are checked one by one. A new span has none yet (one
            ;; made for it is noted as a relation write), and a deleted one
            ;; took its relations with it.
            moved (keep (fn [n] (when (and (not (:deleted? n)) (some? (:pre n))
                                           (seq (get-in n [:kinds :tokens])))
                                  (:id n)))
                        (notes-of ctx "spans" sl))
            moved-rels (when (seq moved)
                         (q-chunks tx (partial span-relations-chunk lid) moved))
            rel-cands (->> (concat (live-with ctx "relations" lid [:edge])
                                   (map (fn [r] {:id (u (:id r)) :doc (u (:document_id r))}) moved-rels))
                           (remove #(token-docs (:doc %)))
                           (group-by :doc))]
        (concat
         (mapcat whole token-docs)
         (mapcat (fn [[doc ns]]
                   (let [rels (q-chunks tx (fn [ch] {:select [:id :source_span_id :target_span_id]
                                                     :from :relations :where [:in :id ch]})
                                        (distinct (map :id ns)))
                         place-of (places tx (mapcat (juxt :source_span_id :target_span_id) rels))
                         anc-rows (fn [place]
                                    (when (some? place)
                                      (psc/q1 tx {:select [:begin :end_] :from :tokens
                                                  :where [:and [:= :token_layer_id al] [:= :document_id doc]
                                                          [:<= :begin place]
                                                          ;; As in crossing-sql.
                                                          [:> :end_ :begin]]
                                                  :order-by [[:begin :desc]]
                                                  :limit 1})))
                         anc (fn [place]
                               (when-let [r (anc-rows place)]
                                 (when (< place (:end_ r)) (:begin r))))]
                     (map #(violation c doc nil [(:id %)]) (crossing anc place-of rels))))
                 rel-cands))))))

;; ============================================================
;; single-span
;; ============================================================

(defn- validate-single-span [_tx _layer-row where c]
  (when (and (contains? c "join-with") (not (string? (get c "join-with"))))
    (bad (str where " (single-span): join-with must be a string.")))
  c)

(defn- phrase-single-span [_tx v ln _q]
  (str "A token has " (count (:ids v)) " values in " ln " (at most 1 is allowed)."))

(defn- check-single-span [{:keys [tx mode] :as ctx} {:keys [layer] :as c}]
  (let [lid (:id layer)
        rows (if (= :all mode)
               (psc/q tx {:select [:st.token_id :st.span_id :s.document_id]
                          :from [[:span_tokens :st]]
                          :join [[:spans :s] [:= :s.id :st.span_id]]
                          :where (where-and [:= :s.span_layer_id lid]
                                            (doc-clause ctx :s.document_id)
                                            [:in :st.token_id {:select [:st2.token_id]
                                                               :from [[:span_tokens :st2]]
                                                               :join [[:spans :s2] [:= :s2.id :st2.span_id]]
                                                               :where (where-and [:= :s2.span_layer_id lid]
                                                                                 (doc-clause ctx :s2.document_id))
                                                               :group-by [:st2.token_id]
                                                               :having [:> [:count :*] 1]}])})
               (let [cands (map :id (live-with ctx "spans" lid [:tokens]))]
                 (when (seq cands)
                   (let [tokens (map :token_id (q-chunks tx (fn [ch] {:select [:token_id] :from :span_tokens
                                                                      :where [:in :span_id ch]})
                                                         cands))]
                     (q-chunks tx (partial single-span-chunk lid) tokens)))))]
    (for [[t rs] (group-by (comp u :token_id) rows)
          :when (> (count (distinct (map :span_id rs))) 1)]
      (violation c (:document_id (first rs)) t (map :span_id rs)))))

;; ============================================================
;; value-set
;; ============================================================

(defn- validate-value-set [_tx _layer-row where c]
  (let [values (get c "values")
        delimiters (get c "delimiters" "")
        parts (get c "parts" "all")]
    (when-not (and (string-list? values) (every? #(not (str/blank? %)) values))
      (bad (str where " (value-set) needs values, a list of non-empty strings.")))
    (when (> (count values) max-values)
      (bad (str where " (value-set) lists more than " max-values " values.")))
    (when-not (and (string? delimiters) (not (re-find #"\s" delimiters)))
      (bad (str where " (value-set): delimiters must be a string with no whitespace.")))
    (when-not (#{"all" "first"} parts)
      (bad (str where " (value-set): parts must be \"all\" or \"first\".")))
    (assoc c "values" (vec (distinct values)))))

(defn- phrase-value-set [_tx v ln q]
  (let [value (:value v)
        parts (:parts v)]
    (cond
      (not (string? value)) (str "A value in " ln " is not text, and only listed values are allowed.")
      (or (empty? parts) (= [value] parts)) (str (q value) " is not in the list of values for " ln ".")
      :else (str (q value) " is not allowed in " ln ": "
                 (str/join ", " (map q parts))
                 (if (= 1 (count parts)) " is" " are") " not in its list of values."))))

(def ^:private js-space
  "What JavaScript's String.prototype.trim trims: Unicode White_Space (the
  space separators, tab, line tabulation, form feed and the line
  terminators) and the byte order mark. Not U+0085 or U+180E, and not
  U+001C to U+001F, which Java's isWhitespace counts. The apps trim with
  JavaScript, so a value they read as listed is read so here too."
  "[\\t\\n\\u000B\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]")

(def ^:private js-trim-re (re-pattern (str "^" js-space "+|" js-space "+$")))

(defn- js-trim [^String s] (str/replace s js-trim-re ""))

(defn- js-blank? [^String s] (= "" (js-trim s)))

(defn- split-parts
  "`v` split on every code point of `delimiters`, empty parts kept."
  [^String v ^String delimiters]
  (if (empty? delimiters)
    [v]
    (let [ds (set (iterator-seq (.iterator (.boxed (.codePoints delimiters)))))
          sb (StringBuilder.)
          out (java.util.ArrayList.)]
      (doseq [cp (iterator-seq (.iterator (.boxed (.codePoints v))))]
        (if (contains? ds cp)
          (do (.add out (str sb)) (.setLength sb 0))
          (.appendCodePoint sb (int cp))))
      (.add out (str sb))
      (vec out))))

(defn- value-checker
  "A function from a stored value to nil (allowed) or the parts not in the set."
  [params]
  (let [delimiters (get params "delimiters" "")
        first? (= "first" (get params "parts" "all"))
        allowed (if first?
                  (set (map #(js-trim (first (split-parts % delimiters))) (get params "values")))
                  (set (get params "values")))]
    (fn [v]
      (cond
        (nil? v) nil
        (not (string? v)) {:parts []}
        (js-blank? v) nil
        first? (let [p (js-trim (first (split-parts v delimiters)))]
                 (when-not (contains? allowed p) {:parts [p]}))
        :else (let [bad (vec (keep (fn [p] (let [p (js-trim p)]
                                             (when-not (and (seq p) (contains? allowed p)) p)))
                                   (split-parts v delimiters)))]
                (when (seq bad) {:parts bad}))))))

(def ^:private provenance-keys
  "The provenance convention's keys, the one metadata family Plaid owns."
  ["prov" "provSource" "provConfirmed" "provProb" "provDetail"])

(defn- machine-unverified?
  "Whether metadata map `m` marks an unverified machine value: `prov`
  present and not \"contributed\", and no `provConfirmed: true`."
  [m]
  (let [prov (get m "prov")]
    (and (some? prov) (not= "contributed" prov) (not (true? (get m "provConfirmed"))))))

(defn- machine-unverified-ids
  "The ids among `ids` whose metadata marks an unverified machine value
  (`machine-unverified?`)."
  [tx entity-type ids]
  (let [rows (q-chunks tx (fn [ch] {:select [:entity_id :key :value]
                                    :from :entity_metadata
                                    :where [:and [:= :entity_type entity-type]
                                            [:in :entity_id ch]
                                            [:in :key ["prov" "provConfirmed"]]]})
                       ids)]
    (->> (group-by (comp u :entity_id) rows)
         (keep (fn [[id rs]]
                 (when (machine-unverified? (into {} (map (fn [r] [(:key r) (read-value (:value r))])) rs))
                   id)))
         set)))

(defn- import-groups
  "The ids among `group-ids` of operation groups of kind import."
  [tx group-ids]
  (let [ids (remove #(or (nil? %) (keyword? %)) group-ids)]
    (if (empty? ids)
      #{}
      (set (map (comp u :id)
                (q-chunks tx (fn [ch] {:select [:id] :from :operation_groups
                                       :where [:and [:in :id ch] [:= :kind "import"]]})
                          ids))))))

(defn- value-history-chunk
  "The audit rows of the rows `ch` of `table`, newest first, with the kind of
  group and the type of operation that wrote each. Read by target through
  `idx_audit_writes_target`, which covers spans and relations for this."
  [table ch]
  {:select [:aw.target_id :aw.post_image :og.kind :o.op_type]
   :from [[:audit_writes :aw]]
   :join [[:operations :o] [:= :o.id :aw.op_id]]
   :left-join [[:operation_groups :og] [:= :og.id :o.group_id]]
   :where [:and [:= :aw.target_table (name table)]
           [:in :aw.target_id (mapv str ch)]]
   :order-by [[:aw.ts :desc] [:aw.seq :desc]]})

(defn- import-set-ids
  "The ids among `rows` (id, value as stored, document) whose current value
  was set by a write in an operation group of kind import, or by a copy or a
  restore, read from the audit log: the oldest write of the newest run of
  writes that left the value as it is. A row with no audit row at all was
  made by the group that created its document and has not changed since
  (`plaid.sql.audit-write`, \"Lazy rows\"), so the operation that created
  the document set its value. `key-of` reads what counts as the
  value off a row and off an audit image (the value, read from its JSON text
  by default: an image from a core before 2026-10-09 holds the text with
  `\\u` escapes where the row holds the letters)."
  [tx table rows & {:keys [key-of] :or {key-of (comp read-value :value)}}]
  (let [current (into {} (map (fn [r] [(u (:id r)) (key-of r)])) rows)
        audit (q-chunks tx (partial value-history-chunk table) (keys current))
        by-id (group-by (comp u :target_id) audit)
        unrecorded (remove #(contains? by-id (u (:id %))) rows)
        creators (when (seq unrecorded)
                   (psaw/document-creators tx (distinct (map (comp str u :document_id) unrecorded))))
        exempt? (fn [setter] (or (= "import" (:kind setter))
                                 (contains? psaw/reproducing-op-types
                                            (some-> (:op_type setter) keyword))))]
    (into (set (keep (fn [r] (when (exempt? (get creators (str (u (:document_id r))))) (u (:id r))))
                     unrecorded))
          (keep (fn [[id rs]]
                  (let [cur (get current id)
                        run (take-while (fn [r] (when-let [img (some-> (:post_image r) psc/read-json)]
                                                  (= cur (key-of img))))
                                        rs)]
                    (when (exempt? (last run))
                      id))))
          by-id)))

(defn- check-value-set [{:keys [tx mode] :as ctx} {:keys [layer params] :as c}]
  (let [lid (:id layer)
        [table layer-col entity-type] (if (= :span (:kind layer))
                                        [:spans :span_layer_id "span"]
                                        [:relations :relation_layer_id "relation"])
        problem (value-checker params)
        cands (when-not (= :all mode) (live-with ctx (name table) lid [:value]))
        rows (if (= :all mode)
               (psc/q tx {:select [:id :value :document_id] :from table
                          :where (where-and [:= layer-col lid] (doc-clause ctx :document_id))})
               (when (seq cands)
                 (q-chunks tx (fn [ch] {:select [:id :value :document_id] :from table :where [:in :id ch]})
                           (map :id cands))))
        failing (keep (fn [r] (when-let [p (problem (read-value (:value r)))] (assoc r :problem p))) rows)]
    (when (seq failing)
      (let [machine (machine-unverified-ids tx entity-type (map :id failing))
            imported (if (= :all mode)
                       (import-set-ids tx table failing)
                       (reproduced-ids tx cands [:value-groups]))]
        (for [r failing
              :let [id (u (:id r))]
              :when (not (or (machine id) (imported id)))]
          (violation c (:document_id r) id [id]
                     :value (read-value (:value r))
                     :parts (get-in r [:problem :parts])))))))

;; ============================================================
;; coextensive
;; ============================================================

(defn- validate-coextensive [_tx layer-row where c]
  (when-not (:parent_token_layer_id layer-row)
    (bad (str where " (coextensive): the layer has no parent token layer.")))
  c)

(defn- phrase-coextensive [tx {:keys [layer]} ln q]
  (str "A token of " ln " does not have the extent of any token of "
       (q (layer-name tx :token (:parent_token_layer_id layer))) "."))

(defn- orphans-whole
  "Tokens of layer `child` with no token of `parent` of the same extent, in
  every document or in `doc`."
  [tx child parent doc]
  (psc/q tx {:select [:c.id :c.document_id :c.begin :c.end_]
             :from [[:tokens :c]]
             :where (where-and [:= :c.token_layer_id child]
                               (when doc [:= :c.document_id doc])
                               [:not [:exists {:select [1] :from [[:tokens :p]]
                                               :where [:and [:= :p.token_layer_id parent]
                                                       [:= :p.document_id :c.document_id]
                                                       [:= :p.begin :c.begin]
                                                       [:= :p.end_ :c.end_]]}]])}))

(defn- check-coextensive [{:keys [tx mode] :as ctx} {:keys [layer] :as c}]
  (let [child (:id layer)
        parent (:parent_token_layer_id layer)
        ->v (fn [r] (violation c (:document_id r) (:id r) [(:id r)]))]
    (if (= :all mode)
      (map ->v (orphans-whole tx child parent (:only-doc ctx)))
      (let [children (group-by :doc (live-with ctx "tokens" child [:extent]))
            parents (group-by :doc (filter (fn [n] (or (:deleted? n) (seq (get-in n [:kinds :extent]))))
                                           (notes-of ctx "tokens" parent)))]
        (mapcat
         (fn [doc]
           (let [ps (get parents doc)]
             (map ->v
                  (if (> (count ps) 1000)
                    (orphans-whole tx child parent doc)
                    (let [pre-begins (keep (comp :begin :pre) ps)
                          cands (concat
                                 (q-chunks tx (fn [ch] {:select [:id :document_id :begin :end_] :from :tokens
                                                        :where [:in :id ch]})
                                           (map :id (get children doc)))
                                 (q-chunks tx (fn [ch] {:select [:id :document_id :begin :end_] :from :tokens
                                                        :where [:and [:= :token_layer_id child]
                                                                [:= :document_id doc] [:in :begin ch]]})
                                           pre-begins))
                          extents (set (map (juxt :begin :end_)
                                            (q-chunks tx (fn [ch] {:select [:begin :end_] :from :tokens
                                                                   :where [:and [:= :token_layer_id parent]
                                                                           [:= :document_id doc] [:in :begin ch]]})
                                                      (map :begin cands))))]
                      (->> cands
                           (remove #(contains? extents [(:begin %) (:end_ %)]))
                           (reduce (fn [m r] (assoc m (u (:id r)) r)) {})
                           vals))))))
         (distinct (concat (keys children) (keys parents))))))))

;; ============================================================
;; single-link
;; ============================================================

(defn- phrase-single-link [_tx v ln _q]
  (str "A token of " ln " has " (count (:ids v))
       " vocabulary links (at most 1 is allowed)."))

(defn- check-single-link [{:keys [tx mode] :as ctx} {:keys [layer] :as c}]
  (let [lid (:id layer)
        rows (if (= :all mode)
               (psc/q tx {:select [:vlt.token_id :vlt.vocab_link_id :t.document_id]
                          :from [[:vocab_link_tokens :vlt]]
                          :join [[:tokens :t] [:= :t.id :vlt.token_id]]
                          :where (where-and [:= :t.token_layer_id lid]
                                            (doc-clause ctx :t.document_id)
                                            single-only)})
               (let [links (->> (get-in ctx [:by-table-layer "vocab_links"])
                                vals
                                (apply concat)
                                (filter (fn [n] (and (not (:deleted? n)) (seq (get-in n [:kinds :tokens])))))
                                (map :id))]
                 (when (seq links)
                   (let [tokens (map :token_id (q-chunks tx (fn [ch] {:select [:token_id] :from :vocab_link_tokens
                                                                      :where [:in :vocab_link_id ch]})
                                                         links))]
                     (q-chunks tx (partial single-link-chunk lid) tokens)))))]
    (for [[t rs] (group-by (comp u :token_id) rows)
          :when (> (count (distinct (map :vocab_link_id rs))) 1)]
      (violation c (:document_id (first rs)) t (map :vocab_link_id rs)))))

;; ============================================================
;; Checking
;; ============================================================

(defn- check-one [ctx c]
  (if-let [check (:check (registry (:type c)))]
    (check ctx c)
    []))

(defn- check-all [ctx cs]
  (vec (mapcat #(check-one ctx %) cs)))

(def ^:private own-kind
  {"relations" "relation" "spans" "span" "tokens" "token" "vocab_links" "vocab-link"})

(defn- direct?
  "Whether a row of the violation was changed, in what the constraint reads,
  by an operation on the row's own kind."
  [ctx v]
  (let [[table cats] (when-let [direct (:direct (registry (:type v)))] (direct v))
        own (own-kind table)]
    (boolean (some (fn [id]
                     (let [kinds (get-in ctx [:notes [table id] :kinds])]
                       (some #(contains? (get kinds %) own) cats)))
                   (:ids v)))))

;; ============================================================
;; Violations on the wire
;; ============================================================

(defn- phrase
  "The first violation in words that name layers by their names, never apps,
  and read on screen as they are."
  [tx {:keys [type layer] :as v}]
  (let [ln (str "\"" (:name layer) "\"")
        q (fn [x] (str "\"" x "\""))]
    (if-let [f (:phrase (registry type))]
      (f tx v ln q)
      (str "A rule of " ln " is broken."))))

(defn wire
  "A violation as an answer lists it."
  [v]
  (cond-> {:constraint (:type v)
           :namespace (:ns v)
           :layer (str (:id (:layer v)))
           :layer-name (:name (:layer v))
           :document (some-> (:document v) str)
           :at (some-> (:at v) str)
           :ids (mapv str (:ids v))}
    (:wire-extra (registry (:type v))) (merge ((:wire-extra (registry (:type v))) v))))

(defn- dedupe-violations [vs]
  (vals (reduce (fn [m v] (let [k [(:type v) (:ns v) (:id (:layer v)) (:ids v)]]
                            (if (contains? m k) m (assoc m k v))))
                (array-map) vs)))

(defn violation-body
  "`{:error :violations :violation-count}` for the violations `vs`, the first
  `limit` of them listed (`max-listed` when not told)."
  ([tx vs] (violation-body tx vs max-listed))
  ([tx vs limit]
   (let [vs (vec (dedupe-violations vs))]
     {:error (phrase tx (first vs))
      :violations (mapv wire (take limit vs))
      :violation-count (count vs)})))

(defn refusal
  "The ex-info a refused write throws: 422, with the violations in its data
  and noted for the request's answer (`psaw/*refusal*`)."
  [tx vs]
  (let [{:keys [error violations violation-count] :as body} (violation-body tx vs)]
    (when psaw/*refusal*
      (reset! psaw/*refusal* {:violations violations :violation-count violation-count}))
    (ex-info error {:code 422
                    :violations violations
                    :violation-count violation-count
                    :plaid/body (dissoc body :error)})))

;; ============================================================
;; Remedies
;; ============================================================

(defn- delete-relations!
  "Delete relations by the one relation delete path, returning how many."
  [tx ids]
  (when (seq ids)
    (count (relation/delete-relations! tx ids))))

(defn- delete-spans!
  "Delete spans with the relations on them by the one span delete path,
  returning how many spans."
  [tx ids]
  (when (seq ids)
    (count (span/delete-spans! tx ids))))

(defn- remedy-coextensive! [tx _ctx _c vs counts]
  (let [by-id (into {} (map (fn [v] [(first (:ids v)) v])) vs)]
    (when (seq by-id)
      (let [rows (q-chunks tx (fn [ch] {:select [:id :token_layer_id :document_id :begin :end_]
                                        :from :tokens :where [:in :id ch]})
                           (keys by-id))
            dlids (memoize (fn [layer] (tc/descendant-layer-ids tx layer)))
            all-ids (distinct (concat (map (comp u :id) rows)
                                      (mapcat (fn [r]
                                                (map (comp u :token/id)
                                                     (tc/descendant-tokens-in-extent
                                                      tx (dlids (:token_layer_id r)) (:document_id r)
                                                      (:begin r) (:end_ r))))
                                              rows)))]
        (token/multi-delete! tx (vec all-ids))
        (swap! counts update ["coextensive" :tokens "deleted" (:name (:layer (first vs)))] (fnil + 0) (count rows))))))

(defn- pre-begin
  "Where a span sat before the transaction: the smallest begin, before it, of
  the tokens it had then."
  [tx ctx span-id]
  (let [note (get-in ctx [:notes ["spans" (u span-id)]])
        tokens (or (:pre-tokens note)
                   (map :token_id (psc/q tx {:select [:token_id] :from :span_tokens
                                             :where [:= :span_id span-id]})))
        begins (keep (fn [tid]
                       (or (get-in ctx [:notes ["tokens" (u tid)] :pre :begin])
                           (:begin (psc/fetch-by-id tx :tokens (u tid)))))
                     tokens)]
    (if (seq begins) (apply min begins) Long/MAX_VALUE)))

(defn- joined-value
  "The value a single-span remedy leaves on `keep`: the distinct non-empty
  string values, keep's first, joined with `join-with`. A non-string value
  on keep stays."
  [keep-value others join-with]
  (cond
    (and (some? keep-value) (not (string? keep-value))) keep-value
    :else (let [strings (distinct (filter #(and (string? %) (not (js-blank? %)))
                                          (cons keep-value others)))]
            (if (seq strings) (str/join join-with strings) keep-value))))

(defn- needs-review?
  "Whether metadata map `m` marks work a verifier has still to look at:
  `prov` present (machine or contributed) and no `provConfirmed: true`."
  [m]
  (and (some? (get m "prov")) (not (true? (get m "provConfirmed")))))

(defn- joined-provenance
  "The provenance keys a joined span holds, from `inputs`, each `{:value
  :metadata}`, keep's first and then in the join's order, and `joined`, the
  value it now holds. It takes the mark of the input that most needs review,
  as a merged token does: the first value in the join that is unreviewed
  machine or contributed work, else the first that carries any provenance,
  else none, so unreviewed work is seen and not absorbed into a person's.
  Only the inputs whose value is in the join count, so a blank kept span gives
  its stamp to nothing. Either way provProb, the producer's probability for
  the value it gave, goes when `joined` is not that value (the R5 rule)."
  [inputs joined]
  (let [held (filter #(and (string? (:value %)) (not (js-blank? (:value %)))) inputs)
        carrying (filter #(some? (get (:metadata %) "prov")) (if (seq held) held inputs))
        from (or (first (filter (comp needs-review? :metadata) carrying))
                 (first carrying))
        prov (select-keys (:metadata from) provenance-keys)]
    (cond-> prov (and from (not= joined (:value from))) (dissoc "provProb"))))

(defn- restamp-joined!
  "Give span `keep-id` the provenance `joined-provenance` settles on, its
  other metadata kept. Nothing when its provenance already is that."
  [tx keep-id keep-md prov]
  (when (not= prov (select-keys keep-md provenance-keys))
    (metadata/replace-metadata! tx "span" keep-id (merge (apply dissoc keep-md provenance-keys) prov))))

(defn- remedy-single-span! [tx ctx {:keys [params layer] :as _c} vs counts]
  (let [join-with (get params "join-with" " | ")
        ;; The value-sets stored on the layer. A repair checks no list it is
        ;; about to declare: it joins, as the heals before it did, and the
        ;; joined value is left for that list's value-set to report.
        value-checks (for [[_ cs] (:constraints layer) c cs
                           :when (= "value-set" (get c "type"))]
                       (value-checker c))
        deleted (volatile! #{})
        repair? (:repair? ctx)]
    (doseq [v vs]
      (let [ids (remove @deleted (:ids v))]
        (when (> (count ids) 1)
          (let [rows (q-chunks tx (fn [ch] {:select [:id :value] :from :spans :where [:in :id ch]}) ids)
                rows (map #(update % :id u) rows)
                untouched (remove #(touched? ctx "spans" (:id %) :tokens) rows)
                keep (if repair?
                       (first (sort-by (comp str :id) rows))
                       (or (first (sort-by (comp str :id) untouched)) (first (sort-by (comp str :id) rows))))
                others (->> rows
                            (remove #(= (:id %) (:id keep)))
                            (sort-by (if repair?
                                       (comp str :id)
                                       (juxt #(pre-begin tx ctx (:id %)) (comp str :id)))))
                keep-value (read-value (:value keep))
                joined (joined-value keep-value (map (comp read-value :value) others) join-with)
                refused? (some #(% joined) value-checks)]
            ;; A repair deletes no value: a join a stored value-set refuses
            ;; leaves the token as it is, and its single-span violation stays.
            (when-not (and repair? refused?)
              (let [new-value (if refused? keep-value joined)
                    md (fn [sid] (metadata/get-metadata tx "span" sid))
                    keep-md (md (:id keep))]
                (when (not= new-value keep-value)
                  (crud/update-by-id! tx :spans (:id keep) {:value (psc/write-json new-value)})
                  (swap! counts update ["single-span" :spans "joined" (:name layer)] (fnil + 0) 1))
                ;; HUNT-model M1: the joined value's stamp comes from what it
                ;; holds, not from whichever span the join kept. A refused
                ;; join holds keep's value alone, and its stamp stays.
                (when-not refused?
                  (restamp-joined! tx (:id keep) keep-md
                                   (joined-provenance
                                    (cons {:value keep-value :metadata keep-md}
                                          (map (fn [o] {:value (read-value (:value o)) :metadata (md (:id o))}) others))
                                    new-value)))
                (let [n (delete-spans! tx (map :id others))]
                  (vswap! deleted into (map :id others))
                  (swap! counts update ["single-span" :spans "deleted" (:name layer)] (fnil + 0) (or n 0)))))))))))

(defn- remedy-single-link! [tx ctx {:keys [layer]} vs counts]
  (let [deleted (volatile! #{})
        repair? (:repair? ctx)]
    (doseq [v vs]
      (let [ids (remove @deleted (:ids v))]
        (when (> (count ids) 1)
          (let [untouched (remove #(touched? ctx "vocab_links" % :tokens) ids)
                keep (if repair?
                       (first (sort-by str ids))
                       (or (first (sort-by str untouched)) (first (sort-by str ids))))
                others (remove #(= % keep) ids)
                _ (cascade-stats/prepare! tx)
                gone (crud/delete-entities! tx :vocab_links others)]
            (vswap! deleted into others)
            (swap! counts update ["single-link" :vocabulary-links "deleted" (:name layer)] (fnil + 0) (count gone))))))))

(defn- remedy-same-ancestor! [tx _ctx {:keys [layer]} vs counts]
  (let [n (delete-relations! tx (mapcat :ids vs))]
    (swap! counts update ["same-ancestor" :relations "deleted" (:name layer)] (fnil + 0) (or n 0))))

(defn- remedy! [tx ctx c vs counts]
  (when-let [remedy (:remedy (registry (:type c)))]
    (remedy tx ctx c vs counts)))

;; ============================================================
;; The rule types
;; ============================================================

(def registry
  "Every rule type, by its name, with all that is particular to it:
    :kinds       the layer kinds that may carry it
    :params      the keys its declaration may hold beside \"type\"
    :validate    `(fn [tx layer-row where c])`, the declaration checked
                 (throws 400) and returned as it is stored
    :check       `(fn [ctx c])`, its violations
    :direct      `(fn [violation])`, `[table categories]`: a violation is
                 direct when a row of `table` changed in one of the
                 `categories` by an operation on the row's own kind
    :phrase      `(fn [tx violation layer-name quote])`, it in words
    :wire-extra  nil, or `(fn [violation])`, keys the wire form adds
    :remedy      nil when a structural write that breaks it is refused, or
                 `(fn [tx ctx c violations counts])`
    :rank        where its remedy runs among the others (nil without one)"
  {"max-in-degree" {:kinds #{:relation} :params #{"max"}
                    :validate validate-max-in-degree :check check-max-in-degree
                    :direct (constantly ["relations" [:edge]]) :phrase phrase-max-in-degree
                    :wire-extra nil :remedy nil :rank nil}
   "acyclic" {:kinds #{:relation} :params #{"self-loops" "except-values"}
              :validate validate-acyclic :check check-acyclic
              :direct (constantly ["relations" [:edge :value]]) :phrase phrase-acyclic
              :wire-extra nil :remedy nil :rank nil}
   "same-ancestor" {:kinds #{:relation} :params #{"token-layer"}
                    :validate validate-same-ancestor :check check-same-ancestor
                    :direct (constantly ["relations" [:edge]]) :phrase phrase-same-ancestor
                    :wire-extra nil :remedy remedy-same-ancestor! :rank 3}
   "single-span" {:kinds #{:span} :params #{"join-with"}
                  :validate validate-single-span :check check-single-span
                  :direct (constantly ["spans" [:tokens]]) :phrase phrase-single-span
                  :wire-extra nil :remedy remedy-single-span! :rank 1}
   "value-set" {:kinds #{:span :relation} :params #{"values" "delimiters" "parts"}
                :validate validate-value-set :check check-value-set
                :direct (fn [v] [(if (= :span (:kind (:layer v))) "spans" "relations") [:value]])
                :phrase phrase-value-set
                :wire-extra (fn [v] {:value (:value v) :parts (:parts v)})
                :remedy nil :rank nil}
   "coextensive" {:kinds #{:token} :params #{}
                  :validate validate-coextensive :check check-coextensive
                  :direct (constantly ["tokens" [:extent]]) :phrase phrase-coextensive
                  :wire-extra nil :remedy remedy-coextensive! :rank 0}
   "single-link" {:kinds #{:token} :params #{}
                  :validate (fn [_tx _layer-row _where c] c) :check check-single-link
                  :direct (constantly ["vocab_links" [:tokens]]) :phrase phrase-single-link
                  :wire-extra nil :remedy remedy-single-link! :rank 2}})

(def types-by-kind
  "The constraint types a layer of each kind may carry."
  (reduce-kv (fn [m t {:keys [kinds]}] (reduce #(update %1 %2 (fnil conj #{}) t) m kinds)) {} registry))

(def remediable
  "Types whose violations a structural write gets a remedy for. The others
  are refused wherever the violation comes from."
  (set (keep (fn [[t e]] (when (:remedy e) t)) registry)))

(def remedy-order
  "The remediable types in the order their remedies run."
  (mapv key (sort-by (comp :rank val) (filter (comp :remedy val) registry))))

(defn- describe-counts
  [counts]
  (str/join ", "
            (for [[[_ noun verb layer] n] (sort-by (comp str key) counts)
                  :when (pos? n)]
              (str n " " (if (= 1 n)
                           (case noun :tokens "token" :spans "span" :relations "relation"
                                 :vocabulary-links "vocabulary link")
                           (str/replace (name noun) "-" " "))
                   " of \"" layer "\" " verb))))

(defn- remedy-document!
  "Apply the remedies of the constraints `cs` to document `doc`, as one
  audited operation of type `op-type` in the current transaction. Each
  type's violations are read again just before its remedy, since an earlier
  remedy may have settled them. Returns the documents the operation bumped."
  [tx user cs doc base-ctx op-type]
  (let [project (:project_id (psc/q1 tx {:select [:project_id] :from :documents :where [:= :id doc]}))
        counts (atom {})
        result (binding [psaw/*expected-document-version* nil
                         psaw/*batch-validated-document-versions* nil
                         op/*custom-description* nil]
                 (op/submit-operation*
                  tx
                  {:type op-type
                   :project project
                   :document doc
                   :user user
                   :skip-lock-check? true
                   :description "Applied layer rules"}
                  (fn [tx]
                    (doseq [t remedy-order
                            c cs
                            :when (= t (:type c))]
                      (let [ctx (if (= :all (:mode base-ctx))
                                  (restrict-to-doc base-ctx doc)
                                  (restrict-to-doc (make-ctx tx @psaw/*pending*) doc))
                            vs (check-one ctx c)]
                        (when (seq vs)
                          (remedy! tx ctx c vs counts))))
                    (let [said (describe-counts @counts)]
                      (op/describe! tx (str (if (= op-type :layer/repair-constraints)
                                              "Repaired layer rules"
                                              "Applied layer rules")
                                            (when (seq said) (str ": " said)))))
                    @counts)))]
    (when-not (:success result)
      (throw (ex-info (str "Applying layer rules to document " doc " failed: " (:error result))
                      {:code 500})))
    {:documents (set (:documents result)) :counts (:extra result)}))

;; ============================================================
;; The end of a transaction
;; ============================================================

(defn- shared-batch-id!
  "The batch id the remedies' operations share with the write that caused
  them. Inside a batch it is the batch's. A single operation has none, so
  it gets one here, on its own row too: History reads a batch as one step
  and never shows the instant between a write and its remedies, when the
  rules were broken."
  [tx]
  (or op/*current-batch-id*
      (when-let [op-id (:id psaw/*op*)]
        (or (:batch_id (psc/q1 tx {:select [:batch_id] :from :operations :where [:= :id op-id]}))
            (let [bid (random-uuid)]
              (op/set-batch! tx bid)
              bid)))
      (random-uuid)))

(defn- finish-constraints!
  "The layer constraints part of `finish!`."
  [tx user]
  (let [pending psaw/*pending*
        notes (some-> pending deref)]
    (if (empty? notes)
      #{}
      (let [docs (distinct (keep (comp u :doc) (vals notes)))
            layers (when (seq docs) (constrained-layers tx docs))]
        (if (empty? layers)
          #{}
          (let [cs (instances layers)
                ctx (make-ctx tx notes)
                vs (check-all ctx cs)]
            (if (empty? vs)
              #{}
              (let [refused (filter #(or (not (remediable (:type %))) (direct? ctx %)) vs)]
                (when (seq refused)
                  (throw (refusal tx refused)))
                (let [by-doc (group-by :document vs)
                      batch-id (shared-batch-id! tx)
                      bumped (binding [op/*current-batch-id* batch-id]
                               (into #{} (mapcat (fn [doc]
                                                   (:documents (remedy-document! tx user cs doc ctx
                                                                                 :layer/apply-constraints))))
                                     (sort-by str (keys by-doc))))
                      left (check-all (make-ctx tx @pending) cs)]
                  (when (seq left)
                    (log/error "Layer rules left violations after their remedies:" (pr-str (map wire left)))
                    (throw (ex-info "Layer rules left violations after their remedies." {:code 500})))
                  bumped)))))))))

(defn pending-violations
  "Every violation the transaction's writes so far leave, of any type,
  without refusing or remedying any (`finish!` does both). An undo
  (`plaid.history.undo`) asks before its end, and drops the rows a violation
  names, so no remedy ever writes past what it puts back."
  [tx]
  (let [notes (some-> psaw/*pending* deref)]
    (if (empty? notes)
      []
      (let [docs (distinct (keep (comp u :doc) (vals notes)))
            layers (when (seq docs) (constrained-layers tx docs))]
        (if (empty? layers)
          []
          (check-all (make-ctx tx notes) (instances layers)))))))

(defn finish!
  "First the partitions of the texts the transaction saved
  (`plaid.sql.text/finish-partitions!`). Then check the layer constraints
  the transaction's writes could break, at its end, inside it. Refuses (throws a 422 `refusal`) when a violation is
  direct or of a type with no remedy. Otherwise applies each structural
  violation's remedy, one `layer/apply-constraints` operation per document,
  and checks again: a violation left then is a bug (500). Returns the set of
  documents the remedies bumped.

  Cheap when nothing is declared: three reads of the layer tables."
  ([tx] (finish! tx (:user psaw/*op*)))
  ([tx user]
   (into ((requiring-resolve 'plaid.sql.text/finish-partitions!) tx user #(shared-batch-id! tx))
         (finish-constraints! tx user))))

(defn- batch-group
  "The operation group every grouped operation of the current batch names,
  or nil when they name none or several. Each sub-request binds its own
  `?group-id=` and unbinds it when it returns, so the remedies run after
  them would otherwise land outside the group the batch's writes are in."
  [tx]
  (when op/*current-batch-id*
    (let [gs (psc/q tx {:select-distinct [:group_id]
                        :from :operations
                        :where [:and [:= :batch_id op/*current-batch-id*]
                                [:<> :group_id nil]]})]
      (when (= 1 (count gs))
        (some-> (:group_id (first gs)) str parse-uuid)))))

(defn check-batch!
  "The atomic batch handler's hook: run `f` (the batch's operations) with the
  collector bound, then `finish!` before the transaction commits. The
  remedies' operations join the operation group the batch's operations
  name, when they all name one (an assistant plan's split and the relation
  it leaves crossing are one entry in History). A refusal
  becomes the batch's 422 answer. When a remedy bumped documents, the
  answer's X-Document-Versions is read again, so a strict client's next
  write is not refused for a version its own batch moved past."
  [tx user f]
  (binding [psaw/*pending* (atom {})]
    (let [response (f)
          bumped (try
                   (binding [op/*current-group-id* (or op/*current-group-id* (batch-group tx))]
                     (finish! tx user))
                   (catch ExceptionInfo e
                     (if-let [vs (:violations (ex-data e))]
                       (throw (ex-info "batch-failed"
                                       {:plaid.batch/failure
                                        {:status 422
                                         :body {:error (ex-message e)
                                                :violations vs
                                                :violation-count (:violation-count (ex-data e))}}}))
                       ;; a refusal of the partitions' check (a 409): the
                       ;; batch's answer, as a lone request's would be
                       (let [code (:code (ex-data e))]
                         (if (and (int? code) (<= 400 code 499))
                           (throw (ex-info "batch-failed"
                                           {:plaid.batch/failure {:status code :body {:error (ex-message e)}}}))
                           (throw e))))))]
      (if (seq bumped)
        (let [header (get-in response [:headers "X-Document-Versions"])
              named (keys (some-> header (psc/read-json)))
              ids (distinct (concat (map (comp u name) named) bumped))
              versions (psc/document-versions tx ids)]
          (assoc-in response [:headers "X-Document-Versions"]
                    (psc/write-json (into {} (map (fn [[k v]] [(str k) v])) versions))))
        response))))

;; ============================================================
;; Whole-layer checks, for declarations, check and repair
;; ============================================================

(defn- layer-instances
  "The instances of the list `constraints` declared as `ns` on `layer`."
  [layer ns constraints]
  (for [c constraints] {:ns ns :type (get c "type") :params c :layer layer}))

(defn check-layer
  "Every violation, in the stored data of `layer`, of `constraints` (a
  validated list) under `ns`."
  [tx layer ns constraints]
  (check-all {:tx tx :mode :all} (layer-instances layer ns constraints)))

(defn repair-layer!
  "Apply the remedies of the remediable types in `constraints` to every
  violation in the stored data of `layer`, one `layer/repair-constraints`
  operation per document, or in `document` alone. The one kept is the
  smallest id, the others follow in id order, and their values are joined
  into it. A join a value-set stored on the layer refuses leaves that token
  as it is, so a repair deletes no value. A document
  another holds the lock on is left as it is and named under `:locked`.
  Returns {:repaired [...] :locked [...] :remaining [violations]}."
  [tx user layer ns constraints & {:keys [document]}]
  ;; Remedies delete spans and vocabulary links, whose cascades plan on the
  ;; statistics: a repair right after a large import is when those are stale.
  (cascade-stats/prepare! tx)
  (let [cs (layer-instances layer ns constraints)
        fixable (filter #(remediable (:type %)) cs)
        scope (cond-> {:tx tx :mode :all} document (assoc :only-doc (u document)))
        vs (check-all scope fixable)
        docs (sort-by str (distinct (map :document vs)))
        held (into {} (keep (fn [doc]
                              (let [r (locks/check-document-locks [(u doc)] user)]
                                (when (map? r) [doc (:user-id r)]))))
                   docs)
        ctx (assoc scope :repair? true)
        repaired (vec (for [doc docs
                            :when (not (contains? held doc))
                            :let [{:keys [counts]} (remedy-document! tx user fixable doc ctx
                                                                     :layer/repair-constraints)]
                            [t entries] (group-by (comp first key) counts)]
                        {:document (str doc)
                         :constraint t
                         :deleted (reduce + 0 (keep (fn [[[_ _ verb _] n]] (when (= "deleted" verb) n)) entries))
                         :joined (reduce + 0 (keep (fn [[[_ _ verb _] n]] (when (= "joined" verb) n)) entries))}))]
    {:repaired repaired
     :locked (vec (for [[doc holder] (sort-by (comp str key) held)]
                    {:document (str doc) :locked-by holder}))
     :remaining (check-all scope cs)}))
