(ns plaid.sql.query.exec-grouped-counts-test
  "An aggregate :return sorted (`order-by`), cut (`limit`) and filtered
  (`having`), and `count` naming what it counts."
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
  "Two documents of words, each with morphemes glossed as listed. \"NEG\" is
  twice on the first word of d1, and once on another word of each document."
  []
  (let [pid (h/create-test-project admin-request "Grouped")
        txtl (id (h/create-text-layer admin-request pid "text"))
        word (id (h/create-token-layer admin-request txtl "words"))
        morph (id (h/create-token-layer admin-request txtl "morphs" "any"))
        gl (id (h/create-span-layer admin-request morph "gloss"))
        docs (vec (for [[name words] [["d1" [["NEG" "NEG"] ["go" "NEG"] ["go"] [nil]]]
                                      ["d2" [["NEG" "x"] ["go" "a"]]]]]
                    (let [doc (h/create-test-document admin-request pid name)
                          text (id (h/create-text admin-request txtl doc (str/join " " (repeat (count words) "aa"))))]
                      (doseq [[i glosses] (map-indexed vector words)
                              :let [b (* 3 i)]]
                        (h/create-token admin-request word text b (+ b 2))
                        (doseq [[k g] (map-indexed vector glosses)
                                :let [m (id (h/create-token admin-request morph text b (+ b 2) k))]]
                          (when g (h/create-span admin-request gl [m] g))))
                      (str doc))))]
    {:pid pid :word word :morph morph :gl gl :d1 (first docs) :d2 (second docs)}))

