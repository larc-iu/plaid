(ns plaid.rest-api.v1.error-status-mapping-test
  "Round-3 play-house findings: two error-mapping bugs the client fuzzers hit.

  BUG-B: a request body muuntaja/Jackson can't decode (e.g. a
  supplementary-plane char in a JSON object KEY, which the standard client
  emits as an escaped surrogate pair Jackson's field-name decoder rejects)
  was surfacing as HTTP 500. It's malformed client input -> 400. Fixed by
  `wrap-malformed-json-400`, sited between format-response (outer) and
  format-request (inner) in the reitit stack (reitit's exception-middleware
  is intentionally off, so nothing else catches the decode throw).

  BUG-C: SQLite write contention that outlasts busy_timeout was 503 for the
  common direct case, but a busy MASKED by a 'cannot rollback - no
  transaction is active' exception on top fell through to 500.
  `submit-operation*` now walks the cause/suppressed chain
  (`plaid.sql.datasource/sqlite-busy?`, shared with the batch endpoint) so a
  masked busy still maps to a retryable 503."
  (:require [clojure.java.io :as io]
            [clojure.test :refer :all]
            [plaid.fixtures :as fix :refer [with-db with-mount-states
                                            with-rest-handler with-admin
                                            with-clean-db]]
            [plaid.rest-api.v1.middleware :as mw]
            [plaid.sql.datasource :as psd]
            [plaid.test-helpers :as th]
            [ring.mock.request :as mock])
  (:import (java.sql SQLException)))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin)
;; The control case below creates a project through the real stack; without
;; this it outlives the namespace and shows up in whatever runs next.
(use-fixtures :each with-clean-db)

;; ============================================================
;; BUG-B: wrap-malformed-json-400 unit
;; ============================================================

(deftest wrap-malformed-json-400-maps-decode-to-400
  (let [h (mw/wrap-malformed-json-400
           (fn [_] (throw (ex-info "Malformed application/json request."
                                   {:type :muuntaja/decode}))))
        resp (h {})]
    (is (= 400 (:status resp)) "a decode failure is a client error -> 400")
    (is (= "Malformed application/json request." (get-in resp [:body :error]))
        "the decode message is preserved")))

(deftest wrap-malformed-json-400-passes-through-other-exceptions
  ;; Guard the negative: a non-decode throw must propagate unchanged (so the
  ;; downstream 500 path still applies), NOT be swallowed as a 400.
  (let [boom (ex-info "boom" {:type :something-else})
        h (mw/wrap-malformed-json-400 (fn [_] (throw boom)))]
    (is (thrown? clojure.lang.ExceptionInfo (h {}))
        "non-decode exceptions are re-thrown, not masked as 400")))

(deftest wrap-malformed-json-400-passes-through-success
  (let [h (mw/wrap-malformed-json-400 (constantly {:status 200 :body "ok"}))]
    (is (= 200 (:status (h {}))) "happy path is untouched")))

;; ============================================================
;; BUG-C: psd/sqlite-busy? unit
;; ============================================================

(deftest sqlite-busy?-walks-cause-and-suppressed
  (let [busy? psd/sqlite-busy?]
    (testing "direct busy / locked"
      (is (true? (busy? (SQLException. "[SQLITE_BUSY] The database file is locked (database is locked)"))))
      (is (true? (busy? (SQLException. "[SQLITE_LOCKED] database table is locked")))))
    (testing "busy wrapped as a cause"
      (is (true? (busy? (RuntimeException. "wrap" (SQLException. "database is locked"))))))
    (testing "busy attached as SUPPRESSED behind a rollback-failure on top (the BUG-C case)"
      (let [e (doto (SQLException. "cannot rollback - no transaction is active")
                (.addSuppressed (SQLException. "[SQLITE_BUSY] database is locked")))]
        (is (true? (busy? e))
            "rollback-failure masks busy on top, but the chain walk finds it")))
    (testing "non-busy is not misclassified"
      (is (false? (busy? (SQLException. "UNIQUE constraint failed: projects.id"))))
      (is (false? (busy? (RuntimeException.))) "nil message")
      (is (false? (busy? nil))))))

;; ============================================================
;; BUG-B end-to-end: full handler returns 400, not 500
;; ============================================================

