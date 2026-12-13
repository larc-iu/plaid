(ns plaid.sql.token-profiles
  "Token profiles: for the tokens of one layer whose surface is one of a list
  of values, what each one carries (its spans on named layers, its
  single-token vocabulary links, the tokens of named child layers inside it
  with their own spans and links, each entity with the metadata keys named),
  with identical (surface, profile) pairs counted. One row per distinct pair,
  so an app learns how a project annotates a form without reading the
  documents that hold it.

  The query language cannot say this: it has one level of grouping and no
  optional match. As in `/query/token-counts`, surfaces are cut by code point
  in Java from each text read once, not by a SQLite callback per token.

  Every row read is of the layer's project: the named layers are checked to
  be in it, and links come only from the vocabularies the project uses.

  The large reads come packed. Read row by row, the driver's calls per
  column cost about 2 µs a row, most of the time on a large project. So
  SQLite joins each row's fields with U+001F and a group's rows with U+001E
  (`group_concat`), and Java splits them. Neither character is in an id, a
  number, a metadata key or a JSON text, which escapes control characters."
  (:require [clojure.data.json :as json]
            [clojure.string :as str]
            [next.jdbc :as jdbc]
            [next.jdbc.result-set :as rs]
            [plaid.sql.common :as psc]
            [plaid.sql.query.exec :as exec]
            [plaid.util.canonical :as canonical])
  (:import [java.util ArrayList HashMap HashSet TreeMap]))

(def row-cap
  "The most rows an answer holds, the query language's group cap. Past it
  the first rows in order come back with `:truncated`."
  100000)

(defn- refuse! [msg] (throw (ex-info msg {:code 400})))

(defn- rows
  "A small read's rows as vectors, nothing coerced."
  [db sql-vec]
  (rest (jdbc/execute! db sql-vec {:builder-fn rs/as-unqualified-arrays})))

(defn- marks [n] (str/join ", " (repeat n "?")))

(defn- check-interrupt!
  "Stop at the time limit: the watchdog interrupts the thread, and
  `exec/run-heavy` answers an interrupt as the query's time limit."
  []
  (when (.isInterrupted (Thread/currentThread))
    (throw (InterruptedException. "token profiles interrupted"))))

