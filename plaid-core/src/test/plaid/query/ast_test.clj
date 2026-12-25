(ns plaid.query.ast-test
  "Unit tests for the backend-agnostic query AST: parse (JSON-ish -> EDN),
  validation (shape + arity + var-kind inference + safety), and the error
  taxonomy. No DB."
  (:require [clojure.test :refer [deftest is testing]]
            [clojure.set]
            [plaid.query.ast :as ast]
            [plaid.query.clauses :as clauses]
            [plaid.query.desugar :as desugar]))

(defn- code-of [f]
  (try (f) ::no-throw
       (catch clojure.lang.ExceptionInfo e (:code (ex-data e)))))

(deftest parse-normalizes-json-dialect
  (testing "string keys/heads/vars become keyword keys/heads and var symbols"
    (let [parsed (ast/parse {"find" ["?s"]
                             "where" [["span" "?s" {"layer" "pos" "value" "NOUN"}]]})]
      (is (= [(symbol "?s")] (:find parsed)))
      (is (= [:span (symbol "?s") {:layer "pos" :value "NOUN"}] (first (:where parsed))))))
  (testing "already-EDN dialect passes through unchanged"
    (let [edn {:find '[?s] :where '[[:span ?s {:layer "pos"}]]}]
      (is (= edn (dissoc (ast/parse edn) :return))))))

(deftest validate-accepts-canonical-query
  (let [checked (ast/parse+validate
                 {"find" ["?s1" "?s2"]
                  "where" [["span" "?s1" {"layer" "pos" "value" "NOUN"}]
                           ["span" "?s2" {"layer" "pos" "value" "VERB"}]
                           ["covers" "?s1" "?t1"] ["covers" "?s2" "?t2"]
                           ["precedes" "?t1" "?t2"]]})]
    (is (= :ids (:return checked)))
    (is (= {(symbol "?s1") :span (symbol "?s2") :span
            (symbol "?t1") :token (symbol "?t2") :token}
           (::ast/var-kinds checked)))))

(deftest infer-kinds-relation-inline-spans
  (let [checked (ast/parse+validate
                 {"find" ["?r"]
                  "where" [["relation" "?r" {"layer" "dep" "value" "nsubj"
                                             "source" "?h" "target" "?d"}]
                           ["span" "?h" {}] ["span" "?d" {}]]})
        kinds (::ast/var-kinds checked)]
    (is (= :relation (kinds (symbol "?r"))))
    (is (= :span (kinds (symbol "?h"))))
    (is (= :span (kinds (symbol "?d"))))))

(deftest find-var-charset
  ;; Find vars become SQL column aliases — the compiler's only
  ;; user-derived identifier. A hostile name used to surface as an
  ;; opaque 500 from HoneySQL's suspicious-entity-check; now it's a
  ;; structured 400 at validation.
  (testing "hostile / odd names are 400s"
    (is (= 400 (code-of #(ast/parse+validate
                          {"find" ["?x\");DROP TABLE spans;--"]
                           "where" [["span" "?x\");DROP TABLE spans;--" {}]]}))))
    (is (= 400 (code-of #(ast/parse+validate
                          {"find" ["?a b"] "where" [["span" "?a b" {}]]})))
        "HoneySQL-'safe' specials are rejected too")
    (is (= 400 (code-of #(ast/parse+validate
                          {"find" ["?1x"] "where" [["span" "?1x" {}]]})))
        "must start with a letter"))
  (testing "ordinary names pass"
    (is (map? (ast/parse+validate
               {"find" ["?my-span_2"] "where" [["span" "?my-span_2" {}]]})))))

(deftest top-level-key-set-is-closed
  (let [q {"find" ["?t"] "where" [["token" "?t" {}]]}
        message (fn [raw] (try (ast/parse raw) nil
                               (catch clojure.lang.ExceptionInfo e
                                 (when (= 400 (:code (ex-data e))) (ex-message e)))))]
    (testing "a misspelled key is refused by name, with the allowed keys"
      (is (= "Unknown query key(s) [:limti] (allowed: [:find :where :scope :limit :order-by :having :return :bindings])"
             (message (assoc q "limti" 5))))
      (is (= "Unknown query key(s) [:orderBy] (allowed: [:find :where :scope :limit :order-by :having :return :bindings])"
             (message (assoc q :orderBy [["?t" "begin"]])))
          "an un-recased client key is refused too"))
    (testing "every key of the language passes, string- or keyword-keyed, with or without a colon"
      (is (map? (ast/parse (assoc q "scope" {"project-ids" ["p"]} "limit" 5 "order-by" [["?t" "begin"]]
                                  "return" "ids" "bindings" {"?x" "y"}
                                  "where" [["token" "?t" {"layer" "?x"}]]))))
      (is (map? (ast/parse (assoc q ":limit" 5 :return "count")))))
    (testing "as-of keeps its own refusal"
      (is (= 400 (code-of #(ast/parse+validate (assoc q "as-of" "2020"))))))))

(deftest validation-errors
  (testing "all author errors are :code 400"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?t"] "where" [["token" "?t" {"layer" "w"}]] "as-of" "2020"})))
        "as-of rejected")
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?x"] "where" [["token" "?t" {"layer" "w"}]]})))
        "unbound find var")
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?x"] "where" [["span" "?x" {}] ["precedes" "?x" "?y"]]})))
        "kind conflict: span used as token")
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layr" "pos"}]]})))
        "unknown constraint key")
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?a"] "where" [["precedes" "?a"]]})))
        "bad rel arity")
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?a"] "where" []})))
        "empty where")
    (is (= 400 (code-of #(ast/parse+validate {"find" [] "where" [["span" "?s" {}]]})))
        "empty find")
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {}]] "limit" -1})))
        "non-positive limit")
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["frobnicate" "?s"]]})))
        "unknown clause head")
    ;; a non-map :scope must be a clean 400, not a 500 from reduce-kv on a non-map
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {}]] "scope" "notamap"})))
        "non-map :scope (string)")
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {}]] "scope" 5})))
        "non-map :scope (number)")))

(deftest m2-clauses-infer-kinds
  (testing ":within / :first-in bind tokens; :vocab + :vocab-link bind vocab/token"
    (let [k (::ast/var-kinds
             (ast/parse+validate
              {"find" ["?m"]
               "where" [["token" "?m" {"layer" "morphemes"}]
                        ["within" "?m" "?w"] ["token" "?w" {"layer" "words"}]
                        ["first-in" "?w" "?s"] ["token" "?s" {"layer" "sentences"}]]}))]
      (is (= :token (k (symbol "?m"))))
      (is (= :token (k (symbol "?w"))))
      (is (= :token (k (symbol "?s")))))
    (let [k (::ast/var-kinds
             (ast/parse+validate
              {"find" ["?t"]
               "where" [["vocab" "?v" {"form" "Kemal"}] ["vocab-link" "?t" "?v"]]}))]
      (is (= :vocab (k (symbol "?v"))))
      (is (= :token (k (symbol "?t"))))))
  (testing "a var used as both token and vocab is a kind conflict"
    (is (= 400 (code-of #(ast/parse+validate
                          {"find" ["?x"]
                           "where" [["vocab" "?x" {}] ["covers" "?x" "?y"]]}))))))

;; ---------------------------------------------------------------------------
;; M3: :seq sugar (desugar via `expand`)
;; ---------------------------------------------------------------------------

