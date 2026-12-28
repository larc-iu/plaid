(ns plaid.server.config
  "Operator-facing configuration.

   Operators edit a friendly, commented TOML file (see resources/config.toml
   for the shipped template). On first launch the template is written verbatim
   to data/config.toml so every available key is discoverable on disk.

   Internally, components still consume a map keyed by namespaced keywords
   (e.g. `:plaid.media/config`). `translate` is the bridge: it maps the
   friendly TOML names onto that internal shape. The internal representation
   never changes, so component code is untouched."
  (:require [clojure.java.io :as io]
            [clojure.string :as str]
            [mount.core :refer [defstate args]]
            [plaid.server.log-buffer :as log-buffer]
            [taoensso.timbre :as log]
            [taoensso.timbre.appenders.community.rolling :as rolling])
  (:import (org.tomlj Toml TomlArray TomlTable)))

(defn- deep-merge [a b]
  (cond
    (nil? b) a
    (and (map? a) (map? b)) (merge-with deep-merge a b)
    :else b))

;; -----------------------------------------------------------------------------
;; Internal-only defaults
;; -----------------------------------------------------------------------------
;; Config that is intentionally NOT exposed in config.toml: deep middleware /
;; security plumbing operators should not hand-edit, plus logging knobs with no
;; friendly equivalent. Merged UNDER the TOML-derived config, so any overlapping
;; TOML value wins.
(def ^:private internal-only-defaults
  {:ring.middleware/defaults-config {:params {:keywordize true
                                              :multipart true
                                              :nested true
                                              :urlencoded true}
                                     :cookies false
                                     :session false
                                     :responses {:absolute-redirects true
                                                 :content-types true
                                                 :default-charset "utf-8"
                                                 :not-modified-responses true}
                                     ;; No :static. ring-defaults would put
                                     ;; wrap-resource on every GET, walking the
                                     ;; classpath for a `public/` root that has
                                     ;; never existed here: the bundled SPAs are
                                     ;; served from `ud/`, `igt/` and `dict/` by
                                     ;; `plaid.server.middleware/wrap-bundled-spa`,
                                     ;; and a filesystem directory only by
                                     ;; `[server] static_resources_path`. It could
                                     ;; not hit, cost a lookup per request, and
                                     ;; no operator could turn it off.
                                     ;; nosniff on every response: a browser
                                     ;; takes the served type as it is, and never
                                     ;; runs as a page what was served as
                                     ;; something else.
                                     :security {:anti-forgery false
                                                :content-type-options :nosniff
                                                :hsts true
                                                :ssl-redirect false
                                                :frame-options nil
                                                :xss-protection {:enable? false
                                                                 :mode :block}}}

   :taoensso.timbre/logging-config {:ns-whitelist []
                                    :ns-blacklist []}

   ;; Third-party LIBRARY log stream (slf4j-simple). Defaults to :warn so
   ;; library chatter (Hikari pool banner, etc.) stays quiet unless an
   ;; operator opts into it via [logging] library_level. The template
   ;; supplies :warn too; this is the floor if the key is deleted.
   :plaid.logging/config {:library-level :warn}})

;; -----------------------------------------------------------------------------
;; TOML -> internal translation
;; -----------------------------------------------------------------------------
(defn- ->kw [s] (keyword (str/lower-case (str s))))
(defn- ->kw-vec [xs] (mapv ->kw xs))
(defn- ->vec [xs] (vec xs))

