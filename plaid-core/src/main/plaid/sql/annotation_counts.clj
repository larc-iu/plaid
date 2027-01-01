(ns plaid.sql.annotation-counts
  "How many tokens of each document carry a value on a span layer: what an app
  reads to say how much of a field is filled in, over a whole project.

  A token counts when a span of the layer covers it and the span holds a
  value. A null, an empty text and a text of only white space are no value.
  The counts can be split by metadata keys of the spans (plaid-igt asks by the
  provenance keys and decides with the convention's own function which are a
  person's), and narrowed to the tokens whose surface matches a regex, as
  `plaid.sql.token-counts` decides it (plaid-igt's ignored-tokens rule).

  The query language can say the same, and reads every span of the project for
  it each time: on a project of 300 documents and 2.9 million spans that is
  many seconds for every visit of a list. Here a document's counts are kept in
  memory beside its version and creation time, the signature
  `plaid.sql.token-counts` keeps its counts by: every write to a document, one
  of a span or of its metadata included, moves its version on in its own
  transaction. So a list read again reads the versions, and after an edit it
  counts the edited document alone. The versions are read before the spans, so
  a count is never older than the version it is kept beside. A read on a
  transaction's connection (inside a `/batch`) neither reads nor fills the
  cache.

  Few tokens fail the regex (punctuation), so the spans are counted in SQL
  whole, and the ones over a token that fails are counted again and taken off.

  A first read of a large project is split by documents into small parts, each
  waiting for its own turn in the heavy-query queue (`plaid.sql.query.exec`).
  The queue is fair, so another person's query waits for one part and not for
  the whole read."
  (:require [clojure.string :as str]
            [next.jdbc :as jdbc]
            [next.jdbc.result-set :as rs]
            [plaid.sql.common :as psc]
            [plaid.sql.query.exec :as exec]
            [plaid.sql.query.resolve :as resolve]
            [plaid.sql.token-counts :as token-counts]))

(defonce ^:private cache
  ;; [span layer, doc, metadata keys, pattern] -> [[version created] {[value-json ..] n}]
  (java.util.concurrent.ConcurrentHashMap.))

(def ^:private cache-cap 200000)

(def ^:private max-keys
  "The most metadata keys a count is split by: each is a join."
  5)

(defn- refuse! [msg] (throw (ex-info msg {:code 400})))

(defn- rows [db sql-vec]
  (rest (jdbc/execute! db sql-vec {:builder-fn rs/as-unqualified-arrays})))

(defn- marks [n] (str/join ", " (repeat n "?")))

(def ^:private has-value
  "Whether a span's stored value, a JSON text, holds something: not null, and
  not a text of only white space. The quotes go with the spaces."
  (let [escaped (reduce (fn [sql esc] (str "replace(" sql ", '" esc "', '')"))
                        "s.value" ["\\t" "\\n" "\\r"])
        spaces (str/join ", " (concat [34 32 0xa0 0x1680] (range 0x2000 0x200b)
                                      [0x2028 0x2029 0x202f 0x205f 0x3000]))]
    (str "s.value IS NOT NULL AND s.value <> 'null' AND trim(" escaped ", char(" spaces ")) <> ''")))

(defn- tally
  "The covered tokens of `layer` with a value, as `{doc {[value-json ..] n}}`,
  a value-json per key of `ks`, nil for a span without it. `in` narrows them:
  `[:docs ids]` or `[:tokens ids]`."
  [conn layer ks in]
  (let [[kind ids] in
        ms (map #(str "m" %) (range (count ks)))
        ;; CROSS JOIN keeps the written order: spans (or the few tokens) first
        from (if (= kind :tokens)
               "span_tokens st CROSS JOIN spans s ON s.id = st.span_id"
               "spans s CROSS JOIN span_tokens st ON st.span_id = s.id")
        sql (str "SELECT s.document_id, " (str/join (map #(str % ".value, ") ms)) "count(*) FROM " from
                 (str/join (map #(str " LEFT JOIN entity_metadata " % " ON " % ".entity_type = 'span' AND "
                                      % ".entity_id = s.id AND " % ".key = ?") ms))
                 " WHERE s.span_layer_id = ? AND " has-value
                 (case kind
                   :docs (str " AND s.document_id IN (" (marks (count ids)) ")")
                   :tokens (str " AND st.token_id IN (" (marks (count ids)) ")"))
                 " GROUP BY s.document_id" (str/join (map #(str ", " % ".value") ms)))]
    (reduce (fn [m row] (assoc-in m [(first row) (vec (butlast (rest row)))] (last row)))
            {}
            (rows conn (-> [sql] (into ks) (conj layer) (into ids))))))

(defn- less
  "Counts `a` less counts `b`, a group left with none gone."
  [a b]
  (into {} (filter (comp pos? val)) (merge-with + a (update-vals b -))))

(defn- count-docs
  "`{layer {doc {[value-json ..] n}}}` for `wanted`, `[[layer token-layer
  docs]]`, at most 500 documents each, read now on `conn`."
  [conn ks matcher wanted]
  (let [;; the tokens the regex drops, once for the layers that share them
        dropped (memoize (fn [token-layer docs] (token-counts/unmatched conn matcher token-layer docs)))]
    (into {}
          (for [[layer token-layer docs] wanted]
            [layer (reduce (partial merge-with less)
                           (tally conn layer ks [:docs docs])
                           (when matcher
                             (map #(tally conn layer ks [:tokens %])
                                  (partition-all 500 (dropped token-layer docs)))))]))))

(def ^:private part-docs
  "How many documents are counted in one turn."
  10)

(defn- in-parts
  "Runs `(f conn docs)` over `docs` in parts of `part-docs`, each in a turn of
  its own among the heavy queries, as many side by side as the queue lets run.
  On a transaction's connection one after the other. The first failure ends
  it: the parts under way finish, no other starts, and it is thrown."
  [db f docs]
  (let [deadline (exec/deadline-from-now)
        parts (partition-all part-docs docs)
        todo (atom parts)
        failure (atom nil)
        work (fn []
               (when-let [part (when-not @failure (ffirst (swap-vals! todo rest)))]
                 (try (exec/run-heavy db #(f % part) deadline)
                      (catch Throwable t (compare-and-set! failure nil t)))
                 (recur)))]
    (if (or (instance? java.sql.Connection db) (= 1 (count parts)))
      (work)
      (run! deref (mapv (fn [_] (future (work))) (range (min exec/heavy-query-permits (count parts))))))
    (some-> @failure throw)))

(defn counts
  "For each span layer of `layer-ids` the user can read, each document's count
  of tokens with a value on it, as `[[layer-id document-id v1 .. n]]`, a row
  per distinct combination of the spans' values under `metadata-keys` (nil for
  a span without the key). `value`, a regex spec or nil, counts only tokens
  whose surface matches it. A document with none has no row. A token under two
  spans of one layer counts once for each. A layer the user cannot read is
  left out, as a query's scope leaves it out."
  [db user-id layer-ids metadata-keys value]
  (when-not (and (sequential? layer-ids) (every? string? layer-ids))
    (refuse! "layers must be a list of span layer ids"))
  (when-not (and (or (nil? metadata-keys) (sequential? metadata-keys))
                 (every? string? metadata-keys)
                 (<= (count metadata-keys) max-keys))
    (refuse! (str "metadata-keys must be a list of at most " max-keys " keys")))
  (let [matcher (when value (token-counts/matcher value))
        ks (vec metadata-keys)
        projects (resolve/effective-scope db user-id nil)
        ids (vec (distinct (map str/lower-case layer-ids)))
        layers (if (and (seq ids) (seq projects))
                 (vec (rest (jdbc/execute! db (psc/format-sql
                                               {:select [:id :project_id :token_layer_id] :from [:span_layers]
                                                :where [:and [:in :id ids] [:in :project_id (vec projects)]]})
                                           {:builder-fn rs/as-unqualified-arrays})))
                 [])
        cached? (not (instance? java.sql.Connection db))
        ^java.util.Map cache cache
        ;; project -> {doc signature}. Before the spans.
        sigs (if (empty? layers)
               {}
               (reduce (fn [m [id project version created]] (assoc-in m [project id] [version created]))
                       {}
                       (let [ps (vec (distinct (map second layers)))]
                         (rows db (into [(str "SELECT id, project_id, version, created_at FROM documents WHERE project_id IN ("
                                              (marks (count ps)) ")")]
                                        ps)))))
        k (fn [layer doc] [layer doc ks (:key matcher)])
        found (atom {}) ; [layer doc] -> {[value-json ..] n}
        ;; The documents of `docs` still to count, `[[layer token-layer docs]]`.
        ;; What the cache holds of the others is found.
        missing (fn [docs]
                  (vec (for [[layer project token-layer] layers
                             :let [docs (filterv (fn [doc]
                                                   (when-let [sig (get-in sigs [project doc])]
                                                     (let [[had n] (when cached? (.get cache (k layer doc)))]
                                                       (if (= had sig)
                                                         (do (swap! found assoc [layer doc] n) false)
                                                         true))))
                                                 docs)]
                             :when (seq docs)]
                         [layer token-layer docs])))
        project-of (into {} (map (juxt first second)) layers)
        ;; Asked again at each part's turn: another read may have counted it
        ;; during the wait. A part is kept as soon as it is counted, so a read
        ;; past its time limit leaves less for the next one.
        count-part (fn [conn docs]
                     (let [wanted (missing docs)
                           fresh (count-docs conn ks matcher wanted)]
                       (doseq [[layer _ docs] wanted
                               doc docs
                               :let [n (get-in fresh [layer doc] {})]]
                         (swap! found assoc [layer doc] n)
                         (when cached?
                           (.put cache (k layer doc) [(get-in sigs [(project-of layer) doc]) n])))))]
    (when (and cached? (> (.size cache) cache-cap)) (.clear cache))
    (when-let [docs (seq (into (sorted-set) (mapcat peek) (missing (mapcat keys (vals sigs)))))]
      (in-parts db count-part docs))
    (vec (for [[layer project] layers
               doc (keys (sigs project))
               [vs n] (get @found [layer doc])]
           (-> [layer doc] (into (map #(some-> % psc/read-metadata-value)) vs) (conj n))))))
