(ns plaid.sql.query.exec
  "Orchestration + result shaping for the query language. `run` is the single
  entry point used by both the REST handler and the REPL: it threads a raw
  request body through parse -> validate -> resolve(db,user) -> compile -> SQL,
  and shapes the rows into a result envelope.

  A query may desugar (via `:seq` bounded quantifiers) to several branch ASTs
  sharing the same `:find`; each compiles independently and the branches are
  combined with SQL `UNION` (set semantics).

  Return shapes (`:return`):
    :ids       (default) — each result cell is an entity id.
    :entities            — each cell is the full REST-shape entity map (the SAME
                           shape GET endpoints return, so the clients' generic
                           recursive case-transformers convert it for free).
    :count               — a scalar count of distinct matches (ignores :limit;
                           exact up to `count-cap`, then reports `:truncated`).

  Guardrails: id/entity results default to `default-limit` rows when no `:limit`
  is given and are hard-capped at `hard-cap`; the envelope carries `:truncated`
  when the (effective) limit was reached. `:count` is capped at `count-cap`.
  Every query answers within `*query-timeout-ms*` of its arrival: its wait for a
  turn in the heavy-query queue (503 when none comes), its wait for a pooled
  connection and its SQL run all count against that one deadline (422
  `query-timeout` on overrun, see `time-limit-error`).

  Errors propagate as `ex-info` with a `:code` (400 author error / 500 compiler
  bug) for the REST layer to map to an HTTP status."
  (:require [next.jdbc :as jdbc]
            [plaid.query.ast :as ast]
            [plaid.query.clauses :as clauses]
            [plaid.sql.common :as psc]
            [plaid.sql.query.compile :as qc]
            [plaid.sql.query.resolve :as qr]
            [plaid.sql.span :as span]
            [plaid.sql.token :as token]
            [plaid.sql.relation :as relation]
            [plaid.sql.vocab-item :as vocab-item]
            [plaid.sql.vocab-link :as vocab-link]
            [plaid.sql.document :as document]
            [plaid.sql.text :as text]
            [plaid.util.canonical :as canonical])
  (:import [org.sqlite SQLiteConnection Function]
           [java.lang.reflect Method]
           [java.util.regex Pattern]
           [java.util.concurrent ConcurrentHashMap]))

;; --- REGEXP UDF (SQLite-specific) -----------------------------------------
;; SQLite ships no REGEXP operator; Xerial lets us register one per connection.
;; We register it on each query connection (in `run-bounded`) so the query
;; language's regex value-matching works. Postgres has native `~`/`~*`, so this
;; whole block is SQLite-only — the portability seam is `regex-pred` in
;; compile.clj, the single place that emits the predicate.
;;
;; org.sqlite.Function's arg/result accessors are `protected`; a Clojure proxy
;; body can't reach a protected supermethod, so we go through reflection with
;; setAccessible (verified working on the Xerial driver in use).
(def ^:private ^Method m-value-text
  (doto (.getDeclaredMethod Function "value_text" (into-array Class [Integer/TYPE]))
    (.setAccessible true)))
(def ^:private ^Method m-result-int
  (doto (.getDeclaredMethod Function "result" (into-array Class [Integer/TYPE]))
    (.setAccessible true)))

(defn- interruptible-cs
  "Wrap `s` in a CharSequence whose `charAt` aborts (throws) once the running
  thread is interrupted. This is the ONLY reliable kill for a catastrophic-
  backtracking regex: SQLite's `interrupt()` can't stop a thread spinning inside
  Java `Pattern.find()` (it never returns to the SQLite VM), so the watchdog also
  interrupts the worker thread and the matcher notices here. `isInterrupted`
  doesn't clear the flag; checking per-charAt is a cheap volatile read."
  ^CharSequence [^String s]
  (let [t (Thread/currentThread)]
    (reify CharSequence
      (length [_] (.length s))
      (charAt [_ i]
        (when (.isInterrupted t)
          (throw (RuntimeException. "regex interrupted (query time limit)")))
        (.charAt s i))
      (subSequence [_ a b] (.subSequence s a b))
      (^String toString [_] s))))

