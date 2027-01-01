(ns plaid.sql.token-counts
  "How many tokens of each layer, per document, have a surface that matches a
  regex: what an app's word count reads when some tokens of its word layer are
  not words to it (plaid-igt's ignored-tokens rule, so that punctuation ud's
  Tokenize made is no word there).

  The query language can say the same (`[:token ?t {:layer .. :value {:regex ..}}]`
  grouped by document), but it slices each token's surface out of its text with
  SQLite's `substr`, which walks the body from its start, once per token: on a
  document of 180,000 tokens that ran past the query timeout. Here each text body
  is read once and cut by code point in Java, so the cost is that of reading the
  tokens' offsets.

  A count is kept in memory per layer, document and pattern, beside the
  document's version, which every write to the document moves on (strict mode
  rests on it), and the number of the layer's tokens there. A read whose
  signature matches answers from it, so a list read again costs a read of the
  versions. Only committed state is kept: a read on a transaction's connection
  (inside a `/batch`) neither reads nor fills the cache, since what it sees may
  still roll back while a later write lands on the same version and count.

  The number of a layer's tokens in a document is kept the same way, under no
  pattern, beside the document's version and creation time (`plain-counts`).
  It is what the project list's query of tokens per layer reads
  (`layer-totals`), and the signature above takes it from there. Every write
  that adds, removes or moves a token of a document bumps that document's
  version in its own transaction, a document restored from history comes back
  at a version past every one it had, and an id is never used twice except
  after a project is purged, whose documents come back with a new creation
  time. The versions are read before the tokens are counted, so a count is
  never older than the version it is kept beside.

  A surface matches as the query language's REGEXP decides
  (`plaid.query.clauses/canonical-finder`): as stored, or in NFC with the pattern
  in NFC, or, for a pattern that names a combining mark, in NFD."
  (:require [clojure.string :as str]
            [next.jdbc :as jdbc]
            [next.jdbc.result-set :as rs]
            [plaid.query.clauses :as clauses]
            [plaid.sql.common :as psc]
            [plaid.sql.query.exec :as exec]
            [plaid.sql.query.resolve :as resolve]
            [plaid.util.codepoint :as cp])
  (:import [java.util.regex Pattern]))

(def ^:dynamic *timeout-ms*
  "How long one count may run before it is refused 422 `query-timeout`, as a
  query is."
  30000)

(defn- refuse!
  ([code msg] (throw (ex-info msg {:code code})))
  ([code error-code msg] (throw (ex-info msg {:code code :error-code error-code}))))

(defn- pattern-of
  "The compiled pattern for a `{:regex .. :flags \"i\"?}` spec, or a 400."
  ^Pattern [spec]
  (when-not (map? spec)
    (refuse! 400 "value must be {\"regex\": \"...\"}"))
  (let [{:keys [regex flags]} spec]
    (case (clauses/regex-spec-problem regex flags)
      :not-string (refuse! 400 "value must be {\"regex\": \"...\"}")
      :too-long (refuse! 400 (str "regex is too long (max " clauses/regex-max-len " chars)"))
      :flags (refuse! 400 (str "regex flags " (pr-str flags) " unsupported (only \"i\")"))
      nil)
    (let [p (if (and flags (str/includes? flags "i")) (str "(?iu)" regex) regex)]
      (try (clauses/compile-regex p)
           (catch java.util.regex.PatternSyntaxException e
             (refuse! 400 (str "invalid regex: " (.getMessage e))))))))

(defn matcher
  "A regex spec as what counts by it: `:matches?`, a predicate on a surface,
  and `:key`, which names the pattern in a cache. A 400 for a bad spec."
  [spec]
  (let [^Pattern pattern (pattern-of spec)]
    {:matches? (clauses/canonical-finder pattern)
     :key (str (.flags pattern) ":" (.pattern pattern))}))

(defonce ^:private cache
  ;; [layer doc pattern] -> [[token count, document version] count], and
  ;; [layer doc nil] -> [[document version, created at] token count]
  (java.util.concurrent.ConcurrentHashMap.))

(def ^:private cache-cap 200000)

(defn- rows
  "A read's rows as vectors, ids as strings, nothing coerced."
  [db sql-map]
  (jdbc/execute! db (psc/format-sql sql-map) {:builder-fn rs/as-unqualified-arrays}))

(defn- plain-counts
  "How many tokens of each layer of `layers` (`[[layer-id project-id]]`) each
  document of its project holds, as `[[layer-id document-id n]]` with n > 0.
  `cached?` false reads them all now, true answers what it can from the
  cache and counts the rest, one read per layer."
  [db layers cached?]
  (if-not cached?
    (vec (rest (rows db {:select [:token_layer_id :document_id [[:count :*]]]
                         :from [:tokens]
                         :where [:in :token_layer_id (mapv first layers)]
                         :group-by [:token_layer_id :document_id]})))
    ;; The versions first: a count read after them is never older.
    (let [docs (group-by second (rest (rows db {:select [:id :project_id :version :created_at]
                                                :from [:documents]
                                                :where [:in :project_id (vec (distinct (map second layers)))]})))
          ^java.util.Map cache cache
          out (java.util.ArrayList.)]
      (when (> (.size cache) cache-cap) (.clear cache))
      (doseq [[layer project] layers]
        (let [ds (docs project)
              known (into {} (keep (fn [[doc _ version created]]
                                     (let [[sig n] (.get cache [layer doc nil])]
                                       (when (= sig [version created]) [doc n]))))
                          ds)
              missing (vec (remove known (map first ds)))
              ;; With nothing known (a cold read) the layer is counted whole.
              count-in (fn [docs]
                         (rest (rows db {:select [:document_id [[:count :*]]]
                                         :from [:tokens]
                                         :where (cond-> [:and [:= :token_layer_id layer]]
                                                  docs (conj [:in :document_id (vec docs)]))
                                         :group-by [:document_id]})))
              counted (into {} (if (empty? known)
                                 (count-in nil)
                                 (mapcat count-in (partition-all 500 missing))))]
          (doseq [[doc _ version created] ds
                  :when (not (contains? known doc))]
            (.put cache [layer doc nil] [[version created] (get counted doc 0)]))
          (doseq [[doc n] (concat known counted)
                  :when (pos? n)]
            (.add out [layer doc n]))))
      (vec out))))

