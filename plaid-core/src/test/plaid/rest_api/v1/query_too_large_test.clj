(ns plaid.rest-api.v1.query-too-large-test
  "A query past what one SQLite statement may hold is a 400 that says so. Apart
  from the other endpoint tests, whose SQL `sql_snapshot.edn` keeps: these
  statements hold hundreds of thousands of values."
  (:require [clojure.test :refer [deftest is testing use-fixtures]]
            [plaid.fixtures :as fix :refer [with-db with-mount-states with-clean-db
                                            with-rest-handler with-admin api-call admin-request]]
            [plaid.test-helpers :as h]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin)
(use-fixtures :each with-clean-db)

(deftest a-query-too-large-for-one-statement-is-refused
  (h/create-test-project admin-request "P")
  (let [ask (fn [body] (api-call admin-request {:method :post :path "/api/v1/query" :body body}))
        tokens (fn [n] (mapv (fn [i] ["token" (str "?t" i) {}]) (range n)))
        begins (fn [n] (into [["token" "?t" {}]] (map (fn [i] ["!=" "?t.begin" i])) (range n)))
        refused (fn [message body]
                  (let [resp (ask body)]
                    (fix/assert-status 400 resp)
                    (is (re-find message (str (-> resp :body :error))))))]
    (testing "64 tables in one pattern are answered and 65 refused, in a :not too"
      (fix/assert-status 200 (ask {:find ["?x"] :where [["token" "?x" {}] (into ["not"] (tokens 64))]}))
      (refused #"Query is too large.* at most 64 tables" {:find ["?t0"] :where (tokens 65)})
      (refused #"Query is too large.* at most 64 tables" {:find ["?x"] :where [["token" "?x" {}] (into ["not"] (tokens 65))]}))
    (testing "900 conditions are answered and 1,100 refused"
      (fix/assert-status 200 (ask {:find ["?t"] :where (begins 900)}))
      (refused #"Query is too large.* too many clauses" {:find ["?t"] :where (begins 1100)}))
    (testing "alternatives that together make too long a statement"
      (refused #"Query is too large.* too long together" {:find ["?t"] :where (into (begins 900) (map (fn [i] ["or" [["token" "?t" {:begin i}]] [["token" "?t" {:begin (+ 50 i)}]]]))
                                                                                    (range 7))}))
    (testing "more values than a statement holds, in one clause or where their spans are counted first"
      (let [many (vec (range 260000))]
        (refused #"Query is too large.* too many values" {:find ["?t"] :where [["token" "?t" {}] ["in" "?t.begin" many]]})
        (refused #"Query is too large.* too many values"
                 {:find ["?t"] :where [["span" "?a" {:value many}] ["covers" "?a" "?t"]
                                       ["span" "?b" {:value "NOUN"}] ["covers" "?b" "?u"] ["within" "?u" "?t"]]})))
    (testing "more keys than a result has columns"
      (refused #"Query is too large" {:where [["token" "?t" {}]]
                                      :return {:group (vec (repeat 2001 "?t.begin")) :aggregates [["count"]]}})
      (refused #"Query is too large" {:where [["token" "?t" {}]]
                                      :return {:group [] :aggregates [(into ["count"] (repeat 200 "?t.begin"))]}}))))
