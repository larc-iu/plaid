(ns plaid.server.main
  (:require [mount.core :as mount]
            [plaid.server.boot :as boot]
            [plaid.server.http-server]
            ;; Nightly database backup scheduler. Required here (not from
            ;; http-server or tests) so test JVMs don't register the defstate
            ;; and start spawning backup threads.
            [plaid.server.backup]
            ;; Deletes stored Idempotency-Key answers past retention. Required
            ;; here for the same reason as the backup scheduler.
            [plaid.server.idempotency-sweep]
            ;; First-run extraction of the bundled Python services. Required
            ;; ONLY here (never from http-server or tests) so test JVMs don't
            ;; register the defstate.
            [plaid.server.services-extract])
  (:gen-class))

(defn- settings-or-exit!
  "The command line's settings, or an exit with what is wrong with it."
  [args]
  (try (boot/parse-args args)
       (catch clojure.lang.ExceptionInfo e
         (binding [*out* *err*] (println (ex-message e)))
         (System/exit 1))))

(defn- start! [settings]
  ;; Core never draws: AWT (the avatar resizing in plaid.media.avatar) must
  ;; not look at DISPLAY, or a shell whose X server is gone makes every
  ;; picture upload a 500. A manifest cannot carry a system property, so a
  ;; bare `java -jar` gets it here, before anything touches AWT.
  (System/setProperty "java.awt.headless" "true")
  ;; Run mount :stop fns on SIGTERM / Ctrl-C so the datasource gets a
  ;; chance to checkpoint the WAL and close cleanly before the JVM exits.
  ;; Bounded: systemd's default TimeoutStopSec and k8s'
  ;; terminationGracePeriodSeconds are both 30s. We give mount/stop 25s
  ;; (leaves 5s for the OS to deliver SIGKILL) and abandon if it hangs
  ;; — better than holding shutdown indefinitely on a stuck stop fn.
  (.addShutdownHook (Runtime/getRuntime)
                    (Thread.
                     ^Runnable
                     (fn []
                       (let [stopper (Thread. ^Runnable
                                      (fn []
                                        (try
                                          (mount/stop)
                                          (catch Throwable t
                                            (binding [*out* *err*]
                                              (println "Error during mount/stop:" (.getMessage t)))))))]
                         (.start stopper)
                         (.join stopper 25000)
                         (when (.isAlive stopper)
                           (binding [*out* *err*]
                             (println "mount/stop did not complete within 25s; abandoning"))
                           (.interrupt stopper))))))
  (when-let [exit-code (boot/start-cleanly! settings)]
    (System/exit exit-code)))

(defn -main [& args]
  (start! (settings-or-exit! args)))