(defn- raw-admin-post
  [path ^String json-text]
  (let [req (-> (mock/request :post path)
                (assoc :body (io/input-stream (.getBytes json-text "UTF-8")))
                (mock/content-type "application/json")
                (mock/header "Authorization" (str "Bearer " fix/admin-token)))]
    (fix/rest-handler req)))

(deftest astral-key-escaped-surrogate-in-body-returns-400-not-500
  ;; {"name":"x","metadata":{"<U+1F600>":"v"}} with the emoji as a LITERAL
  ;; escaped surrogate pair — exactly what json.dumps(ensure_ascii=True)
  ;; emits. Drives the real stack; confirms muuntaja throws :muuntaja/decode
  ;; and the new middleware maps it to 400.
  (let [body "{\"name\":\"x\",\"metadata\":{\"\\ud83d\\ude00\":\"v\"}}"
        resp (raw-admin-post "/api/v1/projects" body)]
    (is (= 400 (:status resp)) "undecodable JSON body -> 400, not 500")))

(deftest valid-utf8-astral-value-body-routes-normally
  ;; Control: a well-formed body (raw-UTF-8 astral char in a VALUE) is not
  ;; caught by the 400 branch — proves the mapping keys on decode failure.
  (let [resp (raw-admin-post "/api/v1/projects" "{\"name\":\"ok-é-😀\"}")]
    (is (not= 400 (:status resp)) "valid body is not rejected as malformed")
    (is (contains? #{200 201} (:status resp)) "it creates normally")))

;; ============================================================
;; FLK7-3: a busy thrown by a route outside the operation path is a 503
;; ============================================================

(deftest wrap-sqlite-busy-503-maps-busy-and-passes-the-rest
  (let [busy (mw/wrap-sqlite-busy-503
              (fn [_] (throw (SQLException. "[SQLITE_BUSY] The database file is locked (database is locked)"))))]
    (is (= {:status 503 :body {:error "Database busy, please retry" :code "database-busy"}} (busy {}))))
  (let [boom (SQLException. "UNIQUE constraint failed: projects.id")
        other (mw/wrap-sqlite-busy-503 (fn [_] (throw boom)))]
    (is (thrown? SQLException (other {})) "any other failure is thrown on"))
  (is (= 200 (:status ((mw/wrap-sqlite-busy-503 (constantly {:status 200})) {})))))

(deftest a-user-data-put-behind-a-held-write-lock-answers-503
  ;; The finder's repro: another connection holds the write lock past
  ;; busy_timeout while the account writes a private data entry, a plain
  ;; statement outside submit-operation. It answered 500 [SQLITE_BUSY], which
  ;; no client retries.
  (with-open [holder (java.sql.DriverManager/getConnection
                      (.getJdbcUrl ^com.zaxxer.hikari.HikariDataSource fix/db))]
    (with-open [st (.createStatement holder)]
      (.execute st "BEGIN IMMEDIATE"))
    (try
      (let [resp (fix/rest-handler (-> (fix/admin-request :put "/api/v1/users/admin@example.com/data/busy-probe")
                                       (mock/json-body {:v 1})))]
        (is (= 503 (:status resp)))
        (is (= {:error "Database busy, please retry" :code "database-busy"} (fix/parse-response-body resp))))
      (finally
        (with-open [st (.createStatement holder)]
          (.execute st "ROLLBACK"))))))

(deftest a-busy-write-answers-its-code-on-every-route
  ;; the clients wait and send again on `code`, which these two routes left out
  (let [busy (constantly {:success false :code 503 :error (:error psd/busy-body) :error-body psd/busy-body})]
    (with-redefs [plaid.sql.vocab-item/delete busy
                  plaid.sql.invite/create! busy]
      (let [vocab (-> (th/create-vocab-layer fix/admin-request (th/create-test-project fix/admin-request "Busy") "Lex") :body :id)
            item (-> (th/create-vocab-item fix/admin-request vocab "kai") :body :id)]
        (doseq [req [{:method :delete :path (str "/api/v1/vocab-items/" item)}
                     {:method :post :path "/api/v1/invites" :body {}}]
                :let [res (fix/api-call fix/admin-request req)]]
          (is (= 503 (:status res)))
          (is (= "database-busy" (-> res :body :code)) (pr-str req)))))))
