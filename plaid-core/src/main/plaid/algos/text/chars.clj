(ns plaid.algos.text.chars
  "What the text rules read a code point as: whitespace, a line break,
  punctuation or a symbol (from the tables the apps read), a combining mark,
  a letter of a word, and what a project's ignored-tokens rule makes of it."
  (:require [clojure.java.io :as io]
            [clojure.string :as str]))

(defn cps->str
  "The string of the code points `cps`."
  [cps]
  (let [sb (StringBuilder.)]
    (doseq [c cps] (.appendCodePoint sb (int c)))
    (.toString sb)))

(defn combining-mark?
  "A code point of Unicode category Mn, Mc or Me: a mark that belongs to the
  letter before it."
  [c]
  (let [t (Character/getType (int c))]
    (or (= t Character/NON_SPACING_MARK)
        (= t Character/COMBINING_SPACING_MARK)
        (= t Character/ENCLOSING_MARK))))

(defn leading-marks
  "How many code points at the start of `s` are combining marks."
  [^String s]
  (let [cps (.toArray (.codePoints s))]
    (loop [i 0]
      (if (and (< i (alength cps)) (combining-mark? (aget cps i))) (recur (inc i)) i))))

(defn space?
  "Whether code point `c` separates words, as the apps' tokenizers take it
  (JavaScript's `\\s` and U+0085, NEL): Java's whitespace, and also the
  no-break spaces (U+00A0, U+2007, U+202F) and U+FEFF, which Java counts as
  letters, and NEL, a line break that neither Java nor JavaScript counts as
  whitespace (REV6-TEXT-3, REV8-CORE-4), but not the information separators
  (U+001C to U+001F), which only Java counts."
  [c]
  (let [c (int c)]
    (and (not (<= 0x1C c 0x1F))
         (or (Character/isWhitespace c) (Character/isSpaceChar c) (= c 0xFEFF) (= c 0x85)))))

(defn line-break?
  "Whether code point `c` ends a line."
  [c]
  (contains? #{0x0A 0x0D 0x85 0x2028 0x2029} (int c)))

(def ^:private invisible-only
  "A string with no visible character: only Unicode White_Space, control
  (Cc) and format (Cf) characters, and the other Default_Ignorable_Code_Point
  characters, which Java offers no property for and are listed from Unicode's
  DerivedCoreProperties: the combining grapheme joiner, the Hangul fillers,
  the Khmer inherent vowels, the Mongolian and other variation selectors, and
  the reserved default-ignorables (U+2065, U+FFF0 to U+FFF8, U+E0000 to
  U+E0FFF, which also holds the tag characters). Less the prepended
  concatenation marks, which are Cf but drawn and so not default-ignorable:
  U+0600 to U+0605, U+06DD, U+070F, U+0890, U+0891, U+08E2, U+110BD and
  U+110CD. A name of one of those alone is visible."
  #"[\p{IsWhite_Space}\p{Cc}\p{Cf}\x{034F}\x{115F}\x{1160}\x{17B4}\x{17B5}\x{180B}-\x{180D}\x{180F}\x{2065}\x{3164}\x{FE00}-\x{FE0F}\x{FFA0}\x{FFF0}-\x{FFF8}\x{E0000}-\x{E0FFF}&&[^\x{0600}-\x{0605}\x{06DD}\x{070F}\x{0890}\x{0891}\x{08E2}\x{110BD}\x{110CD}]]*")

(defn visible?
  "True when `s` holds at least one character that is not whitespace, a
  control or format character or another default-ignorable code point (see
  `invisible-only`): the one test of a name that must not be blank, and of a
  run of text that Tokenize new text makes a word of."
  [^String s]
  (not (re-matches invisible-only s)))

;; Punctuation and symbols (Unicode P and S less the tone letters and the
;; skin-tone modifiers, which are letters), pictographs and the built-in
;; tokenizer's break class, read from the table igt and plaid-client-py read
;; (`resources/punctuation_classes.txt`, written by plaid-igt's
;; `tools/punctuationClasses.mjs` with plaid-convert's
;; `src/ui/domain/punctuationClasses.js`),
;; and the scripts written without spaces (`resources/spaceless_scripts.txt`,
;; plaid-igt's `tools/spacelessScripts.mjs`), never from Java's own Unicode
;; tables, which are a version behind igt's (Java 21 has Unicode 15, the
;; tables 16).
(def punct-classes
  "`{\"punct\" ranges \"picto\" ranges \"break\" ranges \"letters\" ranges \"spaceless\" ranges}`,
  each an int array of inclusive `[first last]` code-point pairs in order."
  (into {}
        (for [file ["punctuation_classes.txt" "spaceless_scripts.txt"]
              line (with-open [r (io/reader (io/resource file) :encoding "UTF-8")] (vec (line-seq r)))
              :when (not (or (str/blank? line) (str/starts-with? line "#")))]
          (let [[k & ranges] (str/split (str/trim line) #" +")]
            [k (int-array (mapcat (fn [r]
                                    (let [[a b] (map #(Integer/parseInt % 16) (str/split r #"-"))]
                                      [a (or b a)]))
                                  ranges))]))))

(defn in-ranges?
  "Whether code point `c` lies in `ranges`, an int array of inclusive
  `[first last]` pairs in order."
  [^ints ranges c]
  (let [c (int c)]
    (loop [lo 0 hi (quot (alength ranges) 2)]
      (if (< lo hi)
        (let [m (quot (+ lo hi) 2)]
          (cond (< c (aget ranges (* 2 m))) (recur lo m)
                (> c (aget ranges (inc (* 2 m)))) (recur (inc m) hi)
                :else true))
        false))))

(defn punct?
  "Whether code point `c` is punctuation to the text rules: a character
  the ignore rule skips (plaid-ui `isIgnoredCharacter`), Unicode
  punctuation or a symbol, but not a tone letter or a skin-tone modifier
  (the table's `letters`, left out of its `punct`), not a pictograph, not
  U+2205, the zero morph, and not one `letter-like` holds, the code points
  the project's rule calls letters (see `ignored-rule`). Typed right after it,
  with no whitespace, text goes to the sentence after (see
  `typed-to-next?`), and a word token made only of it takes no text typed
  against it (see `apply-plain-gaps`)."
  [letter-like c]
  (let [c (int c)]
    (and (in-ranges? (punct-classes "punct") c)
         (not (in-ranges? (punct-classes "picto") c))
         (not= c 0x2205)
         (not (letter-like c)))))

(defn punct-only?
  "Whether token `t` over code points `o` is made only of punctuation (see
  `punct?`), `letter-like` read as letters."
  [^ints o letter-like {:token/keys [begin end]}]
  (let [ll (or letter-like #{})]
    (every? #(punct? ll (aget o %)) (range begin end))))

(defn- single-code-points
  "The code points of the entries of `xs` that are one code point long."
  [xs]
  (into #{} (keep (fn [x] (when (and (string? x) (= 1 (.codePointCount ^String x 0 (count x))))
                            (.codePointAt ^String x 0))))
        xs))

(defn ignored-rule
  "A token layer's ignored-tokens rule, read from its parsed `config` at
  `config.plaid.ignoredTokens` (the only reader of that key in core), as
  `{:letter-like :break? :ignored-word?}`:
  - `:letter-like`: the code points the rule calls letters, which are then
    no punctuation to the text rules (see `punct?`), as a set or a
    predicate of code points. Under the punctuation rule
    (`unicodePunctuation`) each exception of one code point, an exception
    longer than that matching nothing (plaid-igt `isLetterLike`). Under an
    explicit list (`blacklist`) every punctuation character but the entries
    of one code point, since the built-in tokenizer breaks a word only at
    those and reads the rest as letters (plaid-ui
    `shouldTokenizeCharacter`), so an empty list makes every one a letter.
    Under no rule, none.
  - `:break?`: whether a code point ends a word to the built-in tokenizer
    (plaid-ui `shouldTokenizeCharacter`): the break class less the
    letter-like characters under the punctuation rule, the entries of an
    explicit list that are punctuation (of the break class or `punct?`), and
    the break class under no rule. A letter an explicit list names ignores
    the word that is that letter, and cuts no word that holds it.
  - `:ignored-word?`: whether a word spelled with the given code points is
    one the rule ignores (plaid-ui `isTokenIgnored`): under the punctuation
    rule, all of it punctuation to the text rules (see `punct?`), and under
    an explicit list, an entry of it. Under no rule, none is.
  - `:kept-out?`: whether a code point typed against a word's edge stays
    out of the word (see `apply-plain-gaps`): one the rule has the built-in
    tokenizer leave out of a word, so `:break?` under a rule, and nil under
    no rule, which leaves nothing out.
  A rule of another type, or one that is no object, is no rule."
  [config]
  (let [rule (get-in config ["plaid" "ignoredTokens"])
        type (when (map? rule) (get rule "type"))
        entries (fn [k] (when (sequential? (get rule k)) (get rule k)))
        break-class? (fn [c] (in-ranges? (punct-classes "break") c))]
    (case type
      "unicodePunctuation"
      (let [letter-like (single-code-points (entries "whitelist"))
            break? (fn [c] (and (break-class? c) (not (contains? letter-like (int c)))))]
        {:letter-like letter-like
         :break? break?
         :ignored-word? (fn [cps] (every? (partial punct? letter-like) cps))
         :kept-out? break?})
      "blacklist"
      (let [listed (single-code-points (entries "blacklist"))
            words (set (filter string? (entries "blacklist")))
            break? (fn [c] (and (contains? listed (int c))
                                (or (break-class? c) (punct? #{} c))))]
        {:letter-like (fn [c] (and (in-ranges? (punct-classes "punct") c) (not (contains? listed (int c)))))
         :break? break?
         :ignored-word? (fn [cps] (contains? words (String. (int-array cps) 0 (count cps))))
         :kept-out? break?})
      {:letter-like #{}
       :break? break-class?
       :ignored-word? (constantly false)
       :kept-out? nil})))