(def ^:private ^Method m-value-type
  (doto (.getDeclaredMethod Function "value_type" (into-array Class [Integer/TYPE]))
    (.setAccessible true)))
(def ^:private ^Method m-result-text
  (doto (.getDeclaredMethod Function "result" (into-array Class [String]))
    (.setAccessible true)))
(def ^:private ^Method m-result-null
  (doto (.getDeclaredMethod Function "result" (into-array Class []))
    (.setAccessible true)))

(defn- interruptible-find? [^Pattern p ^String v]
  (.find (.matcher p (interruptible-cs v))))

(def ^:private ^ConcurrentHashMap finder-cache (ConcurrentHashMap.))
(def ^:private finder-cache-max 256)

(defn- cached-finder [^String p]
  (or (.get finder-cache p)
      (let [finder (clauses/canonical-finder (clauses/compile-regex p) interruptible-find?)]
        ;; bounded: emptied when full. A pattern that is not kept is compiled
        ;; again for every row it tests.
        (when (>= (.size finder-cache) finder-cache-max) (.clear finder-cache))
        (.putIfAbsent finder-cache p finder)
        finder)))

(def ^:private regex-overflow "a regular expression ran out of stack")

(defn- regexp-function
  "A REGEXP(pattern, value) UDF: 1 if `value` contains a match for the Java
  regex `pattern`, else 0, with canonically equivalent spellings matching as
  `clauses/canonical-finder` decides.
  Compiled patterns are cached. Patterns are validated for syntax at
  query-validation time, so compile here won't see a bad one. The value is
  wrapped in an interruptible CharSequence so a runaway pattern can be
  aborted by the query watchdog (ReDoS guard). Java's matcher recurses once per
  repetition of a group, so one repeated over a long text overflows the stack
  (`size-limits` words that)."
  []
  (proxy [Function] []
    (xFunc []
      (let [^String pat (.invoke m-value-text this (object-array [(int 0)]))
            ^String s   (.invoke m-value-text this (object-array [(int 1)]))
            hit (try (if (and pat s ((cached-finder pat) s)) 1 0)
                     (catch StackOverflowError _ (throw (RuntimeException. ^String regex-overflow))))]
        (.invoke m-result-int this (object-array [(int hit)]))))))

(def ^:private sqlite-null 5)

(defn- nfc-function
  "A PLAID_NFC(value) UDF: the value's text in Unicode NFC, NULL for NULL. An
  equality with a text that has another canonically equivalent spelling
  compares the stored value through it (`plaid.sql.query.compile`)."
  []
  (proxy [Function] []
    (xFunc []
      (if (= sqlite-null (.invoke m-value-type this (object-array [(int 0)])))
        (.invoke m-result-null this (object-array []))
        (.invoke m-result-text this (object-array [(canonical/nfc (.invoke m-value-text this (object-array [(int 0)])))]))))))

;; --- A token's surface, sliced by code point (PLAID_SLICE) -------------------
;; SQLite's substr walks a text's UTF-8 from its first byte to the token's
;; offset, so reading every token's surface costs (tokens) x (text length): one
;; long document made every word query of its project slow (SCL1-1, SCL2-1,
;; SCL7-3). The compiler reads a surface as
;;   PLAID_SLICE(text_id, CASE WHEN PLAID_HAS(text_id) THEN NULL ELSE body END, begin, end)
;; so SQLite reads a body only for the first token of its text, and the slice
;; is cut from the text kept since. Owner's ruling 2026-11-18: a text is kept
;; for ONE statement and dropped when it ends, nothing stays on the pooled
;; connection, and there is no other cache.

(def ^:private ^Method m-value-long
  (doto (.getDeclaredMethod Function "value_long" (into-array Class [Integer/TYPE]))
    (.setAccessible true)))

(def ^:private slice-keep-chars
  "The most UTF-16 chars of text one statement keeps. Past it every kept text
  is dropped and read again when next needed, which costs what substr cost."
  20000000)

