(ns plaid.server.config-test
  "Config loading: the operator-facing TOML format translates onto the internal
   namespaced-keyword map, the bundled template supplies defaults, filesystem
   overlays merge on top, explicit-missing fails loudly, and the template stays
   in lock-step with the translation table (anti-drift)."
  (:require [clojure.java.io :as io]
            [clojure.test :refer :all]
            [plaid.server.config :as config])
  (:import (java.io File)))

;; Private helpers reached for direct testing.
(def ^:private deep-merge (deref #'config/deep-merge))
(def ^:private translate (deref #'config/translate))
(def ^:private unknown-keys (deref #'config/unknown-keys))
(def ^:private read-toml (deref #'config/read-toml))
(def ^:private parse-toml (deref #'config/parse-toml))

(defn- temp-toml ^File [content]
  (let [f (File/createTempFile "plaid-config-" ".toml")]
    (.deleteOnExit f)
    (spit f content)
    f))

(deftest defaults-load-from-bundled-template
  ;; No overlay: the bundled config.toml supplies every default, the
  ;; internal-only plumbing is merged underneath, and friendly values land at
  ;; their internal namespaced keys.
  (let [cfg (config/load-config! {:config-path nil :explicit? false})]
    (is (map? cfg))
    (is (= 8080 (get-in cfg [:org.httpkit.server/config :port])))
    (is (= 10 (get-in cfg [:plaid.server.http-server :max-json-body-mb])))
    (is (= 2592000 (get-in cfg [:plaid.auth :jwt-ttl-seconds])))
    (is (true? (get-in cfg [:plaid.api :expose-openapi?])))
    (is (= 200 (get-in cfg [:plaid.media/config :max-file-size-mb])))
    (is (= "data/plaid.db" (get-in cfg [:plaid.server.sql/config :main-db-path])))
    ;; internal-only plumbing present even though it's not in the TOML
    (is (contains? cfg :ring.middleware/defaults-config))
    (is (= [] (get-in cfg [:taoensso.timbre/logging-config :ns-whitelist])))
    ;; library log level defaults to warn; no file (stdout) by default
    (is (= :warn (get-in cfg [:plaid.logging/config :library-level])))
    (is (nil? (get-in cfg [:plaid.logging/config :file])))))

(deftest keyword-and-vector-coercion
  ;; logging level + cors methods are keyword-valued internally but strings in
  ;; TOML; cors origins/headers stay string vectors.
  (let [cfg (config/load-config! {:config-path nil :explicit? false})]
    (is (= :info (get-in cfg [:taoensso.timbre/logging-config :min-level])))
    (is (= [:get :put :post :patch :delete :options]
           (get-in cfg [:plaid.server.middleware/cors-config :access-control-allow-methods])))
    (is (= [] (get-in cfg [:plaid.server.middleware/cors-config :access-control-allow-origin])))
    (is (= ["Authorization" "Content-Type" "Idempotency-Key"]
           (get-in cfg [:plaid.server.middleware/cors-config :access-control-allow-headers])))
    (is (= 24 (get-in cfg [:plaid.idempotency :retention-hours])))))

(deftest filesystem-overlay-merges
  (let [f (temp-toml "[server]\nport = 9999\n\n[logging]\nlevel = \"debug\"\n")]
    (try
      (let [cfg (config/load-config! {:config-path (.getAbsolutePath f) :explicit? true})]
        ;; overlay wins
        (is (= 9999 (get-in cfg [:org.httpkit.server/config :port])))
        (is (= :debug (get-in cfg [:taoensso.timbre/logging-config :min-level])))
        ;; un-overridden defaults intact
        (is (= 200 (get-in cfg [:plaid.media/config :max-file-size-mb])))
        (is (contains? cfg :ring.middleware/defaults-config)))
      (finally (.delete f)))))

(deftest logging-library-level-and-file-overlay
  ;; The split app/library levels + optional file destination translate onto
  ;; the internal :plaid.logging/config map.
  (let [f (temp-toml "[logging]\nlevel = \"warn\"\nlibrary_level = \"info\"\nfile = \"data/plaid.log\"\n")]
    (try
      (let [cfg (config/load-config! {:config-path (.getAbsolutePath f) :explicit? true})]
        (is (= :warn (get-in cfg [:taoensso.timbre/logging-config :min-level])))
        (is (= :info (get-in cfg [:plaid.logging/config :library-level])))
        (is (= "data/plaid.log" (get-in cfg [:plaid.logging/config :file]))))
      (finally (.delete f)))))

(deftest advanced-pool-override-works
  ;; A normally-commented advanced key still translates when an operator
  ;; uncomments it.
  (let [f (temp-toml "[database]\nmax_pool_size = 20\njournal_mode = \"DELETE\"\n")]
    (try
      (let [cfg (config/load-config! {:config-path (.getAbsolutePath f) :explicit? true})]
        (is (= 20 (get-in cfg [:plaid.server.sql/pool :max-pool-size])))
        (is (= "DELETE" (get-in cfg [:plaid.server.sql/pool :journal-mode]))))
      (finally (.delete f)))))

(deftest missing-explicit-path-throws
  (let [bogus "/nonexistent/path/plaid-config-does-not-exist.toml"
        ex (try
             (config/load-config! {:config-path bogus :explicit? true})
             nil
             (catch clojure.lang.ExceptionInfo e e))]
    (is (some? ex) "Should throw, not return nil")
    (is (re-find #"not found" (.getMessage ex)))
    (is (re-find (re-pattern bogus) (.getMessage ex)))
    (is (= bogus (:config-path (ex-data ex))))))

(deftest missing-default-path-tolerated
  ;; A non-explicit (default) path that doesn't resolve degrades to defaults.
  (let [cfg (config/load-config! {:config-path "this-default-does-not-exist.toml"
                                  :explicit? false})]
    (is (map? cfg))
    (is (= 8080 (get-in cfg [:org.httpkit.server/config :port])))))

(deftest dev-overlay-restores-8085
  ;; The dev overlay (config.dev.toml, loaded by user/start) flips the port to
  ;; 8085, leaving everything else at the bundled defaults.
  (let [cfg (config/load-config! {:config-path "config.dev.toml" :explicit? true})]
    (is (= 8085 (get-in cfg [:org.httpkit.server/config :port])))
    (is (= :debug (get-in cfg [:taoensso.timbre/logging-config :min-level])))
    ;; un-overridden default still present
    (is (= 200 (get-in cfg [:plaid.media/config :max-file-size-mb])))))

(deftest malformed-toml-throws
  (let [f (temp-toml "this is = = not valid toml\n")]
    (try
      (is (thrown-with-msg? clojure.lang.ExceptionInfo #"TOML parse error"
                            (config/load-config! {:config-path (.getAbsolutePath f) :explicit? true})))
      (finally (.delete f)))))

(deftest unknown-keys-detection
  ;; Typo'd keys are surfaced (not silently dropped) so a misspelled setting
  ;; doesn't fail open.
  (is (= [["server" "prot"]] (unknown-keys {"server" {"prot" 8080}})))
  (is (empty? (unknown-keys {"server" {"port" 8080}}))))

(deftest template-has-no-unknown-keys
  ;; Anti-drift: every active key in the bundled template (and the dev overlay)
  ;; is recognized by the translation table. If someone adds a key to one
  ;; without the other, this fails.
  (doseq [resource ["config.toml" "config.dev.toml"]]
    (let [[content src] (read-toml resource)]
      (is (some? content) (str resource " must be on the classpath"))
      (is (empty? (unknown-keys (parse-toml content src)))
          (str resource " has keys the translation table doesn't recognize")))))

(deftest ensure-config-file-writes-then-noops
  (let [dir (File/createTempFile "plaid-cfgdir-" "")
        _ (.delete dir)
        target (File. dir "config.toml")
        path (.getAbsolutePath target)]
    (try
      (is (not (.exists target)))
      (config/ensure-config-file! path)
      (is (.exists target) "writes the template when absent")
      ;; content is the bundled template, verbatim (comments preserved)
      (let [written (slurp target)
            template (slurp (io/resource "config.toml"))]
        (is (= template written)))
      ;; operator edits survive a second call (no clobber)
      (spit target "[server]\nport = 1234\n")
      (config/ensure-config-file! path)
      (is (= "[server]\nport = 1234\n" (slurp target)) "no-op when file exists")
      (finally
        (.delete target)
        (.delete dir)))))

(deftest deep-merge-nil-overlay-returns-base
  (let [base {:a 1 :b {:c 2}}]
    (is (= base (deep-merge base nil))))
  (is (= {:a 1} (deep-merge {:a 1} nil)))
  (is (= {:a 1 :b {:c 2}} (deep-merge {:a 1 :b {:c 2}} {:b nil}))))

(deftest no-classpath-static-root-is-served
  ;; ring-defaults puts wrap-resource on every GET when :static names a
  ;; resource root, and this one named "public", which has never existed on
  ;; this classpath. Every GET paid for the lookup, nothing could ever be
  ;; found, and no config key could turn it off.
  (let [cfg (config/load-config! {:config-path nil :explicit? false})]
    (is (nil? (io/resource "public"))
        "if a public/ root ever appears, this default has to be reconsidered")
    (is (not (contains? (:ring.middleware/defaults-config cfg) :static))
        "the bundled SPAs are served by wrap-bundled-spa, not by ring-defaults")))

;; -----------------------------------------------------------------------------
;; Which copy of a config file wins
;; -----------------------------------------------------------------------------

(deftest a-file-in-the-working-directory-beats-the-bundled-resource
  ;; `--config config.toml` from a deploy directory holding exactly that file
  ;; used to load the template bundled in the jar, because io/resource was
  ;; consulted first, and then log the operator's path as the source.
  (let [cwd-file (File. "config.toml")]
    (is (not (.exists cwd-file))
        "this test writes ./config.toml and needs the working directory clean")
    (try
      (spit cwd-file "[server]\nport = 7777\n")
      (testing "the file on disk is what is read, and it says where it came from"
        (let [[content source] (read-toml "config.toml")]
          (is (re-find #"7777" content))
          (is (= (.getAbsolutePath cwd-file) source))))
      (testing "and it is loaded as an overlay, not as the defaults"
        (let [cfg (config/load-config! {:config-path "config.toml" :explicit? true})]
          (is (= 7777 (get-in cfg [:org.httpkit.server/config :port])))
          (is (= 200 (get-in cfg [:plaid.media/config :max-file-size-mb]))
              "the bundled template still supplies every value the overlay omits")
          (is (= (.getAbsolutePath cwd-file) (:plaid.server.config/source (meta cfg)))
              "the boot line names the file that was read")))
      (finally (.delete cwd-file)))))

(deftest a-classpath-only-overlay-still-resolves
  ;; The dev overlay only ever exists as a resource, so the fallback has to
  ;; stay: user/start passes "config.dev.toml" as an explicit path.
  (let [[content source] (read-toml "config.dev.toml")]
    (is (string? content))
    (is (= "classpath:config.dev.toml" source))))

;; -----------------------------------------------------------------------------
;; Where the library log stream writes
;; -----------------------------------------------------------------------------

(deftest the-library-log-is-a-sibling-of-the-app-log
  ;; Timbre rolls the app log at midnight by renaming it, and slf4j-simple
  ;; holds the path it was given open for the life of the process. Pointed at
  ;; the same file, every library line after the first roll landed in the
  ;; renamed inode.
  (is (= "data/plaid.libraries.log" (config/library-log-file "data/plaid.log")))
  (is (= "/var/log/plaid.libraries.log" (config/library-log-file "/var/log/plaid.log")))
  (is (= "/var/log/plaid.libraries" (config/library-log-file "/var/log/plaid"))
      "a name with no extension gets the marker appended")
  (is (= "/var/log.d/plaid.libraries" (config/library-log-file "/var/log.d/plaid"))
      "a dot in a directory name is not an extension")
  (is (nil? (config/library-log-file nil))
      "no file configured means the library stream keeps stdout"))

(deftest configure-logging-points-slf4j-at-the-sibling
  (let [previous (System/getProperty "org.slf4j.simpleLogger.logFile")]
    (try
      (config/configure-logging! {:plaid.logging/config {:library-level :warn
                                                         :file "data/plaid.log"}
                                  :taoensso.timbre/logging-config {:min-level :info}})
      (is (= "data/plaid.libraries.log"
             (System/getProperty "org.slf4j.simpleLogger.logFile")))
      (finally
        (if previous
          (System/setProperty "org.slf4j.simpleLogger.logFile" previous)
          (System/clearProperty "org.slf4j.simpleLogger.logFile"))
        ;; Put Timbre back the way the rest of the suite expects it.
        (config/configure-logging! {:taoensso.timbre/logging-config {:min-level :info}})))))

;; -----------------------------------------------------------------------------
;; The private-data cap and the JSON body limit
;; -----------------------------------------------------------------------------

(deftest the-private-data-cap-is-a-setting
  (testing "5 MB unless the operator says otherwise"
    (let [cfg (config/load-config! {:config-path nil :explicit? false})]
      (is (= 5 (get-in cfg [:plaid.sql.user-data/config :max-value-mb])))))
  (testing "raised together with the body limit, it loads"
    (let [f (temp-toml "[server]\nmax_json_body_mb = 25\n\n[user_data]\nmax_value_mb = 20\n")]
      (try
        (let [cfg (config/load-config! {:config-path (.getAbsolutePath f) :explicit? true})]
          (is (= 20 (get-in cfg [:plaid.sql.user-data/config :max-value-mb])))
          (is (= 25 (get-in cfg [:plaid.server.http-server :max-json-body-mb]))))
        (finally (.delete f))))))

(deftest a-cap-the-body-limit-cannot-carry-refuses-to-load
  ;; A value is written as one JSON body. A cap at or over the body limit
  ;; would let the store promise what no request could ever deliver: every
  ;; write near the cap refused as a body that is too large, with a message
  ;; about the body and not the value.
  (doseq [[toml why] [["[user_data]\nmax_value_mb = 20\n" "over the default body limit"]
                      ["[user_data]\nmax_value_mb = 10\n" "equal to it"]
                      ["[server]\nmax_json_body_mb = 6\n\n[user_data]\nmax_value_mb = 5.5\n"
                       "under it by less than the headroom"]
                      ["[server]\nmax_json_body_mb = 4\n" "a body limit lowered under the default cap"]]]
    (let [f (temp-toml toml)]
      (try
        (let [ex (try (config/load-config! {:config-path (.getAbsolutePath f) :explicit? true})
                      nil
                      (catch clojure.lang.ExceptionInfo e e))]
          (is (some? ex) why)
          (is (re-find #"max_value_mb = .* does not fit under \[server\] max_json_body_mb" (str (some-> ex .getMessage))) why)
          (is (re-find #"must be at least" (str (some-> ex .getMessage))) why))
        (finally (.delete f)))))
  (testing "exactly the headroom is enough"
    (let [f (temp-toml "[server]\nmax_json_body_mb = 21\n\n[user_data]\nmax_value_mb = 20\n")]
      (try
        (is (map? (config/load-config! {:config-path (.getAbsolutePath f) :explicit? true})))
        (finally (.delete f))))))

(deftest a-cap-that-is-not-a-positive-number-refuses-to-load
  (doseq [toml ["[user_data]\nmax_value_mb = 0\n"
                "[user_data]\nmax_value_mb = -1\n"
                "[user_data]\nmax_value_mb = \"5\"\n"]]
    (let [f (temp-toml toml)]
      (try
        (is (thrown-with-msg? clojure.lang.ExceptionInfo #"max_value_mb must be a positive number"
                              (config/load-config! {:config-path (.getAbsolutePath f) :explicit? true}))
            toml)
        (finally (.delete f))))))

(deftest a-token-lifetime-that-is-not-positive-whole-seconds-refuses-to-load
  (doseq [[section k] [["auth" "jwt_ttl_seconds"]
                       ["auth" "delegated_token_ttl_seconds"]
                       ["media" "link_ttl_seconds"]
                       ["media" "avatar_link_ttl_seconds"]]
          v ["0" "-10" "\"3600\"" "1.5" "9223372036854775807"]]
    (let [toml (str "[" section "]\n" k " = " v "\n")
          f (temp-toml toml)]
      (try
        (let [ex (try (config/load-config! {:config-path (.getAbsolutePath f) :explicit? true})
                      nil
                      (catch clojure.lang.ExceptionInfo e e))]
          (is (some? ex) toml)
          (is (= (str "[" section "] " k " must be a positive whole number of seconds, at most "
                      "3153600000 (a hundred years), not "
                      (if (= v "\"3600\"") "\"3600\"" v))
                 (some-> ex ex-message))
              toml))
        (finally (.delete f))))))

(deftest a-positive-token-lifetime-loads
  (let [f (temp-toml "[media]\nlink_ttl_seconds = 60\navatar_link_ttl_seconds = 120\n")]
    (try
      (let [cfg (config/load-config! {:config-path (.getAbsolutePath f) :explicit? true})]
        (is (= 60 (get-in cfg [:plaid.media/config :link-ttl-seconds])))
        (is (= 120 (get-in cfg [:plaid.media/config :avatar-link-ttl-seconds]))))
      (finally (.delete f)))))

(deftest a-media-limit-the-web-server-cannot-take-refuses-to-load
  ;; http-kit counts a request body in an int, so 2048 MB and up failed at
  ;; startup with a bare "integer overflow".
  (doseq [v ["2048" "4096" "0" "-5" "\"200\""]]
    (let [f (temp-toml (str "[media]\nmax_file_size_mb = " v "\n"))]
      (try
        (is (= (str "[media] max_file_size_mb must be a positive number of megabytes, at most 2047, not "
                    (if (= v "\"200\"") "\"200\"" v))
               (some-> (try (config/load-config! {:config-path (.getAbsolutePath f) :explicit? true})
                            nil
                            (catch clojure.lang.ExceptionInfo e e))
                       ex-message))
            v)
        (finally (.delete f)))))
  (let [f (temp-toml "[media]\nmax_file_size_mb = 2047\n")]
    (try
      (is (= 2047 (get-in (config/load-config! {:config-path (.getAbsolutePath f) :explicit? true})
                          [:plaid.media/config :max-file-size-mb])))
      (finally (.delete f)))))

(deftest the-limit-on-a-projects-files
  (let [load-with (fn [text]
                    (let [f (temp-toml text)]
                      (try
                        (get-in (config/load-config! {:config-path (.getAbsolutePath f) :explicit? true})
                                [:plaid.media/config :max-project-files-mb])
                        (catch clojure.lang.ExceptionInfo e (ex-message e))
                        (finally (.delete f)))))]
    (is (= 5000 (load-with "[media]\nmax_file_size_mb = 100\n")) "a file written before the setting has the default")
    (is (= 0 (load-with "[media]\nmax_project_files_mb = 0\n")) "no limit")
    (is (= 20000 (load-with "[media]\nmax_project_files_mb = 20000\n")))
    (doseq [v ["-1" "1.5" "\"5000\"" "1000000001"]]
      (is (= (str "[media] max_project_files_mb must be a whole number of megabytes from 0 (no limit) to 1000000000, not " v)
             (load-with (str "[media]\nmax_project_files_mb = " v "\n")))))))

(deftest a-media-limit-over-half-the-servers-memory-is-warned-about
  ;; The web server holds an upload in memory whole. With the limit at 2047 on
  ;; a default 1 GB heap, a 1.1 GB upload was never answered and nothing in the
  ;; log said why (REV-CORE-MEDIA-2).
  (let [mb (* 1024 1024)]
    (is (nil? (config/media-heap-warning 200 (* 1024 mb))) "the default limit on a 1 GB heap")
    (is (nil? (config/media-heap-warning 512 (* 1024 mb))) "exactly half")
    (is (nil? (config/media-heap-warning 2047 (* 8192 mb))))
    (is (= (str "[media] max_file_size_mb is 2047 and the server has 1024 MB of memory (the Java heap). "
                "An upload is held in memory whole, so one near the limit may never be answered. "
                "Lower the limit, or start the server with more memory (java -Xmx).")
           (config/media-heap-warning 2047 (* 1024 mb))))
    (is (some? (config/media-heap-warning 513 (* 1024 mb))))
    (is (some? (config/media-heap-warning 200.5 (* 400 mb))) "a limit may be a fraction")))

(deftest a-heartbeat-the-clients-would-not-wait-for-refuses-to-load
  (let [load (fn [k v]
               (let [f (temp-toml (str "[events]\n" k " = " v "\n"))]
                 (try (config/load-config! {:config-path (.getAbsolutePath f) :explicit? true})
                      (catch clojure.lang.ExceptionInfo e (ex-message e))
                      (finally (.delete f)))))]
    (doseq [v ["60000" "90000" "50001" "0" "\"30000\"" "1.5"]]
      (is (= (str "[events] heartbeat_interval_ms must be a whole number of milliseconds from 1 to 50000, not " v
                  ". The clients take a stream that is silent for 60 seconds to be lost.")
             (load "heartbeat_interval_ms" v))))
    (doseq [v ["0" "-1" "\"2\""]]
      (is (= (str "[events] heartbeat_max_misses must be a positive whole number, not " v)
             (load "heartbeat_max_misses" v))))
    (is (= {:interval-ms 50000 :max-consecutive-misses 2}
           (:plaid.server.events/heartbeat (load "heartbeat_interval_ms" "50000"))))
    (is (= 1 (get-in (load "heartbeat_max_misses" "1") [:plaid.server.events/heartbeat :max-consecutive-misses])))))

(deftest the-web-server-takes-the-largest-body-any-route-does
  (let [mb (fn [n] (* n 1024 1024))
        bytes (fn [media json] (config/max-body-bytes {:plaid.media/config {:max-file-size-mb media}
                                                       :plaid.server.http-server {:max-json-body-mb json}}
                                                      (mb 16)))]
    (is (= (mb 201) (bytes 200 10)) "a file of exactly the limit, in its multipart body")
    (is (= (mb 16) (bytes 8 10)) "an import, where files are held smaller")
    (is (= (mb 30) (bytes 8 30)))
    (is (= (mb 16) (bytes 0.5 10)))
    (is (= Integer/MAX_VALUE (bytes 2047 10) (bytes 200 4000)) "http-kit counts a body in an int")
    (is (integer? (bytes 20.5 10)))))