(defn- branches [raw] (ast/expand raw))

(deftest expand-non-seq-is-single-branch
  (testing "a query with no :seq expands to exactly one validated branch"
    (let [bs (branches {"find" ["?s"] "where" [["span" "?s" {"layer" "pos" "value" "NOUN"}]]})]
      (is (= 1 (count bs)))
      (is (= [(symbol "?s")] (:find (first bs)))))))

(deftest expand-seq-plain-is-one-branch
  (testing "DET then NOUN (no quantifiers) -> one branch, sugar to covers+precedes"
    (let [bs (branches {"find" ["?s1" "?s2"]
                        "where" [["seq" {"layer" "words"}
                                  ["span" {"layer" "pos" "value" "DET"} "as" "?s1"]
                                  ["span" {"layer" "pos" "value" "NOUN"} "as" "?s2"]]]})
          w (:where (first bs))]
      (is (= 1 (count bs)))
      ;; named span vars survive; precedes + covers + token binds were emitted
      (is (some #(= % [:span (symbol "?s1") {:layer "pos" :value "DET"}]) w))
      (is (some #(= % [:span (symbol "?s2") {:layer "pos" :value "NOUN"}]) w))
      (is (= 1 (count (filter #(= :precedes (first %)) w))))
      (is (= 2 (count (filter #(= :covers (first %)) w)))))))

(deftest expand-seq-optional-unrolls-to-union
  (testing "a :? element unrolls to two branches (absent / present)"
    (let [bs (branches {"find" ["?s1" "?s2"]
                        "where" [["seq" {"layer" "words"}
                                  ["span" {"layer" "pos" "value" "DET"} "as" "?s1"]
                                  ["?" ["span" {"layer" "pos" "value" "ADJ"}]]
                                  ["span" {"layer" "pos" "value" "NOUN"} "as" "?s2"]]]})]
      (is (= 2 (count bs)))
      ;; every branch binds both find vars
      (is (every? (fn [b] (= #{(symbol "?s1") (symbol "?s2")}
                             (clojure.set/intersection #{(symbol "?s1") (symbol "?s2")}
                                                       (set (keys (::ast/var-kinds b))))))
                  bs))
      ;; one branch has 2 precedes (DET-ADJ-NOUN), the other 1 (DET-NOUN)
      (is (= #{1 2} (set (map (fn [b] (count (filter #(= :precedes (first %)) (:where b)))) bs)))))))

(deftest expand-seq-rep-unrolls
  (testing ":rep 0 2 unrolls to three length branches"
    (is (= 3 (count (branches {"find" ["?s1" "?s2"]
                               "where" [["seq" {"layer" "words"}
                                         ["span" {"layer" "pos" "value" "DET"} "as" "?s1"]
                                         ["rep" 0 2 ["span" {"layer" "pos" "value" "ADJ"}]]
                                         ["span" {"layer" "pos" "value" "NOUN"} "as" "?s2"]]]}))))))

(deftest expand-seq-errors
  (testing "seq author errors are :code 400"
    (is (= 400 (code-of #(branches {"find" ["?s"]
                                    "where" [["seq" {"layer" "w"}
                                              ["*" ["span" {"layer" "pos"}]]]]})))
        "unbounded :* rejected")
    (is (= 400 (code-of #(branches {"find" ["?s"]
                                    "where" [["seq" {"layer" "w"}
                                              ["+" ["span" {"layer" "pos"}]]]]})))
        "unbounded :+ rejected")
    (is (= 400 (code-of #(branches {"find" ["?x"]
                                    "where" [["seq" {"layer" "w"}
                                              ["?" ["span" {"layer" "pos"} "as" "?x"]]]]})))
        "named quantified element rejected")
    (is (= 400 (code-of #(branches {"find" ["?s"]
                                    "where" [["seq" {"layer" "w"}
                                              ["rep" 0 999 ["span" {"layer" "pos"}]]]]})))
        ":rep over per-element cap rejected")
    (is (= 400 (code-of #(branches {"find" ["?s"] "where" [["seq" {} ["span" {"layer" "pos"} "as" "?s"]]]})))
        ":seq without :layer rejected")
    (is (= 400 (code-of #(branches {"find" ["?s"]
                                    "where" [["seq" {"layer" "w"}
                                              ["relation" {"layer" "dep"} "as" "?s"]]]})))
        "non span/token seq element rejected")
    (doseq [element [["words" {}] ["words" {"value" "x"}]]]
      (is (= 400 (code-of #(branches {"find" ["?t"]
                                      "where" [["token" "?t"] ["seq" {"layer" "w"} element]]})))
          "an element that names no pattern and no quantifier"))
    (is (= 400 (code-of #(branches {"find" ["?s"]
                                    "where" [["seq" {"layer" "w" "bogus" 1}
                                              ["span" {"layer" "pos"} "as" "?s"]]]})))
        "unknown :seq config key rejected")))

(deftest seq-config-doc-threads-into-token-binds
  (testing ":seq config :doc pins every desugared token bind to that document"
    (let [w (:where (first (branches {"find" ["?s"]
                                      "where" [["seq" {"layer" "w" "doc" "01a1216e-610b-7000-b1e0-cbd74155c0a2"}
                                                ["span" {"layer" "pos"} "as" "?s"]]]})))]
      (is (some (fn [c] (and (= :token (first c)) (= "01a1216e-610b-7000-b1e0-cbd74155c0a2" (:doc (nth c 2))))) w)
          "the desugared :token clause carries the :doc"))))

(deftest seq-element-layer-and-doc-belong-to-the-config
  (testing "a :token element's :layer was silently replaced by the seq layer"
    (is (= 400 (code-of #(branches {"find" ["?t"]
                                    "where" [["seq" {"layer" "w"}
                                              ["token" {"layer" "other"} "as" "?t"]]]})))))
  (testing "a :doc on an element is refused on both element kinds"
    (is (= 400 (code-of #(branches {"find" ["?t"]
                                    "where" [["seq" {"layer" "w"}
                                              ["token" {"doc" "d1"} "as" "?t"]]]}))))
    (is (= 400 (code-of #(branches {"find" ["?s"]
                                    "where" [["seq" {"layer" "w"}
                                              ["span" {"layer" "pos" "doc" "d1"} "as" "?s"]]]})))))
  (testing "a :span element keeps its own span layer"
    (let [w (:where (first (branches {"find" ["?s"]
                                      "where" [["seq" {"layer" "w"}
                                                ["span" {"layer" "pos"} "as" "?s"]]]})))]
      (is (some #(= % [:span (symbol "?s") {:layer "pos"}]) w)))))

(deftest return-shapes
  (testing ":return defaults to :ids and accepts :entities / :count"
    (is (= :ids (:return (ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {}]]}))))
    (is (= :entities (:return (ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {}]] "return" "entities"}))))
    (is (= :count (:return (ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {}]] "return" "count"})))))
  (testing "an unknown :return is rejected"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {}]] "return" "kwic"}))))))

;; ---------------------------------------------------------------------------
;; :or — clause-level disjunction (DNF -> branches)
;; ---------------------------------------------------------------------------

