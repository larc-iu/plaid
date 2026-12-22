(ns plaid.sql.query.lead
  "Which exact span values a containment pattern may start from.

  A span clause with an exact `:value` can be read through
  `idx_spans_layer_value`, and SQLite takes that index whenever it can: the
  statistic behind it is the average number of spans per value, a handful,
  while a common value (a frequent gloss, a part of speech) has thousands.
  That is the right place to start a pattern and the wrong place to go on
  from. Two such spans whose tokens meet only in a container (`within`,
  `first-in`, `last-in`) have no other join, so starting from the second one
  tests every span of one value against every span of the other. Inside a
  `not` it reads every span of the value again for each container outside.
  The other way in, from the container to the tokens inside it, reads a few
  rows (`within-pred` bounds them on both sides).

  So one part of such a pattern leads, and the exact values of the others are
  HELD: compiled so that no index serves them (`+value = ?`), which leaves
  SQLite the way through the container. This changes no row, only the plan.

  A PART is a set of vars joined by anything but containment (a coverage, a
  relation, a link, an immediate precedence, a shared value). Within one part
  nothing is held: there SQLite has a seek for every join and starts from the
  better value by itself."
  (:require [plaid.query.clauses :as clauses]
            [plaid.sql.common :as psc]
            [plaid.util.canonical :as canonical]))

