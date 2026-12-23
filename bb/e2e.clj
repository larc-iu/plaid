(ns e2e
  "`bb e2e`: each app's Playwright suite on a core of its own.

  Per suite: a plaid-core from this checkout's source on a free port with a
  fresh database, an API token minted on it for a@b.com, the app's Vite dev
  server on another free port with its /api proxy sent to that core, then
  Playwright, one worker. The specs and fixture builders read the core from
  PLAID_CORE_URL and the token from PLAID_E2E_TOKEN (plaid-ui/e2e/appFixtures.js),
  so nothing reaches the shared dev core on :8085 or the app's `.token`.

  Each run gets a directory of its own (under PLAID_E2E_DIR when set, else the
  system temp dir) holding the core's, Vite's and Playwright's logs and the
  Playwright output, kept afterwards. What it removes at the end is only what
  it made in this run: the database directory and the Vite dependency cache.

  `bb e2e-built` runs the smoke specs the same way over the BUILT apps: each
  is built into the run's directory, which goes on the core's classpath, so
  the core serves it as the jar does, with the apps' Content Security Policy,
  and there is no Vite. A build that breaks where the dev server does not (a
  library that evaluates code, a request to another host) fails there."
  (:require [babashka.fs :as fs]
            [babashka.http-client :as http]
            [babashka.process :as p]
            [cheshire.core :as json]
            [clojure.string :as str]
            [pipeline :as pl]))

(def ^:private apps ["igt" "ud" "umr"])

;; The admin the specs sign in as (`signInAdmin`), made by the core at its
;; first boot from PLAID_ADMIN_EMAIL and PLAID_ADMIN_PASSWORD.
(def ^:private admin {:email "a@b.com" :password "password"})

(def ^:private core-boot-seconds 600)

(defn- free-port []
  (with-open [s (java.net.ServerSocket. 0)]
    (.getLocalPort s)))

(defn- config-toml [port db-dir]
  (str "[server]\nport = " port "\n\n"
       "[logging]\nlevel = \"info\"\nlibrary_level = \"warn\"\n\n"
       "[database]\npath = \"" (fs/path db-dir "plaid.db") "\"\n\n"
       "[backup]\nenabled = false\n"))

(defn- login [core]
  (try
    (let [r (http/post (str core "/api/v1/login")
                       {:headers {"content-type" "application/json"}
                        :version :http1.1 :timeout 10000
                        :body (json/generate-string {"user-id" (:email admin) "password" (:password admin)})
                        :throw false})]
      (when (= 200 (:status r))
        (get (json/parse-string (:body r)) "token")))
    (catch Exception _ nil)))