(defn- packed!
  "Call `(f group fields)` on each row of `sql`. Its last column holds, per
  group, the group's rows joined with U+001E and each row's fields with
  U+001F, and the columns before it are the group's (`group`, a vector)."
  [^java.sql.Connection conn sql params f]
  (with-open [ps (.prepareStatement conn sql)]
    (dorun (map-indexed (fn [i p] (.setObject ps (int (inc i)) p)) params))
    (with-open [rs (.executeQuery ps)]
      (let [k (.getColumnCount (.getMetaData rs))]
        (while (.next rs)
          (check-interrupt!)
          (let [group (mapv #(.getString rs (int %)) (range 1 k))]
            (when-let [s (.getString rs (int k))]
              (doseq [^String r (.split ^String s "\u001e")]
                (f group (.split r "\u001f" -1))))))))))

(defn- pack
  "The SQL of a packed row of `fields` (SQL expressions), to close with `)`,
  or with an ORDER BY of the group's rows and `)`."
  [& fields]
  (str "group_concat(" (str/join " || char(31) || " fields) ", char(30)"))

(defn- add! [^HashMap m k x]
  (let [^ArrayList l (or (.get m k) (let [l (ArrayList.)] (.put m k l) l))]
    (.add l x)))

;; --- Layers -----------------------------------------------------------------

(defn- resolve-layers
  "The layer's project, checking the child layers (other token layers of its
  text layer) and the span layers (of it or of a child layer) are of it. A
  layer outside this project, or not in the role named, is a 400 that does
  not say which of the two it is."
  [db layer-id child-ids span-ids]
  (let [[_ project text-layer] (or (first (rows db ["SELECT id, project_id, text_layer_id FROM token_layers WHERE id = ?" layer-id]))
                                   ;; only an admin gets here with an id that names no layer
                                   (throw (ex-info "Token layer not found" {:code 404})))
        children (when (seq child-ids)
                   (set (map first (rows db (into [(str "SELECT id FROM token_layers WHERE project_id = ? AND text_layer_id = ? AND id <> ? AND id IN (" (marks (count child-ids)) ")")
                                                   project text-layer layer-id]
                                                  child-ids)))))
        owners (into {} (when (seq span-ids)
                          (rows db (into [(str "SELECT id, token_layer_id FROM span_layers WHERE project_id = ? AND id IN (" (marks (count span-ids)) ")")
                                          project]
                                         span-ids))))
        tokens-of (conj (set children) layer-id)]
    (doseq [c child-ids]
      (when-not (contains? children c)
        (refuse! (str "child-layers: " c " is not another token layer of this layer's text layer"))))
    (doseq [s span-ids]
      (when-not (contains? tokens-of (get owners s))
        (refuse! (str "span-layers: " s " is not a span layer of this layer or of a child layer"))))
    project))

;; --- Surfaces ---------------------------------------------------------------

(defn- slicer
  "A function cutting `body` from code point `begin` to `end`, both clipped
  to the text, as the query language's surface is cut."
  [^String body]
  (let [n (.codePointCount body 0 (.length body))]
    (if (= n (.length body))
      (fn [^long b ^long e]
        (let [hi (min (max b e) n) lo (min (max 0 (min b e)) hi)]
          (.substring body (int lo) (int hi))))
      (let [^ints cps (.toArray (.codePoints body))]
        (fn [^long b ^long e]
          (let [hi (min (max b e) n) lo (min (max 0 (min b e)) hi)]
            (String. cps (int lo) (int (- hi lo)))))))))

(defn- matched-tokens
  "The tokens of `layer-id` outside the `excluded` documents whose surface is
  one of `values`, canonically equivalent spellings comparing equal:
  `[surfaces by-text]`, token id -> surface, and text id -> `[begin end id]`
  of its matched tokens, by begin."
  [conn layer-id values excluded]
  (let [raw (set values)
        composed (set (map canonical/nfc values))
        hit? (fn [^String s] (or (contains? raw s) (contains? composed (canonical/nfc s))))
        bodies (into {} (rows conn ["SELECT x.id, x.body FROM texts x JOIN token_layers l ON l.text_layer_id = x.text_layer_id WHERE l.id = ?" layer-id]))
        cuts (HashMap.)
        surfaces (HashMap.)
        by-text (HashMap.)]
    (when (seq raw)
      ;; one text per document in a layer's text layer, so a group by
      ;; document reads the layer's index in order, with no sort
      (packed! conn (str "SELECT text_id, document_id, " (pack "id" "begin" "end_") " ORDER BY begin)"
                         " FROM tokens WHERE token_layer_id = ? GROUP BY document_id")
               [layer-id]
               (fn [[text doc] [id b e]]
                 (when-not (contains? excluded doc)
                   (let [cut (or (.get cuts text)
                                 (let [f (slicer (or (get bodies text) ""))] (.put cuts text f) f))
                         b (Long/parseLong b)
                         e (Long/parseLong e)
                         s (cut b e)]
                     (when (hit? s)
                       (.put surfaces id s)
                       (add! by-text text [b e id])))))))
    [surfaces by-text]))

;; --- What a profile is made of ----------------------------------------------

(defn- children!
  "Into `out` (parent id -> its children as `[layer-index begin precedence
  end id begin-in-parent end-in-parent]`) the tokens of `child-layer` lying
  inside the tokens `by-text` holds (text id -> `[begin end id]`), whatever
  their layer's overlap mode."
  [conn ^HashMap out layer-index child-layer ^HashMap by-text]
  (let [index (HashMap.)]
    ;; per text: the parents by begin (as read), and the largest end of any
    ;; parent up to each
    (doseq [[text ps] by-text]
      (let [sorted (vec ps)
            n (count sorted)
            begins (long-array n)
            reach (long-array n)]
        (dotimes [i n]
          (let [[b e] (sorted i)]
            (aset begins i (long b))
            (aset reach i (max (long e) (if (pos? i) (aget reach (dec i)) Long/MIN_VALUE)))))
        (.put index text [begins reach sorted])))
    (packed! conn (str "SELECT text_id, " (pack "id" "begin" "end_" "ifnull(precedence, '')") ")"
                       " FROM tokens WHERE token_layer_id = ? GROUP BY document_id")
             [child-layer]
             (fn [[text] [id b e p]]
               (when-let [[^longs begins ^longs reach sorted] (.get index text)]
                 (let [b (Long/parseLong b)
                       e (Long/parseLong e)
                       ;; the last parent beginning at or before the child
                       i (loop [lo 0 hi (alength begins)]
                           (if (< lo hi)
                             (let [mid (quot (+ lo hi) 2)]
                               (if (<= (aget begins mid) b) (recur (inc mid) hi) (recur lo mid)))
                             (dec lo)))
                       p (when-not (= "" p) (Long/parseLong p))]
                   (loop [i i]
                     (when (and (>= i 0) (>= (aget reach i) e))
                       (let [[pb pe pid] (sorted i)]
                         (when (<= e (long pe))
                           (add! out pid [layer-index b p e id (- b (long pb)) (- e (long pb))])))
                       (recur (dec i))))))))))

(defn- sorted-deep [v]
  (cond (map? v) (into (sorted-map) (map (fn [[k x]] [k (sorted-deep x)])) v)
        (sequential? v) (mapv sorted-deep v)
        :else v))

(defn- canonical-json
  "A stored JSON text written the one way its value has, map keys sorted, so
  two equal values are one text."
  ^String [^String s]
  (psc/write-json (sorted-deep (psc/read-metadata-value s))))

(defn- metadata!
  "Into `out` (entity id -> a JSON object of its `keys`, in key order) the
  metadata of the entities `from-sql` lists (its `id` and `document_id`) that
  `keep?` keeps. A key whose value is null is kept."
  [conn ^HashMap out entity-type keys [from-sql & params] keep?]
  (when (seq keys)
    (let [acc (HashMap.)]
      ;; CROSS JOIN keeps the entities outside: each probes the metadata's
      ;; primary key, never the reverse
      (packed! conn (str "SELECT " (pack "e.id" "em.key" "em.value") ") FROM (" from-sql ") e"
                         " CROSS JOIN entity_metadata em ON em.entity_type = ? AND em.entity_id = e.id"
                         " AND em.key IN (" (marks (count keys)) ") GROUP BY e.document_id")
               (concat params [entity-type] keys)
               (fn [_ [id k v]]
                 (when (keep? id)
                   (let [^TreeMap m (or (.get acc id) (let [m (TreeMap.)] (.put acc id m) m))]
                     (.put m k v)))))
      (doseq [[id ^TreeMap m] acc]
        (.put out id (str "{" (str/join "," (map (fn [[k v]] (str (psc/write-json k) ":" (canonical-json v))) m)) "}"))))))

(defn- spans!
  "Into `out` (token id -> `[layer-index span-id value-json]`) the spans of
  `span-layer` over the tokens `keep?` keeps. Value texts repeat, so each is
  made canonical once (`texts`)."
  [conn ^HashMap out layer-index span-layer keep? ^HashMap texts]
  (packed! conn (str "SELECT " (pack "st.token_id" "s.id" "ifnull(s.value, 'null')") ")"
                     " FROM spans s JOIN span_tokens st ON st.span_id = s.id WHERE s.span_layer_id = ? GROUP BY s.document_id")
           [span-layer]
           (fn [_ [token id v]]
             (when (keep? token)
               (add! out token [layer-index id (or (.get texts v) (let [c (canonical-json v)] (.put texts v c) c))])))))

(def ^:private links-sql
  "The project's links over exactly one token, of a vocabulary it uses."
  (str "SELECT vl.id AS id, vl.document_id AS document_id FROM vocab_links vl"
       " JOIN documents d ON d.id = vl.document_id AND d.project_id = ?"
       " JOIN vocab_items vi ON vi.id = vl.vocab_item_id"
       " JOIN project_vocabs pv ON pv.vocab_layer_id = vi.vocab_layer_id AND pv.project_id = d.project_id"
       " WHERE (SELECT count(*) FROM vocab_link_tokens x WHERE x.vocab_link_id = vl.id) = 1"))

(defn- links!
  "Into `out` (token id -> `[link-id item vocab]`) the project's single-token
  links over the tokens `keep?` keeps."
  [conn ^HashMap out project keep?]
  (packed! conn (str "SELECT " (pack "t.token_id" "l.id" "vl.vocab_item_id" "vi.vocab_layer_id") ")"
                     " FROM (" links-sql ") l JOIN vocab_links vl ON vl.id = l.id"
                     " JOIN vocab_items vi ON vi.id = vl.vocab_item_id"
                     " JOIN vocab_link_tokens t ON t.vocab_link_id = l.id GROUP BY l.document_id")
           [project]
           (fn [_ [token id item vocab]]
             (when (keep? token) (add! out token [id item vocab])))))

;; --- Profiles ---------------------------------------------------------------

(defn- by [& fs] (fn [a b] (or (some #(let [c (compare (% a) (% b))] (when-not (zero? c) c)) fs) 0)))

(def ^:private span-order (by first second))
(def ^:private link-order (by first))
;; the canonical token order: begin, precedence (nulls last), end, id
(def ^:private child-order (by #(% 0) #(% 1) #(if (nil? (% 2)) 1 0) #(or (% 2) 0) #(% 3) #(% 4)))

(defn profiles
  "The profiles of the tokens of `layer-id` (see the namespace), as
  `{:profiles [{:value :count :profile}] :truncated bool}`. `body` is the
  request's: `values`, and optionally `span-layers`, `child-layers`,
  `metadata-keys`, `vocab-links` and `exclude-documents`. Runs within the
  query's time limit and takes a turn among the heavy queries, as a
  counting query does."
  [db layer-id body]
  (let [{:keys [values span-layers child-layers metadata-keys vocab-links exclude-documents]} body
        ids (fn [xs] (vec (distinct (map #(str/lower-case (str %)) xs))))
        layer-id (str/lower-case (str layer-id))
        span-ids (ids span-layers)
        child-ids (ids child-layers)
        mkeys (vec (distinct metadata-keys))
        excluded (set (ids exclude-documents))
        work
        (fn [conn]
          (let [project (resolve-layers conn layer-id child-ids span-ids)
                [^HashMap surfaces by-text] (matched-tokens conn layer-id values excluded)
                children (HashMap.)
                _ (dorun (map-indexed (fn [i c] (children! conn children i c by-text)) child-ids))
                kids (HashSet.)
                _ (doseq [^ArrayList l (.values children) [_ _ _ _ id] l] (.add kids id))
                kept? (fn [id] (or (.containsKey surfaces id) (.contains kids id)))
                token-meta (HashMap.)
                span-meta (HashMap.)
                link-meta (HashMap.)
                spans (HashMap.)
                links (HashMap.)
                texts (HashMap.)]
            (doseq [l (cons layer-id child-ids)]
              (metadata! conn token-meta "token" mkeys ["SELECT id, document_id FROM tokens WHERE token_layer_id = ?" l] kept?))
            (dorun (map-indexed (fn [i s] (spans! conn spans i s kept? texts)) span-ids))
            (let [span-kept (HashSet.)]
              (doseq [^ArrayList l (.values spans) [_ id] l] (.add span-kept id))
              (doseq [s span-ids]
                (metadata! conn span-meta "span" mkeys ["SELECT id, document_id FROM spans WHERE span_layer_id = ?" s] #(.contains span-kept %))))
            (when vocab-links
              (links! conn links project kept?)
              (let [link-kept (HashSet.)]
                (doseq [^ArrayList l (.values links) [id] l] (.add link-kept id))
                (metadata! conn link-meta "vocab-link" mkeys [links-sql project] #(.contains link-kept %))))
            (let [sb (StringBuilder.)
                  meta (fn [^HashMap m id] (or (.get m id) "{}"))
                  ;; `(f x)` on each of `xs` in `order`, with commas between
                  each! (fn [order ^ArrayList xs f]
                          (when xs
                            (reduce (fn [first? x] (when-not first? (.append sb ",")) (f x) false)
                                    true
                                    (if (> (.size xs) 1) (sort order xs) xs))))
                  entity! (fn [id]
                            (.append sb "\"metadata\":") (.append sb ^String (meta token-meta id))
                            (.append sb ",\"spans\":[")
                            (each! span-order (.get spans id)
                                   (fn [[layer-index sid value]]
                                     (.append sb "{\"layer\":\"") (.append sb ^String (span-ids layer-index))
                                     (.append sb "\",\"value\":") (.append sb ^String value)
                                     (.append sb ",\"metadata\":") (.append sb ^String (meta span-meta sid)) (.append sb "}")))
                            (.append sb "],\"links\":[")
                            (each! link-order (.get links id)
                                   (fn [[lid item vocab]]
                                     (.append sb "{\"item\":\"") (.append sb ^String item)
                                     (.append sb "\",\"vocab\":\"") (.append sb ^String vocab)
                                     (.append sb "\",\"metadata\":") (.append sb ^String (meta link-meta lid)) (.append sb "}")))
                            (.append sb "]"))
                  counts (HashMap.)
                  n (long-array 1)]
              (doseq [[id surface] surfaces]
                (when (zero? (bit-and (aset n 0 (inc (aget n 0))) 1023)) (check-interrupt!))
                (.setLength sb 0)
                (.append sb "{") (entity! id) (.append sb ",\"children\":[")
                (each! child-order (.get children id)
                       (fn [[layer-index _ _ _ cid rb re]]
                         (.append sb "{\"layer\":\"") (.append sb ^String (child-ids layer-index))
                         (.append sb "\",\"begin\":") (.append sb (long rb))
                         (.append sb ",\"end\":") (.append sb (long re)) (.append sb ",")
                         (entity! cid) (.append sb "}")))
                (.append sb "]}")
                (let [k [surface (.toString sb)]]
                  (.put counts k (inc (long (or (.get counts k) 0))))))
              (let [sorted (sort (by #(nth (key %) 0) #(nth (key %) 1)) counts)]
                {:profiles (mapv (fn [[[surface profile] c]] {:value surface :count c :profile (json/read-str profile)})
                                 (take row-cap sorted))
                 :truncated (> (.size counts) row-cap)}))))]
    (when-not (and (sequential? values) (every? string? values))
      (refuse! "values must be a list of strings"))
    (when-not (every? string? mkeys)
      (refuse! "metadata-keys must be a list of strings"))
    (if (instance? java.sql.Connection db)
      (binding [exec/*query-timeout-ms* (min exec/*query-timeout-ms* exec/*in-transaction-query-timeout-ms*)]
        (exec/run-heavy db work))
      (exec/run-heavy db work))))