(defn- run* [body] (qe/run db "admin@example.com" body))
(defn- rows [body] (mapv (fn [r] (mapv #(if (uuid? %) (str %) %) r)) (:results (run* body))))

(defn- glosses [{:keys [gl]} & {:as more}]
  (merge {"where" [["span" "?s" {"layer" gl "value" {"var" "?v"}}]]
          "return" {"group" ["?v"] "aggregates" [["count"]]}}
         more))

(deftest groups-are-sorted-by-count-or-key
  (let [c (build!)]
    ;; NEG 4, go 3, a 1, x 1
    (testing "the most frequent first, a tie in the order of the group key"
      (is (= [["NEG" 4] ["go" 3] ["a" 1] ["x" 1]] (rows (glosses c "order-by" [["count" "desc"]])))))
    (testing "the rarest first, the tie still in the order of the key"
      (is (= [["a" 1] ["x" 1] ["go" 3] ["NEG" 4]] (rows (glosses c "order-by" [["count"]])))))
    (testing "by the key itself"
      (is (= ["x" "go" "a" "NEG"] (map first (rows (glosses c "order-by" [["?v" "desc"]]))))))
    (testing "several, in turn"
      (is (= ["NEG" "go" "x" "a"] (map first (rows (glosses c "order-by" [["count" "desc"] ["?v" "desc"]]))))))
    (testing "a limit then cuts the end of the list and says so"
      (let [r (run* (glosses c "order-by" [["count" "desc"]] "limit" 3))]
        (is (= [["NEG" 4] ["go" 3] ["a" 1]] (:results r)))
        (is (true? (:truncated r)))))))

(deftest a-null-key-or-value-sorts-last-either-way
  (let [{:keys [word morph gl]} (build!)
        body {"where" [["or" [["token" "?m" {"layer" morph}] ["span" "?s" {"layer" gl "value" ["NEG" "go"]}] ["covers" "?s" "?m"]]
                        [["token" "?m" {"layer" word}]]]]
              "return" {"group" ["?s.value"] "aggregates" [["count"]]}}]
    (is (= ["NEG" "go" nil] (map first (rows (assoc body "order-by" [["?s.value"]])))))
    (is (= ["go" "NEG" nil] (map first (rows (assoc body "order-by" [["?s.value" "desc"]])))))))

(deftest a-key-read-once-per-group-sorts-too
  (let [{:keys [morph d1 d2]} (build!)
        body {"where" [["token" "?t" {"layer" morph "doc" {"var" "?dv"}}] ["document" "?d" {}] ["=" "?dv" "?d"]]
              "return" {"group" ["?d" "?d.metadata.genre"] "aggregates" [["count"]]}}]
    (h/update-document-metadata admin-request d1 {:genre "z"})
    (h/update-document-metadata admin-request d2 {:genre "b"})
    (is (= ["b" "z"] (map second (rows (assoc body "order-by" [["?d.metadata.genre"]])))))
    (is (= ["z" "b"] (map second (rows (assoc body "order-by" [["?d.metadata.genre" "desc"]])))))))

(deftest a-tie-follows-every-group-key-in-order
  (let [{:keys [word]} (build!)
        body {"where" [["token" "?w" {"layer" word}]] "return" {"group" ["?w.metadata.form" "?w"] "aggregates" [["count"]]}
              "order-by" [["count" "desc"]]}]
    (doseq [[i r] (map-indexed vector (rows body))]
      (h/update-token-metadata admin-request (second r) {:form (nth ["d" "b" "f" "a" "e" "c"] i)}))
    (is (= ["a" "b" "c" "d" "e" "f"] (map first (rows body))) "a key read once per group is one of them")
    (is (= ["a" "b"] (map first (rows (assoc body "limit" 2)))))))

(deftest having-filters-the-groups
  (let [c (build!)
        names (fn [& hs] (set (map first (rows (glosses c "having" (vec hs))))))]
    (is (= #{"a" "x"} (names ["<" "count" 3])))
    (is (= #{"NEG" "go"} (names [">=" "count" 3])))
    (is (= #{"go"} (names [">=" "count" 3] ["<" "count" 4])) "all of them must hold")
    (is (= #{"go"} (names ["=" "count" 3])))
    (is (= #{"NEG" "a" "x"} (names ["!=" "count" 3])))
    (testing "before the limit, and with the order"
      (let [r (run* (glosses c "having" [["<" "count" 4]] "order-by" [["count" "desc"]] "limit" 1))]
        (is (= [["go" 3]] (:results r)))
        (is (true? (:truncated r)))))
    (testing "over any aggregate column, and with no group at all"
      (let [all {"where" [["token" "?t" {"layer" (:word c) "begin" {"var" "?b"}}]]
                 "return" {"group" [] "aggregates" [["count"] ["max" "?b"]]}}]
        (is (= [[6 9]] (rows (assoc all "having" [[">" "max_b" 5]]))))
        (is (= [] (rows (assoc all "having" [["<" "max_b" 5]]))))))
    (testing "a binding may give the number"
      (is (= #{"NEG" "go"} (set (map first (rows (glosses c "having" [[">=" "count" "?least"]] "bindings" {"?least" 3})))))))))

(deftest a-count-that-names-its-variable-counts-its-distinct-values
  (let [{:keys [word morph gl d1 d2]} (build!)
        neg-words [["span" "?s" {"layer" gl "value" "NEG"}] ["covers" "?s" "?m"] ["token" "?m" {"layer" morph}]
                   ["token" "?w" {"layer" word "doc" {"var" "?d"}}] ["within" "?m" "?w"]]
        by (fn [group & aggs] (run* {"where" neg-words "return" {"group" group "aggregates" (vec aggs)}
                                     "order-by" [[(or (first group) "count") "asc"]]}))]
    (testing "a word with two of the morphemes is one word"
      (let [r (by ["?d"] ["count"] ["count" "?w"])]
        (is (= ["d" "count" "count_w"] (:columns r)))
        (is (= {d1 [3 2] d2 [1 1]} (into {} (map (fn [[d & more]] [(str d) (vec more)])) (:results r))))))
    (testing "of a value variable, a field path and a layer variable"
      (is (= [[4 1 1]] (:results (by [] ["count"] ["count" "?s.value"] ["count" "?s.layer"])))))
    (testing "of several, their distinct tuples"
      (let [r (by [] ["count"] ["count" "?w" "?s.value"] ["count" "?w" "?m"] ["count" "?d" "?s.value"])]
        (is (= ["count" "count_w_s_value" "count_w_m" "count_d_s_value"] (:columns r)))
        (is (= [[4 3 4 2]] (:results r)))))
    (testing "it sorts and filters by its column"
      (is (= [d1] (map first (rows {"where" neg-words "return" {"group" ["?d"] "aggregates" [["count" "?w"]]}
                                    "order-by" [["count_w" "desc"]] "having" [[">" "count_w" 1]]})))))
    (testing "a number and its text are two values, alone and in a tuple"
      (let [pid (h/create-test-project admin-request "Types")
            txtl (id (h/create-text-layer admin-request pid "text"))
            tokl (id (h/create-token-layer admin-request txtl "words"))
            sl (id (h/create-span-layer admin-request tokl "v"))
            text (id (h/create-text admin-request txtl (h/create-test-document admin-request pid "d") "aa"))
            t (id (h/create-token admin-request tokl text 0 2))]
        (doseq [v [3 "3" 3.0 nil nil]] (h/create-span admin-request sl [t] v))
        (is (= [[5 2 2]] (rows {"where" [["span" "?s" {"layer" sl}]]
                                "return" {"group" [] "aggregates" [["count"] ["count" "?s.value"] ["count" "?s.value" "?s.layer"]]}}))
            "3 and 3.0 are one number, and a null is not counted")))))

(deftest a-named-count-over-alternatives
  (let [{:keys [word morph gl]} (build!)
        shape (fn [& aggs]
                {"where" [["or"
                           [["token" "?w" {"layer" word}]]
                           [["span" "?s" {"layer" gl "value" "NEG"}] ["covers" "?s" "?m"] ["token" "?m" {"layer" morph}]
                            ["token" "?w" {"layer" word}] ["within" "?m" "?w"]]]]
                 "return" {"group" [] "aggregates" (vec aggs)}})]
    (testing "one that every alternative binds counts it once, whichever matched"
      (is (= [[6]] (rows (shape ["count" "?w"])))))
    (testing "one that some alternative does not bind is null there, and a null is not counted"
      (is (= [[4]] (rows (shape ["count" "?m"]))))
      (is (= [[4]] (rows (shape ["count" "?w" "?m"]))) "nor is a tuple with a null in it"))
    (testing "beside other aggregates it changes none of them"
      (is (= [[6 6 21]] (rows (shape ["count"] ["count" "?w"] ["sum" "?w.begin"]))))
      (is (= [[6 4 21 3.5 9]] (rows (shape ["count"] ["count" "?m"] ["sum" "?w.begin"] ["avg" "?w.begin"] ["max" "?w.begin"]))))
      (is (= [[4 6 21 4]] (rows (shape ["count" "?m.begin" "?m"] ["count"] ["sum" "?w.begin"] ["count" "?w" "?s"])))
          "whatever the order")
      (is (= {0 [2 0 3] 3 [2 6 1] 6 [1 6 0] 9 [1 9 0]}
             (into {} (map (fn [[b & more]] [b (vec more)]))
                   (rows (assoc-in (shape ["count"] ["sum" "?w.begin"] ["count" "?m"]) ["return" "group"] ["?w.begin"]))))
          "in each group")
      (testing "nor does one that names a value each alternative binds on its own"
        (let [q (fn [& aggs] {"where" [["or"
                                        [["span" "?s" {"layer" gl "value" {"var" "?v"}}] ["covers" "?s" "?m"] ["within" "?m" "?w"]]
                                        [["token" "?w" {"value" {"var" "?v"}}]]]
                                       ["token" "?w" {"layer" word}]]
                              "return" {"group" [] "aggregates" (vec aggs)}})]
          (is (= [[6]] (rows (q ["count"]))))
          (is (= [[6 5]] (rows (q ["count"] ["count" "?v"])))))))
    (testing "a group key on such a variable does split the matches, named in a count too or not"
      (let [by (fn [& aggs] (reduce + (map second (rows (assoc-in (apply shape aggs) ["return" "group"] ["?m"])))))]
        (is (= 10 (by ["count"]) (by ["count"] ["count" "?m"]) (by ["count"] ["count" "?s"])))))
    (testing "another aggregate's source must still be bound in every alternative"
      (is (thrown-with-msg? clojure.lang.ExceptionInfo #"is not bound in every branch" (rows (shape ["max" "?m.begin"])))))))

(defn- are-refused [refusal & more-and-messages]
  (doseq [[more message] (partition 2 more-and-messages)
          :let [[code said] (refusal more)]]
    (is (= 400 code) (pr-str more))
    (is (re-find message (str said)))))

(deftest what-is-refused-says-what-is-allowed
  (let [refusal (fn [more] (try (ast/expand (merge {"where" [["token" "?t" {"value" {"var" "?v"} "begin" {"var" "?b"}}]]
                                                    "return" {"group" ["?v" "?t.doc"] "aggregates" [["count"] ["min" "?b"]]}}
                                                   more))
                                nil
                                (catch clojure.lang.ExceptionInfo e [(:code (ex-data e)) (ex-message e)])))
        plain {"find" ["?t"] "return" "ids"}]
    (are-refused refusal
                 {"order-by" [["cnt"]]} #":order-by .cnt. is not a column of this result\. Sort by a group key as written \(\?v, \?t\.doc\) or an aggregate column \(count, min_b\)"
                 {"order-by" [["?b"]]} #":order-by .\?b. is not a column"
                 {"order-by" [["count" "down"]]} #":order-by direction must be asc or desc"
                 {"order-by" [["?t" "doc" "desc"]]} #":order-by entry .* takes \[column\] or \[column dir\]"
                 {"having" [["<" "?v" 3]]} #":having .* compares an aggregate column \(count, min_b\)"
                 {"having" [["<" "count" "?n"]]} #":having .* with a number or a string"
                 {"having" [["~" "count" 3]]} #":having .* one of"
                 {"having" [["<" "count"]]} #":having .* \[op, column, value\]"
                 {"having" {"count" 3}} #":having must be a list"
                 (assoc plain "having" [["<" "count" 3]]) #":having needs an aggregate :return"
                 {"return" {"group" [] "aggregates" [["count" "?nope"]]}} #"references unbound var \?nope"
                 {"return" {"group" [] "aggregates" [["count" "t"]]}} #"aggregate :count counts matches, or the distinct values of the variables or field paths it names, got: \"t\""
                 {"return" {"group" [] "aggregates" [["sum" "?b" "?v"]]}} #"aggregate :sum takes one source"
                 {"return" {"group" [] "aggregates" [[]]}} #"Each aggregate must be \[op\] or \[op var \.\.\.\], got: \[\]"
                 {"return" {"group" [] "aggregates" [["count" "?t.b"] ["count" "?t.b"]]}} #"unknown field")))