(defn- listens?
  "Whether process `pid` holds the socket listening on `port`, read from
  Linux's /proc (the LISTEN row's inode among the process's open files).
  Where there is no /proc this cannot be told, and a login that answers is
  taken as the core's."
  [pid port]
  (if-not (fs/exists? "/proc/net/tcp")
    true
    (let [inodes (set (for [table ["/proc/net/tcp" "/proc/net/tcp6"]
                            :when (fs/exists? table)
                            ;; Read line by line: slurp fails on a /proc file.
                            row (rest (with-open [r (java.io.BufferedReader. (java.io.FileReader. table))]
                                        (doall (line-seq r))))
                            :let [f (str/split (str/trim row) #"\s+")]
                            :when (and (= "0A" (nth f 3))
                                       (= port (Integer/parseInt (last (str/split (nth f 1) #":")) 16)))]
                        (str "socket:[" (nth f 9) "]")))
          fds    (try (fs/list-dir (str "/proc/" pid "/fd")) (catch Exception _ []))]
      (boolean (some #(contains? inodes (try (str (fs/read-link %)) (catch Exception _ nil))) fds)))))

;; Up once a login answers AND the core launched here holds the port: the
;; port was free when picked, and another process (another run's core, with
;; the same admin) may have bound it first (REV-JB-5, as the bench's
;; Core.start). The Clojure CLI execs the JVM, so the child's pid is the core's.
(defn- wait-for-core! [core port proc]
  (let [deadline (+ (System/currentTimeMillis) (* 1000 core-boot-seconds))]
    (loop []
      (cond
        (not (p/alive? proc)) (throw (ex-info "plaid-core exited before it answered a login" {}))
        (> (System/currentTimeMillis) deadline) (throw (ex-info (str "plaid-core did not answer a login in " core-boot-seconds " s") {}))
        :else (if-let [session (login core)]
                (if (listens? (.pid ^Process (:proc proc)) port)
                  session
                  (throw (ex-info (str "port " port " answers from another process, not this run's plaid-core") {})))
                (do (Thread/sleep 2000) (recur)))))))

;; The named API token the specs use, as `.token` holds one on the dev core.
(defn- mint-token! [core session]
  (let [r (http/post (str core "/api/v1/users/" (:email admin) "/tokens")
                     {:headers {"content-type" "application/json"
                                "authorization" (str "Bearer " session)}
                      :version :http1.1 :timeout 10000
                      :body (json/generate-string {"name" "e2e"})
                      :throw false})]
    (when-not (<= 200 (:status r) 299)
      (throw (ex-info (str "minting the e2e token answered " (:status r) ": " (:body r)) {})))
    (get (json/parse-string (:body r)) "token")))

(defn- wait-for-vite! [url proc]
  (loop [i 0]
    (cond
      (not (p/alive? proc)) (throw (ex-info "Vite exited before it answered" {}))
      (>= i 120) (throw (ex-info (str "Vite did not answer at " url " in 120 s") {}))
      ;; HTTP/1.1: Java's client asks a cleartext server to upgrade to h2c,
      ;; and Vite holds every upgrade request open for its HMR socket.
      :else (when-not (try (= 200 (:status (http/get url {:throw false :version :http1.1 :timeout 5000})))
                           (catch Exception _ false))
              (Thread/sleep 1000)
              (recur (inc i))))))

(defn- check-served!
  "Fails unless the core answers `base` with the built page and its policy,
  without which the specs would prove nothing about either."
  [base]
  (let [r (http/get base {:throw false :version :http1.1 :timeout 10000})]
    (when-not (and (= 200 (:status r)) (str/includes? (str (:body r)) "<div id=\"root\""))
      (throw (ex-info (str base " did not serve the built app (" (:status r) ")") {})))
    (when-not (get-in r [:headers "content-security-policy"])
      (throw (ex-info (str base " carries no Content-Security-Policy") {})))))

(defn- stop! [proc]
  (when (and proc (p/alive? proc))
    (p/destroy-tree proc)
    (when (= ::timeout (deref proc 30000 ::timeout))
      (.destroyForcibly ^Process (:proc proc)))))

(defn- run-root []
  (let [dir (System/getenv "PLAID_E2E_DIR")]
    (when (not-empty dir) (fs/create-dirs dir) dir)))

(defn- python-env
  "PLAID_AGENT_PYTHON for the spec that starts the real igt assistant: the
  pipeline's one interpreter. Without one that spec skips and says why."
  []
  (try {"PLAID_AGENT_PYTHON" (pl/python-exe)} (catch Exception _ {})))

(defn- build-app!
  "The app built as the release builds it, into `dir`/<app>, where the core
  looks for it on its classpath (plaid.server.middleware/bundled-spa-roots)."
  [app dir]
  (pl/step (str "Build plaid-" app))
  (p/shell {:dir (str "plaid-" app)}
           "npm" "run" "build" "--" "--outDir" (str (fs/path dir app)) "--emptyOutDir"))

(defn- run-suite!
  "One app's suite, over the built app with `built?`. Answers {:app :exit :dir}."
  [app pw-args built?]
  (let [app-dir  (str "plaid-" app)
        run-dir  (str (fs/create-temp-dir (cond-> {:prefix (str "plaid-e2e-" app "-")}
                                            (run-root) (assoc :dir (run-root)))))
        db-dir   (str (fs/create-dirs (fs/path run-dir "db")))
        cport    (free-port)
        vport    (free-port)
        core     (str "http://127.0.0.1:" cport)
        spas     (fs/path run-dir "spas")
        ;; Vite is bound to 127.0.0.1 and probed there: `localhost` may resolve
        ;; to ::1 first on a runner, and bb's probe dials IPv4.
        base     (if built? (str core "/" app "/") (str "http://127.0.0.1:" vport))
        cache    (str (fs/absolutize (fs/path app-dir "node_modules" (str ".vite-e2e-" (fs/file-name run-dir)))))
        cfg      (str (fs/path db-dir "config.toml"))
        log      (fn [n] (fs/file run-dir n))
        core-p   (atom nil)
        vite-p   (atom nil)]
    (pl/step (str "e2e " app ": core on " cport
                  (if built? ", serving the built app" (str ", Vite on " vport))
                  ", logs in " run-dir))
    (spit cfg (config-toml cport db-dir))
    (try
      (when built? (build-app! app spas))
      (reset! core-p (p/process (concat ["clojure" "-J-Xmx4g"
                                         "-J--add-opens=java.base/java.nio=ALL-UNNAMED"
                                         "-J--enable-native-access=ALL-UNNAMED"]
                                        ;; Extra paths go first, so this build is
                                        ;; served and not one `bb build` left in
                                        ;; plaid-core/resources.
                                        (when built?
                                          ["-Sdeps" (pr-str {:aliases {:spas {:extra-paths [(str (fs/absolutize spas))]}}})])
                                        [(if built? "-M:spas" "-M")
                                         "-m" "plaid.server.main" "--config" cfg])
                                {:dir "plaid-core"
                                 :extra-env {"PLAID_ADMIN_EMAIL" (:email admin)
                                             "PLAID_ADMIN_PASSWORD" (:password admin)}
                                 :out (log "core.log") :err :out}))
      (let [session (wait-for-core! core cport @core-p)
            token   (mint-token! core session)
            env     (merge {"PLAID_CORE_URL" core
                            "PLAID_E2E_PRIVATE_CORE" core
                            "PLAID_E2E_TOKEN" token
                            "PLAYWRIGHT_BASE_URL" base}
                           (python-env))]
        (println "  core up, token minted")
        (when-not built?
          (reset! vite-p (p/process ["node" "node_modules/vite/bin/vite.js"
                                     "--config" "../plaid-ui/e2e/vite.e2e.config.js"
                                     "--host" "127.0.0.1" "--port" (str vport) "--strictPort"]
                                    {:dir app-dir
                                     :extra-env (assoc env "PLAID_E2E_VITE_CACHE" cache)
                                     :out (log "vite.log") :err :out}))
          (wait-for-vite! base @vite-p)
          (println "  Vite up"))
        (when built? (check-served! base))
        (println "  running Playwright")
        (let [r (apply p/shell {:dir app-dir :continue true :extra-env env}
                       (concat ["node" "node_modules/@playwright/test/cli.js" "test"
                                (str "--output=" (fs/path run-dir "playwright"))
                                "--trace=off" "--reporter=list" "--workers=1"]
                               pw-args))]
          {:app app :exit (:exit r) :dir run-dir}))
      (catch Exception e
        (binding [*out* *err*]
          (println (str "✗ e2e " app ": " (ex-message e) " (see " run-dir ")")))
        {:app app :exit 1 :dir run-dir})
      (finally
        (stop! @vite-p)
        (stop! @core-p)
        (pl/rm-rf db-dir)
        (pl/rm-rf (str spas))
        (pl/rm-rf cache)))))

(defn- run-apps!
  "`args` as `bb e2e` takes them. `default-pw` is Playwright's arguments when
  none are given."
  [args {:keys [built? default-pw]}]
  (pl/ensure-repo-root!)
  (pl/ensure-node!)
  (when-not (fs/which "clojure")
    (pl/fail "clojure not found on PATH: each suite boots a plaid-core from source"))
  (let [[mine more] (split-with #(not= "--" %) args)
        pw-args     (or (seq (rest more)) default-pw)
        chosen      (if (seq mine) (vec mine) apps)]
    (doseq [a chosen]
      (when-not (some #{a} apps)
        (pl/fail (str "unknown app '" a "': use " (str/join ", " apps))))
      (doseq [f ["node_modules/@playwright/test/cli.js" "node_modules/vite/bin/vite.js"]]
        (when-not (fs/exists? (fs/path (str "plaid-" a) f))
          (pl/fail (str "plaid-" a "/" f " is missing: install the app first (`npm ci` there)")))))
    ;; The specs that build a project load plaid-convert's code in plain node,
    ;; which resolves its imports from plaid-convert's own node_modules.
    (when-not (fs/exists? "plaid-convert/node_modules/intl-messageformat")
      (pl/fail "plaid-convert/node_modules is missing: install it first (`npm ci` there)"))
    (let [results (mapv #(run-suite! % pw-args built?) chosen)]
      (pl/step "e2e summary")
      (doseq [{:keys [app exit dir]} results]
        (println (str "  " (if (zero? exit) "✓" "✗") " " app "  (" dir ")")))
      (when (some (comp pos? :exit) results)
        (System/exit 1)))))

(defn run-e2e!
  "Usage: bb e2e [igt|ud|umr ...] [-- <playwright args>]. With no app it runs
  all three, one after another."
  [args]
  (run-apps! args {:built? false}))

(defn run-e2e-built!
  "Usage: bb e2e-built [igt|ud|umr ...] [-- <playwright args>]. The smoke specs
  over the built apps. Any spec can be named that goes to its pages by
  `./#/...`, which a page under /<app>/ needs."
  [args]
  (run-apps! args {:built? true :default-pw ["e2e/smoke.spec.js"]}))