(defn- arg-text ^String [^Function f i]
  (.invoke m-value-text f (object-array [(int i)])))

(defn- arg-null? [^Function f i]
  (= sqlite-null (.invoke m-value-type f (object-array [(int i)]))))

(defn- arg-long ^long [^Function f i]
  (long (.invoke m-value-long f (object-array [(int i)]))))

(defn- kept-text
  "`body` ready to cut by code point: the string, and where its text has
  characters past U+FFFF, the UTF-16 index of each code point (and of its end)."
  [^String body]
  (let [n (.codePointCount body 0 (.length body))]
    {:s body
     :n n
     :at (when (not= n (.length body))
           (let [^ints at (int-array (inc n))]
             (loop [cp 0 i 0]
               (aset at cp i)
               (when (< cp n)
                 (recur (inc cp) (+ i (Character/charCount (.codePointAt body i))))))
             at))}))

(defn- cut
  "What SQLite's substr(body, begin + 1, end - begin) gives: the code points
  from `begin` to `end`, and for `end` before `begin` those from `end` to
  `begin`, both clipped to the text."
  ^String [{:keys [^String s n at]} begin end]
  (let [hi (min (max begin end) n)
        lo (min (max 0 (min begin end)) hi)
        u (fn [cp] (if at (aget ^ints at (int cp)) cp))]
    (.substring s (int (u lo)) (int (u hi)))))

(defn- slice-functions
  "The PLAID_HAS and PLAID_SLICE functions of ONE statement, and the function
  that drops what they keep. They share a map of text id to kept text."
  []
  (let [kept (java.util.HashMap.)
        chars (long-array 1)
        has (proxy [Function] []
              (xFunc []
                (.invoke m-result-int this (object-array [(int (if (.containsKey kept (arg-text this 0)) 1 0))]))))
        slice (proxy [Function] []
                (xFunc []
                  (if (some #(arg-null? this %) [0 2 3])
                    (.invoke m-result-null this (object-array []))
                    (let [id (arg-text this 0)
                          t (or (.get kept id)
                                (do (when (arg-null? this 1)
                                      ;; PLAID_HAS said it was kept: nothing drops a text in between
                                      (throw (IllegalStateException. (str "PLAID_SLICE: text " id " was not kept"))))
                                    (let [body (arg-text this 1)]
                                      (when (> (+ (aget chars 0) (.length body)) slice-keep-chars)
                                        (.clear kept)
                                        (aset chars 0 0))
                                      (aset chars 0 (+ (aget chars 0) (.length body)))
                                      (let [t (kept-text body)] (.put kept id t) t))))]
                      (.invoke m-result-text this (object-array [(cut t (arg-long this 2) (arg-long this 3))]))))))]
    {:has has :slice slice :drop! (fn [] (.clear kept) (aset chars 0 0))}))

(defn- register-regexp!
  "Register this statement's functions on `sqlite`. Returns the function that
  drops what PLAID_SLICE kept, to run when the statement ends."
  [^SQLiteConnection sqlite]
  (Function/create sqlite "REGEXP" (regexp-function))
  (Function/create sqlite "PLAID_NFC" (nfc-function))
  (let [{:keys [has slice drop!]} (slice-functions)]
    (Function/create sqlite "PLAID_HAS" has)
    (Function/create sqlite "PLAID_SLICE" slice)
    drop!))

(def ^:private default-limit
  "Rows returned when the query specifies no :limit."
  1000)

(def ^:private hard-cap
  "Maximum rows ever returned for an :ids/:entities query; an explicit :limit
  above this is clamped down. Generous by design (trusted callers); note that an
  :entities result this large is slow — hydration is one fetch per distinct
  entity. Matches the :count / aggregate-group caps."
  100000)

(def ^:private count-cap
  "Upper bound on the work a :count query will do. The count is computed over an
  inner subquery capped at this many rows, so a pathological cross-product count
  (e.g. a bare :precedes* over a huge layer) stops early instead of materializing
  millions of pairs. A count at the cap is reported as `count-cap` with
  `:truncated true`; below it the count is exact."
  100000)

(def ^:private kind->get
  "Per-kind single-entity reader — the SAME fns the REST GET endpoints use, so
  hydrated entities are byte-for-byte the public wire shape."
  {:span span/get :token token/get :relation relation/get :vocab vocab-item/get
   :document document/get :text text/get :link vocab-link/get})

(def ^:dynamic *query-timeout-ms*
  "Wall-clock ceiling for a single query, from its arrival: the wait for a
  heavy-query turn, the wait for a pooled connection and the SQL run together.
  A query past it is aborted (SQLite `interrupt()`) and reported as a 422
  `query-timeout` (`time-limit-error`). The clients wait a little longer than
  this (35 s), so that answer reaches them.
  SQLite ignores JDBC `setQueryTimeout` for CPU-bound work, so we use a
  watchdog + connection interrupt, which IS reliable. Dynamic so
  tests/operators can rebind it."
  30000)

(def ^:dynamic *in-transaction-query-timeout-ms*
  "The ceiling for a query run on a transaction's connection (a query inside
  a batch), in place of `*query-timeout-ms*`. The transaction holds the
  database's write lock for as long as the query runs, and every other write
  waits for that lock only up to busy_timeout (5 s) before it is refused
  with a 503. Dynamic so tests can rebind it."
  2000)

