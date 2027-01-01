(ns plaid.rest-api.v1.annotation-counts-test
  "POST /api/v1/query/annotation-counts: per document, how many tokens carry a
  value on a span layer, split by the spans' metadata and narrowed by the
  tokens' surface, and only on layers the caller can read. And the
  distinct-extents option of /query/token-counts."
  (:require [clojure.test :refer [deftest is testing use-fixtures]]
            [plaid.fixtures :as fix :refer [with-db with-mount-states with-clean-db
                                            with-rest-handler with-admin with-test-users
                                            api-call admin-request user1-request]]
            [plaid.sql.query.exec :as exec]
            [plaid.test-helpers :as h :refer [id]]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

(def ^:private not-punctuation {:regex "[^\\p{P}]"})

(defn- counts
  ([layers] (counts layers {}))
  ([layers more] (counts admin-request layers more))
  ([req layers more]
   (api-call req {:method :post :path "/api/v1/query/annotation-counts"
                  :body (merge {:layers layers} more)})))

(defn- rows [resp]
  (fix/assert-status 200 resp)
  (sort-by pr-str (-> resp :body :results)))

(defn- project!
  "A project whose document d1 reads `body`, a token over each of `extents`."
  [pname body extents]
  (let [pid (h/create-test-project admin-request pname)
        txtl (id (h/create-text-layer admin-request pid "text"))
        tokl (id (h/create-token-layer admin-request txtl "words"))
        doc (h/create-test-document admin-request pid "d1")
        text (id (h/create-text admin-request txtl doc body))]
    {:pid pid :txtl txtl :tokl (str tokl) :doc (str doc) :text text
     :spl (str (id (h/create-span-layer admin-request tokl "field")))
     :tokens (mapv (fn [[b e]] (str (id (h/create-token admin-request tokl text b e)))) extents)}))

(defn- span! [spl tokens value metadata]
  (let [resp (api-call admin-request {:method :post :path "/api/v1/spans"
                                      :body (cond-> {:span-layer-id spl :tokens tokens :value value}
                                              metadata (assoc :metadata metadata))})]
    (fix/assert-created resp)
    (str (id resp))))

(deftest counts-tokens-with-a-value
  (let [body "a b c d e f g h i j"
        {:keys [spl doc tokens]} (project! "P" body (for [i (range 10)] [(* 2 i) (inc (* 2 i))]))
        [a b c d e f g h' i j] tokens]
    (is (= [] (rows (counts [spl]))) "a document with none has no row")
    (span! spl [a] "x" nil)
    (span! spl [b c] "both" nil)
    (span! spl [d] "" nil)
    (span! spl [e] "  \u00A0" nil)
    (span! spl [f] "\n\t " nil)
    (span! spl [g] nil nil)
    (span! spl [h'] 0 nil)
    (span! spl [i] false nil)
    (span! spl [j] "\"" nil)
    (testing "a span counts each token it covers, and a blank or null value is none"
      (is (= [[spl doc 6]] (rows (counts [spl])))))))

(deftest splits-by-metadata-and-narrows-by-surface
  (let [{:keys [spl doc tokens]} (project! "P" "ana runs . ben" [[0 3] [4 8] [9 10] [11 14]])
        [ana runs dot ben] tokens
        ks {:metadata-keys ["prov" "provConfirmed"]}]
    (span! spl [ana] "x" nil)
    (span! spl [runs] "y" {"prov" "inferred" "provSource" "s"})
    (span! spl [dot] "z" nil)
    (span! spl [ben] "w" {"prov" "inferred" "provConfirmed" true})
    (is (= #{[spl doc nil nil 2] [spl doc "inferred" nil 1] [spl doc "inferred" true 1]}
           (set (rows (counts [spl] ks)))))
    (testing "a token whose surface does not match is taken off its own group"
      (is (= #{[spl doc nil nil 1] [spl doc "inferred" nil 1] [spl doc "inferred" true 1]}
             (set (rows (counts [spl] (assoc ks :value not-punctuation))))))
      (is (= [[spl doc 3]] (rows (counts [spl] {:value not-punctuation}))))
      (is (= [] (rows (counts [spl] {:value {:regex "zzz"}})))))
    (testing "the same as the query language counts"
      (is (= [[doc 3]]
             (-> (api-call admin-request
                           {:method :post :path "/api/v1/query"
                            :body {:where [["span" "?s" {"layer" spl "doc" {"var" "?d"}}] ["covers" "?s" "?t"]
                                           ["token" "?t" {"value" not-punctuation}]]
                                   :return {:group ["?d"] :aggregates [["count"]]}}})
                 :body :results))))))

(deftest a-count-follows-every-change-and-recounts-only-what-changed
  (let [{:keys [pid txtl tokl spl doc text tokens]} (project! "P" "ana runs" [[0 3] [4 8]])
        ks {:metadata-keys ["prov" "provConfirmed"] :value not-punctuation}
        s (span! spl [(first tokens)] "x" {"prov" "inferred"})
        doc2 (str (h/create-test-document admin-request pid "d2"))
        text2 (id (h/create-text admin-request txtl doc2 "ben"))
        t2 (str (id (h/create-token admin-request tokl text2 0 3)))
        read! #(set (rows (counts [spl] ks)))]
    (span! spl [t2] "y" nil)
    (is (= #{[spl doc "inferred" nil 1] [spl doc2 nil nil 1]} (read!)))
    (testing "a value confirmed, which writes metadata alone"
      (fix/assert-status 200 (api-call admin-request {:method :patch :path (str "/api/v1/spans/" s "/metadata")
                                                      :body [{:op "set" :path ["provConfirmed"] :value true}]}))
      (is (= #{[spl doc "inferred" true 1] [spl doc2 nil nil 1]} (read!))))
    (testing "a value typed"
      (span! spl [(second tokens)] "z" nil)
      (is (= #{[spl doc "inferred" true 1] [spl doc nil nil 1] [spl doc2 nil nil 1]} (read!))))
    (testing "the text of a word typed over"
      (fix/assert-status 200 (api-call admin-request
                                       {:method :patch :path (str "/api/v1/texts/" text)
                                        :body {:edits [{:type "delete" :index 0 :value 3}
                                                       {:type "insert" :index 0 :value "..."}]}}))
      (is (= #{[spl doc nil nil 1] [spl doc2 nil nil 1]} (read!))))
    (testing "a value deleted, and a document"
      (api-call admin-request {:method :delete :path (str "/api/v1/spans/" s)})
      (api-call admin-request {:method :delete :path (str "/api/v1/documents/" doc2)})
      (is (= #{[spl doc nil nil 1]} (read!))))
    (testing "nothing changed: no count is made, so none waits for a turn"
      (with-redefs [exec/run-heavy (fn [& _] (throw (ex-info "counted again" {:code 503})))]
        (is (= #{[spl doc nil nil 1]} (read!)))))))

(deftest a-batch-reads-its-own-writes-and-keeps-nothing
  (let [{:keys [spl doc tokens]} (project! "P" "ana runs" [[0 3] [4 8]])
        batch (fn [& more]
                (api-call admin-request
                          {:method :post :path "/api/v1/batch"
                           :body (into [{:path "/api/v1/spans" :method "post"
                                         :body {:span-layer-id spl :tokens [(first tokens)] :value "x"}}
                                        {:path "/api/v1/query/annotation-counts" :method "post"
                                         :body {:layers [spl]}}]
                                       more)}))]
    (is (= [] (rows (counts [spl]))))
    (is (= 404 (:status (batch {:path "/api/v1/tokens/01a145d5-de24-7000-8ec3-000000000000" :method "delete"}))))
    (fix/assert-status 200 (api-call admin-request {:method :patch :path (str "/api/v1/documents/" doc)
                                                    :body {:name "d1 renamed"}}))
    (is (= [] (rows (counts [spl]))))
    (is (= [[spl doc 1]] (-> (batch) :body second :body :results)))))

(deftest a-project-of-many-documents-is-counted-in-parts
  (let [{:keys [pid txtl tokl spl]} (project! "P" "ana ." [[0 3] [4 5]])
        docs (vec (for [i (range 45)]
                    (let [doc (str (h/create-test-document admin-request pid (str "e" i)))
                          text (id (h/create-text admin-request txtl doc "ben ."))
                          word (str (id (h/create-token admin-request tokl text 0 3)))
                          dot (str (id (h/create-token admin-request tokl text 4 5)))]
                      (span! spl [word] "x" nil)
                      (span! spl [dot] "y" nil)
                      doc)))]
    (is (= (set (for [d docs] [spl d 1]))
           (set (rows (counts [spl] {:value not-punctuation})))))
    (testing "a part is ten documents, so another query waits for no more than that"
      (let [run exec/run-heavy
            turns (atom 0)
            cut-off (fn [db f deadline]
                      (when (> (swap! turns inc) 3)
                        (throw (ex-info "too long" {:code 422 :error-code exec/timed-out})))
                      (run db f deadline))
            ks {:metadata-keys ["other"] :value not-punctuation}]
        (with-redefs [exec/run-heavy cut-off]
          (fix/assert-status 422 (counts [spl] ks)))
        (reset! turns -100)
        (with-redefs [exec/run-heavy cut-off]
          (is (= (set (for [d docs] [spl d nil 1])) (set (rows (counts [spl] ks))))))
        (is (= -98 @turns) "the 30 documents counted before the time limit are kept, and 16 are left")))
    (testing "a failure in a part is the request's own answer"
      (binding [exec/*query-timeout-ms* 0]
        (let [resp (counts [spl] {:metadata-keys ["another"]})]
          (fix/assert-status 422 resp)
          (is (= "query-timeout" (-> resp :body :code))))))))

(deftest only-layers-the-caller-can-read
  (let [{:keys [pid spl doc tokens tokl]} (project! "Private" "ana" [[0 3]])]
    (span! spl tokens "x" nil)
    (is (= [] (rows (counts user1-request [spl] {}))))
    (fix/assert-status 204 (api-call admin-request {:method :post :path (str "/api/v1/projects/" pid "/readers/user1@example.com")}))
    (is (= [[spl doc 1]] (rows (counts user1-request [spl] {}))))
    (testing "a token layer is no span layer"
      (is (= [] (rows (counts [tokl] {})))))
    (testing "a bad request is a 400"
      (fix/assert-status 400 (counts "x"))
      (fix/assert-status 400 (counts [spl] {:value {:regex "("}}))
      (fix/assert-status 400 (counts [spl] {:metadata-keys "prov"}))
      (fix/assert-status 400 (counts [spl] {:metadata-keys ["a" "b" "c" "d" "e" "f"]})))
    (testing "past its time limit, a query's 422"
      (binding [exec/*query-timeout-ms* 0]
        (let [resp (counts [spl] {:metadata-keys ["other"]})]
          (fix/assert-status 422 resp)
          (is (= "query-timeout" (-> resp :body :code))))))))

(deftest distinct-extents-count-once-together
  (let [{:keys [tokl doc]} (project! "P" "ana runs ." [[0 3] [0 3] [4 8] [4 6] [9 10] [9 10]])
        n (fn [more] (-> (api-call admin-request {:method :post :path "/api/v1/query/token-counts"
                                                  :body (merge {:layers [tokl] :value not-punctuation} more)})
                         rows))]
    (is (= [[tokl doc 4]] (n {})))
    (is (= [[tokl doc 3]] (n {:distinct-extents true})))
    (is (= [[tokl doc 4]] (n {:distinct-extents false})) "the two are kept apart")
    (is (= [[tokl doc 6]] (n {:value {:regex ""}})) "an empty pattern matches every token")
    (fix/assert-status 400 (api-call admin-request {:method :post :path "/api/v1/query/token-counts"
                                                    :body {:layers [tokl] :value not-punctuation :distinct-extents "yes"}}))))
