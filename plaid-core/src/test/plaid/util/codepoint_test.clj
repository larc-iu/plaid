(ns plaid.util.codepoint-test
  (:require [clojure.test :refer [deftest is]]
            [plaid.util.codepoint :as cp]))

(deftest slicer-cuts-by-code-point
  (doseq [[body from-1-to-3] [["abcd" "bc"] ["a𐍈😀d" "𐍈😀"]]
          :let [cut (cp/slicer body)]]
    (is (= from-1-to-3 (cut 1 3) (cp/cp-subs body 1 3)))
    (is (= "" (cut 2 2)) "zero-width")
    (is (= body (cut 0 4) (cut 0 9)) "an end past the text is the text's end")
    (is (= "" (cut 7 9)) "nothing past the text")
    (is (= from-1-to-3 (cut 3 1)) "an end before the begin, as SQLite's substr"))
  (is (= "" ((cp/slicer "") 0 1))))