(def ^:private translation
  "Each entry: [toml-path internal-path coerce-fn]. `toml-path` is the friendly
   nested key (e.g. [\"server\" \"port\"]); `internal-path` is where it lands in
   the namespaced-keyword config map. Keys absent from a given TOML file are
   skipped, so partial overlays fall back to defaults via deep-merge. Commented
   advanced keys (pool tuning, slow-query threshold) live here too so they work
   the moment an operator uncomments them."
  [[["server" "port"]                     [:org.httpkit.server/config :port]                                 identity]
   [["server" "max_json_body_mb"]         [:plaid.server.http-server :max-json-body-mb]                      identity]
   [["server" "static_resources_path"]    [:plaid.server.middleware/static-resources-path]                  identity]
   [["server" "content_security_policy"]  [:plaid.server.middleware/content-security-policy]                identity]

   [["logging" "level"]                   [:taoensso.timbre/logging-config :min-level]                       ->kw]
   [["logging" "library_level"]           [:plaid.logging/config :library-level]                             ->kw]
   [["logging" "file"]                    [:plaid.logging/config :file]                                      identity]

   [["auth" "jwt_ttl_seconds"]            [:plaid.auth :jwt-ttl-seconds]                                     identity]
   [["auth" "delegated_token_ttl_seconds"] [:plaid.auth :delegated-token-ttl-seconds]                        identity]

   [["api" "expose_openapi"]              [:plaid.api :expose-openapi?]                                      identity]

   [["media" "max_file_size_mb"]          [:plaid.media/config :max-file-size-mb]                            identity]
   [["media" "max_project_files_mb"]      [:plaid.media/config :max-project-files-mb]                        identity]
   [["media" "avatar_size_px"]            [:plaid.media/config :avatar-size-px]                              identity]
   [["media" "avatar_max_upload_mb"]      [:plaid.media/config :avatar-max-upload-mb]                        identity]
   [["media" "link_ttl_seconds"]          [:plaid.media/config :link-ttl-seconds]                            identity]
   [["media" "avatar_link_ttl_seconds"]   [:plaid.media/config :avatar-link-ttl-seconds]                     identity]

   [["user_data" "max_value_mb"]          [:plaid.sql.user-data/config :max-value-mb]                        identity]

   [["database" "path"]                   [:plaid.server.sql/config :main-db-path]                           identity]
   [["database" "slow_query_threshold_ms"] [:plaid.server.sql/config :slow-query-threshold-ms]              identity]
   [["database" "min_name_length"]        [:plaid.sql.common/config :min-name-length]                        identity]
   [["database" "max_name_length"]        [:plaid.sql.common/config :max-name-length]                        identity]
   [["database" "max_pool_size"]          [:plaid.server.sql/pool :max-pool-size]                            identity]
   [["database" "connection_timeout_ms"]  [:plaid.server.sql/pool :connection-timeout-ms]                    identity]
   [["database" "busy_timeout_ms"]        [:plaid.server.sql/pool :busy-timeout-ms]                          identity]
   [["database" "journal_mode"]           [:plaid.server.sql/pool :journal-mode]                             identity]
   [["database" "synchronous"]            [:plaid.server.sql/pool :synchronous]                              identity]

   [["cors" "allowed_origins"]            [:plaid.server.middleware/cors-config :access-control-allow-origin]  ->vec]
   [["cors" "allowed_methods"]            [:plaid.server.middleware/cors-config :access-control-allow-methods] ->kw-vec]
   [["cors" "allowed_headers"]            [:plaid.server.middleware/cors-config :access-control-allow-headers] ->vec]

   [["idempotency" "retention_hours"]     [:plaid.idempotency :retention-hours]                              identity]

   [["locks" "expiration_ms"]             [:plaid.server.locks/config :expiration-ms]                        identity]

   [["events" "heartbeat_interval_ms"]    [:plaid.server.events/heartbeat :interval-ms]                      identity]
   [["events" "heartbeat_max_misses"]     [:plaid.server.events/heartbeat :max-consecutive-misses]           identity]

   [["backup" "enabled"]                  [:plaid.backup/config :enabled?]                                   identity]
   [["backup" "directory"]                [:plaid.backup/config :directory]                                  identity]
   [["backup" "retention"]                [:plaid.backup/config :retention]                                  identity]
   [["backup" "time"]                     [:plaid.backup/config :time]                                       identity]])

(defn- translate
  "Convert friendly TOML data (string-keyed nested map) into the internal
   namespaced-keyword config map. Keys absent from `toml` are skipped."
  [toml]
  (reduce (fn [acc [toml-path internal-path coerce]]
            (let [v (get-in toml toml-path ::absent)]
              (if (= v ::absent)
                acc
                (assoc-in acc internal-path (coerce v)))))
          {}
          translation))

(defn- leaf-paths
  "All paths from `m` down to a non-map leaf (scalars and vectors are leaves)."
  [m]
  (mapcat (fn [[k v]]
            (if (map? v)
              (map #(into [k] %) (leaf-paths v))
              [[k]]))
          m))

(defn- unknown-keys
  "TOML leaf paths that `translate` does not recognize (operator typos)."
  [toml]
  (let [known (into #{} (map first) translation)]
    (remove known (leaf-paths toml))))

;; -----------------------------------------------------------------------------
;; TOML parsing
;; -----------------------------------------------------------------------------
(defn- toml->clj
  "Recursively convert tomlj parse output into plain Clojure data: string-keyed
   maps, vectors, and scalar values (Long/Double/Boolean/String)."
  [x]
  (cond
    (instance? TomlTable x) (toml->clj (.toMap ^TomlTable x))
    (instance? TomlArray x) (toml->clj (.toList ^TomlArray x))
    (instance? java.util.Map x) (into {} (map (fn [[k v]] [k (toml->clj v)])) x)
    (instance? java.util.List x) (mapv toml->clj x)
    :else x))

(defn- parse-toml
  "Parse a TOML string into Clojure data, throwing ex-info with the parse
   errors (and `source` for context) on malformed input."
  [^String content source]
  (let [result (Toml/parse content)]
    (when (.hasErrors result)
      (throw (ex-info (str "TOML parse error in " source ":\n  "
                           (str/join "\n  " (map #(.toString %) (.errors result))))
                      {:source source})))
    (toml->clj result)))

(defn- read-bundled-toml
  "Return [content source-label] for a TOML RESOURCE, or nil. Classpath only,
   deliberately: the template is the source of every default value, and a
   config.toml sitting in the working directory must not be able to become
   that."
  [resource-name]
  (when-let [r (io/resource resource-name)]
    [(slurp r) (str "classpath:" resource-name)]))

(defn- read-toml
  "Return [content source-label] for an overlay at `path`, preferring the
   filesystem and falling back to the classpath. nil if it resolves to neither.

   The filesystem wins because the classpath used to: `--config config.toml`
   run from a deploy directory holding exactly that file loaded the template
   bundled in the jar instead, and logged the operator's path as the source.
   The classpath branch stays for the dev overlay (config.dev.toml), which
   only ever exists as a resource."
  [path]
  (when path
    (let [f (io/file path)]
      (if (.exists f)
        [(slurp f) (.getAbsolutePath f)]
        (read-bundled-toml path)))))

;; -----------------------------------------------------------------------------
;; Loading
;; -----------------------------------------------------------------------------
(def ^:const json-body-headroom-mb
  "How far the JSON body limit must clear the private-data cap, in MB. A
  stored value is written as one request body, which is the value itself as
  the client serialized it: about what the server measures, and never
  much over it, so one MB is room to spare."
  1)

(defn- check-limits!
  "Refuse a configuration under which a private-data value at its own cap
  could never be written, because the request carrying it would be refused
  first by the JSON body limit. Both are operator settings, so the message
  names both and the smallest body limit that fits."
  [cfg]
  (let [cap (get-in cfg [:plaid.sql.user-data/config :max-value-mb])
        body (get-in cfg [:plaid.server.http-server :max-json-body-mb])]
    (when (some? cap)
      (when-not (and (number? cap) (pos? cap))
        (throw (ex-info (str "[user_data] max_value_mb must be a positive number of megabytes, not "
                             (pr-str cap))
                        {:max-value-mb cap})))
      (when (and (number? body) (< body (+ cap json-body-headroom-mb)))
        (throw (ex-info (str "[user_data] max_value_mb = " cap " does not fit under [server] "
                             "max_json_body_mb = " body ". A value is written as one JSON request "
                             "body, so max_json_body_mb must be at least " (+ cap json-body-headroom-mb)
                             ". Raise max_json_body_mb or lower max_value_mb.")
                        {:max-value-mb cap :max-json-body-mb body}))))
    cfg))

(def ^:private lifetime-settings
  "The settings that are a token's lifetime, as the operator names them and
  where they land."
  [["[auth] jwt_ttl_seconds"             [:plaid.auth :jwt-ttl-seconds]]
   ["[auth] delegated_token_ttl_seconds" [:plaid.auth :delegated-token-ttl-seconds]]
   ["[media] link_ttl_seconds"           [:plaid.media/config :link-ttl-seconds]]
   ["[media] avatar_link_ttl_seconds"    [:plaid.media/config :avatar-link-ttl-seconds]]])

(def ^:private max-lifetime-seconds
  "The longest token lifetime a setting may give: a hundred years."
  (* 100 365 24 60 60))

(defn- check-lifetimes!
  "Refuse a token lifetime that is not a positive whole number of seconds, of
  at most a hundred years. A string would fail every request that mints such a
  token, zero or less would mint tokens already expired, and one near the
  largest number overflows the expiry it is added to."
  [cfg]
  (doseq [[label path] lifetime-settings]
    (let [v (get-in cfg path ::absent)]
      (when-not (or (= v ::absent) (and (integer? v) (pos? v) (<= v max-lifetime-seconds)))
        (throw (ex-info (str label " must be a positive whole number of seconds, at most "
                             max-lifetime-seconds " (a hundred years), not " (pr-str v))
                        {:setting label :value v})))))
  cfg)

(def ^:private max-media-file-mb
  "The largest [media] max_file_size_mb: an upload is one request body, and
  the web server (http-kit) counts a body's bytes in an int."
  (quot Integer/MAX_VALUE (* 1024 1024)))

(defn- check-media-size!
  "Refuse a media limit the web server cannot take. 2048 MB and up used to
  fail at startup with a bare \"integer overflow\"."
  [cfg]
  (let [v (get-in cfg [:plaid.media/config :max-file-size-mb] ::absent)]
    (when-not (or (= v ::absent) (and (number? v) (pos? v) (<= v max-media-file-mb)))
      (throw (ex-info (str "[media] max_file_size_mb must be a positive number of megabytes, at most "
                           max-media-file-mb ", not " (pr-str v))
                      {:max-file-size-mb v}))))
  cfg)

(def ^:private max-project-files-mb
  "The largest [media] max_project_files_mb: a petabyte, far below where a
  count of bytes stops being exact in a browser."
  1000000000)

(defn- check-project-files-size!
  "Refuse a limit on a project's files that is not a number of megabytes, 0
  for none. A string or a negative number would fail every upload."
  [cfg]
  (let [v (get-in cfg [:plaid.media/config :max-project-files-mb] ::absent)]
    (when-not (or (= v ::absent) (and (integer? v) (<= 0 v max-project-files-mb)))
      (throw (ex-info (str "[media] max_project_files_mb must be a whole number of megabytes from 0 (no limit) to "
                           max-project-files-mb ", not " (pr-str v))
                      {:max-project-files-mb v}))))
  cfg)

(def ^:private max-heartbeat-interval-ms
  "The longest [events] heartbeat_interval_ms: both clients take a /listen
  stream that is silent for 60 seconds to be lost, and the ping has to arrive
  before that."
  50000)

(defn- check-heartbeat!
  "Refuse a heartbeat under which every quiet event stream would end."
  [cfg]
  (let [{:keys [interval-ms max-consecutive-misses]} (:plaid.server.events/heartbeat cfg)]
    (when-not (and (integer? interval-ms) (<= 1 interval-ms max-heartbeat-interval-ms))
      (throw (ex-info (str "[events] heartbeat_interval_ms must be a whole number of milliseconds from 1 to "
                           max-heartbeat-interval-ms ", not " (pr-str interval-ms)
                           ". The clients take a stream that is silent for 60 seconds to be lost.")
                      {:heartbeat-interval-ms interval-ms})))
    (when-not (and (integer? max-consecutive-misses) (pos? max-consecutive-misses))
      (throw (ex-info (str "[events] heartbeat_max_misses must be a positive whole number, not "
                           (pr-str max-consecutive-misses))
                      {:heartbeat-max-misses max-consecutive-misses}))))
  cfg)

(defn max-body-bytes
  "The largest request body any route takes, which is the web server's one cap
  on all of them (it counts bytes in an int): a file, a JSON body or an import
  (`import-bytes`). A file of exactly the limit comes in a multipart body some
  hundred bytes longer, so there is more than 1 MB more for that (a file's
  megabyte is a million bytes, a body's here is 1,048,576). Each route holds its own
  requests to its own limit, and only that refusal names it (`max-bytes`)."
  [cfg import-bytes]
  (let [mb->bytes #(long (* % 1024 1024))]
    (min Integer/MAX_VALUE
         (max import-bytes
              (mb->bytes (inc (get-in cfg [:plaid.media/config :max-file-size-mb])))
              (mb->bytes (get-in cfg [:plaid.server.http-server :max-json-body-mb]))))))

(def ^:private csp-modes
  "[server] content_security_policy as written -> the mode the middleware reads."
  {"enforce" :enforce "report-only" :report-only "off" :off})

(defn- check-csp-mode!
  "Read [server] content_security_policy into its mode, and refuse any other
  value: a typo must not leave the apps' pages without their policy."
  [cfg]
  (let [path [:plaid.server.middleware/content-security-policy]
        v (get-in cfg path ::absent)]
    (cond
      (= v ::absent) cfg
      (contains? csp-modes v) (assoc-in cfg path (csp-modes v))
      :else (throw (ex-info (str "[server] content_security_policy must be \"enforce\", "
                                 "\"report-only\" or \"off\", not " (pr-str v))
                            {:content-security-policy v})))))

(defn media-heap-warning
  "What to log at startup when the media limit is more than half the memory the
  JVM may use (`heap-bytes`), or nil. The web server holds a request body in
  memory whole, so an upload near such a limit runs the server out of memory
  and is never answered."
  [max-file-size-mb heap-bytes]
  (let [heap-mb (quot heap-bytes (* 1024 1024))]
    (when (> (* 2 max-file-size-mb) heap-mb)
      (str "[media] max_file_size_mb is " max-file-size-mb " and the server has " heap-mb
           " MB of memory (the Java heap). An upload is held in memory whole, so one near the"
           " limit may never be answered. Lower the limit, or start the server with more memory"
           " (java -Xmx)."))))

(defn load-config!
  "Build the internal config map: the bundled config.toml template supplies the
   default values, the file at `config-path` (filesystem first, then classpath)
   is deep-merged on top, and the internal-only plumbing sits underneath.

   When `explicit?` is true (operator passed --config) and the path resolves to
   nothing, throws ex-info naming the path rather than silently degrading to
   defaults. When false (the default path), a missing overlay is tolerated.

   The source that actually won rides back as `::source` metadata on the
   returned map, so the boot line names the file that was read rather than the
   path that was asked for."
  [{:keys [config-path explicit?]}]
  (let [[tpl-content tpl-src] (or (read-bundled-toml "config.toml")
                                  (throw (ex-info "Bundled config.toml is missing from the classpath" {})))
        defaults (translate (parse-toml tpl-content tpl-src))
        [ov-content ov-src] (read-toml config-path)]
    (when (and explicit? (nil? ov-content))
      (throw (ex-info (str "Config file not found: " config-path
                           " (resolved neither on the filesystem nor on the classpath)")
                      {:config-path config-path})))
    (let [overlay (when ov-content
                    (let [toml (parse-toml ov-content ov-src)
                          uk (seq (unknown-keys toml))]
                      (when uk
                        (log/warn "Unrecognized config keys in" ov-src "(ignored):"
                                  (str/join ", " (map #(str/join "." %) uk))))
                      (translate toml)))]
      (vary-meta (-> (deep-merge (deep-merge internal-only-defaults defaults) overlay)
                     check-limits!
                     check-lifetimes!
                     check-media-size!
                     check-project-files-size!
                     check-heartbeat!
                     check-csp-mode!)
                 assoc ::source (or ov-src (str "the bundled defaults (" tpl-src ")"))))))

(defn ensure-config-file!
  "If no file exists at `path`, copy the bundled config.toml template there
   verbatim (preserving comments) so operators get a fully-commented file to
   edit. No-op if the file already exists. Returns `path`."
  [path]
  (let [f (io/file path)]
    (when-not (.exists f)
      (when-let [parent (.getParentFile f)]
        (.mkdirs parent))
      (with-open [in (io/input-stream (io/resource "config.toml"))]
        (io/copy in f))
      (log/info "No config found; wrote default config to" (.getAbsolutePath f)))
    path))

(defn- default-config-path []
  (or (not-empty (System/getenv "PLAID_CONFIG")) "data/config.toml"))

(defn- ->slf4j-level
  "Map a Timbre/keyword level onto an slf4j-simple level string. slf4j-simple
   has no :fatal/:report, so fold them onto the nearest equivalent; anything
   unrecognized falls back to warn."
  [level]
  (case (keyword level)
    :trace "trace"
    :debug "debug"
    (:info :report) "info"
    :warn "warn"
    (:error :fatal) "error"
    "warn"))

(defn library-log-file
  "Where the third-party library stream writes when `[logging] file` is set:
   a SIBLING of the app log, never the same file.

   The Timbre appender rolls at midnight by RENAMING the file to
   `<file>.YYYYMMDD`, and slf4j-simple holds the path it was handed open for
   the life of the process. Pointed at the same file, every library line after
   the first roll went on landing in the renamed inode, where nothing looks
   for it.

   `data/plaid.log` becomes `data/plaid.libraries.log`; a name with no
   extension gets `.libraries` appended."
  [^String file]
  (when file
    (let [dot (.lastIndexOf file ".")
          sep (max (.lastIndexOf file "/") (.lastIndexOf file "\\"))]
      (if (> dot sep)
        (str (subs file 0 dot) ".libraries" (subs file dot))
        (str file ".libraries")))))

(defn- log-output-fn
  "Concise single-line Timbre format that visually matches the slf4j-simple
   library stream: `2026-06-15 12:00:00.123 [INFO] plaid.x.y - message`.
   Drops Timbre's default hostname (noise on a single-host deployment) and the
   source line (the namespace is enough to locate a call), but still appends a
   stacktrace when an error is attached."
  [{:keys [level ?ns-str timestamp_ msg_ ?err]}]
  (str (force timestamp_)
       " [" (str/upper-case (name level)) "] "
       (or ?ns-str "?")
       " - " (force msg_)
       (when ?err
         (str \newline (log/stacktrace ?err)))))

(defn configure-logging!
  "Wire up both log streams from config:

   * Plaid's own code logs through Timbre — `[logging] level` sets its min
     level, with a clean single-line format. When `[logging] file` is set the
     console appender is replaced by a daily-rolling file appender (old days
     kept as `<file>.YYYYMMDD`).
   * Third-party libraries log through slf4j-simple, driven by `[logging]
     library_level` (default warn). With a file configured they go to a
     sibling of it (see `library-log-file`) rather than the file itself, which
     Timbre rolls out from under them by rename. These properties are read
     once at slf4j init, so we set them here — ahead of the datasource pool,
     the first library logger — and a change needs a process restart to take
     effect."
  [config]
  (let [logging-config (:taoensso.timbre/logging-config config)
        {:keys [library-level file]} (:plaid.logging/config config)]
    ;; --- third-party library stream (slf4j-simple) ---
    (doto (System/getProperties)
      (.setProperty "org.slf4j.simpleLogger.defaultLogLevel"
                    (->slf4j-level (or library-level :warn)))
      (.setProperty "org.slf4j.simpleLogger.logFile" (or (library-log-file file) "System.out")))
    ;; --- Plaid's own stream (Timbre) ---
    ;; Spell out BOTH appenders' :enabled? either way so the result is the same
    ;; regardless of prior state (merge-config! is additive — a stale :rolling
    ;; from an earlier file-configured call would otherwise keep firing). With a
    ;; file we swap the console appender for the daily-rolling one; without, the
    ;; console appender is on and any rolling appender is inert. Timbre skips
    ;; disabled appenders before touching :fn, so the stubs are harmless.
    (log/merge-config!
     (merge logging-config
            {:min-level (or (:min-level logging-config) :info)
             :timestamp-opts {:pattern "yyyy-MM-dd HH:mm:ss.SSS"
                              :locale :jvm-default
                              :timezone :jvm-default}
             :output-fn log-output-fn
             :appenders (merge
                         ;; Always on, whatever the destination. It is what the
                         ;; admin Logs screen reads, and in the deployment the
                         ;; manual recommends (stdout to journald) there is no
                         ;; file for that screen to tail.
                         {:buffer log-buffer/appender}
                         (if file
                           {:println {:enabled? false}
                            :rolling (rolling/rolling-appender {:path file :pattern :daily})}
                           {:println {:enabled? true}
                            :rolling {:enabled? false}}))}))))

(defstate config
  :start (let [{:keys [config]} (args)
               explicit? (some? config)
               path (or config (default-config-path))
               ;; Auto-write the commented template only for the default
               ;; (non-explicit) path AND only when it's a filesystem path
               ;; (not a classpath resource — the dev overlay is on the
               ;; classpath and must never be written to disk).
               _ (when (and (not explicit?) (nil? (io/resource path)))
                   (ensure-config-file! path))
               configuration (load-config! {:config-path path :explicit? explicit?})]
           (configure-logging! configuration)
           (log/info "Loaded config from" (::source (meta configuration)))
           ;; Full resolved config (incl. internal plumbing) is verbose and
           ;; only useful when diagnosing — keep it at debug.
           (log/debug (pr-str configuration))
           configuration))