(deftest expand-or-disjunction
  (testing ":or desugars to a branch per group (NOUN or VERB on one token)"
    (let [bs (ast/expand {"find" ["?s"]
                          "where" [["or" [["span" "?s" {"layer" "pos" "value" "NOUN"}]]
                                    [["span" "?s" {"layer" "pos" "value" "VERB"}]]]]})]
      (is (= 2 (count bs)))
      (is (= #{"NOUN" "VERB"}
             (set (map (fn [b] (-> b :where first (nth 2) :value)) bs))))))
  (testing ":or distributes the surrounding conjunctive clauses into every branch"
    (let [bs (ast/expand {"find" ["?s" "?t"]
                          "where" [["covers" "?s" "?t"]
                                   ["or" [["span" "?s" {"value" "NOUN"}]]
                                    [["span" "?s" {"value" "VERB"}]]]]})]
      (is (= 2 (count bs)))
      (is (every? (fn [b] (some #(= :covers (first %)) (:where b))) bs))))
  (testing "nested/stacked :or expands the cross-product"
    (is (= 4 (count (ast/expand
                     {"find" ["?s" "?t"]
                      "where" [["or" [["span" "?s" {"value" "A"}]] [["span" "?s" {"value" "B"}]]]
                               ["or" [["token" "?t" {"begin" 0}]] [["token" "?t" {"begin" 5}]]]]}))))))

(deftest aggregate-group-keys-across-alternatives
  (let [agg (fn [where group & [aggs]]
              {"where" where "return" {"group" group "aggregates" (or aggs [["count"]])}})
        alts [["or" [["token" "?w" {"layer" "w"}]] [["token" "?m" {"layer" "m"}]]]]]
    (testing "a group key may name a var only some alternatives bind, and every branch knows which"
      (let [bs (ast/expand (agg alts ["?w.value" "?m.metadata.form"]))]
        (is (= 2 (count bs)))
        (is (every? #(= '#{?w ?m} (:plaid.query.ast/padded-vars %)) bs))))
    (testing "a query whose keys every alternative binds pads nothing"
      (is (every? #(empty? (:plaid.query.ast/padded-vars %))
                  (ast/expand (agg [["or" [["token" "?t" {"layer" "w"}]] [["token" "?t" {"layer" "m"}]]]]
                                   ["?t.value"])))))
    (testing "still refused"
      (is (= 400 (code-of #(ast/expand (agg alts ["?z.value"]))))
          "a key no alternative binds")
      (is (= 400 (code-of #(ast/expand (agg alts ["?w.value"] [["min" "?w.begin"]]))))
          "an aggregate source some alternative does not bind")
      (is (= 400 (code-of #(ast/expand (agg [["or" [["token" "?x" {"layer" "w"}]]
                                              [["span" "?x" {"layer" "p"}]]
                                              [["token" "?m" {"layer" "m"}]]]]
                                            ["?x"]))))
          "a key bound as two kinds")
      (is (= 400 (code-of #(ast/expand {"find" ["?w"] "where" alts})))
          "a find var, which is not padded"))))

(deftest or-errors
  (testing ":or author errors are 400"
    (is (= 400 (code-of #(ast/expand {"find" ["?s"] "where" [["or" [["span" "?s" {}]]]]})))
        ":or needs at least 2 groups")
    (is (= 400 (code-of #(ast/expand {"find" ["?s"] "where" [["or" [["span" "?s" {}]] [["token" "?t" {}]]]]})))
        "find var not bound in every branch")
    (is (= 400 (code-of #(ast/expand {"find" ["?x"] "where" [["or" [["span" "?x" {}]] [["token" "?x" {}]]]]})))
        "find var has inconsistent kinds across branches")
    (is (= 400 (code-of #(ast/expand {"find" ["?s"] "where" [["or" [["span" "?s" {}]] "notagroup"]]})))
        "each :or group must be a list of clauses")))

(deftest not-negation
  (testing ":not is accepted; inner-only vars are existential, outer vars correlate"
    (is (= 1 (count (ast/expand
                     {"find" ["?t"]
                      "where" [["token" "?t" {"layer" "w"}]
                               ["not" ["covers" "?s" "?t"] ["span" "?s" {"value" "NOUN"}]]]})))))
  (testing ":not may contain :or/:seq (De-Morganed) and may nest"
    ;; NOT(A OR B) -> NOT(A) AND NOT(B): one outer clause, no outer branching
    (is (= 1 (count (ast/expand {"find" ["?t"]
                                 "where" [["token" "?t" {"layer" "w"}]
                                          ["not" ["or" [["span" "?s" {"value" "A"}] ["covers" "?s" "?t"]]
                                                  [["span" "?s" {"value" "B"}] ["covers" "?s" "?t"]]]]]}))))
    (is (= 1 (count (ast/expand {"find" ["?t"]
                                 "where" [["token" "?t" {"layer" "w"}]
                                          ["not" ["seq" {"layer" "w"} ["span" {"layer" "p"}]]]]}))))
    (is (= 1 (count (ast/expand {"find" ["?t"]
                                 "where" [["token" "?t" {"layer" "w"}]
                                          ["not" ["not" ["covers" "?s" "?t"] ["span" "?s" {}]]]]})))))
  (testing ":not author errors are 400"
    (is (= 400 (code-of #(ast/expand {"find" ["?s"]
                                      "where" [["token" "?t" {"layer" "w"}]
                                               ["not" ["span" "?s" {}] ["covers" "?s" "?t"]]]})))
        "a find var appearing only inside :not is not positively bound")
    (is (= 400 (code-of #(ast/expand {"find" ["?t"] "where" [["token" "?t" {"layer" "w"}] ["not"]]})))
        ":not needs at least one clause")))

(deftest value-alternation
  (testing "a vector constraint value (one-of) is accepted on literal-match keys"
    (is (some? (ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"value" ["NOUN" "VERB"]}]]})))
    (is (some? (ast/parse+validate {"find" ["?t"] "where" [["token" "?t" {"begin" [0 5]}]]}))))
  (testing "an empty list is rejected"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"value" []}]]})))))
  (testing "alternation is not allowed on :layer (multi-layer is a 400) or :source"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" ["a" "b"]}]]}))))
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?r"] "where" [["relation" "?r" {"source" ["?a" "?b"]}]]}))))))

(deftest find-rejects-duplicate-vars
  (testing "a duplicate var in :find is a 400 (would emit a duplicate result column)"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s" "?s"] "where" [["span" "?s" {}]]}))))))

(deftest constraint-value-vars
  (testing "a value STRING is always a literal — even ?-prefixed ones (real glosses)"
    (doseq [lit ["?x" "?" "NOUN" "?PST"]]
      (let [clause (first (:where (ast/parse {"find" ["?s"] "where" [["span" "?s" {"value" lit}]]})))
            v (:value (nth clause 2))]
        (is (= lit v))
        (is (string? v) (str (pr-str lit) " must stay a literal, not a scalar var")))))
  (testing "a value variable is written explicitly as {var \"?v\"} and binds a symbol"
    (let [clause (first (:where (ast/parse {"find" ["?s"] "where" [["span" "?s" {"value" {"var" "?v"}}]]})))
          v (:value (nth clause 2))]
      (is (= {:var (symbol "?v")} v) "{var ..} keyword-izes and var-izes its payload")))
  (testing "inline relation :source/:target ARE var-ized"
    (let [clause (first (:where (ast/parse {"find" ["?r"]
                                            "where" [["relation" "?r" {"source" "?h" "target" "?d"}]]})))
          cmap (nth clause 2)]
      (is (= (symbol "?h") (:source cmap)))
      (is (= (symbol "?d") (:target cmap))))))

(deftest var-predicate
  (is (clauses/var? (symbol "?s")))
  (is (not (clauses/var? 's)))
  (is (not (clauses/var? "?s")))
  (is (= (symbol "?s") (clauses/->var "?s"))))

(deftest review3-hardening
  (testing "non-seqable :find / :where are a clean 400, not a 500 (no ISeq IllegalArgumentException)"
    (is (= 400 (code-of #(ast/parse {"find" 5 "where" [["span" "?s" {"layer" "x"}]]}))))
    (is (= 400 (code-of #(ast/parse {"find" ["?s"] "where" 7}))))
    (is (= 400 (code-of #(ast/expand {"find" 5 "where" [["span" "?s" {"layer" "x"}]]})))))
  (testing "deeply nested clause bodies are capped at parse with a 400 (no StackOverflowError escaping)"
    (let [nest  (fn nest [n] (if (zero? n) ["span" "?s" {"layer" "x"}] ["not" (nest (dec n))]))
          onest (fn onest [n] (if (zero? n) ["span" "?s" {"layer" "x"}]
                                  ["or" [(onest (dec n))] [["span" "?s" {}]]]))]
      (is (= 400 (code-of #(ast/parse {"find" ["?s"] "where" [(nest 2000)]}))))
      (is (= 400 (code-of #(ast/parse {"find" ["?s"] "where" [(onest 2000)]}))))
      ;; shallow nesting still works
      (is (some? (ast/parse {"find" ["?s"] "where" [(nest 5)]})))))
  (testing ":related* :value accepts a literal or list, but rejects a regex/value-var map (would never match)"
    (let [ok (fn [v] (ast/parse+validate
                      {"find" ["?a" "?b"]
                       "where" [["span" "?a" {"layer" "s"}] ["span" "?b" {"layer" "s"}]
                                ["related*" "?a" "?b" (merge {"layer" "dep"} (when v {"value" v}))]]}))]
      (is (some? (ok nil)))
      (is (some? (ok "nsubj")))
      (is (some? (ok ["nsubj" "obj"])))
      (is (= 400 (code-of #(ok {"regex" "^d"}))) "regex on a :related* edge is rejected, not silently non-matching")
      (is (= 400 (code-of #(ok {"var" "?v"}))) "value-variable on a :related* edge is rejected")))
  (testing "ordering predicates on document/text vars are rejected (entity ids are unordered)"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?d"]
                                              "where" [["document" "?d" {}] ["document" "?d2" {}]
                                                       ["<" "?d" "?d2"]]}))))
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?x"]
                                              "where" [["text" "?x" {}] ["text" "?x2" {}]
                                                       [">" "?x" "?x2"]]}))))))

(deftest review6-hardening
  (testing "ordering predicates on LAYER variables are rejected (layer ids are unordered)"
    (is (= 400 (code-of #(ast/parse+validate
                          {"find" ["?a"]
                           "where" [["span" "?a" {"layer" "?sl"}] ["span" "?b" {"layer" "?sl2"}]
                                    ["span-layer" "?sl" {}] ["span-layer" "?sl2" {}]
                                    ["<" "?sl" "?sl2"]]}))))
    (testing "but = / != on layer vars stay allowed (same/different layer)"
      (is (some? (ast/parse+validate
                  {"find" ["?a"]
                   "where" [["span" "?a" {"layer" "?sl"}] ["span" "?b" {"layer" "?sl2"}]
                            ["span-layer" "?sl" {}] ["span-layer" "?sl2" {}]
                            ["!=" "?sl" "?sl2"]]})))))
  (testing "aggregating over :or where a var is positive in one branch but :not-only in another"
    ;; ?t is positively bound in branch 1 and appears only inside :not in branch
    ;; 2, so the branches bind different entity vars. Both project only what
    ;; EVERY branch binds — ?s — so the arity matches and a span counts once
    ;; however many tokens branch 1 fans it out over (it used to be a 400, to
    ;; keep a 500 out of the SQL).
    (let [branches (ast/expand
                    {"where" [["span" "?s" {"layer" "p"}]
                              ["or"
                               [["token" "?t" {"layer" "w"}] ["covers" "?s" "?t"]]
                               [["not" ["token" "?t" {"layer" "w"}] ["covers" "?s" "?t"]]]]]
                     "return" {"group" ["?s"] "aggregates" [["count"]]}})]
      (is (= 2 (count branches)))
      (is (= [['?s] ['?s]]
             (mapv :plaid.query.ast/align-entities branches))))))

(defn- cmap-of [ast] (nth (first (:where ast)) 2))

(deftest bindings-substitution
  (testing "a placeholder in :layer is spliced to the literal (a pinned ref, not a free layer var)"
    (let [lyr (:layer (cmap-of (ast/parse {"find" ["?s"]
                                           "where" [["span" "?s" {"layer" "?txtl"}]]
                                           "bindings" {"?txtl" "L1"}})))]
      (is (= "L1" lyr))
      (is (string? lyr) "stays a literal, not a layer-var symbol")))
  (testing "a placeholder value can be a scalar or a list (-> alternation)"
    (is (= "NOUN" (:value (cmap-of (ast/parse {"find" ["?s"]
                                               "where" [["span" "?s" {"value" "?v"}]]
                                               "bindings" {"?v" "NOUN"}})))))
    (is (= ["NOUN" "VERB"] (:value (cmap-of (ast/parse {"find" ["?s"]
                                                        "where" [["span" "?s" {"value" "?v"}]]
                                                        "bindings" {"?v" ["NOUN" "VERB"]}}))))))
  (testing "a placeholder splices into :scope project-ids too"
    (is (= ["proj-123"] (:project-ids (:scope (ast/parse {"find" ["?s"]
                                                          "where" [["span" "?s" {"layer" "p"}]]
                                                          "scope" {"project-ids" ["?p"]}
                                                          "bindings" {"?p" "proj-123"}}))))))
  (testing "no chaining: a binding value that looks like a var stays a literal string"
    (let [v (:value (cmap-of (ast/parse {"find" ["?s"]
                                         "where" [["span" "?s" {"value" "?a"}]]
                                         "bindings" {"?a" "?b"}})))]
      (is (= "?b" v))
      (is (string? v))))
  (testing "without a binding, a ?-token keeps its normal meaning (here, a layer var)"
    (is (clauses/var? (:layer (cmap-of (ast/parse {"find" ["?s"] "where" [["span" "?s" {"layer" "?sl"}]]}))))))
  (testing "REST shape: the body arrives keyword-keyed (Muuntaja), so a bindings key is :?lyr"
    ;; placeholders used as clause VALUES stay strings (only keys are keywordized)
    (is (= "L9" (:layer (cmap-of (ast/parse {:find ["?s"]
                                             :where [["span" "?s" {:layer "?lyr"}]]
                                             :bindings {:?lyr "L9"}}))))))
  (testing "strict + shape errors are all 400"
    ;; unused binding
    (is (= 400 (code-of #(ast/parse {"find" ["?s"] "where" [["span" "?s" {}]] "bindings" {"?x" "u"}}))))
    ;; placeholder used where a var is required (:find) -> caught downstream as a literal
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?x"] "where" [["span" "?x" {"layer" "L"}]]
                                              "bindings" {"?x" "u"}}))))
    ;; non-?-prefixed binding key
    (is (= 400 (code-of #(ast/parse {"find" ["?s"] "where" [["span" "?s" {"value" "x"}]]
                                     "bindings" {"txtl" "u"}}))))
    ;; map value rejected
    (is (= 400 (code-of #(ast/parse {"find" ["?s"] "where" [["span" "?s" {"value" "?v"}]]
                                     "bindings" {"?v" {"regex" "x"}}}))))
    ;; empty-list value rejected
    (is (= 400 (code-of #(ast/parse {"find" ["?s"] "where" [["span" "?s" {"value" "?v"}]]
                                     "bindings" {"?v" []}}))))
    ;; non-map :bindings
    (is (= 400 (code-of #(ast/parse {"find" ["?s"] "where" [["span" "?s" {}]] "bindings" "nope"}))))))

(deftest field-paths
  (testing "a dotted predicate term parses to a field-ref and validates"
    (is (some? (ast/parse+validate {"find" ["?t"] "where" [["token" "?t" {"layer" "w"}] [">=" "?t.begin" 5]]})))
    (is (some? (ast/parse+validate {"find" ["?a" "?b"]
                                    "where" [["span" "?a" {"layer" "p"}] ["span" "?b" {"layer" "p"}]
                                             ["=" "?a.value" "?b.value"] ["!=" "?a" "?b"]]})))
    (is (some? (ast/parse+validate {"find" ["?t"] "where" [["token" "?t" {"layer" "w"}] [">=" "?t.metadata.score" 5]]})))
    (is (some? (ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "?sl"}] ["span-layer" "?sl" {}]
                                                           ["=" "?sl.config.color" "red"]]}))))
  (testing "a dotted name in :find is rejected (use return entities)"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?t.begin"] "where" [["token" "?t" {"layer" "w"}]]})))))
  (testing "a dotted name in a clause's var slot is rejected (not a bindable variable)"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s.x" {"layer" "p"}]]})))))
  (testing "ordering preds on an opaque id field (.id/.doc) are rejected; = / != are fine"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?t"] "where" [["token" "?t" {"layer" "w"}] [">" "?t.id" "x"]]}))))
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?t"] "where" [["token" "?t" {"layer" "w"}] ["<" "?t.doc" "x"]]}))))
    (is (some? (ast/parse+validate {"find" ["?t"] "where" [["token" "?t" {"layer" "w"}]
                                                           ["=" "?t.doc" "00000000-0000-0000-0000-000000000001"]]}))))
  (testing "unknown / wrong-kind fields are rejected"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?t"] "where" [["token" "?t" {"layer" "w"}] [">" "?t.bogus" 5]]})))
        "unknown attr")
    (is (some? (ast/parse+validate {"find" ["?t"] "where" [["token" "?t" {"layer" "w"}] ["=" "?t.value" "cat"]]}))
        "value IS now a token field (the surface substring)")
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "?sl"}] ["span-layer" "?sl" {}]
                                                                     ["=" "?sl.metadata.x" 1]]})))
        "metadata is entity-only, config is layer-only"))
  (testing "an idiom-mismatched core attr still resolves (canonicalized), metadata keys stay verbatim"
    ;; ?t.Begin canonicalizes to begin; only the QL-vocab segment is canonicalized
    (is (some? (ast/parse+validate {"find" ["?t"] "where" [["token" "?t" {"layer" "w"}] [">=" "?t.Begin" 5]]})))
    (let [fr (nth (last (:where (ast/parse {"find" ["?t"]
                                            "where" [["token" "?t" {"layer" "w"}] ["=" "?t.metadata.caseKey" "X"]]}))) 1)]
      (is (= ["metadata" "caseKey"] (clauses/field-path fr)) "user key kept verbatim"))))

(deftest metadata-constraint-rejects-a-variable
  (testing "a var in a :metadata constraint is a 400, not a silent no-match"
    ;; It used to read as the literal string "?p", which no row can equal, so
    ;; the query answered 0 instead of failing. Counting vocabulary senses that
    ;; way said a 23-entry dictionary had none.
    (is (= 400 (code-of #(ast/parse+validate
                          {"find" ["?v"]
                           "where" [["vocab" "?v" {"layer" "l" "metadata" {"parent" "?p"}}]]}))))
    (is (= 400 (code-of #(ast/parse+validate
                          {"find" ["?t"]
                           "where" [["token" "?t" {"layer" "w" "metadata" {"k" (symbol "?x")}}]]})))))
  (testing "the shapes it does accept still pass, including the has-this-key regex"
    (is (some? (ast/parse+validate
                {"find" ["?v"]
                 "where" [["vocab" "?v" {"layer" "l" "metadata" {"parent" {"regex" ".*"}}}]]})))
    (is (some? (ast/parse+validate
                {"find" ["?v"]
                 "where" [["vocab" "?v" {"layer" "l" "metadata" {"pos" "n"}}]]})))
    (is (some? (ast/parse+validate
                {"find" ["?v"]
                 "where" [["vocab" "?v" {"layer" "l" "metadata" {"pos" ["n" "v"]}}]]}))))
  (testing "a literal that merely starts with ? is still a literal elsewhere"
    (is (some? (ast/parse+validate
                {"find" ["?t"] "where" [["token" "?t" {"layer" "w" "value" "?"}]]})))
    (is (some? (ast/parse+validate
                {"find" ["?t"] "where" [["token" "?t" {"layer" "w" "value" "?PL"}]]}))))
  (testing "a metadata value that really begins with ? goes in the literal wrapper"
    (is (some? (ast/parse+validate
                {"find" ["?s"]
                 "where" [["span" "?s" {"layer" "g" "metadata" {"gloss" {"literal" "?PL"}}}]]})))
    (is (some? (ast/parse+validate
                {"find" ["?s"]
                 "where" [["span" "?s" {"layer" "g" "metadata" {"gloss" {"literal" ["?PL" "PL"]}}}]]})))
    (is (= 400 (code-of #(ast/parse+validate
                          {"find" ["?s"]
                           "where" [["span" "?s" {"layer" "g" "metadata" {"gloss" {"literal" []}}}]]}))))))

(deftest literal-wrapper-in-a-predicate-term
  (testing "a predicate literal that begins with ? goes in the same wrapper the metadata constraint takes"
    (let [ast* (ast/parse+validate {"find" ["?s"]
                                    "where" [["span" "?s" {"layer" "g"}]
                                             ["=" "?s.metadata.gloss" {"literal" "?PL"}]]})]
      (is (= "?PL" (nth (second (:where ast*)) 2))
          "the wrapper is unwrapped to the literal, not read as a variable")))
  (testing "a bare ?-string is still an unbound var, and the message names the wrapper"
    (let [e (try (ast/parse+validate {"find" ["?s"]
                                      "where" [["span" "?s" {"layer" "g"}]
                                               ["=" "?s.metadata.gloss" "?PL"]]})
                 (catch clojure.lang.ExceptionInfo ex ex))]
      (is (= 400 (:code (ex-data e))))
      (is (re-find #"\{\"literal\"" (ex-message e)))))
  (testing "the wrapper is checked, not trusted"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"]
                                              "where" [["span" "?s" {"layer" "g"}]
                                                       ["=" "?s.metadata.gloss" {"literal" nil}]]}))))
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"]
                                              "where" [["span" "?s" {"layer" "g"}]
                                                       ["=" "?s.metadata.gloss" {"literal" ["a"]}]]}))))
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"]
                                              "where" [["span" "?s" {"layer" "g"}]
                                                       ["=" "?s.metadata.gloss" {"literal" "x" "regex" "y"}]]}))))))

