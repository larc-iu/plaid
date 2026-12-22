(ns plaid.sql.query.exec-fieldpath-test
  "Integration tests for dot-path field access: `?t.begin`, `?a.value`,
  `?s.metadata.key`, `?sl.config.key` — used in predicates, order-by, and
  aggregates. A dot-path must behave exactly like the value-var equivalent."
  (:require [clojure.test :refer [deftest is testing use-fixtures]]
            [plaid.fixtures :refer [with-db with-mount-states with-clean-db
                                    with-rest-handler with-admin with-test-users
                                    db admin-request]]
            [plaid.test-helpers :as h :refer [id]]
            [plaid.sql.project :as prj]
            [plaid.sql.query.exec :as qe]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

(defn- ids [r] (set (map (comp str first) (:results r))))
(defn- run [q] (qe/run db "admin@example.com" q))

(defn- build!
  "Project FP: words tokens t0@0 t1@3 t2@6 t3@9; pos spans A=NOUN@t0 {score 7},
  B=VERB@t1 {score 3}, C=NOUN@t2 (no metadata). pos layer config.plaid.color=red."
  []
  (let [pid  (h/create-test-project admin-request "FP")
        txtl (id (h/create-text-layer admin-request pid "text"))
        tokl (id (h/create-token-layer admin-request txtl "words"))
        pos  (id (h/create-span-layer admin-request tokl "pos"))
        doc  (h/create-test-document admin-request pid "d1")
        tx   (id (h/create-text admin-request txtl doc "aa bb cc dd"))
        t0 (id (h/create-token admin-request tokl tx 0 2))
        t1 (id (h/create-token admin-request tokl tx 3 5))
        t2 (id (h/create-token admin-request tokl tx 6 8))
        t3 (id (h/create-token admin-request tokl tx 9 11))
        a  (id (h/create-span admin-request pos [t0] "NOUN" {"score" 7 "caseKey" "X"}))
        b  (id (h/create-span admin-request pos [t1] "VERB" {"score" 3}))
        c  (id (h/create-span admin-request pos [t2] "NOUN"))]
    (prj/assoc-editor-config-pair db :span_layers pos "plaid" "color" "red" nil)
    {:pos pos :tokl tokl :t0 t0 :t1 t1 :t2 t2 :t3 t3 :a a :b b :c c}))

(deftest core-attr-predicate
  (let [{:keys [t2 t3 tokl]} (build!)]
    (testing "?t.begin >= 6 selects the later tokens"
      (is (= #{(str t2) (str t3)}
             (ids (run {"find" ["?t"] "where" [["token" "?t" {"layer" tokl}] [">=" "?t.begin" 6]]})))))
    (testing "a dot-path is identical to the value-var equivalent"
      (is (= (ids (run {"find" ["?t"] "where" [["token" "?t" {"layer" tokl}] [">=" "?t.begin" 6]]}))
             (ids (run {"find" ["?t"] "where" [["token" "?t" {"layer" tokl "begin" {"var" "?b"}}] [">=" "?b" 6]]})))))))

(deftest value-join-via-dots
  (let [{:keys [a c pos]} (build!)]
    (testing "two distinct spans with the same value (?a.value = ?b.value)"
      (let [r (run {"find" ["?a" "?b"]
                    "where" [["span" "?a" {"layer" pos}] ["span" "?b" {"layer" pos}]
                             ["=" "?a.value" "?b.value"] ["!=" "?a" "?b"]]})
            pairs (set (map (fn [[x y]] #{(str x) (str y)}) (:results r)))]
        ;; only the two NOUN spans pair up
        (is (= #{#{(str a) (str c)}} pairs))))))

(deftest metadata-path-predicate
  (let [{:keys [a pos]} (build!)]
    (testing "?s.metadata.score >= 5 (B is 3, C absent -> excluded)"
      (is (= #{(str a)}
             (ids (run {"find" ["?s"] "where" [["span" "?s" {"layer" pos}] [">=" "?s.metadata.score" 5]]})))))
    (testing "metadata keys are case-sensitive (canonicalization is only for QL vocab)"
      (is (= #{(str a)}
             (ids (run {"find" ["?s"] "where" [["span" "?s" {"layer" pos}] ["=" "?s.metadata.caseKey" "X"]]}))))
      (is (empty? (ids (run {"find" ["?s"] "where" [["span" "?s" {"layer" pos}] ["=" "?s.metadata.casekey" "X"]]})))))))

(deftest config-path-predicate
  (let [{:keys [a b c]} (build!)]
    (testing "a span layer var's config.plaid.color is readable as a field"
      (let [r (run {"find" ["?s"]
                    "where" [["span" "?s" {"layer" "?sl"}] ["span-layer" "?sl" {"name" "pos"}]
                             ["=" "?sl.config.plaid.color" "red"]]})]
        (is (= #{(str a) (str b) (str c)} (ids r))))
      (is (empty? (ids (run {"find" ["?s"]
                             "where" [["span" "?s" {"layer" "?sl"}] ["span-layer" "?sl" {"name" "pos"}]
                                      ["=" "?sl.config.plaid.color" "blue"]]})))))))

(deftest order-by-and-aggregate-via-dots
  (let [{:keys [t0 t1 t2 t3 tokl]} (build!)]
    (testing "order-by a dotted field, descending"
      (is (= [(str t3) (str t2) (str t1) (str t0)]
             (mapv (comp str first)
                   (:results (run {"find" ["?t"] "where" [["token" "?t" {"layer" tokl}]]
                                   "order-by" [["?t.begin" "desc"]]}))))))
    (testing "aggregate over a dotted field (sum/max of token begin)"
      (let [r (run {"where" [["token" "?t" {"layer" tokl}]]
                    "return" {"group" [] "aggregates" [["sum" "?t.begin"] ["max" "?t.begin"]]}})]
        (is (= [[18 9]] (:results r)))))))   ; 0+3+6+9=18, max 9

(deftest group-by-field-path
  (let [{:keys [pos]} (build!)]
    (testing "GROUP BY a dotted field (span value) with a count per group"
      (let [r (run {"where" [["span" "?s" {"layer" pos}]]
                    "return" {"group" ["?s.value"] "aggregates" [["count"]]}})
            m (into {} (map (fn [row] [(first row) (second row)]) (:results r)))]
        (is (= ["s_value" "count"] (:columns r)))
        (is (= {"NOUN" 2 "VERB" 1} m))))))   ; A,C are NOUN; B is VERB

(deftest a-dot-in-a-key-is-escaped
  (let [{:keys [pos t3]} (build!)
        s (id (h/create-span admin-request pos [t3] "ADV"
                             {"Rec." "x" "a.b" {"c" "y"} "a" {"b" "z"} "e\\" "w"}))
        value (fn [path]
                (->> (run {"where" [["span" "?s" {"layer" pos "value" "ADV"}]]
                           "return" {"group" [(str "?s.metadata." path)] "aggregates" [["count"]]}})
                     :results (map first)))]
    (is (= ["x"] (value "Rec\\.")))
    (is (= ["y"] (value "a\\.b.c")))
    (is (= ["z"] (value "a.b")))
    (is (= ["w"] (value "e\\")) "any other backslash is itself")
    (is (= #{(str s)}
           (ids (run {"find" ["?s"] "where" [["span" "?s" {"layer" pos}] ["=" "?s.metadata.Rec\\." "x"]]}))))))

(deftest metadata-path-keys-are-literal
  ;; Every segment after the metadata key is a key, byte for byte, whatever
  ;; characters it holds. A bracketed index is refused rather than read as a
  ;; key that can never match.
  (let [{:keys [pos tokl t3]} (build!)
        s (id (h/create-span admin-request pos [t3] "ADV"
                             {"m" {"x" ["p"] "x[0]" "lit" "a b" 1 "q\"k" 2 "b\\s" 3
                                   "é/z" 4 "n\nl" 5 "$" 6}
                              "arr" ["x"]}))
        hit (fn [path v]
              (ids (run {"find" ["?s"] "where" [["span" "?s" {"layer" pos}] ["=" (str "?s.metadata.m." path) v]]})))]
    (testing "a key holding brackets is a key, not an index"
      (is (= #{(str s)} (hit "x[0]" "lit")))
      (is (empty? (hit "x[0]" "p"))))
    (testing "spaces, quotes, backslashes, non-ASCII, a slash, a newline and $ are part of the key"
      (is (= #{(str s)} (hit "a b" 1)))
      (is (= #{(str s)} (hit "q\"k" 2)))
      (is (= #{(str s)} (hit "b\\s" 3)))
      (is (= #{(str s)} (hit "é/z" 4)))
      (is (= #{(str s)} (hit "n\nl" 5)))
      (is (= #{(str s)} (hit "$" 6))))
    (testing "indexing into an array is a 400 that says so"
      (doseq [q [{"find" ["?s"] "where" [["span" "?s" {"layer" pos}] ["=" "?s.metadata.arr.[0]" "x"]]}
                 {"find" ["?s"] "where" [["span" "?s" {"layer" pos}] ["~" "?s.metadata.arr.[0]" "x"]]}
                 {"find" ["?s"] "where" [["span" "?s" {"layer" pos}]] "order-by" [["?s.metadata.arr.[0]" "asc"]]}
                 {"where" [["span" "?s" {"layer" pos}]] "return" {"group" ["?s.metadata.arr.[0]"] "aggregates" [["count"]]}}]]
        (let [e (try (run q) nil (catch clojure.lang.ExceptionInfo e e))]
          (is (= 400 (:code (ex-data e))) (pr-str q))
          (is (re-find #"array" (str (ex-message e)))))))
    (testing "a layer config path quotes its keys the same way"
      (prj/assoc-editor-config-pair db :span_layers pos "plaid" "a b" "yes" nil)
      (is (seq (ids (run {"find" ["?s"]
                          "where" [["span" "?s" {"layer" "?sl"}] ["span-layer" "?sl" {"name" "pos"}]
                                   ["=" "?sl.config.plaid.a b" "yes"]]})))))
    (is (some? tokl))))
