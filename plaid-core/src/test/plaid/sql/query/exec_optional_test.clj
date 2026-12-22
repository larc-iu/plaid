(ns plaid.sql.query.exec-optional-test
  "`[\"optional\", clause, ...]`: a match keeps its row when the sub-pattern has
  none, and what only the sub-pattern binds is then null."
  (:require [clojure.string :as str]
            [clojure.test :refer [deftest is testing use-fixtures]]
            [plaid.fixtures :refer [with-db with-mount-states with-clean-db
                                    with-rest-handler with-admin db admin-request]]
            [plaid.test-helpers :as h :refer [id]]
            [plaid.query.ast :as ast]
            [plaid.sql.query.exec :as qe]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin)
(use-fixtures :each with-clean-db)

(defn- build!
  "Words w0 to w3. w0 is glossed twice (A, B), w1 once (A), w2 not at all and
  w3 with C. w0 and w2 have a tag, w0's gloss B a comment span's relation to C."
  []
  (let [pid (h/create-test-project admin-request "Optional")
        txtl (id (h/create-text-layer admin-request pid "text"))
        word (id (h/create-token-layer admin-request txtl "words"))
        gl (id (h/create-span-layer admin-request word "gloss"))
        tag (id (h/create-span-layer admin-request word "tag"))
        rel (id (h/create-relation-layer admin-request gl "rel"))
        text (id (h/create-text admin-request txtl (h/create-test-document admin-request pid "d1") "aa bb cc dd"))
        ws (vec (for [i (range 4)] (id (h/create-token admin-request word text (* 3 i) (+ 2 (* 3 i))))))
        span! (fn [l w v] (id (h/create-span admin-request l [(ws w)] v)))
        [ga0 gb0 ga1 gc3] [(span! gl 0 "A") (span! gl 0 "B") (span! gl 1 "A") (span! gl 3 "C")]
        [t0 t2] [(span! tag 0 "n") (span! tag 2 "v")]]
    (h/create-relation admin-request rel gb0 gc3 "r")
    {:word word :gl gl :tag tag :rel rel :ws (mapv str ws)
     :ga0 (str ga0) :gb0 (str gb0) :ga1 (str ga1) :gc3 (str gc3) :t0 (str t0) :t2 (str t2)}))

(defn- run* [body] (qe/run db "admin@example.com" body))
(defn- rows [body] (mapv (fn [r] (mapv #(if (uuid? %) (str %) %) r)) (:results (run* body))))

(defn- word [{:keys [word]}] ["token" "?w" {"layer" word}])
(defn- on-word [layer v & [value]] [["span" v (cond-> {"layer" layer} value (assoc "value" value))] ["covers" v "?w"]])
(defn- maybe [& clauses] (into ["optional"] (apply concat clauses)))

(deftest a-match-without-the-sub-pattern-keeps-its-row
  (let [{:keys [gl ga0 gb0 ga1 gc3] [w0 w1 w2 w3] :ws :as c} (build!)
        q {"find" ["?w" "?g"] "where" [(word c) (maybe (on-word gl "?g"))]}]
    (is (= #{[w0 ga0] [w0 gb0] [w1 ga1] [w2 nil] [w3 gc3]} (set (rows q))))
    (is (= 5 (count (rows q))) "and no row twice")
    (is (= 5 (:count (run* (assoc q "return" "count")))))
    (testing "a constraint inside decides what counts as having one"
      (is (= #{[w0 ga0] [w1 ga1] [w2 nil] [w3 nil]}
             (set (rows {"find" ["?w" "?g"] "where" [(word c) (maybe (on-word gl "?g" "A"))]})))))
    (testing "one that binds nothing asked for changes nothing"
      (is (= #{[w0] [w1] [w2] [w3]} (set (rows (assoc q "find" ["?w"])))))
      (is (= 4 (count (rows (assoc q "find" ["?w"]))))))
    (testing "entities, a null where there is none"
      (is (= #{["A"] ["B"] ["C"] [nil]}
             (set (map (fn [[_ g]] [(:span/value g)]) (:results (run* (assoc q "return" "entities"))))))))
    (testing "sorted by a field of it, the null last either way"
      (let [by (fn [& dir] (map second (rows (assoc q "order-by" [(into ["?g.value"] dir) ["?w.begin"]]))))]
        (is (= [ga0 ga1 gb0 gc3 nil] (by)))
        (is (= [gc3 gb0 ga0 ga1 nil] (by "desc")))))))

(deftest several-are-each-on-their-own-and-one-may-nest
  (let [{:keys [gl tag rel ga0 gb0 ga1 gc3 t0 t2] [w0 w1 w2 w3] :ws :as c} (build!)]
    (is (= #{[w0 ga0 t0] [w0 gb0 t0] [w1 ga1 nil] [w2 nil t2] [w3 gc3 nil]}
           (set (rows {"find" ["?w" "?g" "?t"] "where" [(word c) (maybe (on-word gl "?g")) (maybe (on-word tag "?t"))]}))))
    (testing "one inside another asks only where the outer one matched"
      (is (= #{[w0 ga0 nil] [w0 gb0 gc3] [w1 ga1 nil] [w2 nil nil] [w3 gc3 nil]}
             (set (rows {"find" ["?w" "?g" "?h"]
                         "where" [(word c) (maybe (on-word gl "?g")
                                                  [(maybe [["relation" "?r" {"layer" rel "source" "?g" "target" "?h"}]])])]})))))
    (testing "an or inside one, and one inside an or"
      (is (= #{[w0 ga0] [w0 gb0] [w1 ga1] [w2 nil] [w3 nil]}
             (set (rows {"find" ["?w" "?g"]
                         "where" [(word c) (maybe [["or" (on-word gl "?g" "A") (on-word gl "?g" "B")]])]}))))
      (is (= #{[w0 ga0] [w0 gb0] [w1 ga1] [w3 gc3] [w2 nil]}
             (set (rows {"find" ["?w" "?g"]
                         "where" [(word c) ["or" [(first (on-word tag "?t" "v")) ["covers" "?t" "?w"] (maybe (on-word gl "?g"))]
                                            (on-word gl "?g")]]})))))))

(deftest a-null-is-a-group-of-its-own-and-is-not-counted
  (let [{:keys [gl tag] :as c} (build!)
        q (fn [group & aggs] {"where" [(word c) (maybe (on-word gl "?g"))]
                              "return" {"group" group "aggregates" (vec aggs)}})]
    (is (= #{["A" 2 2 2] ["B" 1 1 1] ["C" 1 1 1] [nil 1 1 0]}
           (set (rows (q ["?g.value"] ["count"] ["count" "?w"] ["count" "?g"])))))
    (testing "by a variable bound to the value"
      (is (= #{["A" 2] ["B" 1] ["C" 1] [nil 1]}
             (set (rows {"where" [(word c) ["optional" ["span" "?g" {"layer" gl "value" {"var" "?v"}}] ["covers" "?g" "?w"]]]
                         "return" {"group" ["?v"] "aggregates" [["count" "?w"]]}})))))
    (testing "a plain count and a sum are of the matches of what is outside, whatever a count beside them names"
      (is (= [[4 18]] (rows (q [] ["count"] ["sum" "?w.begin"]))))
      (is (= [[4 4 18]] (rows (q [] ["count"] ["count" "?g"] ["sum" "?w.begin"])))))
    (testing "the words with a tag and those without, by gloss, the most frequent first"
      (is (= [["A" "n" 1] ["A" nil 1] ["B" "n" 1] ["C" nil 1] [nil "v" 1]]
             (rows {"where" [(word c) (maybe (on-word gl "?g")) (maybe (on-word tag "?t"))]
                    "return" {"group" ["?g.value" "?t.value"] "aggregates" [["count" "?w"]]}
                    "order-by" [["count_w" "desc"]]}))))))

(deftest it-is-the-left-join-of-the-two-patterns
  (let [rnd (java.util.Random. 7)
        pid (h/create-test-project admin-request "Random")
        txtl (id (h/create-text-layer admin-request pid "text"))
        W (id (h/create-token-layer admin-request txtl "words"))
        M (id (h/create-token-layer admin-request txtl "morphs" "any"))
        G (id (h/create-span-layer admin-request M "gloss"))]
    (dotimes [d 2]
      (let [text (id (h/create-text admin-request txtl (h/create-test-document admin-request pid (str "d" d)) (str/join (repeat 15 "abcd "))))]
        (dotimes [i 15]
          (h/create-token admin-request W text (* 5 i) (+ 4 (* 5 i)))
          (dotimes [k (.nextInt rnd 3)]
            (let [m (id (h/create-token admin-request M text (+ (* 5 i) k) (+ (* 5 i) k 1)))]
              (dotimes [_ (.nextInt rnd 3)]
                (h/create-span admin-request G [m] (nth ["A" "B" "C"] (.nextInt rnd 3)))))))))
    (let [outer [["token" "?w" {"layer" W}]]
          morph [["token" "?m" {"layer" M}] ["within" "?m" "?w"]]
          gloss (fn [v] [["span" "?g" {"layer" G "value" v}] ["covers" "?g" "?m"]])]
      (doseq [[label outer inner find-outer find-inner]
              [["its morphemes" outer morph ["?w"] ["?m"]]
               ["the first one glossed A" outer (into (gloss "A") [["token" "?m" {"layer" M}] ["first-in" "?m" "?w"]]) ["?w"] ["?m" "?g"]]
               ["the gloss of each morpheme" (into outer morph) (gloss ["A" "B"]) ["?w" "?m"] ["?g"]]
               ["beside a negation" (conj (into outer morph) (into ["not"] [["span" "?x" {"layer" G "value" "C"}] ["covers" "?x" "?m"]]))
                (gloss "A") ["?m" "?w"] ["?g"]]]]
        (let [find (into find-outer find-inner)
              both (rows {"find" find "where" (into (vec outer) inner)})
              n (count find-outer)
              matched (set (map #(subvec % 0 n) both))
              alone (for [r (rows {"find" find-outer "where" outer}) :when (not (matched r))]
                      (into r (repeat (count find-inner) nil)))]
          (is (seq both) label)
          (is (seq alone) label)
          (is (= (frequencies (concat both alone))
                 (frequencies (rows {"find" find "where" (conj (vec outer) (into ["optional"] inner))})))
              label))))))

(deftest what-is-refused-says-why
  (let [w ["token" "?w" {}]
        g [["span" "?g" {}] ["covers" "?g" "?w"]]
        refusal (fn [find & where] (try (ast/expand {"find" find "where" (vec where)}) nil
                                        (catch clojure.lang.ExceptionInfo e [(:code (ex-data e)) (ex-message e)])))]
    (doseq [[message said]
            [[#"\?g is bound only inside an :optional clause, so no clause outside it may use it"
              (refusal ["?w"] w (maybe g) ["=" "?g.value" "x"])]
             [#"\?g is bound only inside an :optional" (refusal ["?w"] w (maybe g) ["not" ["span" "?h" {}] ["overlaps" "?h" "?g"]])]
             [#"\?g is bound only inside an :optional" (refusal ["?w"] w (maybe g) (maybe g))]
             [#"\?g is bound only inside an :optional" (refusal ["?w"] w (maybe [["covers" "?k" "?w"]] [(maybe g)] [["contains" "?k" "?k"]])
                                                                ["~" "?g.value" "x"])]
             [#"Predicate clauses are not supported inside :optional" (refusal ["?w"] w (maybe g [["=" "?g.value" "x"]]))]
             [#"Predicate clauses are not supported inside :optional"
              (refusal ["?w"] w (maybe g [["or" [["=" "?g.value" "x"]] [["or" [["span" "?g" {"value" "y"}]] [["~" "?g.value" "z"]]]]]]))]
             [#"Predicate clauses are not supported inside :optional" (refusal ["?w"] w (maybe g [["not" ["=" "?g.value" "x"]]]))]
             [#":optional is not supported inside :not" (refusal ["?w"] w ["not" (first g) (second g) (maybe g)])]
             [#":optional needs at least one clause" (refusal ["?w"] w ["optional"])]
             [#":where binds nothing|never positively bound" (refusal ["?g"] (maybe g))]
             [#"not bound in every branch" (refusal ["?g"] ["or" [w (maybe g)] [w]])]]]
      (is (= 400 (first said)) (str message))
      (is (re-find message (str (second said)))))
    (testing "an aggregate other than a count reads no variable of one"
      (is (thrown-with-msg? clojure.lang.ExceptionInfo #"\?g is bound only inside an :optional clause.*a group key or a count"
                            (ast/expand {"where" [w (maybe g)] "return" {"group" [] "aggregates" [["max" "?g.value"]]}}))))
    (testing "a variable bound outside too is an ordinary one"
      (is (nil? (refusal ["?w" "?g"] w ["covers" "?g" "?w"] ["optional" ["span" "?g" {"value" "x"}]] ["!=" "?g.value" "y"]))))))