(defn layer-totals
  "How many tokens each token layer of the projects `scope` (project ids)
  holds, as `[[layer-id n]]` with n > 0, by layer id: what a query of
  tokens grouped by their layer answers (`plaid.sql.query.exec`). Read on
  `conn`, which must not hold a transaction, from the cache where the
  documents have not moved."
  [conn scope]
  (let [layers (vec (rest (rows conn {:select [:id :project_id] :from [:token_layers]
                                      :where [:in :project_id (vec scope)]})))]
    (if (empty? layers)
      []
      (->> (plain-counts conn layers true)
           (reduce (fn [m [layer _ n]] (update m layer (fnil + 0) n)) {})
           (sort-by key)
           (mapv vec)))))

(defn unmatched
  "The ids of the tokens of `layer` whose surface the `matcher` does not find,
  in the documents `docs`, at most 500. Read on `conn`, each text once."
  [conn {:keys [matches?]} layer docs]
  (let [bodies (atom {})
        cut-in (fn [text]
                 (or (get @bodies text)
                     (let [cut (cp/slicer (or (ffirst (rest (rows conn {:select [:body] :from [:texts] :where [:= :id text]}))) ""))]
                       ;; the tokens come text by text, so one is kept
                       (reset! bodies {text cut})
                       cut)))]
    (into []
          (keep (fn [[id text begin end]]
                  (when-not (matches? ((cut-in text) (long begin) (long end))) id)))
          (rest (rows conn {:select [:id :text_id :begin :end_] :from [:tokens]
                            :where [:and [:= :token_layer_id layer] [:in :document_id (vec docs)]]
                            :order-by [:document_id]})))))

(defn- count-doc
  "The tokens of `layer` in `doc` whose surface `matches?`, read now: the
  layer's tokens there, and the one text they lie in, read once. With
  `extents?`, tokens of one extent count once together."
  [db matches? extents? layer doc]
  (let [toks (rest (rows db {:select [:begin :end_ :text_id] :from [:tokens]
                             :where [:and [:= :token_layer_id layer] [:= :document_id doc]]}))
        text (nth (first toks) 2 nil)
        body (or (when text
                   (ffirst (rest (rows db {:select [:body] :from [:texts] :where [:= :id text]}))))
                 "")
        cut (cp/slicer body)]
    (count (into [] (comp (map (fn [[begin end]] [begin end]))
                          (if extents? (distinct) identity)
                          (filter (fn [[begin end]] (matches? (cut (long begin) (long end))))))
                 toks))))

(defn counts
  "For each of `layer-ids` the user can read, each document's count of tokens
  whose surface matches `value` (a regex spec), as `[[layer-id document-id n]]`.
  A document with tokens of the layer and no match counts 0. A layer the user
  cannot read is left out, as a query's scope leaves it out. With
  `distinct-extents`, tokens of a document with the same begin and end count
  once together: how many words have a morpheme, where a word's morphemes all
  have its extent."
  [db user-id layer-ids value distinct-extents]
  (when-not (and (sequential? layer-ids) (every? string? layer-ids))
    (refuse! 400 "layers must be a list of token layer ids"))
  (when-not (contains? #{nil true false} distinct-extents)
    (refuse! 400 "distinct-extents must be true or false"))
  (let [{:keys [matches? key]} (matcher value)
        pkey (if distinct-extents [key :extents] key)
        projects (resolve/effective-scope db user-id nil)
        ids (vec (distinct (map str/lower-case layer-ids)))
        layers (if (and (seq ids) (seq projects))
                 (vec (rest (rows db {:select [:id :project_id] :from [:token_layers]
                                      :where [:and [:in :id ids] [:in :project_id (vec projects)]]})))
                 [])
        deadline (+ (System/currentTimeMillis) (long *timeout-ms*))
        ;; A route's :db is the datasource, except inside a batch, where it is
        ;; the open transaction's connection.
        cached? (not (instance? java.sql.Connection db))]
    (if (empty? layers)
      []
      (let [groups (plain-counts db layers cached?)
            versions (into {} (rest (rows db {:select [:d.id :d.version]
                                              :from [[:documents :d]]
                                              :where [:in :d.project_id (vec (distinct (map second layers)))]})))
            out (java.util.ArrayList.)]
        (when (> (.size ^java.util.Map cache) cache-cap) (.clear ^java.util.Map cache))
        (doseq [[layer doc cnt] groups]
          (when (> (System/currentTimeMillis) deadline)
            (refuse! 422 exec/timed-out "Counting took longer than the time limit."))
          (let [k [layer doc pkey]
                sig [cnt (get versions doc)]
                [had n] (when cached? (.get ^java.util.Map cache k))
                n (if (and cached? (= had sig))
                    n
                    (let [n (count-doc db matches? distinct-extents layer doc)]
                      (when cached? (.put ^java.util.Map cache k [sig n]))
                      n))]
            (.add out [layer doc n])))
        (vec out)))))
