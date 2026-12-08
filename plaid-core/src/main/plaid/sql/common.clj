(ns plaid.sql.common
  "Foundation helpers for the SQL store.

  Ids, JSON ser/de, timestamps, name validation, query execution, and the
  read primitives every entity namespace is built from.

  The pool and the transaction wrapper live in `plaid.sql.datasource`, the
  audit-capture machinery in `plaid.sql.audit-write`, and the audited row
  writers in `plaid.sql.crud`."
  (:require [clojure.data.json :as json]
            [clojure.string :as str]
            [honey.sql :as sql]
            [next.jdbc :as jdbc]
            [next.jdbc.result-set :as rs]
            [taoensso.timbre :as log]
            [plaid.server.config :refer [config]]
            [plaid.util.storable-text :as storable])
  (:import (java.security SecureRandom)
           (java.time Instant)
           (java.util UUID)
           (javax.sql DataSource)))

;; ============================================================
;; UUIDs (stored as TEXT for portability)
;; ============================================================

(defn ->uuid
  "Coerce input to a java.util.UUID. Accepts UUIDs and uuid-shaped strings."
  ^UUID [x]
  (cond
    (instance? UUID x) x
    (string? x) (UUID/fromString x)
    :else (throw (ex-info "Cannot coerce to UUID" {:value x :code 400}))))

(def ^:private ^SecureRandom secure-random
  "Shared CSPRNG for id generation. SecureRandom#nextLong is thread-safe
  (internally synchronized), so one instance suffices. Using a CSPRNG keeps
  the 74 random bits unguessable — same non-enumerability the old v4
  `UUID/randomUUID` gave us."
  (SecureRandom.))

(def ^:private mono
  "The last millisecond an id was minted in, and how many were minted in it.
  RFC 9562's monotonic counter: `rand_a`'s 12 bits count within the
  millisecond, so ids minted in one millisecond still sort in the order they
  were made."
  (atom {:ts 0 :seq 0}))

(def ^:private MAX-SEQ 0xFFF)

(defn new-uuid
  "Generate a fresh time-ordered UUIDv7 (RFC 9562): a 48-bit big-endian
  Unix-millisecond timestamp, a 12-bit counter within that millisecond, then
  62 random bits. Same 128-bit `java.util.UUID` shape and TEXT storage as the
  previous v4 generator - the only behavioral change is that ids minted close
  in time now sort close together, so inserts into the id / foreign-key
  B-tree indexes stay local instead of scattering randomly. Still
  non-enumerable (62 CSPRNG bits).

  The counter matters because every read is id-ordered: a bulk create mints
  its ids inside one millisecond, and with random low bits those rows came
  back shuffled, so which of two annotations on a token the editor showed was
  a coin flip. Counting within the millisecond makes id order creation order.
  A millisecond that mints more than 4096 ids borrows the next one, which
  keeps the order rather than repeating it.

  Ordering across PROCESSES is still only as good as their clocks, so a caller
  that needs a total commit order keys on `operations.ts` (see the strict
  monotonic ts logic above), not on the id.

  The SQL layer stores these as TEXT via the JDBC driver's UUID#toString
  rendering; reads coerce TEXT back to UUID in the q/q1 result builder (see
  `coerce-id-cols` below)."
  ^UUID []
  (let [{ts :ts counter :seq} (swap! mono
                                     (fn [{:keys [ts] n :seq}]
                                       (let [now (System/currentTimeMillis)]
                                         (cond
                                           (> now ts) {:ts now :seq 0}
                                           (< n MAX-SEQ) {:ts ts :seq (inc n)}
                                           ;; This millisecond is full: take
                                           ;; the next one rather than repeat
                                           ;; an order.
                                           :else {:ts (inc ts) :seq 0}))))
        lo (.nextLong secure-random)         ; supplies rand_b (62 bits)
        ;; msb: ts(48) | version(4)=0x7 | counter(12)
        msb (bit-or (bit-shift-left ts 16)
                    0x7000
                    (bit-and counter 0x0FFF))
        ;; lsb: variant(2)=0b10 | rand_b(62)
        lsb (bit-or (bit-shift-left 1 63)
                    (bit-and lo 0x3FFFFFFFFFFFFFFF))]
    (UUID. msb lsb)))

(def ^:private uuid-result-columns
  "SQL result keys whose schema meaning is always a UUID. Ambiguous string
  identifiers (`user_id`, `service_id`) are deliberately absent. Generated
  aliases must be declared through q's `:uuid-cols` option."
  #{:batch_id :document_id :entity_id :group_id :op_id :parent_token_layer_id
    :project_id :relation_layer_id :source_span_id :span_id :span_layer_id
    :target_span_id :text_id :text_layer_id :token_id :token_layer_id
    :vocab_item_id :vocab_layer_id :vocab_link_id})