(deftest entity-var-compared-to-a-bare-literal-is-a-400
  (testing "an entity var compares on its id, so a bare name can only match nothing"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"]
                                              "where" [["span" "?s" {"layer" "p"}] ["=" "?s" "NOUN"]]}))))
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"]
                                              "where" [["span" "?s" {"layer" "p"}] ["!=" "NOUN" "?s"]]}))))
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"]
                                              "where" [["span" "?s" {"layer" "?sl"}] ["span-layer" "?sl" {}]
                                                       ["=" "?sl" "pos"]]})))
        "a layer var too"))
  (testing "in takes the same rule: the other route into the same footgun"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"]
                                              "where" [["span" "?s" {"layer" "p"}] ["in" "?s" ["NOUN" "VERB"]]]}))))
    (is (some? (ast/parse+validate {"find" ["?s"]
                                    "where" [["span" "?s" {"layer" "p"}]
                                             ["in" "?s" ["11111111-1111-1111-1111-111111111111"
                                                         "22222222-2222-2222-2222-222222222222"]]]}))
        "a list of ids is accepted"))
  (testing "an id literal and a scalar var are still accepted"
    (is (some? (ast/parse+validate {"find" ["?s"]
                                    "where" [["span" "?s" {"layer" "p"}]
                                             ["=" "?s" "11111111-1111-1111-1111-111111111111"]]})))
    (is (some? (ast/parse+validate {"find" ["?s"]
                                    "where" [["span" "?s" {"layer" "p" "value" {"var" "?v"}}]
                                             ["=" "?v" "NOUN"]]})))))

