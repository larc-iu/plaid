(ns plaid.query.desugar
  "Desugaring: `:seq`, `:or`, `:optional` and `:not` expanded into plain
  conjunctive branches, which the executor UNIONs.

  `:seq` (CQP-style token sequences) unrolls into `:token` + `:covers` +
  `:precedes` clauses, one alternative per bounded-quantifier length combo;
  `:or` distributes to DNF; a `:not` body is expanded and De-Morganed so the
  outer query does not branch; `:optional` is the sub-pattern, or else its
  negation. `expand-where` is the entry, and the `check-*!` functions refuse
  what the expansion would get wrong.

  Called by `plaid.query.ast/expand`."
  (:refer-clojure :exclude [var?])
  (:require [clojure.set :as set]
            [plaid.query.clauses :as clauses :refer [err! var?]]))

;; ---------------------------------------------------------------------------
;; :seq desugaring -> one or more branch queries (UNIONed downstream)
;; ---------------------------------------------------------------------------

(def ^:private bounded-rep-max 16)
(def query-branch-cap
  "Max conjunctive branches a query may expand to (the cartesian product of every
  :or group count and :seq quantifier-combo count). UNIONed downstream.
  Published in GET /info as `query-branches`."
  128)

(defn- seq-clause? [c] (= :seq (first c)))
(defn- or-clause? [c] (= :or (first c)))
(defn- seq-atom? [elem] (contains? clauses/entity-clauses (first elem)))
(defn- seq-element-atom [elem] (if (seq-atom? elem) elem (last elem)))

