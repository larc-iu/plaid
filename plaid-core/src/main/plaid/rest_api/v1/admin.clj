(ns plaid.rest-api.v1.admin
  "Instance-wide operations, for the person running the server rather than
  the person annotating in it. Everything here is admin-only.

  The line these endpoints hold: they REPORT freely and WRITE almost never.
  The three writes are `backup`, `rate-limits` and `locks`, and each of them
  can only unblock something — take an extra snapshot, forget recorded
  failures, drop an advisory lock that expires by itself within a minute
  anyway. Nothing here edits configuration or deletes data. An operator who
  needs that has the config file and the shell, which is the right place for
  changes that outlive a request.

  Cost note: `server` runs a handful of counts and a directory walk, so it is
  a page a person opens, not something to poll on a timer."
  (:require [clojure.java.io :as io]
            [plaid.rest-api.v1.schema :as schema]
            [clojure.string :as str]
            [plaid.media.storage :as media]
            [plaid.rest-api.v1.api-token :as api-token]
            [plaid.rest-api.v1.auth :as pra]
            [plaid.rest-api.v1.middleware :as prm]
            [plaid.rest-api.v1.pagination :as pagination]
            [plaid.rest-api.v1.rate-limit :as rl]
            [plaid.server.backup :as backup]
            [plaid.server.config :refer [config]]
            [plaid.server.locks :as locks]
            [plaid.server.log-buffer :as log-buffer]
            [plaid.server.version :as version]
            [plaid.sql.common :as psc]
            [plaid.sql.job :as job]
            [plaid.sql.user-data :as user-data]
            [taoensso.timbre :as log])
  (:import [java.io File RandomAccessFile]
           [java.lang.management ManagementFactory]))

;; ============================================================
;; Server report
;; ============================================================