(deftest a-where-that-binds-nothing-is-a-400
  (testing "an aggregate over a :where of only :not has nothing to select from"
    (is (= 400 (code-of #(ast/expand {"where" [["not" ["span" "?s" {"layer" "p"}]]]
                                      "return" {"group" [] "aggregates" [["count"]]}})))))
  (testing "so does one of only predicate clauses"
    (is (= 400 (code-of #(ast/expand {"where" [["=" 1 1]]
                                      "return" {"group" [] "aggregates" [["count"]]}})))))
  (testing "a :find query keeps its more specific message"
    (let [e (try (ast/parse+validate {"find" ["?s"] "where" [["not" ["span" "?s" {"layer" "p"}]]]})
                 (catch clojure.lang.ExceptionInfo ex ex))]
      (is (re-find #"never positively bound" (ex-message e))))))

(deftest relationship-clause-kinds-come-from-one-table
  (testing "every relationship head infers both argument kinds"
    (doseq [[head [ka kb]] {"covers" [:span :token]
                            "precedes" [:token :token]
                            "precedes*" [:token :token]
                            "source" [:relation :span]
                            "target" [:relation :span]
                            "within" [:token :token]
                            "first-in" [:token :token]
                            "last-in" [:token :token]
                            "overlaps" [:span :span]
                            "contains" [:span :span]
                            "coextensive" [:span :span]
                            "vocab-link" [:token :vocab]
                            "link-token" [:link :token]
                            "link-item" [:link :vocab]}]
      (let [k (::ast/var-kinds (ast/parse+validate {"find" ["?a"] "where" [[head "?a" "?b"]]}))]
        (is (= ka (k (symbol "?a"))) (str head " first argument"))
        (is (= kb (k (symbol "?b"))) (str head " second argument")))))
  (testing ":related* infers its two span vars past the trailing constraint map"
    (let [k (::ast/var-kinds (ast/parse+validate {"find" ["?a"]
                                                  "where" [["related*" "?a" "?b" {"layer" "dep"}]]}))]
      (is (= :span (k (symbol "?a"))))
      (is (= :span (k (symbol "?b")))))))

(deftest field-paths-review-fixes
  (testing "group by a field path is allowed (mirrors aggregate sources)"
    (is (some? (ast/expand {"where" [["token" "?t" {"layer" "w"}]]
                            "return" {"group" ["?t.begin"] "aggregates" [["count"]]}}))))
  (testing "config / metadata need a key (symmetric)"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "?sl"}] ["span-layer" "?sl" {}]
                                                                     ["=" "?sl.config" "x"]]}))))
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?t"] "where" [["token" "?t" {"layer" "w"}] ["=" "?t.metadata" "x"]]})))))
  (testing "metadata/config on the wrong kind of var is a clean 400 (not a 500 at compile)"
    ;; metadata on a scalar value-var head
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?t"] "where" [["token" "?t" {"layer" "w" "begin" {"var" "?b"}}]
                                                                     ["=" "?b.metadata.k" "x"]]}))))
    ;; config on an entity var
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}] ["=" "?s.config.k" "x"]]}))))))

