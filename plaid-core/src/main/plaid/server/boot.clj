(ns plaid.server.boot
  "Bringing the mount states up, and taking them back down when one of them
  does not come up.

  Split out of plaid.server.main because requiring main registers every
  mount defstate (http-server included) in the JVM-wide registry and
  changes what a bare (mount/start) in any other test brings up. This ns
  requires nothing stateful."
  (:require [mount.core :as mount]
            [taoensso.timbre :as log])
  (:import [java.net BindException]))

(defn parse-args
  "The settings on the command line: `--config <path>`, which names an
  operator's TOML config file. Without it the config defstate falls back to
  PLAID_CONFIG or data/config.toml, and writes the commented template there on
  first launch. Any other argument is refused: a mistyped flag would otherwise
  start the server on that fallback."
  [args]
  (loop [[arg value & more :as args] args, m {}]
    (cond
      (empty? args) m
      (not= "--config" arg) (throw (ex-info (str "Unknown argument: " arg ". The only one is --config <path>.")
                                            {:argument arg}))
      (nil? value) (throw (ex-info "--config needs a path: --config <path>." {:argument arg}))
      :else (recur more (assoc m :config value)))))

(defn listen!
  "Call `run-server`, which binds `port`, and answer what it answers. A port
  that cannot be bound is refused in words that name it and the setting that
  changes it: the JVM's own message says neither."
  [port run-server]
  (try
    (run-server)
    (catch BindException e
      (throw (ex-info (str "Plaid cannot listen on port " port " (" (ex-message e) "). "
                           "Stop the program that uses the port, or set another [server] port "
                           "in config.toml, and start again.")
                      {:port port})))))

(defn- root-message
  "The message of the throwable `t` started from: mount wraps what a state
  threw in one of its own."
  [t]
  (let [root (last (take-while some? (iterate ex-cause t)))]
    (or (ex-message root) (str (class root)))))

(defn start-cleanly!
  "Start every registered mount state with `args`. Returns nil when they all
  came up, or the exit code the process should die with when one did not.

  The states start in dependency order, so a throw leaves everything before
  it running: an http-kit server already bound to the port, the instance
  lock still held, and a datasource whose WAL is never checkpointed. The
  process would then sit there, dead but holding all three, and the next
  start would refuse the port. Stopping what started returns the port, the
  lock and the WAL before the exit."
  [args]
  (try
    (mount/start-with-args args)
    nil
    (catch Throwable t
      (log/error t (str "Startup failed: " (root-message t)))
      (try
        (mount/stop)
        (catch Throwable stop-t
          (log/error stop-t "Stopping after the failed startup did not finish")))
      1)))