(def ^:private string-id-columns
  "Schema columns that end in `_id` but intentionally contain application
  strings rather than UUIDs."
  #{:owner_user_id :service_id :user_id})

(defn- source-table [query]
  (letfn [(table-key [source]
            (cond
              (keyword? source) (keyword (name source))
              (sequential? source) (table-key (first source))
              :else nil))]
    (when (map? query)
      (or (table-key (:insert-into query))
          (table-key (:update query))
          (table-key (:delete-from query))
          (table-key (:from query))))))

(defn- uuid-result-column?
  [table row explicit-uuid-cols explicit-string-cols k]
  (and (not (contains? string-id-columns k))
       (not (contains? explicit-string-cols k))
       (or (contains? explicit-uuid-cols k)
           (contains? uuid-result-columns k)
           ;; Most entity tables use UUID primary keys; users.id is the one
           ;; intentionally string-valued primary key.
           (and (= k :id) (not= table :users))
           ;; audit_writes.target_id follows target_table's identity type.
           (and (= k :target_id)
                (not= "users" (:target_table row))))))

(defn- coerce-id-cols
  "Convert only explicitly UUID-bearing SQL result columns back to UUID.
  Free text is never converted based on its lexical shape."
  [query opts row]
  (when row
    (let [table (source-table query)
          explicit-uuid-cols (set (:uuid-cols opts))
          explicit-string-cols (set (:string-cols opts))]
      (persistent!
       (reduce-kv
        (fn [acc k v]
          (assoc! acc k
                  (if (and (string? v)
                           (uuid-result-column? table row explicit-uuid-cols explicit-string-cols k))
                    (try (UUID/fromString v) (catch IllegalArgumentException _ v))
                    v)))
        (transient {})
        row)))))

;; ============================================================
;; JSON helpers (config blobs, JSON-encoded scalar values, audit images)
;; ============================================================

(defn- escape-lone-surrogates
  "`s` with every unpaired surrogate written as a `\\uXXXX` escape. A JSON
  text holds one only inside a string, where the escape is the same
  character, and the column would store the raw one as `?`."
  ^String [^String s]
  (if (nil? (storable/problem s))
    s
    (let [n (.length s)
          sb (StringBuilder. (+ n 8))]
      (loop [i 0]
        (if (>= i n)
          (.toString sb)
          (let [c (.charAt s i)
                paired? (and (Character/isHighSurrogate c) (< (inc i) n)
                             (Character/isLowSurrogate (.charAt s (inc i))))]
            (cond
              paired? (do (.append sb c) (.append sb (.charAt s (inc i))) (recur (+ i 2)))
              (Character/isSurrogate c) (do (.append sb (format "\\u%04x" (int c))) (recur (inc i)))
              :else (do (.append sb c) (recur (inc i))))))))))

(defn- json-text
  "`v` as JSON text with every character written as itself: no `\\u` escape
  for a letter outside ASCII and none for `/`, only the escapes JSON requires
  (quote, backslash, control characters) and one for an unpaired surrogate.
  A regex on a stored array or object then reads its letters (`[\"café\"]`,
  not `[\"caf\\u00e9\"]`), and an equality literal encoded here is the same
  text as the stored value."
  ^String [v]
  (escape-lone-surrogates
   (json/write-str v :escape-unicode false :escape-slash false :escape-js-separators false)))

(defn write-json
  "Serialize a Clojure value to a JSON string, as every JSON column stores it
  (see `json-text`)."
  ^String [v]
  (json-text v))

(defn read-json
  "Parse a JSON string back into Clojure data. Returns nil on nil input."
  [s]
  (when (some? s)
    (json/read-str s :key-fn keyword)))

(defn validate-atomic-value!
  "A span's or relation's primary value is an atomic JSON scalar. `noun` is
  the capitalized entity name for the error message."
  [noun value]
  (when-not (or (nil? value) (string? value) (number? value) (boolean? value))
    (throw (ex-info (str noun " value must be atomic (string, number, boolean, or null)")
                    {:value value :code 400}))))

(defn parse-config
  "Read a :config column (JSON string) back into a Clojure map.
  Accepts nil/empty as {}. Keys are kept as STRINGS — config holds
  arbitrary user-supplied editor names whose casing must round-trip."
  [s]
  (cond
    (nil? s) {}
    (= s "") {}
    (string? s) (or (json/read-str s) {})
    (map? s) s
    :else {}))

(defn- sort-maps-deep
  "Recursively replace every map in `v` with a sorted-map so subsequent
  JSON serialization renders keys in a stable byte-for-byte order.
  Vectors / seqs preserve their existing order; non-collection scalars
  pass through unchanged."
  [v]
  (cond
    (map? v) (into (sorted-map)
                   (map (fn [[k vv]] [k (sort-maps-deep vv)]))
                   v)
    (sequential? v) (mapv sort-maps-deep v)
    :else v))

(defn- canonical-json
  "Render `v` to JSON with map keys sorted at every level. A stable
  serialization is load-bearing for the no-op update skip in
  `update-by-id!`: it compares the raw pre-image string
  against the post-image string, so any reordering of keys (e.g.
  hash-map vs array-map ordering, or `assoc`-induced repr flips) would
  defeat the skip and emit spurious audit rows."
  ^String [v]
  (json-text (sort-maps-deep v)))

(defn serialize-config
  "Render a config map as JSON for storage. Accepts nil as `{}`. Keys
  are sorted at every level (see `canonical-json`) so the same logical
  map always renders to the same byte string — required for the update
  helper no-op skip to detect a no-change write."
  ^String [m]
  (canonical-json (or m {})))

;; ============================================================
;; Time
;; ============================================================

(def ^:private ^java.time.format.DateTimeFormatter iso-instant-9
  "ISO-8601 instant formatter with a FIXED 9 fractional digits. We can't
  use `Instant.toString` (the obvious choice): it omits the fractional
  part on an exact-second instant and varies the digit count otherwise,
  so its output does NOT lexicographically sort in temporal order —
  `\"...:00Z\"` (no fraction) sorts AFTER `\"...:00.999Z\"` because 'Z'
  (90) > '.' (46). As-of reconstruction (plaid.history.read) and keyset
  pagination compare these strings as SQLite TEXT, so a non-monotonic
  lex order would mis-order or skip rows. Fixed-width fractional digits
  make lex order == temporal order."
  (-> (java.time.format.DateTimeFormatterBuilder.)
      (.appendInstant 9)
      (.toFormatter)))

(defn instant->iso
  "Render an Instant as a fixed-width 9-digit ISO-8601 string. The
  canonical timestamp format for OLTP columns + the history cursor — fixed
  width so SQLite TEXT lex order matches temporal order (see
  `iso-instant-9`)."
  ^String [^Instant inst]
  (.format iso-instant-9 inst))

(defn now-iso
  "Current UTC instant rendered as an ISO-8601 string with fixed 9-digit
  fractional seconds (column-friendly AND lexicographically sortable —
  see `iso-instant-9`)."
  ^String []
  (instant->iso (Instant/now)))

;; Process-global strictly-monotonic high-water mark for `operations.ts`.
;; `nil` until lazily seeded from the DB on the first `next-monotonic-ts!`
;; call. See that fn for the why. (defonce takes no docstring arg.)
(defonce ^:private last-op-instant (atom nil))

(defn- seed-op-instant
  "Read the current `max(ts)` from `operations` so a fresh process never
  re-issues a ts at or below an already-committed one. Epoch when the
  table is empty."
  ^Instant [db]
  (let [row (jdbc/execute-one! db ["SELECT max(ts) AS mx FROM operations"]
                               {:builder-fn rs/as-unqualified-maps})
        mx (:mx row)]
    (if (and (string? mx) (not= "" mx))
      (Instant/parse mx)
      Instant/EPOCH)))

(defn next-monotonic-ts!
  "Return an ISO-8601 string for `operations.ts` that is STRICTLY greater
  than any value this process has previously returned, and never below
  wall clock.

  MUST be called from inside a write transaction (after `BEGIN
  IMMEDIATE` acquires the RESERVED lock), so that the in-process
  high-water mark advances in the same order writes commit. This is the
  load-bearing fix for the history-desync bug: `ts` used to be stamped
  BEFORE the write lock, so two concurrent writers could stamp ts out of
  commit order — and (ts, seq) order would no longer be commit order,
  which as-of reconstruction (plaid.history.read) depends on for the
  audit log to be a faithful serialization of what happened. Stamping
  under the lock + strict monotonicity makes commit order == ts order.

  Strict monotonicity (`max(now, last+1ns)`) covers the case where two
  commits land within a single clock tick: the keyset's `op.id`
  tiebreaker is a random UUID and does NOT match commit order, so equal
  ts values could still misorder pagination. Bumping by 1ns guarantees a
  total order on ts alone.

  The atom only coordinates within ONE JVM — correct for this
  single-process, single-SQLite-file deployment. (A second process
  against the same file would still serialize on the DB write lock and
  read the same wall clock, so cross-process ties are vanishingly rare;
  not a supported topology regardless.)"
  ^String [db]
  (when (nil? @last-op-instant)
    (compare-and-set! last-op-instant nil (seed-op-instant db)))
  (instant->iso
   (swap! last-op-instant
          (fn [^Instant prev]
            (let [now (Instant/now)]
              (if (.isAfter now prev) now (.plusNanos prev 1)))))))

;; ============================================================
;; Validation
;; ============================================================

(def ^:private invisible-only
  "A string with no visible character: only Unicode White_Space, control
  (Cc) and format (Cf) characters, and the other Default_Ignorable_Code_Point
  characters, which Java offers no property for and are listed from Unicode's
  DerivedCoreProperties: the combining grapheme joiner, the Hangul fillers,
  the Khmer inherent vowels, the Mongolian and other variation selectors, and
  the reserved default-ignorables (U+2065, U+FFF0 to U+FFF8, U+E0000 to
  U+E0FFF, which also holds the tag characters). Less the prepended
  concatenation marks, which are Cf but drawn and so not default-ignorable:
  U+0600 to U+0605, U+06DD, U+070F, U+0890, U+0891, U+08E2, U+110BD and
  U+110CD. A name of one of those alone is visible."
  #"[\p{IsWhite_Space}\p{Cc}\p{Cf}\x{034F}\x{115F}\x{1160}\x{17B4}\x{17B5}\x{180B}-\x{180D}\x{180F}\x{2065}\x{3164}\x{FE00}-\x{FE0F}\x{FFA0}\x{FFF0}-\x{FFF8}\x{E0000}-\x{E0FFF}&&[^\x{0600}-\x{0605}\x{06DD}\x{070F}\x{0890}\x{0891}\x{08E2}\x{110BD}\x{110CD}]]*")

(defn visible?
  "True when `s` holds at least one character that is not whitespace, a
  control or format character or another default-ignorable code point (see
  `invisible-only`). The one test of a name that must not be blank."
  [^String s]
  (not (re-matches invisible-only s)))

(defn assert-valid-length!
  "Throws ex-info with :code 400 unless `s` is a string within the
  project-wide name length limits that a text column can store. Returns true
  when it is. For a string held to a name's length that is not a name, such
  as an invite's note. A name goes through `assert-valid-name!`."
  [s]
  (let [name-config (try (:plaid.sql.common/config config) (catch Exception _ nil))
        max-l (or (:max-name-length name-config) 500)
        min-l (or (:min-name-length name-config) 1)]
    (cond
      (not (string? s))
      (throw (ex-info "Name must be a string" {:code 400 :name s}))

      (> (count s) max-l)
      (throw (ex-info (str "Name is too long: maximum is " max-l ", got " (count s))
                      {:code 400 :length (count s) :max-length max-l}))

      (< (count s) min-l)
      (throw (ex-info (str "Name is too short: minimum is " min-l ", got " (count s))
                      {:code 400 :length (count s) :min-length min-l}))

      :else (do (storable/assert-storable! "Name" s) true))))

(defn assert-valid-name!
  "Throws ex-info with :code 400 unless `s` passes the project-wide name
  length limits and holds a visible character (`visible?`, Luke 2026-11-18:
  a name of only invisible characters is blank). Nothing is stripped from a
  name that has one. Returns true when it passes, which no caller reads.

  Call it inside a `submit-operation!` body: validation outside one does
  not get projected to a structured response."
  [s]
  (assert-valid-length! s)
  (when-not (visible? s)
    (throw (ex-info "Name cannot be blank" {:code 400})))
  true)

(defn counted
  "`n` and `noun`, the noun plural unless `n` is one: \"1 token\", \"3 tokens\".
  For the descriptions History shows."
  [n noun]
  (str n " " noun (when (not= 1 n) "s")))

(defn err-msg-not-found [kind id]
  (str kind " not found with id `" id "`"))

(defn err-msg-already-exists [kind id]
  (str kind " creation failed: record already exists with id `" id "`"))

;; ============================================================
;; Ids a client names for what it creates
;; ============================================================

(def ^:private earliest-client-ms
  "2020-01-01T00:00:00Z. A v7 id stamped before this came from a clock that
  counts seconds rather than milliseconds."
  1577836800000)

(def ^:private client-ms-ahead
  "How far past the server clock a client id's time may be. Clock skew of
  seconds or minutes passes, a clock counting microseconds does not."
  3600000)

(defn client-id!
  "Check an id a client named for a row it creates: a UUIDv7 (RFC 9562)
  whose time is after 2020 and at most an hour ahead of this server. Reads
  are id-ordered, so a v4 id, or one stamped far in the past or future,
  would sort before or after everyone's rows for good. Throws a 400."
  [^UUID id]
  (let [ms (bit-shift-right (.getMostSignificantBits id) 16)]
    (cond
      (not (and (= 7 (.version id)) (= 2 (.variant id))))
      (throw (ex-info (str "id " id " must be a UUIDv7 (RFC 9562)") {:code 400 :id id}))

      (or (< ms earliest-client-ms)
          (> ms (+ (System/currentTimeMillis) client-ms-ahead)))
      (throw (ex-info (str "id " id " must be a UUIDv7 whose time is between 2020 and one hour from now")
                      {:code 400 :id id}))

      :else id)))

(defn id-taken
  "The 409 for a create that names an id already used. Its body's `error`
  is `id-taken` (with `id-taken: true`, the id, `deleted`, and the sentence
  under `message`), so no client can take it for a version conflict: a
  create retried after its first answer was lost sees it when that first
  send landed. `deleted` is true when the row is gone, so a client does not
  take the row for one it can open."
  [kind id deleted?]
  (let [said (str (if (#{\a \e \i \o \u} (first kind)) "An " "A ") kind " with id " id (if deleted? " existed" " already exists") ".")]
    (ex-info said {:code 409 :id id
                   :plaid/body {:error "id-taken" :id-taken true :id (str id)
                                :deleted (boolean deleted?) :message said}})))

(declare q1)

(def ^:private id-tables
  "Every table whose rows a client may name the id of, and what one row is
  called. An id names one row of one kind for good, so it is taken when any
  of these holds it or held it."
  {:projects "project" :documents "document" :texts "text"
   :text_layers "text layer" :token_layers "token layer" :span_layers "span layer"
   :relation_layers "relation layer" :vocab_layers "vocabulary"
   :tokens "token" :spans "span" :relations "relation"
   :vocab_items "vocabulary item" :vocab_links "vocabulary link"
   :guidelines "guideline" :comments "comment" :jobs "job"
   :announcements "announcement"})

(defn- first-holder-sql
  "One statement answering which of `tables` (pairs of table and kind) is
  the first, in their order, to hold any of the ids bound as a JSON array to
  `?1`: a row with its index `i`, or none. Each table is probed through its
  primary key, one seek per id, with the ids as the outer loop of a CROSS
  JOIN. It replaces one SELECT per table, 17 statements per 500 ids."
  [tables]
  (str (str/join " UNION ALL "
                 (map-indexed (fn [i [t _]]
                                (str "SELECT " i " AS i WHERE EXISTS (SELECT 1 FROM json_each(?1) AS j "
                                     "CROSS JOIN " (name t) " AS t ON t.id = j.value)"))
                              tables))
       " ORDER BY i LIMIT 1"))

(defn claim-ids!
  "Refuse the create unless every client-named id in `ids` (nils are the
  server's own and skipped) is a valid id no row of any kind uses. Used
  means a row with it exists, or existed and was deleted (its delete row in
  the audit log), so a create retried late never brings back a row someone
  deleted, and one id never names a span and a token. `table` is the
  create's own table, read first, and `kind` names its row in the message
  (\"span\"). Call inside the create's transaction. Returns nil."
  [tx table kind ids]
  (let [ids (vec (remove nil? ids))]
    (when (seq ids)
      (when-let [dup (some (fn [[id n]] (when (> n 1) id)) (frequencies ids))]
        (throw (ex-info (str "id " dup " is named twice in one request") {:code 400 :id dup})))
      (run! client-id! ids)
      (let [strs (mapv str ids)
            tables (cons [table kind] (dissoc id-tables table))]
        (doseq [chunk (partition-all 500 strs)]
          ;; Which table holds one first, in one statement. Only then is that
          ;; table read as before, so the id the 409 names is the one it
          ;; always named when several are taken.
          (when-let [{i :i} (q1 tx [(first-holder-sql tables) (write-json (vec chunk))])]
            (let [[t k] (nth tables i)]
              (when-let [row (q1 tx {:select [:id] :from [t] :where [:in :id (vec chunk)]})]
                (throw (id-taken k (:id row) false)))))
          ;; One seek of idx_audit_writes_deleted per id and table, whatever
          ;; its statistics say. SQLite's staleness test watches a table's
          ;; row count, not a partial index's, and on statistics taken while
          ;; the index held a few rows SQLite sought it by table alone and
          ;; read every delete row ever written, under the write lock. The
          ;; ids go in as one JSON array, the outer loop of a CROSS JOIN, so
          ;; each is an equality on target_id. `delete` is inline so the
          ;; partial index applies.
          (when-let [row (q1 tx (into [(str "SELECT a.target_table, a.target_id FROM json_each(?) AS j "
                                            "CROSS JOIN audit_writes AS a INDEXED BY idx_audit_writes_deleted "
                                            "WHERE a.change_type = 'delete' AND a.target_id = j.value "
                                            "AND a.target_table IN ("
                                            (str/join ", " (repeat (count tables) "?")) ") LIMIT 1")
                                       (write-json (vec chunk))]
                                      (map (comp name first) tables)))]
            (throw (id-taken (get id-tables (keyword (:target_table row)) kind)
                             (:target_id row) true))))))))

;; ============================================================
;; Query execution (HoneySQL + next.jdbc)
;; ============================================================

(def ^:private jdbc-opts
  "next.jdbc opts: return rows as plain maps with the original column names
  as keywords. Per-table mappers in plaid.sql.<entity> namespaces then
  translate column-keys to the namespaced API keys."
  {:builder-fn rs/as-unqualified-maps})

(defn format-sql
  "Render a HoneySQL map to a [sql-string & params] vector."
  [honeysql-map]
  (sql/format honeysql-map))

;; ----------------------------------------------------------------
;; Slow-query detection
;;
;; Every q/q1/execute*/execute-returning* call is wrapped in
;; `with-slow-query-warn`. When the wall-clock for a call exceeds
;; `*slow-query-threshold-ms*` (default 500ms) we log a `:warn`
;; carrying the rendered SQL (first 200 chars), the first 10
;; param values, and the elapsed ms, and, for a call handed the pool,
;; how much of it went to waiting for a connection. Below the threshold the
;; wrapper is a single `(System/nanoTime)` pair — no log, no map
;; allocation — so the fast path stays cheap.
;;
;; The threshold is a `^:dynamic` var rather than a config lookup
;; so callers (tests, perf probes, …) can rebind it without
;; touching the mount-state config. `plaid.server.sql/datasource`
;; may `alter-var-root` from config if an operator wants a
;; different default.
;; ----------------------------------------------------------------

(def ^:dynamic *slow-query-threshold-ms*
  "Wall-clock threshold (ms) above which `q`/`q1`/`execute!`/
  `execute-returning-one!`/`execute-returning!` emit a `:warn` with
  the rendered SQL + first 10 params. Rebind to disable (set to a
  very large number) or to tune per-call."
  500)

(defn- truncate-sql ^String [^String s]
  (if (> (.length s) 200)
    (str (subs s 0 200) " ...[truncated]")
    s))

(defn slow-query-message
  "The slow-query line. `wait-ms` is how long the call waited for a pool
  connection before its statement ran, or nil when it was handed one.
  Kept apart from the total because the two point at different causes:
  a statement that is slow, or a pool whose every connection is busy
  (with writers waiting out `busy_timeout`, say), where a primary-key
  lookup that runs in no time at all reads as seconds."
  [elapsed-ms wait-ms sql-vec]
  (format "Slow query: %.1fms%s — %s — params: %s"
          (double elapsed-ms)
          (if wait-ms (format ", %.1fms of it waiting for a connection" (double wait-ms)) "")
          (truncate-sql (str (first sql-vec)))
          (pr-str (vec (take 10 (rest sql-vec))))))

(defn emit-slow-query-warn!
  "Emit the slow-query `:warn` log line. Pulled out as a top-level
  function (rather than an inline `log/warn` call) so tests can
  `with-redefs` capture the call — `log/warn` itself is a macro and
  cannot be redefed."
  [elapsed-ms wait-ms sql-vec]
  (log/warn (slow-query-message elapsed-ms wait-ms sql-vec)))

(defn- with-slow-query-warn
  "Time `body-fn` and emit a `:warn` if the elapsed wall-clock exceeds
  `*slow-query-threshold-ms*`. `sql-vec` is the [sql & params] form
  that was about to execute. Returns whatever `body-fn` returned.
  `body-fn` is called with what to run the statement on: `db` itself
  when it is a connection, or, when it is the pool, a connection taken
  from it here, so the wait for one is timed on its own.
  Uses try/finally so the timing log still fires when `body-fn`
  throws — without it, the slow-query signal would silently disappear
  exactly on the queries most likely to need diagnostics (constraint
  violations, lock timeouts, long-running statements aborted by busy
  timeout, etc.)."
  [db sql-vec body-fn]
  (let [start (System/nanoTime)
        pool? (instance? DataSource db)
        acquired (volatile! nil)]
    (try
      (if pool?
        (with-open [conn (jdbc/get-connection db)]
          (vreset! acquired (System/nanoTime))
          (body-fn conn))
        (body-fn db))
      (finally
        (let [end (System/nanoTime)
              elapsed-ms (/ (- end start) 1000000.0)]
          (when (> elapsed-ms (double *slow-query-threshold-ms*))
            (emit-slow-query-warn! elapsed-ms
                                   (when pool? (/ (- (or @acquired end) start) 1000000.0))
                                   sql-vec)))))))

(defn q
  "Run a read query. `db` may be a DataSource or a Connection (inside a tx).
  `query` may be a HoneySQL map or a [sql & params] vector.
  Returned rows have explicitly UUID-bearing schema columns coerced back to
  UUID. Generated aliases can be declared with `opts :uuid-cols`; ambiguous
  identifiers can be protected with `:string-cols`. Remaining opts are merged
  into next.jdbc options — notably `:timeout` (seconds)."
  ([db query] (q db query nil))
  ([db query opts]
   (let [sql-vec (if (map? query) (format-sql query) query)
         jdbc-query-opts (dissoc opts :uuid-cols :string-cols)]
     (with-slow-query-warn
       db
       sql-vec
       (fn [conn] (mapv #(coerce-id-cols query opts %)
                        (jdbc/execute! conn sql-vec (merge jdbc-opts jdbc-query-opts))))))))

(defn q1
  "Run a read query and return the first row (coerced), or nil."
  ([db query] (first (q db query)))
  ([db query opts] (first (q db query opts))))

(defn execute!
  "Run a write query (INSERT/UPDATE/DELETE). Returns the update count.
  Accepts the same shapes as `q`."
  [db query]
  (let [sql-vec (if (map? query) (format-sql query) query)]
    (with-slow-query-warn
      db
      sql-vec
      (fn [conn]
        (let [result (jdbc/execute-one! conn sql-vec)]
          ;; SQLite returns {:next.jdbc/update-count n}; we just hand it back.
          (or (:next.jdbc/update-count result) 0))))))

(defn execute-returning-one!
  "Run an INSERT/UPDATE/DELETE that uses `RETURNING *` (or another :returning
  shape) and return the single coerced row, or nil if no row was affected.
  Use for the single-row audited write helpers (insert!, update-by-id!,
  delete-by-id!)."
  [db query]
  (let [sql-vec (if (map? query) (format-sql query) query)]
    (with-slow-query-warn
      db
      sql-vec
      (fn [conn] (coerce-id-cols query nil (jdbc/execute-one! conn sql-vec jdbc-opts))))))

(defn execute-returning!
  "Run an INSERT/UPDATE/DELETE that uses `RETURNING *` and return a vector of
  coerced rows. Use for the bulk audited write helpers (insert-many!,
  delete-where!)."
  [db query]
  (let [sql-vec (if (map? query) (format-sql query) query)]
    (with-slow-query-warn
      db
      sql-vec
      (fn [conn] (mapv #(coerce-id-cols query nil %)
                       (jdbc/execute! conn sql-vec jdbc-opts))))))

;; ============================================================
;; Read primitives
;;
;; `table` is a keyword like :tokens. `id-col` defaults to :id.
;; Returned rows are raw column-keyed maps; per-entity namespaces wrap
;; these with their own row->entity mappers.
;; ============================================================

(defn fetch-by-id
  "SELECT * FROM <table> WHERE <id-col> = ?. Returns the row or nil."
  ([db table id]
   (fetch-by-id db table :id id))
  ([db table id-col id]
   (q1 db {:select [:*] :from [table] :where [:= id-col id]})))

(def bulk-chunk-size
  "Rows per statement for any helper handed an arbitrarily-sized collection
  of ids or rows.

  SQLite-jdbc 3.50.x ships SQLite >= 3.46, which sets
  SQLITE_MAX_VARIABLE_NUMBER = 32766. Multi-row INSERTs and IN-list
  SELECTs build one `?` per parameter, so the collection has to be
  chunked to stay under that ceiling. 4000 rows per chunk: with the
  widest current row shape (~7 columns) that's <28000 parameters per
  statement, leaving headroom for any extra `?`s the HoneySQL formatter
  slips in (e.g. a WHERE clause appended to a bulk SELECT). A single
  `IN (?,?,...)` over the same chunk is well inside the limit.

  Read by `plaid.sql.crud` too, which chunks the bulk writers against the
  same ceiling."
  4000)

(defn in-chunks
  "`(f chunk)` over the distinct `xs` in chunks of `bulk-chunk-size`,
  concatenated into a vector. The one id chunker of the sql namespaces."
  [f xs]
  (into [] (mapcat f) (partition-all bulk-chunk-size (distinct (seq xs)))))

(defn read-metadata-value
  "One stored `entity_metadata.value` as its value. Nested map keys stay
  STRINGS so user-supplied case round-trips (`read-json` keywordizes). Text
  that is not JSON comes back as it is, nil as nil."
  [s]
  (when (some? s)
    (try (json/read-str s) (catch Exception _ s))))

(defn metadata-by-entity
  "`{entity-id-string {key-string value}}` for the `entity-type` entities
  `ids`, read in chunks. An entity with no metadata is absent. Each entity's
  keys are read in key order, so a map small enough to keep its order (eight
  keys or fewer) comes out the same on every read."
  [db entity-type ids]
  (reduce (fn [m {:keys [entity_id key value]}]
            (assoc-in m [(str entity_id) key] (read-metadata-value value)))
          {}
          (in-chunks (fn [chunk]
                       (q db {:select [:entity_id :key :value]
                              :from [:entity_metadata]
                              :where [:and
                                      [:= :entity_type entity-type]
                                      [:in :entity_id (vec chunk)]]
                              :order-by [:entity_id :key]}))
                     (map str ids))))

(defn fetch-ids
  "Batch-fetch rows by ID. Returns a vector of rows (column-keyed maps).
  Chunks the IN-list to stay under SQLite's variable-count ceiling."
  ([db table ids]
   (fetch-ids db table :id ids))
  ([db table id-col ids]
   (if (empty? ids)
     []
     (into []
           (mapcat (fn [chunk]
                     (q db {:select [:*]
                            :from [table]
                            :where [:in id-col (vec chunk)]})))
           (partition-all bulk-chunk-size ids)))))

(defn one-document!
  "The one document `doc-ids` name, or nil when they name none. Refuses with
  400 and `message` when they name more than one, and with
  `:require-one? true` also when they name none. A bulk route's gate judges
  only its first entry, so that every entry lies in one document, and so in
  one project, is what makes its ACL sound."
  ([doc-ids message] (one-document! doc-ids message nil))
  ([doc-ids message {:keys [require-one?]}]
   ;; `seq` first: `(distinct some-set)` throws in Clojure 1.12.
   (let [ds (distinct (seq doc-ids))]
     (when (or (next ds) (and require-one? (empty? ds)))
       (throw (ex-info message {:document-ids ds :code 400})))
     (first ds))))

(defn fetch-ids-as-map
  "Like fetch-ids but returns a map of id → row for lookups."
  ([db table ids]
   (fetch-ids-as-map db table :id ids))
  ([db table id-col ids]
   (into {} (map (juxt id-col identity)) (fetch-ids db table id-col ids))))

(defn document-version
  "`documents.version` for one id, nil when there is no such document. The
  OCC pre-flight in `wrap-document-version` asks this of every write that
  carries a `?document-version=`."
  [db doc-id]
  (:version (q1 db {:select [:version]
                    :from [:documents]
                    :where [:= :id doc-id]})))

(defn document-versions
  "Map of document id → `documents.version`, for the ids that exist. One
  SELECT per chunk of ids, whatever the caller's count.

  Every write response answers this question about the documents it touched
  (`X-Document-Versions`, so a strict client knows the version to send next).
  Asking `plaid.sql.document/get` instead paid for a walk of the whole media
  directory and a metadata query per document, on every one of them."
  [db doc-ids]
  (if (empty? doc-ids)
    {}
    (into {}
          (comp (mapcat (fn [chunk]
                          (q db {:select [:id :version]
                                 :from [:documents]
                                 :where [:in :id (vec chunk)]})))
                (map (juxt :id :version)))
          ;; `seq` first: `(distinct some-set)` throws in Clojure 1.12 (a
          ;; `distinct` fast-path bug — `nth` is not supported on a
          ;; PersistentHashSet), and callers pass whatever shape they have.
          ;; `submit-operation!` hands back a set of affected documents.
          (partition-all bulk-chunk-size (distinct (seq doc-ids))))))

(defn next-order-idx-expr
  "Returns a HoneySQL scalar-subquery fragment that resolves at INSERT
  time to `MAX(order_idx) + 1` over `table` filtered by `where-clause`,
  or 0 if no rows match. Use as the value of `:order_idx` inside the
  `:values` map of a HoneySQL INSERT — the subquery runs inside the
  same statement, eliminating the SELECT-then-INSERT race that
  separate `MAX` + INSERT had.

  Pair with a `UNIQUE (<parent_id>, order_idx)` constraint on `table`
  so that the (vanishingly rare) case where SQLite's BEGIN IMMEDIATE
  lock fails to serialize two writers still surfaces as a constraint
  violation rather than a duplicate ordinal."
  [table where-clause]
  {:select [[[:+ [:coalesce [:max :order_idx] -1] 1]]]
   :from [table]
   :where where-clause})