(deftest layer-structural-slots
  (testing "a structural-slot var binds the parent layer kind; the whole chain is inferred"
    (let [a (ast/parse+validate {"find" ["?txtl"]
                                 "where" [["span" "?s" {"layer" "?sl"}]
                                          ["span-layer" "?sl" {"token-layer" "?tl"}]
                                          ["token-layer" "?tl" {"text-layer" "?txtl"}]
                                          ["text-layer" "?txtl" {"name" "Transcription"}]]})]
      (is (= {(symbol "?s") :span (symbol "?sl") :span-layer
              (symbol "?tl") :token-layer (symbol "?txtl") :text-layer}
             (::ast/var-kinds a)))))
  (testing "parent-token-layer nests token layers; a slot var is positively bound (find-able)"
    (is (some? (ast/parse+validate {"find" ["?s"]
                                    "where" [["token-layer" "?w" {"parent-token-layer" "?s" "name" "words"}]]}))))
  (testing "a scalar slot reference stays a literal string (not var-ized)"
    (let [p (ast/parse {"find" ["?tl"] "where" [["token-layer" "?tl" {"text-layer" "Transcription"}]]})]
      (is (= "Transcription" (get-in (first (:where p)) [2 :text-layer])))))
  (testing "text-layer is a queryable kind with a name filter"
    (is (some? (ast/parse+validate {"find" ["?x"] "where" [["text-layer" "?x" {"name" "T"}]]}))))
  (testing "kind conflict: a var used as two different layer kinds is a 400"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?x"]
                                              "where" [["span-layer" "?x" {"token-layer" "?x"}]]})))))
  (testing "unknown slot for a kind is a 400 (span-layer has no text-layer slot)"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?sl"] "where" [["span-layer" "?sl" {"text-layer" "?x"}]]})))))
  (testing "a list slot value (no alternation) is a 400"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?tl"] "where" [["token-layer" "?tl" {"text-layer" ["a" "b"]}]]})))))
  (testing "a map slot value (no regex / value-var) is a 400"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?tl"] "where" [["token-layer" "?tl" {"text-layer" {"regex" "x"}}]]})))))
  (testing "a dotted name in a slot var position is a 400 (slots bind, paths don't)"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?tl"] "where" [["token-layer" "?tl" {"text-layer" "?x.name"}]]}))))))

(deftest malformed-input-400-not-500
  ;; edge-hunt: each of these used to throw an uncaught error (-> opaque 500) or slip
  ;; through validation; all must be a clean 400.
  (testing "a map predicate term (not a var/field-path/literal) is rejected"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"]
                                              "where" [["span" "?s" {"layer" "p" "value" {"var" "?v"}}]
                                                       ["=" "?v" {"a" 1}]]})))))
  (testing "a value-var or regex map on a layer clause's :name is rejected"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "?sl"}]
                                                                     ["span-layer" "?sl" {"name" {"var" "?v"}}]]})))))
  (testing "the removed :alias constraint key is now rejected as unknown"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "?sl"}]
                                                                     ["span-layer" "?sl" {"alias" "pos"}]]})))))
  (testing "a non-map :metadata value is rejected (not a parse-time crash)"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p" "metadata" "foo"}]]}))))
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p" "metadata" 7}]]})))))
  (testing "a non-list :return :group / :aggregates is rejected"
    (is (= 400 (code-of #(ast/parse+validate {"where" [["span" "?s" {"layer" "p"}]]
                                              "return" {"group" 5 "aggregates" [["count"]]}}))))
    (is (= 400 (code-of #(ast/parse+validate {"where" [["span" "?s" {"layer" "p"}]]
                                              "return" {"group" [] "aggregates" 5}})))))
  (testing "scope by project name (:projects) is rejected; an unknown scope key is rejected"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}]] "scope" {"projects" ["P"]}}))))
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}]] "scope" {"projetcs" ["P"]}})))))
  (testing "a non-list :scope :project-ids is rejected"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}]] "scope" {"project-ids" 5}}))))))

