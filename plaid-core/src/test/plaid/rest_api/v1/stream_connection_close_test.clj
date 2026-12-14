(ns plaid.rest-api.v1.stream-connection-close-test
  "A service channel whose client goes away leaves discovery, also when its
  connection carried an earlier stream that core ended.

  http-kit 2.9.0-beta3 gives a request on a kept-alive connection a fresh
  channel when the connection's earlier channel was closed by the server,
  but it tells only that earlier channel when the client leaves. A service
  channel opened on such a connection was never told its client left, so
  discovery listed the service online until something else closed it. So
  core ends every stream it serves with `Connection: close`, and a client
  opens its next request on a new connection.

  A real http-kit server and raw sockets, since the fault is in the
  connection handling that ring-mock skips. The client here does what every
  HTTP/1.1 client does: it reuses a connection unless the response said
  `Connection: close`."
  (:require [clojure.string :as str]
            [clojure.test :refer [deftest is testing use-fixtures]]
            [org.httpkit.server :as http-kit]
            [plaid.fixtures :as fix
             :refer [with-db with-mount-states with-rest-handler with-admin
                     with-test-users with-clean-db api-call admin-request]]
            [plaid.server.events :as events]
            [plaid.test-helpers :refer [with-rpc-state-started]])
  (:import [java.io BufferedReader InputStreamReader OutputStream]
           [java.net Socket]
           [java.nio.charset StandardCharsets]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin
  with-test-users with-rpc-state-started)
(use-fixtures :each with-clean-db)

(defn- connect [port]
  (let [s (Socket. "127.0.0.1" (int port))]
    (.setSoTimeout s 10000)
    {:socket s
     :in (BufferedReader. (InputStreamReader. (.getInputStream s) StandardCharsets/UTF_8))
     :out (.getOutputStream s)}))

(defn- open-stream!
  "Send a GET for an SSE stream on `conn` and read up to its first event.
  Answers the response's headers, lower-cased."
  [{:keys [in ^OutputStream out]} token path]
  (.write out (.getBytes (str "GET " path " HTTP/1.1\r\n"
                              "Host: 127.0.0.1\r\n"
                              "Authorization: Bearer " token "\r\n"
                              "Accept: text/event-stream\r\n\r\n")
                         StandardCharsets/UTF_8))
  (.flush out)
  (let [status (.readLine ^BufferedReader in)
        headers (loop [h {}]
                  (let [line (.readLine ^BufferedReader in)]
                    (if (str/blank? line)
                      h
                      (let [[k v] (str/split line #":\s*" 2)]
                        (recur (assoc h (str/lower-case k) v))))))]
    (is (str/includes? status " 200 ") status)
    (loop []
      (let [line (.readLine ^BufferedReader in)]
        (when-not (str/starts-with? line "event: connected")
          (recur))))
    headers))

(defn- read-to-end!
  "Read a chunked stream through its last chunk, the one of size 0, and the
  blank line that ends it."
  [{:keys [in]}]
  (loop []
    (let [line (.readLine ^BufferedReader in)]
      (if (and line (not= "0" line))
        (recur)
        (.readLine ^BufferedReader in)))))

(defn- online? [pid service-id]
  (some #(= service-id (:service-id %)) (events/list-live-services pid)))

(defn- wait-for [pred]
  (loop [i 0]
    (cond (pred) true
          (>= i 50) false
          :else (do (Thread/sleep 100) (recur (inc i))))))

(deftest a-service-channel-after-a-stream-core-ended-leaves-discovery-when-its-client-goes
  (let [handler fix/rest-handler
        stop (http-kit/run-server handler {:ip "127.0.0.1" :port 0 :legacy-return-value? true})
        port (:local-port (meta stop))
        pid (-> (api-call admin-request {:method :post :path "/api/v1/projects" :body {:name "streams"}})
                :body :id)
        channel-path #(str "/api/v1/projects/" pid "/services/" % "/requests")]
    (try
      (fix/assert-no-content (api-call admin-request {:method :post
                                                      :path (str "/api/v1/projects/" pid "/writers/user2@example.com")}))
      (let [first-conn (connect port)
            headers (open-stream! first-conn fix/user2-token (channel-path "first"))]
        (is (online? pid "first"))
        (testing "a stream core ends says the connection ends with it"
          (is (= "close" (some-> (get headers "connection") str/lower-case))))
        ;; Core ends the stream: its holder is no longer a writer.
        (api-call admin-request {:method :delete
                                 :path (str "/api/v1/projects/" pid "/writers/user2@example.com")})
        (read-to-end! first-conn)
        (is (not (online? pid "first")))
        (let [conn (if (= "close" (some-> (get headers "connection") str/lower-case))
                     (do (.close ^Socket (:socket first-conn)) (connect port))
                     first-conn)]
          (open-stream! conn fix/admin-token (channel-path "second"))
          (is (wait-for #(online? pid "second")))
          (.close ^Socket (:socket conn))
          (testing "the next service channel leaves discovery when its client goes"
            (is (wait-for #(not (online? pid "second")))))))
      (finally
        (stop)))))
