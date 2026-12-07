(ns plaid.rest-api.v1.word-count-cache-test
  "The project list's query of tokens per token layer (plaid-ui's
  `wordCountsByProject`) is answered from the counts `plaid.sql.token-counts`
  keeps per document. Its answer equals the same query run in full after every
  kind of write that changes how many tokens a layer has, it gives a user only
  the layers of projects they can read, and any other query runs in full."
  (:require [clojure.test :refer [deftest is testing use-fixtures]]
            [plaid.fixtures :as fix :refer [with-db with-mount-states with-clean-db
                                            with-rest-handler with-admin with-test-users
                                            api-call admin-request user1-request db]]
            [plaid.sql.common :as psc]
            [plaid.sql.token-counts :as token-counts]
            [plaid.test-helpers :as h :refer [id]]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

(def ^:private per-layer
  {:where [["token" "?t" {"layer" "?l"}]]
   :return {:group ["?l"] :aggregates [["count"]]}})

(defn- ask
  "The query's answer, its rows in layer order, and whether the kept counts
  gave it."
  [req body]
  (let [kept (atom 0)
        real token-counts/layer-totals
        resp (with-redefs [token-counts/layer-totals (fn [& args] (swap! kept inc) (apply real args))]
               (api-call req {:method :post :path "/api/v1/query" :body body}))]
    (fix/assert-status 200 resp)
    [(update (:body resp) :results #(vec (sort-by first %))) (pos? @kept)]))

(defn- same!
  "The kept answer to the per-layer count equals the query run in full (the
  same query under an explicit limit, which no kept count answers), for
  `req` and `scope`. Returns the answer's rows."
  ([what] (same! what admin-request nil))
  ([what req scope]
   (testing what
     (let [body (cond-> per-layer scope (assoc :scope {:project-ids scope}))
           [kept kept?] (ask req body)
           [full full-kept?] (ask req (assoc body :limit 100000))]
       (is kept?)
       (is (not full-kept?))
       (is (= full kept))
       (:results kept)))))

(defn- totals [rows] (into {} (map (fn [[l n]] [(str l) n])) rows))

(defn- world!
  "P: a text layer with a word layer and a morpheme layer under it, two
  documents with words and one empty. Q: one document of words, which user1
  cannot read."
  []
  (let [p (h/create-test-project admin-request "P")
        tl (id (h/create-text-layer admin-request p "Text"))
        w (id (h/create-token-layer admin-request tl "Words" "non-overlapping"))
        m (id (h/create-token-layer-opts admin-request tl "Morphemes" {:overlap-mode "non-overlapping" :parent-token-layer-id w}))
        d1 (h/create-test-document admin-request p "d1")
        d2 (h/create-test-document admin-request p "d2")
        d3 (h/create-test-document admin-request p "d3")
        t1 (id (h/create-text admin-request tl d1 "aa bb cc dd ee ff"))
        t2 (id (h/create-text admin-request tl d2 "gg hh ii"))
        ws1 (mapv #(id (h/create-token admin-request w t1 % (+ % 2))) [0 3 6 9])
        _ (doseq [[b e] [[0 1] [1 2]]] (fix/assert-created (h/create-token admin-request m t1 b e)))
        _ (doseq [b [0 3]] (fix/assert-created (h/create-token admin-request w t2 b (+ b 2))))
        q (h/create-test-project admin-request "Q")
        qtl (id (h/create-text-layer admin-request q "Text"))
        qw (id (h/create-token-layer admin-request qtl "Words"))
        qd (h/create-test-document admin-request q "q1")
        qt (id (h/create-text admin-request qtl qd "one two"))]
    (doseq [[b e] [[0 3] [4 7]]] (fix/assert-created (h/create-token admin-request qw qt b e)))
    (fix/assert-status 204 (api-call admin-request {:method :post :path (str "/api/v1/projects/" p "/readers/user1@example.com")}))
    {:p p :q q :tl tl :w (str w) :m (str m) :qw (str qw) :d1 d1 :d2 d2 :d3 d3 :t1 t1 :t2 t2 :ws1 ws1}))

(deftest the-kept-count-equals-the-full-count-after-every-write
  (let [{:keys [q tl w m qw d1 t1 t2 ws1]} (world!)
        n (fn [layer] (get (totals (same! (str "counting " layer))) layer))]
    (is (= {w 6 m 2 qw 2} (totals (same! "cold"))))
    (is (= {w 6 m 2 qw 2} (totals (same! "warm"))))

    (testing "a token created"
      (fix/assert-created (h/create-token admin-request w t1 12 14))
      (is (= 7 (n w))))
    (testing "tokens created in bulk"
      (fix/assert-status 201 (h/bulk-create-tokens admin-request [{:token-layer-id w :text t2 :begin 6 :end 7}
                                                                  {:token-layer-id w :text t2 :begin 7 :end 8}]))
      (is (= 9 (n w))))
    (testing "a token deleted, with the morphemes under it"
      (fix/assert-no-content (h/delete-token admin-request (ws1 0)))
      (is (= 8 (n w)))
      (is (nil? (get (totals (same! "after the delete")) m))))
    (testing "tokens deleted in bulk"
      (fix/assert-no-content (h/bulk-delete-tokens admin-request [(ws1 1) (ws1 2)]))
      (is (= 6 (n w))))
    (testing "a token split"
      (fix/assert-status 201 (h/split-token admin-request (ws1 3) 10))
      (is (= 7 (n w))))
    (testing "tokens merged"
      (let [[a b] (->> (psc/q db {:select [:id] :from [:tokens]
                                  :where [:and [:= :token_layer_id w] [:= :document_id (str d1)] [:>= :begin 9]]
                                  :order-by [:begin]})
                       (map :id))]
        (fix/assert-ok (h/merge-tokens admin-request a b))
        (is (= 6 (n w)))))
    (testing "a text edit that takes away a token's text"
      (fix/assert-ok (h/update-text admin-request t2 "gg"))
      (is (= 3 (n w))))
    (testing "a batch that commits"
      (fix/assert-ok (api-call admin-request {:method :post :path "/api/v1/batch"
                                              :body [{:path "/api/v1/tokens" :method "POST"
                                                      :body {:token-layer-id w :text t1 :begin 15 :end 17}}]}))
      (is (= 4 (n w))))
    (testing "a batch that rolls back, having read the count inside it"
      (let [resp (api-call admin-request {:method :post :path "/api/v1/batch"
                                          :body [{:path "/api/v1/tokens" :method "POST"
                                                  :body {:token-layer-id w :text t1 :begin 3 :end 5}}
                                                 {:path "/api/v1/query" :method "POST" :body per-layer}
                                                 {:path (str "/api/v1/tokens/" (random-uuid)) :method "DELETE"}]})]
        (is (<= 400 (:status resp)))
        (is (= 4 (n w)))))
    (let [copy (testing "a document copied"
                 (let [resp (api-call admin-request {:method :post :path (str "/api/v1/documents/" d1 "/copy")
                                                     :body {:name "d1 copy"}})]
                   (fix/assert-status 201 resp)
                   (is (= 7 (n w)))
                   (id resp)))]
      (testing "a text deleted"
        (fix/assert-no-content (h/delete-text admin-request t2))
        (is (= 6 (n w))))
      (testing "a document deleted, and the delete undone"
        (let [g (random-uuid)]
          (fix/assert-no-content (api-call admin-request {:method :delete :path (str "/api/v1/documents/" copy "?group-id=" g)}))
          (is (= 3 (n w)))
          (fix/assert-ok (api-call admin-request {:method :post :path (str "/api/v1/audit/entries/" g "/undo")}))
          (is (= 6 (n w))))))
    (testing "a morpheme layer emptied, then deleted"
      (fix/assert-created (h/create-token admin-request m t1 15 16))
      (is (= 1 (get (totals (same! "with one morpheme")) m)))
      (fix/assert-no-content (api-call admin-request {:method :delete :path (str "/api/v1/token-layers/" m)}))
      (is (nil? (get (totals (same! "after the layer delete")) m))))
    (testing "a text layer deleted"
      (fix/assert-no-content (api-call admin-request {:method :delete :path (str "/api/v1/text-layers/" tl)}))
      (is (= {qw 2} (totals (same! "only Q's layer")))))
    (testing "a project deleted"
      (fix/assert-no-content (h/delete-test-project admin-request q))
      (is (= {} (totals (same! "nothing left")))))))

(deftest a-user-gets-counts-only-for-projects-they-can-read
  (let [{:keys [p q w m]} (world!)]
    (is (= {w 6 m 2} (totals (same! "user1, every project" user1-request nil))))
    (is (= {w 6 m 2} (totals (same! "user1, both named" user1-request [p q]))))
    (testing "a scope of a project user1 cannot read is refused, as the full query is"
      (doseq [body [(assoc per-layer :scope {:project-ids [q]})
                    (assoc per-layer :scope {:project-ids [q]} :limit 100000)]]
        (is (= 400 (:status (api-call user1-request {:method :post :path "/api/v1/query" :body body}))))))))

(deftest the-count-is-kept-against-the-document-version
  ;; A token written behind the server's back, with no version bump, is not
  ;; seen until the document moves: the kept count rests on the version.
  (let [{:keys [w d2 t2]} (world!)
        kept-n #(get (totals (:results (first (ask admin-request per-layer)))) w)]
    (is (= 6 (kept-n)))
    (psc/execute! db {:insert-into :tokens
                      :values [{:id (str (random-uuid)) :text_id (str t2) :token_layer_id w
                                :document_id (str d2) :begin 6 :end_ 8}]})
    (is (= 6 (kept-n)))
    (psc/execute! db {:update :documents :set {:version [:+ :version 1]} :where [:= :id (str d2)]})
    (is (= 7 (kept-n)))))

(deftest a-count-read-inside-a-batch-is-never-kept
  ;; The batch bumps d1 and reads the count on its own connection, then rolls
  ;; back. A metadata write then moves d1 to the version the batch had, with
  ;; no change of count. A count kept from inside the batch would answer now.
  (let [{:keys [w d1 t1]} (world!)
        version #(:version (psc/q1 db {:select [:version] :from [:documents] :where [:= :id (str d1)]}))
        kept-n #(get (totals (:results (first (ask admin-request per-layer)))) w)
        before (version)]
    (is (= 6 (kept-n)))
    (let [resp (api-call admin-request {:method :post :path "/api/v1/batch"
                                        :body [{:path "/api/v1/tokens" :method "POST"
                                                :body {:token-layer-id w :text t1 :begin 12 :end 14}}
                                               {:path "/api/v1/query" :method "POST" :body per-layer}
                                               {:path (str "/api/v1/tokens/" (random-uuid)) :method "DELETE"}]})]
      (is (<= 400 (:status resp))))
    (is (= before (version)))
    (fix/assert-ok (h/update-text-metadata admin-request t1 {"note" "x"}))
    (is (= (inc before) (version)))
    (is (= 6 (kept-n)))
    (is (= 6 (get (totals (same! "after the rollback and the metadata write")) w)))))

(deftest other-shapes-run-in-full
  (let [{:keys [w]} (world!)]
    (doseq [body [(assoc per-layer :limit 10)
                  (assoc-in per-layer [:return :group] [])
                  (assoc per-layer :where [["token" "?t" {"layer" "?l" "doc" {"var" "?d"}}]]
                         :return {:group ["?l" "?d"] :aggregates [["count"]]})
                  (assoc per-layer :where [["token" "?t" {"layer" "?l"}] ["token-layer" "?l" {"name" "Words"}]])
                  (assoc per-layer :where [["token" "?t" {"layer" w}]] :return {:group [] :aggregates [["count"]]})
                  (assoc per-layer :where [["token" "?t" {"layer" "?l" "value" {"regex" "a"}}]])]]
      (testing (pr-str body)
        (is (false? (second (ask admin-request body))))))))