(deftest empty-scope-project-ids-is-rejected
  (testing "an empty :project-ids list is a 400, not a silent widening to every readable project"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"]
                                              "where" [["span" "?s" {"layer" "p"}]]
                                              "scope" {"project-ids" []}})))))
  (testing "omitting :scope entirely still means every readable project"
    (is (nil? (:scope (ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}]]}))))))

(deftest related-arity-error-reports-its-message
  (testing "a non-var :related* argument is a 400 carrying the written message"
    (let [e (try (ast/parse+validate {"find" ["?a"]
                                      "where" [["span" "?a" {"layer" "p"}]
                                               ["related*" "?a" "notavar" {"layer" "dep"}]]})
                 (catch clojure.lang.ExceptionInfo ex ex))]
      (is (instance? clojure.lang.ExceptionInfo e) "not a ClassCastException from err!'s merge")
      (is (= 400 (:code (ex-data e))))
      (is (re-find #"two span variables" (ex-message e))
          "the author reads what was written, not \"Internal query error\""))))

(deftest attr-predicate-ops
  ;; the Datalog-style `~` (regex) and `in` (membership) ops + reference dot-paths
  (testing "~ / in / reference paths on bound vars validate"
    (is (some? (ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}] ["~" "?s.value" "^N"]]}))
        "bare-string regex")
    (is (some? (ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}] ["~" "?s.value" {"regex" "^n" "flags" "i"}]]}))
        "regex spec + flags")
    (is (some? (ast/parse+validate {"find" ["?t"] "where" [["token" "?t" {"layer" "w"}] ["~" "?t.value" "^a"]]}))
        "~ on a token surface")
    (is (some? (ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}] ["~" "?s.metadata.k" "x"]]}))
        "~ on metadata")
    (is (some? (ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}] ["in" "?s.value" ["NOUN" "PROPN"]]]}))
        "in alternation")
    (is (some? (ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "?sl"}] ["span-layer" "?sl" {}]
                                                           ["=" "?s.layer" "?sl"]]}))
        "?s.layer join to a layer var")
    (is (some? (ast/parse+validate {"find" ["?sp"] "where" [["relation" "?r" {"layer" "dep"}] ["span" "?sp" {"layer" "p"}]
                                                            ["=" "?r.source" "?sp"]]}))
        "?r.source join to a span var"))
  (testing "the regex op parses to the keyword named \"~\", with the LHS a field-ref"
    (let [clause (last (:where (ast/parse {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}] ["~" "?s.value" "^N"]]})))]
      (is (= (keyword "~") (first clause)))
      (is (clauses/field-ref? (second clause)))
      (is (= {:regex "^N"} (nth clause 2)) "bare string normalized to a regex spec")))
  (testing "~ requires a TEXT field on the left (numeric/opaque/reference rejected)"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?t"] "where" [["token" "?t" {"layer" "w"}] ["~" "?t.begin" "1"]]}))))
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}] ["~" "?s.id" "x"]]}))))
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}] ["~" "?s.layer" "x"]]})))))
  (testing "~ requires a field-ref LHS and a regex RHS"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}] ["~" "?s" "x"]]})))
        "a bare var LHS is rejected")
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}] ["~" "?s.value" 5]]})))
        "a non-string/non-regex-map RHS is rejected")
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}] ["~" "?s.value" {"regex" "("}]]})))
        "an invalid regex is a 400 at validation"))
  (testing "in requires a non-empty list of literals"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}] ["in" "?s.value" []]]}))))
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}] ["in" "?s.value" [{"a" 1}]]]}))))
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}] ["in" "NOUN" ["x"]]]})))
        "a literal LHS is rejected"))
  (testing "~ / in reject extra arguments (not silently dropped)"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}] ["~" "?s.value" "x" "y"]]}))))
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}] ["in" "?s.value" ["x"] ["y"]]]})))))
  (testing "G4: a name literal against a reference field is a loud 400 (= and in)"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}] ["=" "?s.layer" "pos"]]}))))
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?r"] "where" [["relation" "?r" {"layer" "dep"}] ["!=" "?r.source" "span"]]}))))
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}] ["in" "?s.layer" ["pos"]]]}))))
    (is (some? (ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}]
                                                           ["=" "?s.layer" "11111111-1111-1111-1111-111111111111"]]}))
        "a UUID literal IS accepted (no resolution, scope confines results)"))
  (testing "G4: a wrong-KIND variable against a reference field is a loud 400 (parity with the map form)"
    ;; ?s.layer targets a span-layer; comparing to a span var would silently never match
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}] ["span" "?sp" {"layer" "q"}]
                                                                     ["=" "?s.layer" "?sp"]]}))))
    ;; ?r.source targets a span; comparing to a token var is rejected
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?r"] "where" [["relation" "?r" {"layer" "dep"}] ["token" "?t" {"layer" "w"}]
                                                                     ["=" "?r.source" "?t"]]}))))
    ;; the right kinds are accepted: ?s.layer = a span-layer var, ?r.source = a span var
    (is (some? (ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "?sl"}] ["span-layer" "?sl" {}]
                                                           ["=" "?s.layer" "?sl"]]})))
    (is (some? (ast/parse+validate {"find" ["?r"] "where" [["relation" "?r" {"layer" "dep"}] ["span" "?sp" {"layer" "p"}]
                                                           ["=" "?r.source" "?sp"]]}))))
  (testing "ordering ops on a reference field are rejected"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "?sl"}] ["span-layer" "?sl" {}]
                                                                     ["<" "?s.layer" "?sl"]]})))))
  (testing "a predicate inside :not may use what the :not or the query outside it binds, under the same checks"
    (let [code (fn [& negated] (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}]
                                                                                     (into [:not] negated)]})))]
      (doseq [fine [[["~" "?s.value" "x"]]
                    [["in" "?s.value" ["x"]]]
                    [["!=" "?o" "?s"] ["span" "?o" {"layer" "p"}]]
                    [["span" "?o" {"layer" "p"}] [:not ["=" "?o.value" "?s.value"]]]]]
        (is (not= 400 (apply code fine)) (pr-str fine)))
      (doseq [refused [[["!=" "?s" "?nowhere"]]
                       [["=" "?nowhere.value" "x"]]
                       [["<" "?s" "?o"] ["span" "?o" {"layer" "p"}]]
                       [["~" "?s.id" "x"]]
                       [["in" "?s" ["NOUN"]]]
                       ;; bound in a sibling :not alone
                       [[:not ["span" "?o" {"layer" "p"}]] ["!=" "?s" "?o"]]]]
        (is (= 400 (apply code refused)) (pr-str refused)))))
  (testing "a reference field on the wrong kind is an unknown-field 400 (document has no layer)"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?d"] "where" [["document" "?d" {}] ["=" "?d.layer" "?x"]]})))))
  (testing "the regex op does not alias a typed word (\"match\" is an unknown clause head)"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?s"] "where" [["span" "?s" {"layer" "p"}] ["match" "?s.value" "x"]]}))))))

;; ---------------------------------------------------------------------------
;; :link — a vocab link as an entity (its metadata, document, item, tokens)
;; ---------------------------------------------------------------------------

(deftest link-clauses-infer-kinds
  (testing ":link binds a link; :link-token / :link-item bind token / vocab"
    (let [k (::ast/var-kinds
             (ast/parse+validate
              {"find" ["?l"]
               "where" [["link" "?l" {"metadata" {"prov" "inferred"}}]
                        ["link-token" "?l" "?t"] ["link-item" "?l" "?v"]]}))]
      (is (= :link (k (symbol "?l"))))
      (is (= :token (k (symbol "?t"))))
      (is (= :vocab (k (symbol "?v"))))))
  (testing "an inline :item var is a vocab var, and a dotted ?l.item compares to one"
    (let [checked (ast/parse+validate
                   {"find" ["?l"]
                    "where" [["link" "?l" {"item" "?v"}] ["vocab" "?v" {"form" "x"}]
                             ["=" "?l.item" "?v"]]})]
      (is (= :vocab ((::ast/var-kinds checked) (symbol "?v"))))
      (is (= (symbol "?v") (get-in checked [:where 0 2 :item])) "the item slot is var-ized at parse")))
  (testing "an item id, or a list of ids, is a literal constraint"
    (is (map? (ast/parse+validate
               {"find" ["?l"] "where" [["link" "?l" {"item" "5b7ce985-1111-4222-8333-6d1186cbd822"}]]})))
    (is (map? (ast/parse+validate
               {"find" ["?l"] "where" [["link" "?l" {"item" ["5b7ce985-1111-4222-8333-6d1186cbd822"
                                                             "5b7ce985-1111-4222-8333-6d1186cbd823"]}]]}))))
  (testing "author errors are 400s"
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?l"] "where" [["link" "?l" {"layer" "x"}]]})))
        "a link has no layer")
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?l"] "where" [["link" "?l" {"item" "Kemal"}]]})))
        "an item is referenced by id or variable, never by form")
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?l"] "where" [["link" "?l" {}] ["span" "?s" {}] ["link-token" "?l" "?s"]]})))
        "link-token needs a token")
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?l"] "where" [["link" "?l" {}] ["token" "?t" {}] ["=" "?l.item" "?t"]]})))
        "?l.item compares to a vocab variable, not a token")
    (is (= 400 (code-of #(ast/parse+validate {"find" ["?l"] "where" [["link" "?l" {}] ["<" "?l.item" "x"]]})))
        "a reference has no order")))