(def ^:dynamic ^:private *in-transaction?* false)

(defn- deadline-from-now [] (+ (System/currentTimeMillis) *query-timeout-ms*))

(defn- ms-left [deadline] (max 0 (- deadline (System/currentTimeMillis))))

(def timed-out
  "The `:error-code` of a query or count stopped at its time limit, which the
  routes answer as 422 with `{:error .. :code \"query-timeout\"}`. Not 408:
  a browser sends a request again after a 408 on a kept-alive connection, so
  the server ran the query twice and the page waited out its own timeout
  (SCL7-7). Nobody resends a 422."
  "query-timeout")

(defn- time-limit-error []
  (ex-info (if *in-transaction?*
             (str "A query inside a batch has " (quot *query-timeout-ms* 1000)
                  "s, and this one took longer. Send it on its own, or narrow it.")
             (str "Query exceeded the " (quot *query-timeout-ms* 1000)
                  "s time limit — narrow it with more selective clauses or a tighter :scope."))
           {:code 422 :error-code timed-out :query-error/stage :exec}))

(defn- connection-by
  "A pooled connection, or the time limit's error when none comes before `deadline`. A
  connection that comes after it is closed again, back to the pool."
  [db deadline]
  (let [p (future (jdbc/get-connection db))
        conn (try (deref p (ms-left deadline) ::late)
                  (catch java.util.concurrent.ExecutionException e (throw (or (.getCause e) e))))]
    (when (= conn ::late)
      (future (try (.close ^java.sql.Connection @p) (catch Throwable _)))
      (throw (time-limit-error)))
    conn))

