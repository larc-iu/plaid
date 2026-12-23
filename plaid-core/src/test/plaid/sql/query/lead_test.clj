(ns plaid.sql.query.lead-test
  "Which exact span values a containment pattern is held from starting at
  (`plaid.sql.query.lead`), and that holding them, with the two-sided bound
  `within` compiles to, never changes an answer: over random documents, a
  broad set of shapes answers what it answers with neither."
  (:require [clojure.string :as str]
            [clojure.test :refer [deftest is testing use-fixtures]]
            [plaid.fixtures :refer [with-db with-mount-states with-clean-db
                                    with-rest-handler with-admin db admin-request]]
            [plaid.test-helpers :as h :refer [id]]
            [plaid.query.ast :as ast]
            [plaid.query.clauses :as clauses]
            [plaid.sql.common :as psc]
            [plaid.sql.query.compile :as qc]
            [plaid.sql.query.exec :as qe]
            [plaid.sql.query.lead :as lead]
            [plaid.sql.query.resolve :as qr]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin)
(use-fixtures :each with-clean-db)

;; --- which spans are held --------------------------------------------------

(defn- glossed [g t v] [[:span g {:layer "g" :value v}] [:covers g t] [:token t {:layer "m"}]])
(def ^:private sentence [:token '?s {:layer "s"}])
(defn- rows [m] (fn [[_ v]] (m v)))

(deftest the-rarest-part-leads
  (let [where (concat (glossed '?a '?ta "A") (glossed '?b '?tb "B") (glossed '?c '?tc "C")
                      [sentence [:within '?ta '?s] [:within '?tb '?s] [:first-in '?tc '?s]])]
    (is (= '#{?a ?c} (lead/held-spans where nil (rows '{?a 300 ?b 4 ?c 90}))))
    (testing "the first of them when the counts are equal or unknown"
      (is (= '#{?b ?c} (lead/held-spans where nil (rows '{?a 10 ?b 10 ?c 10}))))
      (is (= '#{?b ?c} (lead/held-spans where nil (constantly nil)))))))

(deftest parts-joined-by-more-than-containment-are-left-to-the-planner
  (testing "a relation between the two spans' tokens"
    (is (= #{} (lead/held-spans (concat (glossed '?a '?ta "A") (glossed '?b '?tb "B")
                                        [[:relation '?r {:source '?a :target '?b}]
                                         sentence [:within '?ta '?s] [:within '?tb '?s]])
                                nil (constantly nil)))))
  (testing "no containment at all"
    (is (= #{} (lead/held-spans (concat (glossed '?a '?ta "A") (glossed '?b '?tb "B") [[:precedes* '?ta '?tb]])
                                nil (constantly nil)))))
  (testing "a shared document or layer does not join two parts"
    (is (= '#{?b} (lead/held-spans
                   (concat (glossed '?a '?ta "A") (glossed '?b '?tb "B")
                           [[:token '?ta {:doc {:var '?d} :layer '?l}] [:token '?tb {:doc {:var '?d} :layer '?l}]
                            sentence [:within '?ta '?s] [:within '?tb '?s]])
                   nil (constantly nil))))))

(deftest inside-a-not-what-is-contained-is-held
  (let [body (concat (glossed '?p '?x "A") [[:within '?x '?s]])]
    (is (= '#{?p} (lead/held-spans body '#{?s} (constantly nil))))
    (testing "but not the value of a container of the outer token"
      (is (= #{} (lead/held-spans (concat (glossed '?p '?w "A") [[:within '?t '?w]]) '#{?t} (constantly nil)))))
    (testing "nor a pattern not tied to the outer row, which has a part of its own to start from"
      (is (= #{} (lead/held-spans body '#{?other} (constantly nil)))))))

(deftest a-not-the-hints-would-slow-down-goes-without-them
  (let [body (concat (glossed '?p '?x "A") [[:within '?x '?s]])
        n (fn [k] (rows {'?p k}))]
    (testing "one containment, and a value few spans have"
      (is (lead/unhinted-not? body '#{?s} (n 0)))
      (is (lead/unhinted-not? body '#{?s} (n 4)))
      (is (not (lead/unhinted-not? body '#{?s} (n 5))))
      (is (not (lead/unhinted-not? body '#{?s} (constantly nil))) "an unknown count is not a small one")
      (is (not (lead/unhinted-not? (concat (glossed '?p '?x {:regex "A"}) [[:within '?x '?s]]) '#{?s} (n 0))))
      (is (not (lead/unhinted-not? (conj body [:within '?s '?w]) '#{?s} (n 0))) "two containments"))
    (testing "a part joined to nothing else"
      (is (lead/unhinted-not? [[:overlaps '?a '?b] [:within '?m '?n]] '#{?a} (constantly nil)))
      (is (not (lead/unhinted-not? [[:overlaps '?a '?b] [:covers '?b '?m] [:within '?m '?n]] '#{?a} (constantly nil))))
      (is (not (lead/unhinted-not? [[:overlaps '?a '?b] [:within '?m '?n] [:not [:covers '?b '?m]]] '#{?a} (constantly nil)))
          "a nested not joins what it names")
      (is (not (lead/unhinted-not? [[:within '?m '?n]] '#{?a} (constantly nil))) "nor when the whole body is one"))))

(deftest parts-told-by-a-regex-alone-are-read-in-turn
  (let [rx (fn [g t] (glossed g t {:regex "x"}))
        in-s [sentence [:within '?ta '?s] [:first-in '?tb '?s]]
        where (concat (rx '?a '?ta) (rx '?b '?tb) in-s)]
    (is (= '[[?ta ?a] [?tb ?b]] (lead/regex-parts where)))
    (testing "what is said of the container, of the order or in a not changes nothing"
      (is (= '[[?ta ?a] [?tb ?b]]
             (lead/regex-parts (concat where [[:span '?tr {:value "x"}] [:covers '?tr '?s] [:precedes* '?ta '?tb]
                                              [:not [:span '?n {:value "y"}] [:covers '?n '?ta]]])))))
    (testing "a part SQLite may do better to start from leaves the order to it"
      (doseq [[why more] {"an exact value" [[:span '?b {:value "y"}]]
                          "a document" [[:token '?tb {:doc "d"}]]
                          "a layer variable" [[:token '?tb {:layer '?l}]]
                          "metadata" [[:span '?b {:metadata {"k" "v"}}]]
                          "a predicate" [[:!= {clauses/field-key {:var '?a :path ["value"]}} "y"]]
                          "a relation" [[:relation '?r {:source '?a :target '?b}]]
                          "a neighbour" [[:precedes '?ta '?tb]]
                          "a second container" [[:within '?s '?p]]
                          "a span over both" [[:covers '?a '?tb]]
                          "a part with no regex" [[:token '?tc {:layer "m"}] [:within '?tc '?s]]
                          "a later sentence" [[:token '?s2 {:layer "s"}] [:precedes* '?s '?s2]]
                          "a gloss elsewhere in the document" [[:token '?s {:doc {:var '?d}}] [:span '?z {:doc {:var '?d}}]]}]
        (is (nil? (lead/regex-parts (concat where more))) why)))
    (is (nil? (lead/regex-parts (cons [:token '?s {}] (remove #{sentence} where)))) "a container with no layer")
    (is (nil? (lead/regex-parts (concat (rx '?a '?ta) [sentence [:within '?ta '?s]]))) "one part")))

;; two words side by side in a sentence, the first tagged as igt's Search says it
(def ^:private side-by-side
  [[:token '?a {:layer "w"}]
   [:not [:not [:span '?p {:layer "p" :value "n"}] [:covers '?p '?a]]]
   [:token '?b {:layer "w"}]
   [:precedes '?a '?b]
   sentence [:within '?a '?s] [:within '?b '?s]])

(deftest bare-tokens-side-by-side-are-read-from-their-container
  (is (= '[[?a] [?b]] (lead/bare-parts side-by-side nil)))
  (let [before-a [[:token '?c {:layer "w"}] [:within '?c '?s] [:precedes '?c '?a]]]
    (is (= '[[?c] [?a] [?b]] (lead/bare-parts (concat side-by-side before-a) nil)) "whichever clause comes first")
    (is (= '[[?a] [?b] [?c]]
           (lead/bare-parts (concat [[:precedes* '?c '?a] [:token '?c {:layer "w"}] [:within '?c '?s]] side-by-side) nil))
        "two that are neighbours before a third that is not")
    (is (= '[[?a] [?b] [?e] [?c] [?d]]
           (lead/bare-parts (concat [[:precedes '?a '?b] [:precedes '?c '?d] [:precedes '?b '?e]] side-by-side
                                    (mapcat (fn [t] [[:token t {:layer "w"}] [:within t '?s]]) '[?c ?d ?e]))
                            nil))
        "a neighbour of one already read before another pair")
    (is (nil? (lead/bare-parts (concat side-by-side before-a [[:precedes '?b '?c]]) nil)) "nor in a circle"))
  (testing "the document, another token and that they differ change nothing"
    (is (= '[[?a] [?b] [?c]]
           (lead/bare-parts (concat side-by-side
                                    [[:document '?d {:name "d"}] [:= {clauses/field-key {:var '?a :path ["doc"]}} '?d]
                                     [:token '?a {:doc ["d1"]}] [:!= '?a '?b]
                                     [:token '?c {:layer "w"}] [:within '?c '?s] [:precedes* '?b '?c]])
                            nil))))
  (testing "anything else leaves the SQL as it was"
    (doseq [[why more] {"a tag" [[:span '?q {:value "v"}] [:covers '?q '?b]]
                        "a form" [[:token '?b {:value "x"}]]
                        "metadata" [[:token '?b {:metadata {"k" "v"}}]]
                        "a layer variable" [[:token '?b {:layer '?l}]]
                        "a document variable on a token" [[:token '?b {:doc {:var '?d}}]]
                        "a predicate on a place" [[:!= {clauses/field-key {:var '?a :path ["begin"]}} 3]]
                        "a tag on the sentence" [[:span '?q {:value "v"}] [:covers '?q '?s]]
                        "a later sentence" [[:token '?s2 {:layer "s"}] [:precedes* '?s '?s2]]
                        "a second container" [[:within '?s '?t]]
                        "a word in another sentence" [[:token '?c {:layer "w"}] [:token '?s2 {:layer "s"}] [:within '?c '?s2] [:precedes* '?b '?c]]
                        "a word in no order" [[:token '?c {:layer "w"}] [:within '?c '?s]]
                        "a word in no container" [[:token '?c {:layer "w"}] [:precedes '?b '?c]]
                        "the first of the sentence" [[:first-in '?a '?s]]}]
      (is (nil? (lead/bare-parts (concat side-by-side more) nil)) why))
    (is (nil? (lead/bare-parts (remove #{[:precedes '?a '?b]} side-by-side) nil)) "no order at all")
    (is (nil? (lead/bare-parts (cons [:token '?s {}] (remove #{sentence} side-by-side)) nil)) "a container with no layer"))
  (testing "in a not, only where the container alone is bound outside"
    (is (some? (lead/bare-parts side-by-side '#{?s ?z})))
    (is (nil? (lead/bare-parts side-by-side '#{?z})))
    (is (nil? (lead/bare-parts side-by-side '#{?s ?a})))))

;; a word over two others, each through a span of its own
(def ^:private branches
  (concat (for [t '[?tv ?tx ?ty]] [:token t {:layer "w"}])
          (for [[g t] '[[?v ?tv] [?x ?tx] [?y ?ty]]] [:covers g t])
          (for [g '[?v ?x ?y]] [:span g {:layer "g"}])
          [[:relation '?r {:layer "r" :value "obj" :source '?v :target '?x}]
           [:relation '?q {:layer "r" :source '?v :target '?y}]]))

(deftest of-the-tokens-relations-join-one-is-read-from-the-container
  (let [in-s (for [t '[?tv ?tx ?ty]] [:within t '?s])
        where (concat branches [sentence] in-s)]
    (is (= '#{?tx ?ty ?r ?q} (lead/checked-vars where nil)))
    (testing "one whose span has an exact value first"
      (is (= '#{?tv ?tx ?r ?q} (lead/checked-vars (concat where [[:span '?p {:value "NOUN"}] [:covers '?p '?ty]]) nil)))
      (is (= '#{?tx ?ty ?r ?q}
             (lead/checked-vars (concat where [[:span '?p {:value {:regex "N"}}] [:covers '?p '?ty]]) nil))))
    (testing "of each container"
      (is (= '#{?ty ?r ?q} (lead/checked-vars (concat branches '[[:within ?tv ?s] [:within ?tx ?s2] [:within ?ty ?s2]]) nil))))
    (testing "a token no relation joins to them, and a shared value, are left alone"
      (is (= '#{?tx ?ty ?r ?q}
             (lead/checked-vars (concat where [[:token '?tz {:layer "w"}] [:within '?tz '?s] [:precedes* '?tz '?tv]
                                               [:= {clauses/field-key {:var '?tz :path ["value"]}}
                                                {clauses/field-key {:var '?tv :path ["value"]}}]])
                                nil))))
    (testing "a container that is one of a few leads to them all"
      (doseq [[cmap few?] [[{:id "s1"} true] [{:metadata {"sent_id" "a"}} true] [{:metadata {:sent_id {:literal "a"}}} true]
                           [{:metadata {"sent_id" {:regex "a"}}} false] [{:layer "s"} false]]]
        (is (= few? (empty? (lead/checked-vars (concat branches in-s [[:token '?s cmap]]) nil))) (pr-str cmap)))))
  (testing "in a not, none where one of them is bound outside"
    (let [body (concat (rest branches) [[:within '?tx '?s] [:within '?ty '?s]])]
      (is (= '#{?tx ?ty ?r ?q} (lead/checked-vars body '#{?tv ?s})))
      (is (= '#{?ty ?r ?q} (lead/checked-vars body '#{?s})))))
  (testing "nothing without a relation or without a container"
    (is (= #{} (lead/checked-vars branches nil)))
    (is (= #{} (lead/checked-vars [[:token '?t {}] [:covers '?a '?t] sentence [:within '?t '?s]] nil)))))

(deftest only-a-literal-has-an-index-to-be-held-from
  (doseq [[v exact?] {"A" true ["A" "B"] true 3 true nil true
                      {:regex "A"} false {:var '?v} false "a\u0301" false ["A" "a\u0301"] false}]
    (is (= exact? (some? (lead/exact-value [:span '?a {:value v}]))) (pr-str v))))

;; --- the answers -----------------------------------------------------------

(defn- pick [^java.util.Random rnd xs] (nth xs (.nextInt rnd (count xs))))

(defn- build!
  "Three documents of sentences, words and morphemes. A morpheme has its word's
  extent and an order, or a part of it. One of each document is glossed
  \"RARE\". Beside them a layer of tokens of any
  extent, zero-width ones included, which end where others begin."
  [^java.util.Random rnd seed]
  (let [pid (h/create-test-project admin-request (str "Lead " seed))
        txtl (id (h/create-text-layer admin-request pid "text"))
        [S W M X] (mapv #(id (h/create-token-layer admin-request txtl % "any")) ["s" "w" "m" "x"])
        [WP MG XG] (mapv #(id (h/create-span-layer admin-request % "v")) [W M X])
        rel (id (h/create-relation-layer admin-request MG "dep"))]
    (dotimes [i 3]
      (let [doc (h/create-test-document admin-request pid (str "d" i))
            n-s 4 per 3 n (* n-s per)
            glosses (atom [])
            tx (id (h/create-text admin-request txtl doc (str/join (repeat n "abcd "))))
            token! (fn [l b e & [p]] (id (h/create-token admin-request l tx b e p)))
            span! (fn [l t v] (id (h/create-span admin-request l [t] v)))]
        (dotimes [s n-s] (token! S (* 5 per s) (* 5 per (inc s))))
        (dotimes [j n]
          (let [b (* 5 j) w (token! W b (+ b 4))]
            (when (.nextBoolean rnd) (span! WP w (pick rnd ["v" "n"])))
            (when (zero? j) (let [m (token! M b (+ b 1))] (span! MG m "RARE") (span! MG m "A")))
            (let [spans (vec (for [k (range (inc (.nextInt rnd 3)))]
                               (let [m (if (.nextBoolean rnd)
                                         (token! M b (+ b 4) (when (.nextBoolean rnd) k))
                                         (token! M (+ b k) (+ b k 1)))]
                                 (span! MG m (pick rnd ["A" "A" "B" "C" 7])))))]
              (swap! glosses into spans)
              (when (next spans)
                (h/create-relation admin-request rel (first spans) (second spans) "r")))))
        ;; relations over the words and over the sentences, and of a span to itself
        (dotimes [_ 14]
          (h/create-relation admin-request rel (pick rnd @glosses) (pick rnd @glosses) (pick rnd ["r" "q"])))
        (dotimes [_ 10]
          (let [b (.nextInt rnd (* 5 n)) e (min (* 5 n) (+ b (pick rnd [0 0 1 3 8 15])))]
            (span! XG (token! X b e) (pick rnd ["A" "B"]))))))
    (into {} (map (fn [[k v]] [k (str v)])) {:S S :W W :M M :X X :WP WP :MG MG :XG XG :rel rel})))

(defn- shapes [{:keys [S W M X WP MG XG rel]}]
  (let [m (fn [g t v] [["span" g {"layer" MG "value" v}] ["covers" g t] ["token" t {"layer" M}]])
        x (fn [g t v] [["span" g {"layer" XG "value" v}] ["covers" g t] ["token" t {"layer" X}]])
        v-word (fn [w v] [["span" "?p" {"layer" WP "value" v}] ["covers" "?p" w] ["token" w {"layer" W}]])
        s ["token" "?s" {"layer" S}]
        tree (fn [r1 a b r2 c d]
               (concat [["relation" r1 {"layer" rel "source" a "target" b}] ["relation" r2 {"layer" rel "source" c "target" d}]]
                       (mapcat #(vector ["span" % {"layer" MG}] ["covers" % (str "?t" (subs % 1))] ["token" (str "?t" (subs % 1)) {"layer" M}])
                               (distinct [a b c d]))))
        in (fn [a b] ["within" a b])
        q (fn [find & cs] {"find" find "where" (vec (apply concat cs)) "limit" 100000})
        not* (fn [& cs] [(into ["not"] (apply concat cs))])
        pair (fn [op] [["token" "?w" {"layer" W}] ["token" "?x" {"layer" W}] [op "?w" "?x"] (in "?w" "?s") (in "?x" "?s")])
        tagged (fn [w v] (not* (not* [["span" "?p" {"layer" WP "value" v}] ["covers" "?p" w]])))]
    {"two values in a sentence" (q ["?a" "?b" "?s"] (m "?a" "?ta" "A") (m "?b" "?tb" "B") [s (in "?ta" "?s") (in "?tb" "?s")])
     "in order" (q ["?s" "?ta"] (m "?a" "?ta" "A") (m "?b" "?tb" "B") [s (in "?ta" "?s") (in "?tb" "?s") ["precedes*" "?ta" "?tb"]])
     "adjacent" (q ["?s" "?ta"] (m "?a" "?ta" "A") (m "?b" "?tb" "B") [s (in "?ta" "?s") (in "?tb" "?s") ["precedes" "?ta" "?tb"]])
     "three values" (q ["?s"] (m "?a" "?ta" "A") (m "?b" "?tb" "B") (m "?c" "?tc" "C") [s (in "?ta" "?s") (in "?tb" "?s") (in "?tc" "?s")])
     "a list and a number" (q ["?s"] (m "?a" "?ta" ["A" "C"]) (m "?b" "?tb" 7) [s (in "?ta" "?s") (in "?tb" "?s")])
     "a value and a regex" (q ["?s"] (m "?a" "?ta" "A") (m "?b" "?tb" {"regex" "B"}) [s (in "?ta" "?s") (in "?tb" "?s")])
     "two regexes" (q ["?a" "?b" "?s"] (m "?a" "?ta" {"regex" "^A$"}) (m "?b" "?tb" {"regex" "^B$"}) [s (in "?ta" "?s") (in "?tb" "?s")])
     "two regexes in order, with a not" (q ["?s" "?tb"] (m "?a" "?ta" {"regex" "A|B"}) (m "?b" "?tb" {"regex" "B|C"}) [s (in "?ta" "?s") (in "?tb" "?s") ["precedes*" "?ta" "?tb"]] (not* (m "?c" "?tc" "RARE") [(in "?tc" "?s")]))
     "three regexes in a tagged word" (q ["?w" "?tc"] (v-word "?w" "v") (m "?a" "?ta" {"regex" "A|C"}) (m "?b" "?tb" {"regex" "A|B"}) (m "?c" "?tc" {"regex" "A|B"}) [["first-in" "?ta" "?w"] (in "?tb" "?w") ["last-in" "?tc" "?w"]])
     "side by side" (q ["?w" "?x" "?s"] (pair "precedes") [s])
     ;; some end where their sentence ends, which no word does
     "one before the other, any extents" (q ["?a" "?b"] [["token" "?a" {"layer" X}] ["token" "?b" {"layer" X}] ["precedes*" "?a" "?b"]] [s (in "?a" "?s") (in "?b" "?s")])
     "a sentence with two of any extents" (q ["?s"] [s] (not* (not* [["token" "?a" {"layer" X}] ["token" "?b" {"layer" X}] ["precedes*" "?a" "?b"]] [s (in "?a" "?s") (in "?b" "?s")])))
     "one before the other, the first tagged" (q ["?w" "?x"] (pair "precedes*") [s] (tagged "?w" "v"))
     "side by side, by document" {"where" (into (pair "precedes") (concat [s ["document" "?d" {}] ["=" "?w.doc" "?d"]] (tagged "?x" "n")))
                                  "return" {"group" ["?d"] "aggregates" [["count" "?w" "?x"]]}}
     "a sentence with one before the other" (q ["?s"] [s] (not* (not* (pair "precedes*") [s] (tagged "?w" "v") (tagged "?x" "n"))))
     "the same value twice" (q ["?a" "?b"] (m "?a" "?ta" "A") (m "?b" "?tb" "A") [s (in "?ta" "?s") (in "?tb" "?s") ["!=" "?a" "?b"]])
     "two levels" (q ["?w" "?s" "?b"] (m "?a" "?ta" "A") (v-word "?w" "v") (m "?b" "?tb" "B") [s (in "?ta" "?w") (in "?w" "?s") (in "?tb" "?s")])
     "a tagged word and its morpheme" (q ["?w" "?a"] (v-word "?w" "v") (m "?a" "?ta" "A") [(in "?ta" "?w")])
     "first in" (q ["?ta" "?w"] (v-word "?w" "n") (m "?a" "?ta" "A") [["first-in" "?ta" "?w"]])
     "last in" (q ["?ta" "?w"] (v-word "?w" "n") (m "?a" "?ta" "A") [["last-in" "?ta" "?w"]])
     "two values at the two ends" (q ["?s"] (m "?a" "?ta" "A") (m "?b" "?tb" "A") [s ["first-in" "?ta" "?s"] ["last-in" "?tb" "?s"]])
     "a relation inside a sentence" (q ["?a" "?b" "?s"] (m "?a" "?ta" "A") (m "?b" "?tb" "B") [["relation" "?r" {"layer" rel "source" "?a" "target" "?b"}] s (in "?ta" "?s") (in "?tb" "?s")])
     "two branches" (q ["?a" "?b" "?c" "?s"] (tree "?r1" "?a" "?b" "?r2" "?a" "?c") [s (in "?ta" "?s") (in "?tb" "?s") (in "?tc" "?s")])
     "two branches of the first of a sentence" (q ["?a" "?b" "?c" "?s"] (tree "?r1" "?a" "?b" "?r2" "?a" "?c") [s ["first-in" "?ta" "?s"] (in "?tb" "?s") (in "?tc" "?s")])
     "a chain with a value at its end" (q ["?a" "?b" "?s"] (tree "?r1" "?a" "?b" "?r2" "?b" "?c") (m "?c" "?tc" "B") [s (in "?ta" "?s") (in "?tb" "?s") (in "?tc" "?s")])
     "a chain, any extents" (q ["?a" "?c" "?x1"] (tree "?r1" "?a" "?b" "?r2" "?b" "?c") [["token" "?x1" {"layer" X}] (in "?ta" "?x1") (in "?tb" "?x1")])
     "a chain over two sentences" (q ["?a" "?c"] (tree "?r1" "?a" "?b" "?r2" "?b" "?c") [s ["token" "?s2" {"layer" S}] (in "?ta" "?s") (in "?tb" "?s2") (in "?tc" "?s2") ["!=" "?s" "?s2"]])
     "two relations of one sentence" (q ["?r1" "?r2"] (tree "?r1" "?a" "?b" "?r2" "?c" "?d") [s (in "?ta" "?s") (in "?tb" "?s") (in "?tc" "?s") (in "?td" "?s")])
     "no chain under it" (q ["?a" "?s"] (m "?a" "?ta" "A") [s (in "?ta" "?s")] (not* (tree "?r1" "?a" "?b" "?r2" "?b" "?c") [(in "?tb" "?s") (in "?tc" "?s")]))
     "a sentence with a chain" (q ["?s"] [s] (not* (not* (tree "?r1" "?a" "?b" "?r2" "?b" "?c") [(in "?ta" "?s") (in "?tb" "?s") (in "?tc" "?s")])))
     "same document" (q ["?s"] (m "?a" "?ta" "A") (m "?b" "?tb" "B") [["token" "?ta" {"doc" {"var" "?d"}}] ["token" "?tb" {"doc" {"var" "?d"}}] ["token" "?s" {"layer" S "doc" {"var" "?d"}}] (in "?ta" "?s") (in "?tb" "?s")])
     "no value" (q ["?s"] [s] (not* (m "?a" "?ta" "A") [(in "?ta" "?s")]))
     "none of a list" (q ["?s"] [s] (not* (m "?a" "?ta" ["B" "C"]) [(in "?ta" "?s")]))
     "one but not the other" (q ["?a" "?s"] (m "?a" "?ta" "A") [s (in "?ta" "?s")] (not* (m "?b" "?tb" "B") [(in "?tb" "?s")]))
     "not both" (q ["?s"] [s] (not* (m "?a" "?ta" "B") (m "?b" "?tb" "C") [(in "?ta" "?s") (in "?tb" "?s")]))
     "a sentence with no such word" (q ["?a"] (m "?a" "?ta" "A") (not* (v-word "?w" "v") [(in "?ta" "?w")]))
     "through a sentence of its own" (q ["?a"] (m "?a" "?ta" "A") (not* [s (in "?ta" "?s")] (m "?b" "?tb" "B") [(in "?tb" "?s")]))
     "a not in a not" (q ["?s"] [s] (not* [["token" "?w" {"layer" W}] (in "?w" "?s")] (not* (m "?a" "?ta" "A") [(in "?ta" "?w")])))
     "or" (q ["?s"] [s] [["or" (conj (m "?a" "?ta" "A") (in "?ta" "?s")) (into (conj (m "?b" "?tb" "B") (in "?tb" "?s")) (conj (m "?c" "?tc" "C") (in "?tc" "?s")))]])
     "any extents" (q ["?a" "?b"] (x "?a" "?ta" "A") (x "?b" "?tb" "B") [(in "?ta" "?tb")])
     "any extents in one token" (q ["?a" "?b" "?w"] (x "?a" "?ta" "A") (x "?b" "?tb" "B") [["token" "?w" {}] (in "?ta" "?w") (in "?tb" "?w")])
     "no value that is rare" (q ["?s"] [s] (not* (m "?a" "?ta" "RARE") [(in "?ta" "?s")]))
     "nor one there is not" (q ["?s"] [s] (not* (m "?a" "?ta" ["NONE" 8]) [(in "?ta" "?s")]))
     "a part joined to nothing else" (q ["?a"] (m "?a" "?ta" "A") (not* [["span" "?b" {"layer" MG "value" "RARE"}] ["overlaps" "?a" "?b"] ["within" "?t5" "?t6"]]))
     "none within, any extents" (q ["?w"] [["token" "?w" {"layer" X}]] (not* (x "?a" "?ta" "A") [(in "?ta" "?w")]))
     "first in, any extents" (q ["?ta" "?tb"] (x "?a" "?ta" "A") (x "?b" "?tb" "B") [["first-in" "?ta" "?tb"]])
     "last in, any extents" (q ["?ta" "?tb"] (x "?a" "?ta" "A") (x "?b" "?tb" "B") [["last-in" "?ta" "?tb"]])
     "two regexes, counted by the second one's form" {"where" (into (m "?a" "?ta" {"regex" "A"}) (concat (m "?b" "?tb" {"regex" "B"}) [s (in "?ta" "?s") (in "?tb" "?s")]))
                                                      "return" {"group" ["?tb.value"] "aggregates" [["count"]]}}
     "counted" {"where" (into (m "?a" "?ta" "A") (concat (m "?b" "?tb" "B") [s (in "?ta" "?s") (in "?tb" "?s")]))
                "return" {"group" ["?s"] "aggregates" [["count"]]}}}))

(defn- answer [body]
  (let [r (qe/run db "admin@example.com" body)]
    (is (false? (:truncated r)))
    (frequencies (:results r))))

(def ^:private bounded-within-pred @#'qc/within-pred)

(defn- unhinted
  "What `body` answers with nothing held, no bare tokens read in turn, no
  container only checked, and `within` bounded as its definition says it."
  [body]
  (with-redefs [lead/held-spans (constantly #{})
                lead/bare-parts (constantly nil)
                lead/checked-vars (constantly #{})
                qc/within-pred (fn [c p _ & _] (let [pred (bounded-within-pred c p false)
                                                     hint [:<= (keyword (str (name c) ".begin")) (keyword (str (name p) ".end_"))]]
                                                 (is (some #{hint} pred) "the bound is there to be left out")
                                                 (vec (remove #{hint} pred))))]
    (answer body)))

(deftest holding-a-value-never-changes-an-answer
  (let [found (atom {})]
    (doseq [seed (range 4)]
      (let [ids (build! (java.util.Random. seed) seed)]
        (doseq [[label body] (shapes ids)
                :let [plain (unhinted body)]]
          (swap! found update label (fnil + 0) (count plain))
          (is (= plain (answer body)) (str "seed " seed ": " label)))))
    (is (empty? (filter (comp zero? val) @found)) "every shape matched something")))

;; --- the plan --------------------------------------------------------------

(defn- plan
  "The tables SQLite reads for `body`, in order, each with its index."
  [body]
  (let [[sql & params] (psc/format-sql (qc/compile-query (qr/resolve-query db "admin@example.com" (first (ast/expand body)))))]
    (keep #(second (re-find #"^(?:SEARCH|SCAN) \S+ USING (?:COVERING )?INDEX (\S+)" (str (:detail %))))
          (psc/q db (into [(str "EXPLAIN QUERY PLAN " sql)] params)))))

(deftest one-value-at-most-is-read-by-value
  (let [ids (build! (java.util.Random. 1) 1)
        by-value (fn [k] (count (filter #{"idx_spans_layer_value"} (plan (get (shapes ids) k)))))]
    (is (= 0 (by-value "no value")))
    (testing "but a not for a value few spans have is written as before the hints"
      (let [hinted? (fn [k] (boolean (re-find #"t_\d+\.begin <= t_\d+\.end_|\(\+ ?s_|\+ ?s_\d+\.value"
                                              (first (psc/format-sql (qc/compile-query (qr/resolve-query db "admin@example.com" (first (ast/expand (get (shapes ids) k))))))))))]
        (is (hinted? "no value"))
        (is (not (hinted? "no value that is rare")))
        (is (not (hinted? "nor one there is not")))))
    (doseq [k ["two values in a sentence" "in order" "three values" "a list and a number"]]
      (is (>= 1 (by-value k)) k))))

(deftest a-regex-is-tested-before-the-next-part-is-read
  ;; Left to itself SQLite may pair the morphemes of a sentence and test the
  ;; regexes on the pairs, depending on its statistics.
  (let [ids (build! (java.util.Random. 1) 1)
        aliases (fn [k]
                  (let [[sql & params] (psc/format-sql (qc/compile-query (qr/resolve-query db "admin@example.com" (first (ast/expand (get (shapes ids) k))))))]
                    (keep #(second (re-find #"^(?:SEARCH|SCAN) (\S+)" (str (:detail %))))
                          ;; run-bounded registers REGEXP on the connection
                          (@#'qe/run-bounded db (fn [c] (psc/q c (into [(str "EXPLAIN QUERY PLAN " sql)] params)))))))
        read-order (aliases "two regexes")]
    (is (= 7 (count read-order)) (pr-str read-order))
    (is (= [\t \t \s \s] (map first (take 4 read-order))) "the sentence, then the first part")
    (let [[t j s] (take-last 3 read-order)]
      (is (= [\t \s \s] (map first [t j s])) "the last part is read token first, on its own")
      (is (str/starts-with? j "st_")))
    (testing "the text its form is cut from comes after the token"
      (let [order (aliases "two regexes, counted by the second one's form")]
        (is (= ["t" "st" "s" "txt"] (map #(first (str/split % #"_")) (take-last 4 order))) (pr-str order))))))

(deftest the-ends-of-a-tree-are-not-read-from-their-sentence
  ;; Left to itself SQLite may read every morpheme of the sentence for each end,
  ;; depending on its statistics.
  (let [ids (build! (java.util.Random. 1) 1)
        checks (fn [k]
                 (let [sql (first (psc/format-sql (qc/compile-query (qr/resolve-query db "admin@example.com" (first (ast/expand (get (shapes ids) k)))))))
                       n (fn [re] (count (re-seq re sql)))]
                   [(n #"\(\(\+ ?t_\d+\.text_id\) = t_\d+\.text_id\)") (n #"\(\+ ?r_\d+\.document_id\)")]))]
    (doseq [[k tokens relations] [["two branches" 2 2] ["a chain with a value at its end" 2 2]
                                  ["two relations of one sentence" 2 2] ["no chain under it" 2 2]
                                  ["two values in a sentence" 0 0] ["in order" 0 0]]]
      (is (= [tokens relations] (checks k)) k))))

(deftest tokens-side-by-side-are-read-from-their-sentence
  ;; Left to itself SQLite may start from every word and look for its sentence
  ;; through half a document, depending on its statistics.
  (let [ids (build! (java.util.Random. 1) 1)
        sql (fn [body] (first (psc/format-sql (qc/compile-query (qr/resolve-query db "admin@example.com" (first (ast/expand body)))))))
        of (fn [k] (sql (get (shapes ids) k)))
        by-end? (fn [s] (boolean (re-find #"\(t_\d+\.end_ <= t_\d+\.end_\)" s)))]
    (is (re-find #"FROM tokens AS (t_\d+) CROSS JOIN tokens t_\d+ CROSS JOIN tokens t_\d+ WHERE .*\(\1\.begin <= t_\d+\.begin\)" (of "side by side")))
    (is (re-find #"FROM tokens AS (t_\d+), documents AS d_\d+ CROSS JOIN tokens .*\(\1\.begin <= t_\d+\.begin\)" (of "side by side, by document")))
    (testing "and by where they begin, in a not too"
      (doseq [k ["side by side" "one before the other, the first tagged" "side by side, by document" "a sentence with one before the other"]]
        (is (not (by-end? (of k))) k)))
    (testing "a value on one of them leaves the SQL as it was"
      (is (by-end? (of "in order")))
      (is (not (str/includes? (of "in order") "CROSS JOIN"))))))
