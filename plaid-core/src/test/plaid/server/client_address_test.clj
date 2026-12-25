(ns plaid.server.client-address-test
  "The address a request is put down to, which the sign-in and invite limits
  count by. A real http-kit server with the options core starts it with,
  since http-kit itself fills `:remote-addr`."
  (:require [clojure.test :refer [deftest is testing]]
            [org.httpkit.server :as http-kit]
            [plaid.server.http-server :as http-server]
            [plaid.server.middleware :as middleware])
  (:import [java.net URI]
           [java.net.http HttpClient HttpRequest HttpResponse$BodyHandlers]))

(defn- address-seen
  "What the server takes the caller's address to be, for a request from this
  machine with `forwarded` as its X-Forwarded-For (none when nil)."
  [port forwarded]
  (let [b (HttpRequest/newBuilder (URI. (str "http://127.0.0.1:" port "/")))]
    (when forwarded (.header b "X-Forwarded-For" forwarded))
    (.body (.send (HttpClient/newHttpClient) (.build b) (HttpResponse$BodyHandlers/ofString)))))

(deftest a-caller-cannot-name-its-own-address
  (let [handler (middleware/wrap-client-address (fn [r] {:status 200 :body (:remote-addr r)}))
        stop (http-kit/run-server handler (assoc (http-server/server-options {} 1000)
                                                 :ip "127.0.0.1" :port 0 :legacy-return-value? true))
        port (:local-port (meta stop))]
    (try
      (testing "behind a proxy on this machine, the address the proxy added counts"
        (is (= "198.51.100.7" (address-seen port "198.51.100.7")))
        (is (= "198.51.100.7" (address-seen port "203.0.113.9, 198.51.100.7"))
            "what the caller wrote before it does not"))
      (testing "with no header, the connection's own address"
        (is (= "127.0.0.1" (address-seen port nil))))
      (finally (stop)))))

(deftest the-header-counts-only-from-a-proxy
  (let [seen (fn [peer] ((middleware/wrap-client-address :remote-addr)
                         {:remote-addr peer :headers {"x-forwarded-for" "203.0.113.9"}}))]
    (testing "a caller that reaches the server directly is counted by its connection"
      (is (= "198.51.100.7" (seen "198.51.100.7")))
      (is (= "2001:db8:0:0:0:0:0:1" (seen "2001:db8:0:0:0:0:0:1"))))
    (testing "a proxy on this machine or on a private network is believed"
      (doseq [peer ["127.0.0.1" "0:0:0:0:0:0:0:1" "10.0.0.4" "172.18.0.2" "192.168.1.5" "fd00:0:0:0:0:0:0:2"]]
        (is (= "203.0.113.9" (seen peer)) peer)))))
