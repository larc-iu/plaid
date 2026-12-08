(ns plaid.sql.metadata-key-chars-test
  "What `valid-metadata-key?` accepts and refuses, character by character.
  Its control character test converted each character through reflection,
  about 15 microseconds a character of every key written (PERF-WRITE C2).
  The faster test must accept and refuse exactly what the old one did, so the
  old one is kept here and both are run over every UTF-16 unit."
  (:require [clojure.string :as str]
            [clojure.test :refer [deftest is testing]]
            [plaid.sql.metadata :as md]
            [plaid.util.storable-text :as storable]))

(defn- old-control-char?
  "The test as it was before 2026-12-08, reflection and all."
  [c]
  (let [code (long (.charValue ^Character c))]
    (or (<= code 0x1F)
        (= code 0x7F))))

(defn- old-valid-metadata-key?
  "`valid-metadata-key?` as it was before 2026-12-08."
  [k]
  (let [s (cond
            (keyword? k) (name k)
            (string? k) k
            :else (str k))]
    (and (not (str/blank? s))
         (<= (count s) md/max-metadata-key-length)
         (not-any? old-control-char? s)
         (nil? (storable/problem s)))))

(defn- ch [code] (str (char code)))

(deftest each-kind-of-character
  (doseq [[label key valid?]
          [["letters" "provConfirmed" true]
           ["NUL" (str "a" (ch 0) "b") false]
           ["a C0 control" (str "a" (ch 7) "b") false]
           ["a tab" "a\tb" false]
           ["a newline" "a\nb" false]
           ["U+001F, the last C0 control" (str "a" (ch 0x1F) "b") false]
           ["a space inside" "a b" true]
           ["DEL" (str "a" (ch 0x7F) "b") false]
           ["U+0080, the first C1 control" (str "a" (ch 0x80) "b") true]
           ["NEL, a C1 control" (str "a" (ch 0x85) "b") true]
           ["U+009F, the last C1 control" (str "a" (ch 0x9F) "b") true]
           ["a key that is only a C1 control" (ch 0x85) true]
           ["a no-break space inside" (str "a" (ch 0xA0) "b") true]
           ["an em space alone" (ch 0x2003) false]
           ["a line separator alone" (ch 0x2028) false]
           ["a line separator inside" (str "a" (ch 0x2028) "b") true]
           ["a lone high surrogate" (str "a" (ch 0xD800) "b") false]
           ["a lone low surrogate" (str "a" (ch 0xDC00) "b") false]
           ["a surrogate pair the wrong way round" (str "a" (ch 0xDC00) (ch 0xD800) "b") false]
           ["an astral character" "a\uD83D\uDE00b" true]
           ["an astral character alone" "\uD83D\uDE00" true]
           ["U+FFFF" (str "a" (ch 0xFFFF) "b") true]
           ["a BOM" (str (ch 0xFEFF) "a") true]
           ["empty" "" false]
           ["spaces" "   " false]
           ["200 units" (apply str (repeat 200 "k")) true]
           ["201 units" (apply str (repeat 201 "k")) false]
           ["100 astral characters, 200 units" (apply str (repeat 100 "\uD83D\uDE00")) true]
           ["a keyword" :provSource true]]]
    (testing label
      (is (= valid? (md/valid-metadata-key? key)))
      (is (= (old-valid-metadata-key? key) (md/valid-metadata-key? key))))))

(deftest every-utf-16-unit-as-before
  (testing "each unit alone, between letters, and at each end"
    (let [differ (vec (for [code (range 0x10000)
                            :let [c (ch code)]
                            k [c (str "a" c "b") (str c "a") (str "a" c)]
                            :when (not= (old-valid-metadata-key? k) (md/valid-metadata-key? k))]
                        [code k]))]
      (is (= [] differ))))
  (testing "a high surrogate before each low surrogate, and the other way round"
    (let [highs [0xD800 0xD83D 0xDBFF]
          differ (vec (for [hi highs
                            lo (range 0xDC00 0xE000)
                            k [(str "a" (ch hi) (ch lo) "b") (str "a" (ch lo) (ch hi) "b")]
                            :when (not= (old-valid-metadata-key? k) (md/valid-metadata-key? k))]
                        k))]
      (is (= [] differ)))))
