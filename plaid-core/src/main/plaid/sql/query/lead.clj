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

(defn- narrowed?
  "Whether `clause` names a few tokens by itself: by id, or by an exact
  metadata value."
  [[head _ cmap]]
  (and (= :token head)
       (or (contains? cmap :id)
           (some #(or (string? %) (contains? % :literal))
                 (filter #(or (string? %) (map? %)) (vals (:metadata cmap)))))))

(defn checked-vars
  "The tokens and the relations of `clauses` (one conjunction) that are found
  through a relation, so that their place in a container is only a CHECK, as a
  set of vars. `outside` holds the vars bound outside, when the conjunction is
  the body of a `not`.

  Relations and the coverages at their ends lead from one token of a tree to
  the next by a seek at every step. Of the tokens they tie together one is
  enough to come in by from the container, and with one bound outside none is
  needed. The containment of the others (`plaid.sql.query.compile/within-pred`)
  and the document of the relations are written so that no index serves them
  from the container's side. This changes no row, only the plan. Left to
  itself SQLite may read all the tokens of the container for each of them and
  test the relations on what comes of it, which it does on statistics from
  short documents: a pattern of two branches then took over 30 s on 45,000
  words.

  The one to come in by is the first whose span has an exact value, else the
  first. Where the container is itself one of a few (`narrowed?`) all its
  tokens are few as well, and nothing is checked."
  [clauses outside]
  (let [positive (remove #(= :not (first %)) clauses)
        relations (filter #(= :relation (first %)) positive)
        ends (fn [[_ _ cmap]] (filter clauses/var? (keep #(get cmap %) [:source :target])))
        seeks (concat (for [[head a b] positive :when (#{:covers :source :target} head)] [a b])
                      (for [[_ r :as c] relations, end (ends c)] [r end]))
        in (distinct (filter #(= :within (first %)) positive))
        part (union-find (distinct (concat outside (mapcat identity seeks) (mapcat rest in))) seeks)
        related? (into #{} (map (comp part second)) relations)
        bound? (into #{} (map part) outside)
        narrow? (into #{} (comp (filter narrowed?) (map second)) positive)
        exact? (into #{} (comp (filter exact-value) (map second)) positive)
        tagged? (into #{} (keep (fn [[head a b]] (when (and (= :covers head) (exact? a)) b))) positive)
        by-place (->> in
                      (filter (fn [[_ child parent]]
                                (and (related? (part child))
                                     (or (bound? (part child)) (not (narrow? parent))))))
                      (group-by (fn [[_ child parent]] [(part child) parent])))
        found? (into #{} (map ffirst) by-place)]
    (into (into #{} (comp (map second) (filter (comp found? part))) relations)
          (mapcat (fn [[[p _] within]]
                    (let [tokens (map second within)]
                      (if (bound? p)
                        tokens
                        (remove #{(or (first (filter tagged? tokens)) (first tokens))} tokens)))))
          by-place)))

(defn regex-parts
  "The contained parts of `clauses` (one top-level conjunction) in the order to
  read them, each `[token span ..]`, or nil to leave the order to SQLite.

  Where two or more tokens meet only in one container, and all that is said of
  each is a regex on a span over it, the container is read first, then one token
  and its spans before the next token. SQLite takes a regex to pass nearly every
  row and a container to hold about one token, so on some statistics it pairs
  all the tokens of a sentence first and tests the regexes on the pairs: 2 to
  5 s on 22,500 words, against 0.3 s in this order on any statistics. The
  container comes first because the way to it from a token reads half a
  document: 8 s for a regex that most glosses match, against 2.7 s.

  Any other condition on a part (an exact value, a document, a relation, a
  neighbour) may be the better place to start from, so then there is no order.
  Nor is there one where the pattern binds anything but the parts, their
  container and the spans over it: every later sentence, say, would be read
  before the parts, once for each (6 s against 0.2 s). Nor where the container
  names no layer, since every token would be read as one. Any other condition
  on the container, or a `not`, is no matter."
  [clauses]
  (let [positive (remove #(= :not (first %)) clauses)
        contained (filter #(containment (first %)) positive)
        [container & others] (distinct (map #(nth % 2) contained))
        tokens (distinct (map second contained))
        token? (set tokens)
        covers (filter #(and (= :covers (first %)) (token? (nth % 2))) positive)
        spans (group-by #(nth % 2) covers)
        span? (set (map second covers))
        of-parts (into token? span?)
        ;; a resolved clause also carries its layer ids, under a qualified key
        only? (fn [ks cmap] (and (every? #(or (ks %) (qualified-keyword? %)) (keys cmap))
                                 (not (clauses/var? (:layer cmap)))))
        regex? (fn [v] (and (map? v) (contains? v :regex)))
        allowed? (fn [[head a b]]
                   (case head
                     :token (only? #{:layer} b)
                     :span (and (only? #{:layer :value} b)
                                (or (not (contains? b :value)) (regex? (:value b))))
                     :covers (and (span? a) (token? b))
                     (:within :first-in :last-in) true
                     :precedes* (and (token? a) (token? b))
                     false))
        known? (into (conj of-parts container)
                     (keep (fn [[head a b]] (when (and (= :covers head) (= container b)) a)))
                     positive)
        binds-more? (fn [[head & args]]
                      (and (not (contains? clauses/layer-clauses head))
                           (not-every? known? (filter clauses/var? args))))
        mentions? (fn [clause] (some of-parts (tree-seq coll? seq clause)))
        with-regex (into #{} (keep (fn [[head a b]] (when (and (= :span head) (regex? (:value b))) a))) positive)]
    (when (and (next tokens) (empty? others) (not (token? container))
               (= (count covers) (count span?))
               (every? (fn [t] (some (comp with-regex second) (spans t))) tokens)
               (every? #(or (not (mentions? %)) (allowed? %)) positive)
               (not-any? binds-more? positive)
               (some (fn [[head a b]] (and (= :token head) (= a container) (:layer b) (not (clauses/var? (:layer b)))))
                     positive))
      (mapv (fn [t] (into [t] (map second) (spans t))) tokens))))

(defn bare-parts
  "The contained tokens of `clauses` (one conjunction) in the order to read
  them, each `[token]`, or nil to leave the plan to SQLite. `outside` holds the
  vars bound outside, when the conjunction is the body of a `not`.

  Where all that is said of two or more tokens is their layer, the one
  container they are `within`, which comes before which and perhaps their
  document, the container is read first and then the tokens, each reached by
  where it begins. A token directly after one already read comes next (it is one
  seek), and those with such a neighbour come before the others. In a `not`
  whose container is bound outside, the order is left to SQLite. This is how
  igt's Search asks for words side by side (`w[] w[]`, and `w[POS=\"n\"] w[]`,
  whose value stands in a `not`).

  The other ways in are from a word to its sentence, which reads the sentences
  of half a document, and to the words by where they end, which reads the words
  of half a document. SQLite takes them where its statistics, sampled from short
  documents, say a document holds a handful of tokens: 4 to 17 s for `w[] w[]`
  on 22,500 words, against 0.2 s this way on any statistics.

  Any other positive condition (a value, metadata, a span, a third token that
  is in no container) may be the better place to start from, so then the SQL is
  what it was. A `not` is no matter."
  [clauses outside]
  (let [positive (remove #(= :not (first %)) clauses)
        in (filter #(= :within (first %)) positive)
        [container & others] (distinct (map #(nth % 2) in))
        token? (set (map second in))
        orders (filter #(#{:precedes :precedes*} (first %)) positive)
        [direct loose] ((juxt filter remove) #(= :precedes (first %)) orders)
        tokens (distinct (mapcat rest (concat direct loose)))
        doc-of? (fn [t] (and (clauses/field-ref? t) (= ["doc"] (clauses/field-path t))))
        document? (into #{} (keep (fn [[head a]] (when (= :document head) a))) positive)
        allowed? (fn [[head a b]]
                   (case head
                     :token (and (or (token? a) (= container a))
                                 (every? #(or (#{:layer :doc} %) (qualified-keyword? %)) (keys b))
                                 (not (clauses/var? (:layer b))) (not (map? (:doc b))))
                     (:within :document) true
                     (:precedes :precedes* :!=) (and (token? a) (token? b))
                     := (and (doc-of? a) (document? b))
                     false))
        ;; nil where `precedes` goes round in a circle
        in-order (loop [left tokens order []]
                   (let [after (fn [ts] (into #{} (keep (fn [[_ a b]] (when (some #{a} ts) b))) direct))]
                     (if (empty? left)
                       order
                       (when-let [t (or (first (filter (after order) left))
                                        (first (remove (after left) left)))]
                         (recur (remove #{t} left) (conj order t))))))
        layered (into #{} (keep (fn [[head a b]] (when (and (= :token head) (:layer b)) a))) positive)]
    (when (and (next tokens) (empty? others) (not (token? container))
               (= token? (set tokens))
               (not-any? (set outside) tokens)
               (or (empty? outside) (some #{container} outside))
               (every? layered (cons container tokens))
               (every? allowed? positive))
      (some->> in-order (mapv vector)))))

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
