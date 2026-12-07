(ns plaid.server.http-server
  (:require [clojure.pprint :refer [pprint]]
            [mount.core :refer [defstate]]
            [org.httpkit.server :as http-kit]
            [plaid.server.config :as server-config :refer [config]]
            [plaid.server.media-maintenance :as media-maintenance]
            [plaid.server.middleware :refer [middleware]]
            [plaid.server.events] ; Start the events system
            [plaid.server.project-removal :as project-removal]
            [plaid.server.sql :as sql]
            [plaid.sql.last-seen :as last-seen]
            [taoensso.timbre :as log]))

;; https://github.com/ptaoussanis/sente/blob/master/src/taoensso/sente/server_adapters/jetty9.clj
;; https://github.com/pedestal/pedestal/blob/master/jetty/src/io/pedestal/http/jetty/websockets.clj
;; https://github.com/pedestal/pedestal/blob/master/samples/jetty-web-sockets/src/jetty_web_sockets/service.clj
;; https://github.com/fulcrologic/fulcro-websockets/blob/develop/src/main/com/fulcrologic/fulcro/networking/websocket_remote.cljc

(defstate http-server
  :start
  (let [_ media-maintenance/media-maintenance
        http-kit-config (::http-kit/config config)
        media-config (:plaid.media/config config)
        max-file-size-mb (:max-file-size-mb media-config)
        ;; http-kit's `:max-body` is a per-CONNECTION cap (one number
        ;; for every inbound request), so we sit it at the LARGER of
        ;; the two limits (multipart uploads) and rely on the
        ;; `wrap-json-body-cap` middleware in plaid.server.middleware
        ;; to enforce the smaller JSON-only cap.
        max-body-bytes (* max-file-size-mb 1024 1024)
        http-kit-config-with-max-body (assoc http-kit-config :max-body max-body-bytes)
        port (:port http-kit-config-with-max-body)]
    (when (nil? port)
      (throw (Exception. "http-server cannot start: no :port configured. Set [server] port in your config.toml (the bundled default is 8080).")))
    ;; A deleted project is removed in the background and its history purged,
    ;; running-server behavior the test suite must not trigger (it asserts on
    ;; a deleted project's audit rows). Then the removals a restart cut short,
    ;; and the history of projects already gone, at startup and hourly.
    ;; See `plaid.server.project-removal`.
    (reset! project-removal/background? true)
    (reset! project-removal/purge-history? true)
    (project-removal/resume! sql/datasource)
    (project-removal/start-sweeps! sql/datasource)
    ;; Writes when each user was last seen once a minute, and what is left
    ;; when the server stops. See `plaid.sql.last-seen`.
    (last-seen/start! sql/datasource)
    (log/info "Starting server on port" port "with max body size" max-body-bytes "bytes")
    (some-> (server-config/media-heap-warning max-file-size-mb (.maxMemory (Runtime/getRuntime)))
            log/warn)
    (let [stop-server (http-kit/run-server middleware http-kit-config-with-max-body)]
      (fn []
        (stop-server)
        (last-seen/stop! sql/datasource))))

  :stop
  (http-server))