(defn- run-on-connection
  "Run `(f conn)` on `conn`, aborting via SQLite's `interrupt()` if it is
  still running at `deadline`. See `run-bounded`."
  [^java.sql.Connection conn f deadline]
  (let [sqlite (.unwrap conn SQLiteConnection)
        ndb (.getDatabase sqlite)
        ;; REGEXP, PLAID_NFC, PLAID_HAS and PLAID_SLICE for this statement
        drop-kept! (register-regexp! sqlite)
        done (atom false)
        worker (promise)
        fut (future (deliver worker (Thread/currentThread))
                    (try (f conn)
                         ;; the texts PLAID_SLICE kept go when the statement
                         ;; ends, on the thread that ran it; clear any
                         ;; interrupt before this pooled thread is reused (the
                         ;; watchdog may have set it)
                         (finally (drop-kept!) (reset! done true) (Thread/interrupted))))
        watchdog (future (Thread/sleep (ms-left deadline))
                         (when-not @done
                           ;; abort SQLite's VM AND interrupt the worker thread,
                           ;; so a runaway Java regex (which SQLite's interrupt
                           ;; can't reach) is killed via interruptible-cs too.
                           (.interrupt ndb)
                           (.interrupt ^Thread @worker)))]
    (try
      @fut
      (catch java.util.concurrent.ExecutionException e
        (let [cause (.getCause e)]
          (if (and cause (re-find #"(?i)interrupt" (str (.getMessage cause))))
            (throw (time-limit-error))
            (throw cause))))
      (finally (future-cancel watchdog)))))

(defn- run-bounded
  "Run `(f conn)` on a dedicated pooled connection, aborting via SQLite's
  `interrupt()` if it is still running at `deadline` (by default
  `*query-timeout-ms*` from now). Returns `(f conn)`'s value, or throws
  `time-limit-error` on timeout. Any other SQL error propagates as its cause.

  A `db` that is already a connection (a query inside a batch, whose
  transaction it is) is used as it is and left open, so the query reads what
  the batch's earlier operations wrote, as any read in a batch does."
  ([db f] (run-bounded db f (deadline-from-now)))
  ([db f deadline]
   ;; No time left on arrival is the time limit's error at once: a quick
   ;; statement would otherwise race the watchdog and sometimes answer.
   (when (zero? (ms-left deadline))
     (throw (time-limit-error)))
   (if (instance? java.sql.Connection db)
     (run-on-connection db f deadline)
     (with-open [conn (connection-by db deadline)]
       (run-on-connection conn f deadline)))))

;; --- The heavy-query queue ------------------------------------------------
;; A counting query (an aggregate, or `return count`) walks everything its
;; scope matches: igt's project-wide suggestion counts take 4 to 8 s each on a
;; corpus of 374k words, and each holds one of the pool's connections for its
;; whole run. Four people opening a document at once started twelve of them,
;; and a 5 ms request for a project's name waited 11.6 s for a connection. So
;; at most `heavy-query-permits` run at once and the rest wait their turn
;; here, BEFORE taking a connection, which leaves the rest of the pool to
;; ordinary reads and saves. The queued ones finish no later than they would
;; have: twelve CPU-bound scans of one SQLite file do not run faster side by
;; side.

(def ^:private heavy-query-permits 3)

(defonce ^:private ^java.util.concurrent.Semaphore heavy-queries
  ;; fair, so a query waits behind the ones that arrived before it
  (java.util.concurrent.Semaphore. heavy-query-permits true))

(def ^:dynamic *heavy-query-wait-ms*
  "The longest a counting query waits for its turn before the server gives up
  on it with a 503. The wait counts against the query's own deadline
  (`*query-timeout-ms*`), so it is never longer than what is left of that.
  Dynamic so tests can shorten it."
  30000)

(defn run-heavy
  "`run-bounded`, after waiting for one of the `heavy-query-permits`. A query
  that does not get one within `*heavy-query-wait-ms*`, or before its
  `deadline`, is refused with 503. The clients do not retry a query's 503: the
  queue is full, and the person is told the server is busy."
  ([db f] (run-heavy db f (deadline-from-now)))
  ([db f deadline]
   (cond
     ;; On a transaction's connection the query takes no pooled connection,
     ;; and only one transaction writes at a time. Waiting for a turn here
     ;; would hold the write lock for the wait.
     (instance? java.sql.Connection db)
     (run-bounded db f deadline)

     (.tryAcquire heavy-queries (long (min *heavy-query-wait-ms* (ms-left deadline)))
                  java.util.concurrent.TimeUnit/MILLISECONDS)
     (try
       (run-bounded db f deadline)
       (finally (.release heavy-queries)))

     :else
     (throw (ex-info "The server is busy with other large queries. Try again in a moment."
                     {:code 503 :query-error/stage :queue})))))

(defn- find-cols
  "Column names for the result envelope: `:find` var names without the `?`."
  [find-vars]
  (mapv #(subs (name %) 1) find-vars))

(defn- effective-limit [user-limit]
  (min (or user-limit default-limit) hard-cap))

(defn- assemble
  "Row-returning HoneySQL for the compiled branches under `limit`, with an
  optional ORDER BY applied OUTSIDE any UNION (the sort columns are projected
  into each branch as `__ord_N`, so a single ORDER BY at the top sorts the whole
  compound)."
  [hqs limit order]
  (let [base (if (= 1 (count hqs))
               (first hqs)
               {:select [:*] :from [[{:union hqs} :_q]]})]
    (cond-> (assoc base :limit limit)
      (seq order) (assoc :order-by order))))

(defn- count-query
  "COUNT(*) over the (distinct) union of branches, capped: the inner subquery is
  limited to `count-cap + 1` rows so the count short-circuits instead of walking
  an unbounded cross-product. Exact below the cap; `> count-cap` signals it was
  hit."
  [hqs]
  (let [base (if (= 1 (count hqs)) (first hqs) {:union hqs})
        capped {:select [:*] :from [[base :_u]] :limit (inc count-cap)}]
    {:select [[:%count.* :n]]
     :from [[capped :_c]]}))

(def ^:private agg-group-cap
  "Max group rows an aggregate query returns. Groups are not matches, so this is
  NOT the 100/1000 match cap — it's a generous backstop; past it `:truncated` is
  set. The 30s watchdog still bounds runtime."
  100000)

(defn- distinct-tuples
  "SQL counting the distinct tuples of the inner columns `cols`, one with a null
  in it left out. As a GROUP BY compares them, a number is one value however it
  is written (3 and 3.0) and is never its own text (\"3\"). SQLite's COUNT
  takes one DISTINCT argument, so several make a JSON array."
  [cols]
  [:count [:distinct (if (= 1 (count cols))
                       (first cols)
                       [:case (into [:and] (map (fn [c] [:is-not c nil])) cols)
                        (into [:json_array]
                              (map (fn [c] [:case [:= [:typeof c] [:inline "text"]] c :else [:* c [:inline 1.0]]]))
                              cols)])]])

(defn- aggregate-query
  "Wrap the (union of) distinct-match branches in a GROUP BY per `plan`, with
  `head`'s :having and :order-by over the result's columns, under `limit` group
  rows. Returns {:hq <honeysql> :read-kws [...]}: the SQL aliases aggregates to
  safe `__c_N` keys, and `:labels` of the plan are the human column names.

  The group keys end every sort, in the order of :group, so groups that tie
  keep one order and a limit cuts the same rows on each run.

  Where a named count splits one match into several rows (the plan's
  :match-cols), every other aggregate reads the first row of each match alone."
  [hqs plan {ret :return :keys [order-by having]} limit]
  (let [rows (if (= 1 (count hqs)) (first hqs) {:union hqs})
        match-cols (:match-cols plan)
        inner (if-not match-cols
                rows
                {:select [:_m.* [[:over [[:row_number] (if (seq match-cols) {:partition-by match-cols} {})]] :__nth]]
                 :from [[rows :_m]]})
        per-match (fn [agg] (if match-cols [:filter agg {:where [:= :__nth [:inline 1]]}] agg))
        group-cols (:group-cols plan)
        ;; a key that depends only on another group key is read once per group
        ;; here, and does not take part in the grouping
        deferred (:deferred-group plan)
        group-selects (mapv (fn [c] (if-let [e (get deferred c)] [e c] c)) group-cols)
        grouping (vec (remove #(contains? deferred %) group-cols))
        agg-selects (map-indexed
                     (fn [j {:keys [op cols]}]
                       [(cond
                          (not= op :count) (per-match [op (first cols)])
                          (seq cols) (distinct-tuples cols)
                          :else (per-match :%count.*))
                        (keyword (str "__c_" j))])
                     (:aggs plan))
        read-kws (into (vec group-cols) (map second agg-selects))
        column (fn [k] (read-kws (clauses/aggregate-column ret k)))
        sorted (map (fn [[k dir]] [(column k) (if (= dir :desc) :desc-nulls-last :asc-nulls-last)]) order-by)
        ties (map (fn [c] [c :asc-nulls-last]) (remove (set (map first sorted)) group-cols))
        hq (cond-> {:select (into group-selects agg-selects)
                    :from [[inner qc/aggregate-alias]]
                    :limit limit}
             (seq grouping) (assoc :group-by grouping)
             (seq having) (assoc :having (into [:and] (map (fn [[op k v]] [op (column k) v])) having))
             (seq sorted) (assoc :order-by (vec (concat sorted ties))))]
    {:hq hq :read-kws read-kws}))

(def ^:private kind->get-many
  "Per-kind reader of many entities at once, `(fn [db ids])` -> `{id entity}`,
  each entity exactly as the kind's `get` (in `kind->get`) gives it. A kind
  missing here is read one id at a time."
  {:span span/get-many :token token/get-many :relation relation/get-many
   :vocab vocab-item/get-many :text text/get-many :link vocab-link/get-many})

(defn- hydrate
  "Replace each id cell in `id-results` with its full REST-shape entity map.
  A null id (an :optional's with no match) stays null.
  The distinct ids of each kind are read together (`kind->get-many`), so the
  wire shape is identical to the REST GET response at a few queries per kind,
  not several per entity."
  [db find-vars branch id-results]
  (let [kinds (::ast/var-kinds branch)
        find-kinds (mapv kinds find-vars)
        ids-by-kind (reduce (fn [m row]
                              (reduce (fn [m [kind id]] (cond-> m id (update kind (fnil conj #{}) id)))
                                      m (map vector find-kinds row)))
                            {} id-results)
        entities (into {}
                       (map (fn [[kind ids]]
                              [kind (if-let [many (kind->get-many kind)]
                                      ;; Keyed by the id's text, whatever type the reader keys by.
                                      (update-keys (many db ids) str)
                                      (into {} (map (fn [id]
                                                      ;; layer-kind vars have no entity reader (yet): the id
                                                      [(str id) (if-let [g (kind->get kind)] (g db id) {:id id})]))
                                            ids))]))
                       ids-by-kind)]
    (mapv (fn [row] (mapv (fn [kind id] (get-in entities [kind (str id)])) find-kinds row)) id-results)))

(def ^:private size-limits
  "What SQLite says of a statement past one of its limits, and what the query's
  author is told. It checks them when it prepares the statement, before it
  reads a row, so the refusal comes at once and exactly at the limit. The last
  is the REGEXP function's own, met on the row that is too long for it."
  [[#"at most \d+ tables in a join"
    (str "one pattern may join at most 64 tables. Each variable is one, and each covers, vocab-link and "
         "link-token clause one or two more. Use fewer of them, or ask in several queries.")]
   [#"Expression tree is too large|parser stack overflow"
    (str "it has too many clauses, or clauses nested too deeply. Use fewer of them, a list for the values of one "
         "field, or several queries.")]
   [#"too many SQL variables"
    "it has too many values. Use fewer of them, or ask in several queries."]
   [#"statement too long"
    "its clauses and alternatives are too long together. Use fewer of them, or ask in several queries."]
   [#"too many (?:columns|terms|arguments)"
    "it returns, groups by, sorts by or counts too many things. Name fewer of them."]
   [(re-pattern regex-overflow)
    (str "a regex repeats a group, such as (a|b)*, too many times over one long text. Use a character class such "
         "as [ab]* in its place, or leave the repetition out.")]])

(defn- refusing-too-large
  "`(f)`, with SQLite's refusal of a statement that is too large for it thrown
  as a 400 that says what is too large."
  [f]
  (try (f)
       (catch org.sqlite.SQLiteException e
         (throw (if-let [said (some (fn [[re said]] (when (re-find re (str (ex-message e))) said)) size-limits)]
                  (ex-info (str "Query is too large: " said) {:code 400 :query-error/stage :exec} e)
                  e)))))

(declare run-query)

(defn- tokens-per-layer?
  "Whether `branches` are the project list's word count, and nothing more:
  one clause `[:token ?t {:layer ?l}]` grouped by `?l` with a count, scoped
  by project ids or not at all (plaid-ui's `wordCountsByProject`). That
  count is answered from the counts `plaid.sql.token-counts` keeps per
  document, and every other query runs as it is written."
  [branches]
  (let [[b & more] branches
        [[head t {:keys [layer] :as cmap}] & clauses] (:where b)]
    (and (nil? more)
         (nil? clauses)
         (= :token head)
         (symbol? t)
         (symbol? layer)
         (not= t layer)
         (= {:layer layer} cmap)
         (= {:group [layer] :aggregates [[:count]]} (:return b))
         (= {t :token layer :token-layer} (::ast/var-kinds b))
         (every? #{:where :return :scope ::ast/var-kinds} (keys b))
         (every? #{:project-ids} (keys (:scope b))))))

(defn run
  "Execute a query. `raw` is the (JSON- or EDN-dialect) request body. See
  `run-query` for the result envelope.

  On a transaction's connection (a query inside a batch) the query is held to
  `*in-transaction-query-timeout-ms*`, since the transaction holds the write
  lock while it runs, and the batch it overruns is refused with the time
  limit's 422."
  [db user-id raw]
  (if (instance? java.sql.Connection db)
    (binding [*in-transaction?* true
              *query-timeout-ms* (min *query-timeout-ms* *in-transaction-query-timeout-ms*)]
      (refusing-too-large #(run-query db user-id raw)))
    (refusing-too-large #(run-query db user-id raw))))

(defn- run-query
  "Execute a query. `raw` is the (JSON- or EDN-dialect) request body. Returns a
  result envelope:
    {:return :ids|:entities  :columns [...] :results [[...] ...] :count N
     :truncated bool}
  or, for `:return :count`,  {:return :count :count N}."
  [db user-id raw]
  (let [deadline (deadline-from-now)
        branches (ast/expand raw)
        head (first branches)
        find-vars (:find head)
        return-type (:return head)
        cols (find-cols find-vars)
        col-kws (mapv qc/find-column (range (count cols)))
        ;; exec owns the limit policy: compile every branch without its own
        ;; :limit, then apply the effective limit once at assembly.
        resolved (mapv (fn [b] (qr/resolve-query db user-id (dissoc b :limit))) branches)
        hqs (mapv qc/compile-query resolved)]
    (cond
      (clauses/aggregate? head)
      (let [plan (qc/aggregate-plan (first hqs))
            lim (min (or (:limit head) agg-group-cap) agg-group-cap)
            {:keys [hq read-kws]} (aggregate-query hqs plan head (inc lim))
            ;; Never inside a batch: the counts kept are of committed state.
            kept? (and (tokens-per-layer? branches)
                       (not (instance? java.sql.Connection db)))
            layer-totals (when kept? (requiring-resolve 'plaid.sql.token-counts/layer-totals))
            rows (run-heavy db (fn [conn]
                                 (if kept?
                                   (mapv #(zipmap read-kws %) (layer-totals conn (::qr/scope (first resolved))))
                                   (psc/q conn hq)))
                            deadline)
            truncated? (> (count rows) lim)
            rows (vec (take lim rows))]
        {:return :aggregate
         :columns (:labels plan)
         :results (mapv (fn [r] (mapv #(get r %) read-kws)) rows)
         :count (count rows)
         :truncated truncated?})

      (= return-type :count)
      (let [n (:n (run-heavy db (fn [conn] (psc/q1 conn (count-query hqs))) deadline))]
        {:return :count
         :count (min n count-cap)
         :truncated (> n count-cap)})

      :else
      (let [lim (effective-limit (:limit head))
            order (qc/order-directive (first hqs))
            ;; fetch one extra row to detect truncation, then trim
            rows (run-bounded db (fn [conn]
                                   (psc/q conn
                                          (assemble hqs (inc lim) order)
                                          {:uuid-cols (set col-kws)}))
                              deadline)
            truncated? (> (count rows) lim)
            rows (vec (take lim rows))
            id-results (mapv (fn [row] (mapv #(get row %) col-kws)) rows)
            results (if (= return-type :entities)
                      (hydrate db find-vars head id-results)
                      id-results)]
        {:return return-type
         :columns cols
         :results results
         :count (count results)
         :truncated truncated?}))))