(deftest an-id-field-compares-to-an-id
  (let [u "00000000-0000-0000-0000-000000000001"
        try-pred (fn [clauses pred] (code-of #(ast/parse+validate {"find" [(second (first clauses))]
                                                                   "where" (conj clauses pred)})))
        span [["span" "?s" {}]]
        doc [["document" "?d" {}]]
        layer [["span-layer" "?sl" {}]]]
    (testing "a name is refused, not compared with an id it never equals"
      (doseq [[clauses pred] [[span ["=" "?s.doc" "Text 3"]]
                              [span ["=" "Text 3" "?s.doc"]]
                              [span ["!=" "?s.doc" "Text 3"]]
                              [span ["in" "?s.doc" [u "Text 3"]]]
                              [span ["not" ["span" "?s" {}] ["=" "?s.doc" "Text 3"]]]
                              [doc ["=" "?d.id" "Text 3"]]
                              [layer ["=" "?sl.id" "pos"]]
                              [layer ["in" "?sl.id" ["pos"]]]]]
        (is (= 400 (try-pred clauses pred)) (pr-str pred))))
    (testing "ids, variables and other fields are not"
      (doseq [[clauses pred] [[span ["=" "?s.doc" u]]
                              [span ["in" "?s.doc" [u]]]
                              [(into span doc) ["=" "?s.doc" "?d"]]
                              [(into span doc) ["=" "?s.doc" "?d.id"]]
                              [span ["=" "?s.id" "?s.metadata.parent"]]
                              [doc ["=" "?d.name" "Text 3"]]
                              [layer ["=" "?sl.name" "pos"]]]]
        (is (= ::no-throw (try-pred clauses pred)) (pr-str pred))))
    (testing "the refusal says how to match a document by name"
      (is (re-find #"\"document\"" (try (ast/parse+validate {"find" ["?s"] "where" (conj span ["=" "?s.doc" "Text 3"])})
                                        (catch clojure.lang.ExceptionInfo e (ex-message e))))))))

(deftest a-seq-with-too-many-alternatives-is-refused-before-they-are-built
  (let [gap ["rep" 0 16 ["token" {}]]
        q {"find" ["?a"] "where" [["seq" {"layer" "w"} ["token" {} "as" "?a"] gap gap gap gap]]}]
    (with-redefs-fn {#'desugar/cartesian (fn [_] (throw (AssertionError. "the alternatives were built")))}
      #(let [e (try (ast/expand q) (catch clojure.lang.ExceptionInfo e e))]
         (is (= 400 (:code (ex-data e))))
         (is (re-find #"more than 128 branches" (ex-message e)))))))

(deftest a-constraint-holds-a-literal-never-a-keyword-or-a-symbol
  ;; HoneySQL writes a keyword or a symbol into the statement as SQL, so one
  ;; that reached the compiler read whatever its author named.
  (doseq [v [:d.name (keyword "'d_1.name) UNION SELECT id FROM documents WHERE (1=1") :%lower.d_1.name 'd_1.name #{:a}]
          clause [["document" "?x" {"name" v}]
                  ["vocab" "?x" {"form" v}]
                  ["text" "?x" {"body" v}]
                  ["token" "?x" {"begin" v}]
                  ["token" "?x" {"value" v}]
                  ["not" ["token" "?x" {"end" v}]]]]
    (let [e (try (ast/expand {"find" ["?y"] "where" [["document" "?y"] clause]})
                 (catch clojure.lang.ExceptionInfo e e))]
      (is (= 400 (:code (ex-data e))) (pr-str clause)))))