(def ^:private counted-tables
  "Tables worth a row count on the server page. `audit_writes` and
  `operations` are the two that grow without bound, and the rest are the
  ones an operator is asked about (\"how many documents are on here?\")."
  [:users :projects :documents :vocab_layers :vocab_items :vocab_links
   :tokens :spans :relations :comments :invites :api_tokens
   :operations :audit_writes])

(defn- table-counts
  "`{table row-count}`. One COUNT(*) per table. A table that cannot be
  counted reports nil rather than failing the whole page."
  [db]
  (into (sorted-map)
        (map (fn [t]
               [t (try
                    (:n (psc/q1 db {:select [[[:count :*] :n]] :from [t]}))
                    (catch Exception _ nil))]))
        counted-tables))

(defn- pragmas
  "The settings SQLite reports for itself. Read off a connection rather than
  out of the config: a PRAGMA that did not take is a silent no-op, so the
  configured value and the effective one are not the same fact, and only the
  effective one is worth showing an operator."
  [db]
  (try
    (into {}
          (map (fn [[k p]]
                 [k (-> (psc/q1 db [(str "PRAGMA " p)]) first val)]))
          {:journal-mode "journal_mode"
           :synchronous "synchronous"
           :busy-timeout-ms "busy_timeout"
           :foreign-keys "foreign_keys"})
    (catch Exception _ {})))

(defn- pool-report
  "Live connection-pool occupancy, when the datasource is a Hikari one. Its
  own try: a pool that cannot be introspected is not a reason to fail the
  page, and a non-Hikari datasource (tests) has no MXBean at all."
  [db]
  (try
    (let [pool (.getHikariPoolMXBean ^com.zaxxer.hikari.HikariDataSource db)]
      {:max        (.getMaximumPoolSize ^com.zaxxer.hikari.HikariDataSource db)
       :active     (.getActiveConnections pool)
       :idle       (.getIdleConnections pool)
       :total      (.getTotalConnections pool)
       :awaiting   (.getThreadsAwaitingConnection pool)})
    (catch Throwable _ nil)))

(defn- migrations-report
  "How many migrations the database has applied, and the newest, named as
  its file is (`<id>-<description>`). Leaves out the row migratus holds
  while one runs. Nil when the table cannot be read."
  [db]
  (try
    (let [where [:> :id 0]
          newest (psc/q1 db {:select [:id :description] :from [:schema_migrations]
                             :where where :order-by [[:id :desc]] :limit 1})]
      {:applied (:n (psc/q1 db {:select [[[:count :*] :n]] :from [:schema_migrations] :where where}))
       :latest  (when newest (str (:id newest) "-" (:description newest)))})
    (catch Exception _ nil)))

(defn- database-report [db]
  (let [path (-> config :plaid.server.sql/config :main-db-path)
        file (when path (io/file path))
        wal-file (when path (io/file (str path "-wal")))
        page (try
               (psc/q1 db ["SELECT page_count*page_size AS bytes FROM pragma_page_count(), pragma_page_size()"])
               (catch Exception _ nil))]
    (merge {:path      (some-> file .getAbsolutePath)
            :bytes     (:bytes page)
            :wal-bytes (when (and wal-file (.exists wal-file)) (.length wal-file))
            :pool      (pool-report db)
            :migrations (migrations-report db)
            :tables    (table-counts db)}
           (pragmas db))))

(defn- jvm-report []
  (let [runtime (Runtime/getRuntime)
        mx (ManagementFactory/getRuntimeMXBean)]
    {:uptime-ms  (.getUptime mx)
     :started-at (str (java.time.Instant/ofEpochMilli (.getStartTime mx)))
     :java       (System/getProperty "java.version")
     :heap-used  (- (.totalMemory runtime) (.freeMemory runtime))
     :heap-max   (.maxMemory runtime)}))

(defn- settings-report
  "The configuration an operator is likely to be asked to confirm, read from
  the live config rather than re-parsed from the file, so it reflects what
  the process is actually running under.

  Deliberately partial. Nothing here is a secret, because nothing here is
  reported unless it is already inferable from the server's behaviour: the
  port it answered on, the token lifetime it stamps, the body size it
  refuses. The JWT secret and the database credentials are not in this map
  and must not be added to it."
  []
  {:port                 (-> config :org.httpkit.server/config :port)
   :jwt-ttl-seconds      (-> config :plaid.auth :jwt-ttl-seconds)
   :delegated-token-ttl-seconds (-> config :plaid.auth :delegated-token-ttl-seconds)
   :openapi-exposed      (-> config :plaid.api :expose-openapi?)
   :max-json-body-mb     (-> config :plaid.server.http-server :max-json-body-mb)
   :media-max-file-mb    (-> config :plaid.media/config :max-file-size-mb)
   :project-files-max-mb (-> config :plaid.media/config :max-project-files-mb)
   ;; In bytes, through `user-data/max-value-bytes`, so the number shown is
   ;; the number enforced, default included. Same source as `GET /info`.
   :user-data-value-bytes (user-data/max-value-bytes)
   ;; Through `locks/lock-expiration-ms`, so the number shown is the number
   ;; enforced: the config key is absent by default and the window is then
   ;; 60000, which reading the config directly reported as nil. Same source as
   ;; `GET /info`.
   :effective-lock-expiration-ms (locks/lock-expiration-ms)
   :log-level            (-> config :taoensso.timbre/logging-config :min-level)
   :log-file             (-> config :plaid.logging/config :file)
   :cors-allowed-origins (-> config :plaid.server.middleware/cors-config :access-control-allow-origin)
   :static-resources-path (-> config :plaid.server.middleware/static-resources-path)})

;; ============================================================
;; Locks
;; ============================================================

(defn- named-locks
  "Every live lock, each with its document's name, its project's id and
  name, and the holder's display name, nil for whichever is gone. Locks are
  few and short-lived, so two reads per lock."
  [db]
  (mapv (fn [{:keys [document-id user-id] :as lock}]
          (let [doc (psc/q1 db {:select [[:d.name :document_name] [:p.id :project_id] [:p.name :project_name]]
                                :from [[:documents :d]]
                                :join [[:projects :p] [:= :p.id :d.project_id]]
                                :where [:= :d.id (str document-id)]})
                user (psc/q1 db {:select [:display_name] :from [:users] :where [:= :id user-id]})]
            (assoc lock
                   :document-name (:document_name doc)
                   :project-id (:project_id doc)
                   :project-name (:project_name doc)
                   :user-name (:display_name user))))
        (locks/list-locks)))

;; ============================================================
;; Log tail
;; ============================================================

(def ^:private max-log-lines
  "Cap on what one read of the log returns, whether that is lines of the file
  or entries of a buffer."
  2000)

(defn- tail-lines
  "The last `n` lines of `file`, read backwards from the end so the cost is
  bounded by what is returned rather than by the size of the log. Reads at
  most 1 MB, which is far more than `max-log-lines` of any real log line and
  keeps a pathological single-line file from being slurped whole."
  [^File file n]
  (let [cap (* 1024 1024)
        len (.length file)
        from (max 0 (- len cap))]
    (with-open [raf (RandomAccessFile. file "r")]
      (.seek raf from)
      (let [buf (byte-array (- len from))]
        (.readFully raf buf)
        (->> (str/split-lines (String. buf "UTF-8"))
             (take-last n)
             vec)))))

(defn- log-file-path
  "Absolute path of the configured log file, or nil when logging goes to
  stdout. The Logs screen asks so it knows whether a raw tail is on offer."
  []
  (some-> (-> config :plaid.logging/config :file) io/file .getAbsolutePath))

(defn- log-report [n]
  (let [path (-> config :plaid.logging/config :file)
        file (when path (io/file path))]
    (cond
      (nil? path)
      {:file nil :lines [] :error "No log file configured ([logging] file)."}

      (not (.isFile file))
      {:file (.getAbsolutePath file) :lines []
       :error "Configured log file does not exist yet."}

      :else
      (try
        {:file (.getAbsolutePath file) :lines (tail-lines file n)}
        (catch Exception e
          ;; The class name of whatever went wrong told the operator nothing
          ;; and the message was the exception's own. The screen already shows
          ;; the path it tried; the trace goes to the log.
          (log/error e "Failed to read the log file for the admin Logs screen")
          {:file (.getAbsolutePath file) :lines []
           :error "The log file could not be read."})))))

;; ============================================================
;; Routes
;; ============================================================

(def admin-routes
  ["/admin"
   {:plaid/idempotency false
    :middleware [[pra/wrap-admin-required]]}

   ["/server"
    {:get {:summary (str "Everything about this server in one read: version, the commit it "
                         "was built from (null in a run from source) and JVM uptime, "
                         "database size, per-table row counts and the migrations applied, "
                         "media directory usage, "
                         "backup configuration, the backups actually on disk and how the last "
                         "run since the start ended (<code>last-run</code>), and the "
                         "settings an operator gets asked to confirm. No secrets: the JWT "
                         "signing key and database credentials are not in this response. "
                         "Runs a count per table and walks the media directory, so open it, "
                         "do not poll it.")
           :handler (fn [{db :db}]
                      {:status 200
                       :body {:version  version/version
                              :commit   version/commit
                              :jvm      (jvm-report)
                              :database (database-report db)
                              :media    (media/stats db)
                              :backup   (backup/status)
                              :settings (settings-report)}})}}]

   ["/backup"
    {:post {:summary (str "Take a database backup right now, outside the nightly schedule. "
                          "Returns the same body as the backup block of "
                          "<code>/admin/server</code>, with <code>ok</code> reporting whether "
                          "the snapshot succeeded. Uses VACUUM INTO, which only reads, so it "
                          "is safe while people are working. Answers 409 while another backup "
                          "is being written, and <code>/admin/server</code>'s backup block then "
                          "names its start under <code>running</code>.")
            :handler (fn [{db :db}]
                       (try
                         (let [result (backup/run-now! db)]
                           {:status (if (:ok result) 200 500)
                            :body result})
                         (catch clojure.lang.ExceptionInfo e
                           (prm/refusal-response e))))}}]

   ["/jobs"
    {:get {:summary (str "Every project's assistant jobs, newest first; keyset-paginated. "
                         "Entries are as a project's job list gives them (no documents, no "
                         "report, a count of documents), each with the name of its project. "
                         "A job is read, stopped and undone through its own routes.")
           :parameters {:query (into [:map] pagination/query-params)}
           :handler (fn [{{query :query} :parameters db :db}]
                      (pagination/list-response query #(job/list-all-page db %)))}}]

   ["/locks"
    {:get {:summary (str "Documents currently held by an editing lock, with who holds each "
                         "and when it expires on its own. Each entry names its document, the "
                         "document's project (id and name) and the holder (display name). "
                         "A lock is advisory and short-lived; "
                         "this is how a document that refuses writes becomes visible to "
                         "anyone but the writer being refused.")
           :handler (fn [{db :db}]
                      {:status 200
                       :body {:entries (named-locks db)}})}}]

   ["/locks/:document-id"
    {:parameters {:path [:map [:document-id :uuid]]}
     :delete {:summary (str "Drop the lock on a document whoever holds it. Idempotent. For a "
                            "client that went away without releasing one, which otherwise "
                            "leaves the document unwritable until the lock expires.")
              :handler (fn [{{{:keys [document-id]} :path} :parameters}]
                         {:status 200
                          :body {:result (name (locks/force-release! document-id))}})}}]

   ["/rate-limits"
    {:get {:summary (str "Live login and invite rate-limit buckets: the address, the account "
                         "where there is one, how many failures are inside the window, the "
                         "limit, and whether it is currently blocking. Answers \"why can this "
                         "person not log in\".")
           :handler (fn [_]
                      {:status 200
                       :body (rl/snapshot)})}
     :delete {:summary (str "Forget recorded failures. With <code>ip</code>, clears that "
                            "address, narrowed to one account with <code>user-id</code>. With "
                            "neither, clears every bucket. Only ever unblocks. Needs a "
                            "signed-in session: a request signed with a named API token is "
                            "refused (403), since the limits are the brake on guessing passwords.")
              :middleware [api-token/wrap-session-required]
              :parameters {:query [:map
                                   [:ip {:optional true} string?]
                                   [:user-id {:optional true} schema/user-id]]}
              :handler (fn [{{{:keys [ip user-id]} :query} :parameters}]
                         (rl/clear-buckets! {:ip ip :user-id user-id})
                         {:status 200
                          :body {:result "cleared"}})}}]

   ;; Left as sent (`prm/compose-text`): private user data is stored as
   ;; the app sent it, so its keys are matched as sent.
   ["/user-data"
    {:plaid/raw-text true
     :get {:summary (str "Private user-data entries across every account, for an operator who "
                         "has to see what an app has stored on people's behalf. Narrow with "
                         "<query>prefix</query> (the literal head of a key) and/or "
                         "<query>pattern</query>, a GLOB over the whole key where <code>*</code> "
                         "matches any run and <code>?</code> one character — a key convention "
                         "like <code>igt:assistant:&lt;project&gt;:meta:&lt;id&gt;</code> is "
                         "identified by a segment in the middle, which no prefix can express. "
                         "Values come only with <query>include-values</query>, so an "
                         "unnarrowed listing stays a listing of keys. Entries carry "
                         "<code>user-id</code>; one entry's value is read at "
                         "<code>/users/:user-id/data/:key</code>, which an admin may already "
                         "do. Ordered by (user, key).")
           :parameters {:query (into [:map
                                      [:prefix {:optional true} string?]
                                      [:pattern {:optional true} string?]
                                      [:include-values {:optional true} boolean?]]
                                     pagination/query-params)}
           :handler (fn [{{{:keys [prefix pattern include-values] :as query} :query} :parameters db :db}]
                      (pagination/list-response
                       query
                       (fn [opts]
                         (user-data/list-all db (assoc opts
                                                       :prefix prefix
                                                       :pattern pattern
                                                       :include-values? (true? include-values))))))}}]

   ["/user-data/sizes"
    {:get {:summary (str "How much private user data each account holds: one entry per account "
                         "with any, its <code>user-id</code>, how many <code>entries</code> and "
                         "their total size in <code>bytes</code> (the stored JSON, UTF-8). "
                         "Assistant conversations and their attachments are kept there. "
                         "Not paginated: one row per person.")
           :handler (fn [{db :db}]
                      {:status 200 :body {:entries (user-data/sizes-by-user db)}})}}]

   ["/logs"
    {:get {:summary (str "What this process has logged, structured and filtered, from an "
                         "in-memory buffer that is kept whether or not a log file is "
                         "configured. Two buffers: <code>requests</code> is one entry per HTTP "
                         "request (method, path, status, duration, and who made it), "
                         "<code>events</code> is everything else, with a stack trace where "
                         "there was one. They are separate so a burst of requests cannot evict "
                         "the error you are looking for. Both come newest first. "
                         "<code>matched</code> counts what passed the filters and "
                         "<code>held</code> what is buffered, so a capped list can say what it "
                         "is a slice of. Request <code>stats</code> describe the filtered set, "
                         "not the whole buffer. Covers Plaid's own log stream at info and "
                         "above, since the last restart. Debug lines, third-party library "
                         "messages and older history are in "
                         "the log file or the journal, see <code>/admin/logs/file</code>. A read "
                         "of this endpoint is not itself logged, so that a screen polling it "
                         "cannot fill the buffer with the act of watching it.")
           :parameters {:query [:map
                                [:limit {:optional true} int?]
                                [:q {:optional true} string?]
                                [:level {:optional true} string?]
                                [:status {:optional true} string?]
                                [:user {:optional true} schema/user-id]
                                [:method {:optional true} string?]]}
           :handler (fn [{{{:keys [limit q level status user method]} :query} :parameters}]
                      (let [limit (min (or limit 200) max-log-lines)]
                        {:status 200
                         :body {:requests (log-buffer/requests {:q q :status status :user user
                                                                :method method :limit limit})
                                :events (log-buffer/events {:q q :level level :limit limit})
                                :file (log-file-path)}}))}}]

   ["/logs/file"
    {:get {:summary (str "The tail of the configured log file, as text lines. The only place "
                         "third-party library messages (connection pool, SQLite driver, HTTP "
                         "server) and anything from before the last restart can be read. "
                         "Returns an <code>error</code> string instead of lines when no log "
                         "file is configured or it does not exist yet. The server also logs "
                         "to stdout, where a file is not required.")
           :parameters {:query [:map [:lines {:optional true} int?]]}
           :handler (fn [{{{:keys [lines]} :query} :parameters}]
                      {:status 200
                       :body (log-report (min (or lines 200) max-log-lines))})}}]])
