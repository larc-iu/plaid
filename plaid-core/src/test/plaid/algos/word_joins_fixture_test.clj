(ns plaid.algos.word-joins-fixture-test
  "The cases plaid-ui's `joinedWords` is held to, which counts what a save's
  joins lose before it is sent, are what the save does."
  (:require [clojure.data.json :as json]
            [clojure.java.io :as io]
            [clojure.test :refer [deftest is]]
            [plaid.algos.text :as ta]))

(deftest the-shared-cases-are-what-a-save-joins
  (let [cases (json/read-str (slurp (io/file "../plaid-client-js/test/fixtures/word-joins.json")))]
    (is (< 50 (count (filter #(seq (get % "joins")) cases))))
    (doseq [{:strs [body words sentences ignored gaps joins] :as c} cases]
      (let [token (fn [layer i [b e]] {:token/id [layer i] :token/layer layer :token/begin b :token/end e})
            tokens (concat (map-indexed (partial token :s) sentences) (map-indexed (partial token :w) words))
            roles (ta/layer-roles [(ta/layer-of :s "partitioning" nil nil)
                                   (ta/layer-of :w "non-overlapping" :s {"plaid" {"splitOnSpace" true "ignoredTokens" ignored}})])
            gaps (map (fn [{:strs [start end value]}] {:start start :end end :value value}) gaps)
            taken (ta/plain-edit-gaps body (ta/gap-ops gaps) (ta/word-extents tokens roles))]
        (is (= joins (map (fn [{:keys [into gone]}] (map second (cons into gone)))
                          (:joins (ta/apply-plain-gaps body tokens taken roles))))
            (pr-str c))))))