(defn- element-counts
  "Allowed occurrence counts for a seq element (bounded only)."
  [elem]
  (cond
    (seq-atom? elem) [1]
    (= :? (first elem)) [0 1]
    (#{:* :+} (first elem))
    (err! :validate (str "Unbounded seq quantifier :" (clojure.core/name (first elem))
                         " is not supported in v0 — use a bounded :rep [n m]"))
    (= :rep (first elem))
    (let [[_ n m] elem]
      (when-not (and (integer? n) (integer? m) (<= 0 n m) (<= m bounded-rep-max))
        (err! :validate (str ":rep bounds must be integers 0 <= n <= m <= " bounded-rep-max
                             ", got [" n " " m "]")))
      (vec (range n (inc m))))
    :else (err! :validate (str "Unknown seq quantifier in " (pr-str elem)))))

(defn- validate-seq-atom!
  [atom quantified?]
  (let [[head cmap & more] atom
        named? (= :as (first more))]
    (when-not (#{:span :token} head)
      (err! :validate (str "seq elements must be :span or :token patterns, got :" (clojure.core/name head))))
    (when (and quantified? named?)
      (err! :validate "Quantified seq elements cannot be named with :as (only fixed elements may bind a :find var)"))
    (when (and named? (not (var? (second more))))
      (err! :validate (str "seq :as must be followed by a var, got: " (pr-str (second more)))))
    (let [allowed (clauses/entity-clauses head)
          unknown (remove allowed (keys (or cmap {})))]
      (when (seq unknown)
        (err! :validate (str "Unknown constraint key(s) " (vec unknown) " in seq :" (clojure.core/name head) " element"))))
    ;; The seq config owns the document, and the token layer the sequence walks.
    ;; `atom->clauses` writes both onto every desugared token bind, so an element
    ;; that carried its own would be overwritten (a :token element) or contradicted
    ;; (a :span element pinned to another document). Refuse both rather than
    ;; returning nothing or silently ignoring what was written.
    (when (contains? cmap :doc)
      (err! :validate (str "A seq element takes no :doc. The document belongs to the seq config: "
                           "[\"seq\", {\"layer\": …, \"doc\": …}, …]")))
    (when (and (= head :token) (contains? cmap :layer))
      (err! :validate (str "A seq :token element takes no :layer. The token layer the sequence walks "
                           "belongs to the seq config: [\"seq\", {\"layer\": …}, …]. "
                           "(A :span element's :layer is its own span layer and is kept.)")))))

(defn- cartesian
  "All combinations choosing one item from each collection, as vectors in order."
  [colls]
  (reduce (fn [acc coll] (vec (for [a acc c coll] (conj a c)))) [[]] colls))

(defn- fresh! [counter prefix] (symbol (str "?__" prefix (swap! counter inc))))

(defn- atom->clauses
  "Base clauses binding one atom-occurrence to a token in `seq-layer` (and, when
  the seq config carries `:doc`, pinned to that document). Returns [clauses
  token-var]."
  [atom seq-layer seq-doc counter]
  (let [[head cmap & more] atom
        named (when (= :as (first more)) (second more))
        tok-cmap (fn [base] (cond-> base seq-doc (assoc :doc seq-doc)))]
    (case head
      :token (let [tv (or named (fresh! counter "seqt"))]
               [[[:token tv (tok-cmap (assoc cmap :layer seq-layer))]] tv])
      :span  (let [tv (fresh! counter "seqt")
                   sv (or named (fresh! counter "seqs"))]
               [[[:span sv cmap] [:covers sv tv] [:token tv (tok-cmap {:layer seq-layer})]] tv]))))

(defn- seq-fragment
  "Desugar one seq clause under a chosen per-element count combo into base
  clauses: per-occurrence token binds (+ covering span) chained by :precedes."
  [config elements counts counter]
  (let [seq-layer (:layer config)
        seq-doc (:doc config)
        atoms (mapcat (fn [elem cnt] (repeat cnt (seq-element-atom elem))) elements counts)
        pairs (mapv #(atom->clauses % seq-layer seq-doc counter) atoms)
        clauses (vec (mapcat first pairs))
        tvars (mapv second pairs)]
    (into clauses (map (fn [a b] [:precedes a b]) tvars (rest tvars)))))

(defn- check-branches!
  "Refuse a query that expands to `n` branches when that is too many."
  [n]
  (when (> n query-branch-cap)
    (err! :validate (str "Query expands to more than " query-branch-cap
                         " branches — reduce :or / :seq / :optional alternatives"))))

(defn- seq-alternatives
  "Validate one :seq clause and return its alternatives — a vector of conjunctive
  clause-lists, one per bounded-quantifier length combo. `counter` is the shared
  fresh-var counter (unique across the whole query so alternatives never collide
  when combined into a branch)."
  [sc counter]
  (let [[_ config & elements] sc]
    (when-not (:layer config)
      (err! :validate ":seq requires a :layer in its config map"))
    (let [bad (remove #{:layer :doc} (keys config))]
      (when (seq bad)
        (err! :validate (str ":seq config has unknown key(s) " (vec bad) " (allowed: :layer, :doc)"))))
    (when (empty? elements)
      (err! :validate ":seq needs at least one element"))
    ;; The counts first: they refuse an element that is neither a pattern nor a
    ;; quantifier, whose last item is no pattern to validate.
    (let [counts (mapv element-counts elements)]
      (doseq [e elements]
        (validate-seq-atom! (seq-element-atom e) (not (seq-atom? e))))
      ;; before they are built: a few wide gaps make millions
      (check-branches! (reduce *' (map count counts)))
      (mapv (fn [combo] (seq-fragment config (vec elements) combo counter))
            (cartesian counts)))))

(declare expand-clauses)

(defn- not-clause? [c] (= :not (first c)))
(defn- optional-clause? [c] (= :optional (first c)))

(defn- bound-in
  "The vars a clause list binds positively, in any :or group. What only an
  :optional in it binds is included when `optionals?`."
  [clauses optionals?]
  (into #{}
        (mapcat (fn [[head & args :as c]]
                  (cond
                    (= :or head) (mapcat #(bound-in % optionals?) args)
                    (= :optional head) (when optionals? (bound-in args true))
                    (= :seq head) (filter var? (tree-seq coll? seq args))
                    :else (clauses/positive-binding-vars [c]))))
        clauses))

(defn- holds-predicate?
  "Whether a predicate is among `clauses`, in an :or group of them or in a :not."
  [clauses]
  (some (fn [[head & args]]
          (or (clauses/pred-ops head)
              (clauses/attr-pred-ops head)
              (and (= :or head) (some holds-predicate? args))
              (and (= :not head) (holds-predicate? args))))
        clauses))

(defn check-optionals!
  "Refuse an :optional that its two alternatives (the sub-pattern, and its
  negation) would not answer as written: a predicate in it, one inside a :not,
  and a var it alone binds that a clause outside it uses, which would mean
  something else where the var is null."
  ([clauses] (check-optionals! clauses #{} []))
  ([clauses bound outside]
   (let [here (into bound (bound-in clauses false))]
     (doseq [[i [head & args :as clause]] (map-indexed vector clauses)
             :let [others (concat outside (keep-indexed #(when (not= i %1) %2) clauses))]]
       (cond
         (or-clause? clause) (doseq [g args] (check-optionals! g here others))
         (not-clause? clause)
         (when (some #{:optional} (tree-seq coll? seq args))
           (err! :validate ":optional is not supported inside :not, where it would change nothing. Leave it out"))
         (optional-clause? clause)
         (do
           (when (empty? args)
             (err! :validate ":optional needs at least one clause"))
           (when (holds-predicate? args)
             (err! :validate (str "Predicate clauses are not supported inside :" (name head)
                                  ". Constrain a clause in it instead, such as {\"value\": ...}")))
           (let [used (set (filter var? (tree-seq coll? seq others)))]
             (when-let [v (first (sort-by name (filter used (remove here (bound-in args true)))))]
               (err! :validate (str "Var " v " is bound only inside an :optional clause, so no clause outside it may "
                                    "use it. Move that clause into the :optional, or bind " v " outside it")
                     {:var v})))
           (check-optionals! args here others)))))))

(defn- expand-clause
  "The alternatives (a vector of conjunctive clause-lists) one clause contributes:
  a static clause is itself (one alternative); a :seq is one alternative per
  quantifier combo; an :or is the union of each group's expansions; a :not has
  its BODY expanded and De-Morganed — NOT(b1 OR b2 …) = NOT(b1) AND NOT(b2) …, so
  it yields ONE alternative (a conjunction of simple :nots), leaving any nested
  :not in place for the compiler to emit as a nested NOT EXISTS. An :optional is
  its body's alternatives, and one more in which the body has no match: the
  negation, which carries the vars that are null there (`absent-vars`). The
  alternatives share no row, and those with the body come first."
  [clause counter]
  (cond
    (seq-clause? clause) (seq-alternatives clause counter)
    (or-clause? clause)
    (let [groups (rest clause)]
      (when (< (count groups) 2)
        (err! :validate ":or needs at least 2 groups"))
      (doseq [g groups]
        (when-not (and (sequential? g) (seq g))
          (err! :validate "each :or group must be a non-empty list of clauses")))
      (vec (mapcat #(expand-clauses % counter) groups)))
    (not-clause? clause)
    (let [body-branches (expand-clauses (vec (rest clause)) counter)]
      [(mapv #(into [:not] %) body-branches)])
    (optional-clause? clause)
    (let [body (vec (rest clause))
          [no-match] (expand-clause (into [:not] (remove optional-clause?) body) counter)]
      (conj (expand-clauses body counter)
            (mapv #(vary-meta % assoc ::absent (bound-in body true)) no-match)))
    :else [[clause]]))

(defn- expand-clauses
  "Expand a clause list (possibly containing :seq/:or) into a vector of
  conjunctive branch clause-lists, multiplying branches at each disjunctive
  point. `[c [:or [A] [B]] d]` -> `[[c A d] [c B d]]` (distributes to DNF)."
  [clauses counter]
  (reduce
   (fn [branches clause]
     (let [alts (expand-clause clause counter)
           next-branches (vec (for [b branches alt alts] (into b alt)))]
       (check-branches! (count next-branches))
       next-branches))
   [[]]
   clauses))

(defn expand-where
  "Expand a :where (possibly with :seq/:or) into one or more conjunctive branch
  :where vectors (UNIONed downstream). No disjunction -> a single branch equal to
  the input."
  [where]
  (expand-clauses (vec where) (atom 0)))

(defn absent-vars
  "The vars that are null in this branch: an :optional's, where it has no match."
  [branch-where]
  (reduce disj
          (into #{} (mapcat (comp ::absent meta)) branch-where)
          (clauses/positive-binding-vars branch-where)))

(defn check-branch-consistency!
  "Cross-branch checks for a query that expanded to >1 branch: every :find var
  must be bound in EVERY branch, or null there because it is an :optional's
  (`absent-vars`), and have the SAME kind across branches (so a result column is one
  entity type and :entities hydrates each row with the right reader)."
  [branch-wheres find-vars agg?]
  (let [branch-kinds (mapv (fn [w] (clauses/infer-kinds {:where w})) branch-wheres)
        absent (mapv absent-vars branch-wheres)]
    (doseq [v find-vars]
      (when (and agg? (some #(contains? % v) absent))
        (err! :validate (str "Var " v " is bound only inside an :optional clause. Under an aggregate :return only a "
                             "group key or a count may name it")
              {:var v}))
      (when-not (every? true? (map #(or (contains? %1 v) (contains? %2 v)) branch-kinds absent))
        (err! :validate (str "Find var " v " is not bound in every branch — each :or alternative must bind it")
              {:var v}))
      (let [ks (distinct (keep #(get % v) branch-kinds))]
        (when (> (count ks) 1)
          (err! :validate (str "Find var " v " has inconsistent kinds across branches: " (vec ks)
                               " — every branch must bind it to the same entity kind")
                {:var v :kinds (vec ks)}))))))

(defn aggregate-padded-vars
  "Under aggregation, the vars of group keys and of named counts that SOME
  branches bind and others do not: in a branch that does not bind one, every
  group key on it reads null, and a null is not counted.
  So two alternatives can each group by a field of their own variable (igt's
  link precedent groups a word by its value and a morpheme by its form, which
  keeps a morpheme's groups from splitting by the word they sit in). A var is
  bound when a branch binds it positively, as `aggregate-branch-entities`
  reads it. Any other aggregate's SOURCE is not padded: it must be bound in every
  branch, which `check-branch-consistency!` then says. A padded var must be of
  one kind wherever it is bound. Returns a set, empty when nothing is padded."
  [branch-wheres ret]
  (let [positive (mapv #(set (clauses/positive-binding-vars %)) branch-wheres)
        {counts true others false} (group-by #(= :count (first %)) (:aggregates ret))
        sources (set (clauses/aggregate-vars {:aggregates others}))
        group-vars (remove sources (clauses/aggregate-vars (assoc ret :aggregates counts)))
        padded (set (filter (fn [v] (< 0 (count (filter #(contains? % v) positive)) (count positive)))
                            group-vars))]
    (doseq [v padded]
      (let [ks (distinct (keep (fn [[w pos]] (when (contains? pos v) (get (clauses/infer-kinds {:where w}) v)))
                               (map vector branch-wheres positive)))]
        (when (> (count ks) 1)
          (err! :validate (str "Var " v " in :return has inconsistent kinds across branches: " (vec ks)
                               ". Every branch that binds it must bind it to the same entity kind.")
                {:var v :kinds (vec ks)}))))
    padded))

(defn aggregate-branch-entities
  "Under aggregation, the distinct-match key projects entity/layer var ids, and
  a UNION's branches must project the same columns in the same order. This is
  the set of those vars EVERY branch binds — the intersection, by ruling: an
  aggregate over `or` alternatives counts only the variables every alternative
  binds, so a span that satisfies two alternatives is one match however many
  extra variables either of them happens to bind. Sorted by name, which is the
  order the columns are emitted in.

  A padded group-key var (`aggregate-padded-vars`) that is an entity or layer
  var is projected too, null in the branches that do not bind it, so a count
  under its keys counts its matches. Without it, alternatives that share no
  variable answered 1 for every group: the union merged the matches of one
  group into one row.

  May be EMPTY (alternatives sharing no entity var at all), which is not the
  same as absent: an empty vector means project no entity columns, where nil
  means this is not a multi-branch aggregate and every var is projected."
  [branch-wheres padded]
  ;; Compare the vars actually PROJECTED per branch: positive (non-:not) entity/
  ;; layer vars — exactly the ids the distinct-match key emits. Keying off
  ;; `clauses/infer-kinds` instead would fold in `:not`-existential vars, so a var
  ;; positive in one branch but only inside a `:not` in another would look bound
  ;; in both, and its column would be NULL for half the matches.
  (let [entity-sets (mapv (fn [w]
                            (let [kinds (clauses/infer-kinds {:where w})]
                              (set (remove #(= :scalar (get kinds %)) (clauses/positive-binding-vars w)))))
                          branch-wheres)]
    (vec (sort-by name (into (apply set/intersection entity-sets)
                             (filter padded) (apply set/union entity-sets))))))


