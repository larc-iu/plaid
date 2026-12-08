(ns plaid.sql.constraints.nesting-read-parity-test
  "`enforce-nesting!` checks a chunk of children against the parents that can
  contain them (`parents-for-children`) where it read every parent of the
  document for every chunk (PERF-WRITE C8). Which children it accepts and
  refuses, and with what error, must not change. Each case runs the check
  twice on the same database, once as it is and once with the old full read
  put back (`old-read`), and compares the outcomes. The parents are placed
  with SQL, so a case can hold any shape the stored data can, among them
  zero-width parents inside and at the edges of others, which a text save
  may leave, and parents of positive width that overlap, which no route
  makes. On those the near read misses the long parent that holds a child,
  and the check asks every parent before it refuses (REV-C8 F1)."
  (:require [clojure.string :as str]
            [clojure.test :refer [deftest is testing use-fixtures]]
            [plaid.fixtures :as fix :refer [with-db with-mount-states with-rest-handler with-admin
                                            with-test-users with-clean-db admin-request api-call]]
            [plaid.sql.common :as psc]
            [plaid.sql.constraints.token :as tc]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

(def ^:private text-length 3000)

(defn- id [resp]
  (let [v (-> resp :body :id)]
    (assert v (pr-str resp))
    v))

(defn- post [path body] (id (api-call admin-request {:method :post :path path :body body})))

(defn- world!
  "A document with a text of `text-length` characters and these token
  layers: sentences (partitioning root) > words (non-overlapping) > parts
  (any), as plaid-ud nests them; a non-overlapping root with a child; and an
  `:any` root made a parent by hand, as no route allows, for the full read
  that stays."
  []
  (let [project (post "/api/v1/projects" {:name "nesting"})
        doc (post "/api/v1/documents" {:project-id project :name "d"})
        doc2 (post "/api/v1/documents" {:project-id project :name "d2"})
        tl (post "/api/v1/text-layers" {:project-id project :name "TL"})
        text (post "/api/v1/texts" {:text-layer-id tl :document-id doc :body (apply str (repeat text-length "x"))})
        text2 (post "/api/v1/texts" {:text-layer-id tl :document-id doc2 :body (apply str (repeat text-length "x"))})
        layer (fn [nm mode parent]
                (post "/api/v1/token-layers" (cond-> {:text-layer-id tl :name nm :overlap-mode mode}
                                               parent (assoc :parent-token-layer-id parent))))
        sentences (layer "Sentences" "partitioning" nil)
        words (layer "Words" "non-overlapping" sentences)
        parts (layer "Parts" "any" words)
        root (layer "Root" "non-overlapping" nil)
        under-root (layer "Under root" "any" root)
        loose (layer "Loose" "any" nil)
        under-loose (layer "Under loose" "any" nil)]
    (psc/execute! fix/db {:update :token_layers :set {:parent_token_layer_id (str loose)}
                          :where [:= :id (str under-loose)]})
    {:doc doc :doc2 doc2 :text text :text2 text2 :sentences sentences :words words :parts parts
     :root root :under-root under-root :loose loose :under-loose under-loose}))

(defn- place!
  "Replace the tokens of `layer` in the document with `extents`, written
  straight to the table."
  [w layer extents & {:keys [doc text] :or {doc (:doc w) text (:text w)}}]
  (psc/execute! fix/db {:delete-from :tokens :where [:and [:= :token_layer_id (str layer)]
                                                     [:= :document_id (str doc)]]})
  (when (seq extents)
    (psc/execute! fix/db {:insert-into :tokens
                          :values (vec (for [[b e] extents]
                                         {:id (str (psc/new-uuid)) :text_id (str text) :token_layer_id (str layer)
                                          :document_id (str doc) :begin b :end_ e}))})))

(defn- check
  "What `enforce-nesting!` answers for children `extents` of `layer` in
  `doc`, under `op`: :ok, or the refusal's message and data."
  [op layer doc extents]
  (try (@#'tc/enforce-nesting! fix/db op {:layer layer :doc-id doc}
                               (mapv (fn [[b e]] {:token/layer layer :token/begin b :token/end e}) extents))
       :ok
       (catch clojure.lang.ExceptionInfo e [(ex-message e) (ex-data e)])))

(defn- old-read
  "Run `f` with the read as it was: every parent of the document."
  [f]
  (with-redefs [tc/parents-for-children (fn [db parent-layer doc _]
                                          (@#'tc/parent-tokens-for-doc db parent-layer doc))]
    (f)))

(defn- both [op layer doc extents]
  [(old-read #(check op layer doc extents)) (check op layer doc extents)])

(def ^:private ops [:bulk-create :create :update :merge :shift])

(defn- non-overlapping-layout
  "Parents of positive width that do not overlap, with gaps, and zero-width
  ones anywhere: at an edge, strictly inside another, two at one place."
  [rng]
  (let [ri (fn [n] (.nextInt ^java.util.Random rng (int n)))
        spans (loop [x (ri 30) out []]
                (if (>= x (- text-length 5))
                  out
                  (let [len (inc (ri 40))
                        e (min text-length (+ x len))]
                    (recur (+ e (ri 3) (if (zero? (ri 4)) (ri 60) 0)) (conj out [x e])))))
        zeros (vec (for [_ (range (ri 25))]
                     (let [x (if (and (seq spans) (zero? (ri 2)))
                               (let [[b e] (nth spans (ri (count spans)))] (nth [b e (quot (+ b e) 2)] (ri 3)))
                               (ri (inc text-length)))]
                       [x x])))]
    (into spans (concat zeros (take (ri 3) zeros)))))

(defn- overlapping-layout
  "A non-overlapping layout with long parents of positive width laid over
  it, as no route lets one be stored."
  [rng]
  (let [ri (fn [n] (.nextInt ^java.util.Random rng (int n)))]
    (into (non-overlapping-layout rng)
          (for [_ (range (inc (ri 6)))]
            (let [b (ri (- text-length 10))] [b (min text-length (+ b 10 (ri 1500)))])))))

(defn- partition-layout [rng]
  (let [ri (fn [n] (.nextInt ^java.util.Random rng (int n)))]
    (loop [x 0 out []]
      (if (>= x text-length)
        out
        (let [e (min text-length (+ x 1 (ri 80)))]
          (recur e (conj out [x e])))))))

(defn- any-layout [rng]
  (let [ri (fn [n] (.nextInt ^java.util.Random rng (int n)))]
    (vec (for [_ (range (+ 5 (ri 200)))]
           (let [b (ri text-length)] [b (min text-length (+ b (ri 300)))])))))

(defn- chunk-of
  "A chunk of children placed against `parents`: inside one, at its exact
  edges, spanning two, in a gap, outside all, zero-width, inverted, near and
  far apart, in order or not."
  [rng parents]
  (let [ri (fn [n] (.nextInt ^java.util.Random rng (int n)))
        pos (filterv (fn [[b e]] (< b e)) parents)
        pick #(nth pos (ri (count pos)))
        child (fn []
                (if (empty? pos)
                  (let [b (ri text-length)] [b (min text-length (+ b 1 (ri 5)))])
                  (case (ri 12)
                    0 (pick)
                    1 (let [[b e] (pick)] [b (max (inc b) (- e (ri 3)))])
                    2 (let [[b e] (pick)] [(min (dec e) (+ b (ri 3))) e])
                    3 (let [[b _] (pick) [_ e] (pick)] [(min b e) (max b e)])
                    4 (let [[_ e] (pick)] [(max 0 (dec e)) (min text-length (+ e 2))])
                    5 (let [b (ri text-length)] [b (min text-length (inc b))])
                    6 (let [[b _] (pick)] [b b])
                    7 (let [[b e] (pick)] [e b])
                    8 [0 1]
                    9 [(dec text-length) text-length]
                    (let [[b e] (pick) m (+ b (ri (max 1 (- e b))))] [m (min e (inc m))]))))
        n (+ 2 (ri 30))
        cs (vec (repeatedly n child))]
    (if (zero? (ri 2)) (vec (sort cs)) cs)))

(deftest each-case-answers-as-before
  (let [w (world!)
        cases
        ;; [label parent-layer parent-extents child-layer child-extents]
        [["children inside their parents" :sentences [[0 10] [10 20] [20 3000]] :words [[0 5] [12 18]]]
         ["children at their parents' exact edges" :sentences [[0 10] [10 20] [20 3000]] :words [[0 10] [10 20] [20 3000]]]
         ["a child spanning two parents" :sentences [[0 10] [10 20] [20 3000]] :words [[0 5] [8 12]]]
         ["a child at the very end" :sentences [[0 10] [10 3000]] :words [[2999 3000] [0 1]]]
         ["the first child begins before every parent" :root [[50 60] [70 80]] :under-root [[10 20] [55 58]]]
         ["a child in a gap" :root [[50 60] [70 80]] :under-root [[52 55] [62 66]]]
         ["a child past every parent" :root [[50 60] [70 80]] :under-root [[52 55] [90 95]]]
         ["no parents at all" :root [] :under-root [[0 5] [10 15]]]
         ["a zero-width parent at the chunk's least begin" :root [[0 40] [30 30] [40 60]] :under-root [[30 35] [41 45]]]
         ["a zero-width parent inside the one that contains the child" :root [[0 40] [20 20] [40 60]] :under-root [[25 30] [35 38]]]
         ["only zero-width parents before the chunk" :root [[5 5] [5 5] [9 9] [40 60]] :under-root [[41 42] [50 55]]]
         ["two zero-width parents where the child begins" :root [[0 20] [10 10] [10 10]] :under-root [[10 15] [16 18]]]
         ["a zero-width child" :root [[0 20] [20 40]] :under-root [[5 10] [20 20]]]
         ["an inverted child" :root [[0 20] [20 40]] :under-root [[5 10] [30 25]]]
         ["children far apart" :root [[0 10] [1000 1010] [2990 3000]] :under-root [[2 4] [2995 2999]]]
         ["children out of order" :root [[0 10] [1000 1010] [2990 3000]] :under-root [[2995 2999] [1001 1009] [2 4]]]
         ["the last child outside, far away" :root [[0 10] [1000 1010]] :under-root [[2 4] [1500 1501]]]
         ["three layers: parts under words" :words [[0 3] [4 9] [10 12]] :parts [[0 3] [4 9] [4 9] [10 12]]]
         ["three layers: a part across two words" :words [[0 3] [4 9] [10 12]] :parts [[0 3] [2 5]]]
         ["an :any parent, the full read" :loose [[0 100] [10 20] [50 3000]] :under-loose [[15 18] [60 70]]]
         ["an :any parent, a child only a long parent holds" :loose [[0 3000] [10 20] [30 40]] :under-loose [[25 28] [35 38]]]
         ["overlapping parents placed by SQL: a long parent holds the children" :root [[0 100] [10 20]] :under-root [[50 60] [61 70]]]
         ["overlapping parents placed by SQL: one child held only by the long one" :root [[0 100] [10 20] [60 80]] :under-root [[61 70] [85 90]]]
         ["overlapping parents placed by SQL: a child held by none" :root [[0 100] [10 20]] :under-root [[50 60] [95 105]]]]
        answers (atom {})]
    (doseq [[label pl parents cl children] cases
            op ops]
      (testing (str label ", " (name op))
        (place! w (pl w) parents)
        (let [[old new] (both op (cl w) (:doc w) children)]
          (swap! answers assoc [label op] new)
          (is (= old new)))))
    (testing "the cases reach both answers"
      (is (= :ok (@answers ["children at their parents' exact edges" :bulk-create])))
      (is (= :ok (@answers ["a zero-width parent inside the one that contains the child" :bulk-create])))
      (is (= :ok (@answers ["two zero-width parents where the child begins" :bulk-create])))
      (is (= :ok (@answers ["an :any parent, a child only a long parent holds" :bulk-create])))
      (is (= :ok (@answers ["overlapping parents placed by SQL: a long parent holds the children" :bulk-create])))
      (is (= :ok (@answers ["overlapping parents placed by SQL: one child held only by the long one" :bulk-create])))
      (is (= "Token is not contained within any parent-layer token"
             (first (@answers ["overlapping parents placed by SQL: a child held by none" :bulk-create]))))
      (doseq [l ["a child spanning two parents" "the first child begins before every parent" "a child in a gap"
                 "a child past every parent" "no parents at all" "the last child outside, far away"
                 "three layers: a part across two words"]]
        (is (= "Token is not contained within any parent-layer token"
               (first (@answers [l :bulk-create]))) l))
      (is (= "Zero-width tokens are not allowed on nested token layers"
             (first (@answers ["a zero-width child" :bulk-create])))))))

(deftest random-documents-answer-as-before
  (let [w (world!)
        rng (java.util.Random. 20261208)
        seen (atom #{})]
    (doseq [[label pl cl layout] [["partitioning parents" :sentences :words partition-layout]
                                  ["non-overlapping parents" :words :parts non-overlapping-layout]
                                  ["a non-overlapping root" :root :under-root non-overlapping-layout]
                                  ["overlapping parents placed by SQL" :root :under-root overlapping-layout]
                                  ["an :any parent" :loose :under-loose any-layout]]
            _ (range 12)]
      (let [parents (layout rng)]
        (place! w (pl w) parents)
        ;; the same layer in the second document, so a read that ignored the
        ;; document would see it
        (place! w (pl w) (non-overlapping-layout rng) :doc (:doc2 w) :text (:text2 w))
        (dotimes [_ 25]
          (let [children (chunk-of rng parents)
                op (nth ops (.nextInt rng (count ops)))
                [old new] (both op (cl w) (:doc w) children)]
            (swap! seen conj [label (if (= :ok new) :ok (first new))])
            (is (= old new) (str label " " op " " (pr-str children)))))))
    (testing "every kind of parent layer gave both answers"
      (doseq [label ["partitioning parents" "non-overlapping parents" "a non-overlapping root" "an :any parent"
                     "overlapping parents placed by SQL"]]
        (is (contains? @seen [label :ok]) label)
        (is (contains? @seen [label "Token is not contained within any parent-layer token"]) label)))))

(deftest the-two-reads-seek-the-begin-index
  ;; On a database with tokens: both reads search `idx_tokens_layer_doc_begin`
  ;; by layer, document and begin, and neither scans.
  (let [w (world!)]
    (place! w (:root w) (non-overlapping-layout (java.util.Random. 7)))
    (doseq [[sql params] [[@#'tc/nearest-parent-begin-sql [(str (:root w)) (str (:doc w)) 1500]]
                          [@#'tc/parents-beginning-in-sql [(str (:root w)) (str (:doc w)) 1400 1600]]]]
      (let [details (map :detail (psc/q fix/db (into [(str "EXPLAIN QUERY PLAN " sql)] params)))]
        (is (some #(re-find #"^SEARCH tokens USING INDEX idx_tokens_layer_doc_begin \(token_layer_id=\? AND document_id=\? AND begin[<>]\?" %)
                  details)
            (vec details))
        (is (not-any? #(str/starts-with? % "SCAN") details) (vec details))
        (is (not-any? #(str/includes? % "TEMP B-TREE") details) (vec details))))))

(deftest a-bulk-create-under-overlapping-parents-answers-as-before
  ;; REV-C8 F1: a non-overlapping root holding [0,100] and [10,20], placed
  ;; by SQL as no route allows. Children [50,60] and [61,70] lie in the long
  ;; parent only. The full read accepted them, so the route must too.
  (let [w (world!)]
    (place! w (:root w) [[0 100] [10 20]])
    (let [r (api-call admin-request {:method :post :path "/api/v1/tokens/bulk"
                                     :body [{:token-layer-id (:under-root w) :text (:text w) :begin 50 :end 60}
                                            {:token-layer-id (:under-root w) :text (:text w) :begin 61 :end 70}]})]
      (is (= 201 (:status r)) (pr-str (:body r))))
    (testing "a chunk none of whose children any parent holds is still refused"
      (let [r (api-call admin-request {:method :post :path "/api/v1/tokens/bulk"
                                       :body [{:token-layer-id (:under-root w) :text (:text w) :begin 50 :end 60}
                                              {:token-layer-id (:under-root w) :text (:text w) :begin 101 :end 110}]})]
        (is (= 400 (:status r)))
        (is (= "Token is not contained within any parent-layer token" (-> r :body :error)))))))