(def ^:private containment #{:within :first-in :last-in})

(defn union-find
  "Returns a fn var->root for the components induced by `edges` over `vars`."
  [vars edges]
  (let [parent (atom (zipmap vars vars))]
    (letfn [(root [x] (let [p (@parent x)]
                        (if (or (nil? p) (= p x)) p
                            (let [r (root p)] (swap! parent assoc x r) r))))]
      (doseq [[a b] edges]
        (let [ra (root a) rb (root b)]
          (when (and ra rb (not= ra rb)) (swap! parent assoc ra rb))))
      root)))

(defn exact-value
  "The literals of a `[:span ?s {:value ..}]` clause that
  `idx_spans_layer_value` can serve, as a vector, or nil: a literal or a list
  of them, none with a second canonically equivalent spelling (that one is
  compared in NFC, which no index serves)."
  [[head _ cmap]]
  (when (and (= :span head) (contains? cmap :value))
    (let [v (:value cmap)
          lits (if (vector? v) v [v])]
      (when-not (some #(or (map? %) (and (string? %) (not (canonical/only-spelling? %)))) lits)
        lits))))

(defn- joined-vars
  "The vars `clause` joins by a seek, which puts them in one part. A shared
  document or layer is no such join (it narrows a token to thousands), nor is
  `precedes*`, nor any comparison but `=`."
  [clause]
  (let [[head a b] clause
        seek? (fn [t] (or (clauses/var? t)
                          (and (clauses/field-ref? t)
                               (not (#{"doc" "layer"} (first (clauses/field-path t)))))))]
    (cond
      (contains? clauses/entity-clauses head)
      (clauses/clause-vars [head a (cond-> (dissoc b :doc)
                                     (contains? #{:span :token :relation :vocab} head) (dissoc :layer))])
      (= := head) (when (and (seek? a) (seek? b))
                    (map #(if (clauses/field-ref? %) (clauses/field-var %) %) [a b]))
      (or (containment head) (= :precedes* head) (contains? clauses/layer-clauses head)) nil
      :else (clauses/clause-vars clause))))

(defn held-spans
  "The span vars of `clauses` (one conjunction) whose exact value is held (see
  the namespace). `outside` holds the vars bound outside, when the
  conjunction is the body of a `not`, and `rows` gives how many spans match a
  clause's exact value (nil when unknown).

  Where a part is bound outside, that part leads, and every part CONTAINED in
  another is held. A part that only contains is left alone: a token's
  container is found by reading the containers of its document up to it,
  which for a rare value costs more than reading the value's spans.

  Otherwise the part with the fewest spans of one of its values leads, the
  first of them on a tie, and every other one is held."
  [clauses outside rows]
  (let [positive (remove #(= :not (first %)) clauses)
        contained (filter #(containment (first %)) positive)
        exact (filter exact-value positive)]
    (if (or (empty? contained) (empty? exact))
      #{}
      (let [joins (map joined-vars positive)
            vars (distinct (concat outside (mapcat identity joins) (mapcat rest contained)))
            seeks (mapcat (fn [vs] (map vector vs (rest vs))) joins)
            part (union-find vars seeks)
            pattern (union-find vars (concat seeks (map (comp vec rest) contained)))
            bound (set (map pattern outside))
            bound-parts (set (map part outside))
            contained-parts (into #{} (keep (fn [[_ child parent]]
                                              (when (not= (part child) (part parent)) (part child))))
                                  contained)
            by-pattern (group-by (comp pattern second) exact)]
        (into #{}
              (mapcat (fn [[p spans]]
                        (let [parts (distinct (map (comp part second) spans))
                              held? (if (contains? bound p)
                                      #(and (contained-parts %) (not (bound-parts %)))
                                      (let [fewest (fn [pt] (reduce min Long/MAX_VALUE
                                                                    (keep #(when (= pt (part (second %))) (rows %))
                                                                          spans)))]
                                        (complement #{(apply min-key fewest (reverse parts))})))]
                          (keep #(when (held? (part (second %))) (second %)) spans))))
              by-pattern)))))

(def ^:private few
  "Fewer spans of a value than this and a `not` reads them faster than it reads
  the tokens of its container: for a value nothing has, 30 ms against 140 on
  3,700 sentences and 60 against 170 on 22,500 words. From about four spans on
  the words lose by it, from about ten the sentences."
  5)

(defn unhinted-not?
  "Whether the body of a `not` is compiled without either hint, its spans not
  held and `within` as its definition says it. `outside` holds the vars bound
  outside it and `rows` gives how many spans match a clause's exact value.

  - Part of the body shares no var with the rest and none with the outside. The
    hints make walking that part look cheap, and SQLite then walks all of it
    before the part that decides the `not`.
  - The body is one containment and every exact value in it has fewer than
    `few` spans."
  [clauses outside rows]
  (let [vars-of (fn [c] (filter clauses/var? (tree-seq coll? seq c)))
        vars (into (set outside) (mapcat vars-of) clauses)
        part (union-find vars (mapcat #(let [vs (vars-of %)] (map vector vs (rest vs))) clauses))
        tied (set (map part outside))
        parts (group-by #(contains? tied (part (first (vars-of %)))) clauses)
        exact (filter exact-value clauses)]
    (or (and (contains? parts true) (contains? parts false))
        (and (= 1 (count (filter #(containment (first %)) clauses)))
             (boolean (seq exact))
             (every? #(some-> (rows %) (< few)) exact)))))

(def ^:private count-limit
  "The most spans of one value `value-rows` counts. It only has to tell a rare
  value from a common one."
  10000)

(defn value-rows
  "How many spans match each exact value of `clauses` (one resolved query, or
  the body of a `not` in it when `nested?`), as `{clause n}`, for `held-spans`
  to choose the leading part by and `unhinted-not?` to tell a rare value by.
  Read from `idx_spans_layer_value` alone, and only where there is a choice: a
  containment and, at the top level, two exact values. A `not` counts to `few`.
  `layer-ids` gives a clause's resolved layer ids."
  [db clauses layer-ids & [nested?]]
  (let [exact (filter #(and (exact-value %) (seq (layer-ids %))) clauses)
        in-nots (into {} (comp (filter #(= :not (first %))) (map #(value-rows db (rest %) layer-ids true))) clauses)]
    (if-not (and (if nested? (seq exact) (next exact)) (some #(containment (first %)) clauses))
      in-nots
      (into in-nots
            (map (fn [c]
                   [c (:n (psc/q1 db {:select [[:%count.* :n]]
                                      :from [[{:select [[[:inline 1] :one]] :from [:spans]
                                               :where [:and
                                                       [:in :span_layer_id (layer-ids c)]
                                                       [:in :value (mapv psc/write-json (exact-value c))]]
                                               :limit (if nested? few count-limit)}
                                              :v]]}))]))
            exact))))
