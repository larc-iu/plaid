(ns plaid.rest-api.v1.word-join-test
  "A text save that deletes the whitespace between two words joins them
  (Luke, 2026-12-29), on a word layer that sets `splitOnSpace`. The joined
  word keeps and loses what a merge of the two tokens keeps and loses, which
  `a-join-is-the-merge-by-hand` reads off the merge route."
  (:require [clojure.test :refer [deftest is testing use-fixtures]]
            [clojure.string :as str]
            [clojure.walk :as walk]
            [plaid.fixtures :refer [db rest-handler with-db with-mount-states with-rest-handler admin-request api-call
                                    assert-status assert-ok assert-created assert-not-found assert-no-content
                                    with-admin with-test-users with-clean-db]]
            [plaid.history.read :as hread]
            [plaid.test-helpers :refer :all])
  (:import [java.time Instant]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

(defn- call [method path & [body]]
  (api-call admin-request (cond-> {:method method :path path} (some? body) (assoc :body body))))

(defn- del [i n] {:type "delete" :index i :value n})
(defn- rep [i n v] {:type "replace" :index i :length n :value v})

(defn- created [res]
  (is (= 201 (:status res)) (pr-str (:body res)))
  (-> res :body :id))

(defn- layers!
  "A project as igt, ud and UMR share it: words in sentences, igt's morphemes
  and ud's syntactic words under them with the rules the apps declare, and
  UMR's nodes beside them."
  []
  (let [proj (create-test-project admin-request "Joins")
        tl (created (create-text-layer admin-request proj "Text"))
        layer (fn [name opts] (created (create-token-layer-opts admin-request tl name opts)))
        rule (fn [kind id ns cs] (assert-status 200 (call :put (str "/api/v1/" kind "-layers/" id "/constraints/" ns) {:constraints cs})))
        s (layer "Sentences" {:overlap-mode "partitioning"})
        w (layer "Words" {:overlap-mode "non-overlapping" :parent-token-layer-id s})
        m (layer "Morphemes" {:overlap-mode "any" :parent-token-layer-id w})
        x (layer "Syntactic words" {:overlap-mode "any" :parent-token-layer-id w})
        u (layer "Nodes" {:overlap-mode "any"})
        spans (fn [l name] (created (create-span-layer admin-request l name)))
        translation (spans w "Word gloss")
        gloss (spans m "Gloss")
        lemma (spans x "Lemma")
        concept (spans u "Concept")
        deps (created (create-relation-layer admin-request lemma "Deps"))
        vocab (created (create-vocab-layer admin-request proj "Lexicon"))]
    (assert-status 204 (call :put (str "/api/v1/token-layers/" w "/config/plaid/splitOnSpace") true))
    (rule "token" w "igt" [{:type "single-link"}])
    (rule "token" m "igt" [{:type "coextensive"} {:type "single-link"}])
    (rule "token" x "ud" [{:type "coextensive"}])
    (rule "span" translation "igt" [{:type "single-span"}])
    (rule "span" lemma "ud" [{:type "single-span"}])
    {:proj proj :text tl :s s :w w :m m :x x :u u :translation translation :gloss gloss :lemma lemma
     :concept concept :deps deps :vocab vocab
     :items (into {} (map (fn [f] [f (created (create-vocab-item admin-request vocab f))])) ["im" "er" "phrase"])}))

(defn- document!
  "A document over `body`, its words the runs without whitespace, everything
  an app hangs on them, and `:names`, a name for each id of it. `sents` are
  its sentences, one by default."
  [{:keys [proj text s w m x u translation gloss lemma concept deps items]} body & [sents]]
  (let [doc (create-test-document admin-request proj (str "D" (random-uuid)))
        t (created (create-text admin-request text doc body))
        names (atom {doc "doc" t "text"})
        named (fn [n res] (let [id (created res)] (swap! names assoc id n) id))
        runs (let [mt (re-matcher #"\S+" body)]
               (loop [out []] (if (.find mt) (recur (conj out [(.start mt) (.end mt)])) out)))
        sent-ids (-> (bulk-create-tokens admin-request (mapv (fn [[b e]] {:token-layer-id s :text t :begin b :end e})
                                                             (or sents [[0 (count body)]])))
                     :body :ids)
        _ (swap! names into (map-indexed (fn [i id] [id (str "s" i)])) sent-ids)
        tokens (fn [l n] (vec (map-indexed (fn [i [b e]] (named (str n i) (create-token admin-request l t b e))) runs)))
        ws (tokens w "w") ms (tokens m "m") xs (tokens x "x") us (tokens u "u")
        spans (fn [l n on] (vec (map-indexed (fn [i id] (named (str n i) (create-span admin-request l [id] (str n i)))) on)))
        tr (spans translation "tr" ws)
        gl (spans gloss "gl" ms)
        le (spans lemma "le" xs)
        co (spans concept "co" us)
        link (fn [n item on] (named n (create-vocab-link admin-request (items item) on)))]
    (dotimes [i (dec (count le))]
      (named (str "dep" i) (create-relation admin-request deps (le i) (le (inc i)) "dep")))
    (link "l0" "im" [(ws 0)])
    (link "l1" "er" [(ws 1)])
    (link "lm" "im" [(ms 0)])
    ;; a multi-word expression over the last two words
    (when (< 2 (count ws)) (link "mwe" "phrase" (subvec ws 1 3)))
    {:doc doc :text t :words ws :morphemes ms :syntactic xs :nodes us :translations tr :glosses gl
     :lemmas le :concepts co :names @names}))

(defn- extent [id]
  (let [t (get-token admin-request id)]
    (when (= 200 (:status t)) ((juxt :token/begin :token/end :token/value) (:body t)))))

(defn- edit! [text & ops]
  (let [r (call :patch (str "/api/v1/texts/" text) {:edits (vec ops)})]
    (assert-ok r)
    r))

(defn- shape
  "The whole document as a read gives it, each id by its name, without times
  and versions."
  [{:keys [doc names]}]
  (let [r (call :get (str "/api/v1/documents/" doc "?include-body=true"))
        by-name (into {} (map (fn [[k v]] [(str k) v])) names)]
    (assert-ok r)
    (walk/postwalk (fn [x]
                     (cond
                       (map? x) (into {} (remove (fn [[k _]] (re-find #"version|modified|created|digest|time" (name k)))) x)
                       (or (uuid? x) (string? x)) (by-name (str x) x)
                       :else x))
                   (dissoc (:body r) :document/name))))

(deftest a-join-is-the-merge-by-hand
  (let [ls (layers!)]
    (doseq [[what body ops merges space-ops] [["two words" "im er da" [(del 2 1)] [[0 1]] [(del 2 1)]]
                                              ["three words" "im er da ko" [(del 5 1) (del 2 1)] [[0 1] [0 2]] [(del 5 1) (del 2 1)]]
                                              ["two pairs" "im er da ko" [(del 8 1) (del 2 1)] [[0 1] [2 3]] [(del 8 1) (del 2 1)]]
                                              ;; a mark on its own becomes one character with the letter before it
                                              ["a mark" (str "ka \u0301 ma ko") [(del 2 1)] [[0 1]] [(del 2 1)]]
                                              ["a word that begins with a mark" (str "ka \u0301b ma ko") [(del 2 1)] [[0 1]] [(del 2 1)]]]]
      (testing what
        (let [saved (document! ls body)
              by-hand (document! ls body)
              mark? (str/includes? body "\u0301")]
          ;; ud's and igt's own layers only: a node's edge keeps a mark apart
          (when mark?
            (doseq [n (mapcat :nodes [saved by-hand])]
              (assert-no-content (delete-token admin-request n))))
          (apply edit! (:text saved) ops)
          (doseq [[a b] merges]
            (assert-ok (merge-tokens admin-request ((:words by-hand) a) ((:words by-hand) b))))
          (apply edit! (:text by-hand) space-ops)
          (when mark?
            (is (str/starts-with? (-> (get-text admin-request (:text saved)) :body :text/body) "k\u00e1")))
          (is (= (shape by-hand) (shape saved))))))))

(deftest what-a-joined-word-keeps-and-loses
  (let [ls (layers!)
        {:keys [text words morphemes syntactic nodes translations glosses lemmas concepts]} (document! ls "im er da")
        r (edit! text (del 2 1))
        {:keys [tokens spans deleted]} (-> r :body :reshape)
        gone (fn [k] (set (map str (k deleted))))]
    (is (= "imer da" (-> r :body :text/body)))
    (is (= [0 4 "imer"] (extent (words 0))))
    (assert-not-found (get-token admin-request (words 1)))
    (is (= [5 7 "da"] (extent (words 2)) (extent (morphemes 2)) (extent (syntactic 2))))
    (testing "its two values are one, joined"
      (is (= "tr0 | tr1" (-> (get-span admin-request (translations 0)) :body :span/value)))
      (assert-not-found (get-span admin-request (translations 1))))
    (testing "the analyses under both words go"
      (doseq [t [(morphemes 0) (morphemes 1) (syntactic 0) (syntactic 1)]] (assert-not-found (get-token admin-request t)))
      (doseq [s [(glosses 0) (glosses 1) (lemmas 0) (lemmas 1)]] (assert-not-found (get-span admin-request s))))
    (testing "the nodes beside them stay with their concepts"
      (is (= [[0 2 "im"] [2 4 "er"]] (map extent (take 2 nodes))))
      (doseq [s concepts] (assert-ok (get-span admin-request s))))
    (testing "the answer says all of it"
      (is (some #(= [(str (words 0)) 0 4] [(str (:id %)) (:begin %) (:end %)]) tokens))
      (is (= (set (map str [(words 1) (morphemes 0) (morphemes 1) (syntactic 0) (syntactic 1)])) (gone :tokens)))
      (is (some #(= [(str (translations 0)) "tr0 | tr1"] [(str (:id %)) (:value %)]) spans)
          (pr-str spans)))))

(deftest every-way-of-saving-joins-alike
  (let [ls (layers!)
        joined? (fn [{:keys [words]}] (and (= [0 4 "imer"] (extent (words 0))) (nil? (extent (words 1)))))]
    (testing "a whole body"
      (let [d (document! ls "im er da")]
        (assert-ok (call :patch (str "/api/v1/texts/" (:text d)) {:body "imer da"}))
        (is (joined? d))))
    (testing "the two words typed over as one"
      (let [d (document! ls "im er da")]
        (edit! (:text d) (rep 0 5 "imer"))
        (is (joined? d))))
    (testing "ops sent as the body are applied as sent"
      (let [d (document! ls "im er da")]
        (assert-ok (call :patch (str "/api/v1/texts/" (:text d)) {:body [(del 2 1)]}))
        (is (= [[0 2 "im"] [2 4 "er"]] (map extent (take 2 (:words d)))))))
    (testing "in a batch"
      (let [d (document! ls "im er da")]
        (assert-ok (call :post "/api/v1/batch" [{:path (str "/api/v1/texts/" (:text d)) :method "PATCH" :body {:edits [(del 2 1)]}}]))
        (is (joined? d))))))

(deftest a-moved-space-joins-nothing
  (let [ls (layers!)]
    (doseq [[what ops body w0 w1] [["to the left" [(del 3 1) {:type "insert" :index 1 :value " "}] "i traem da" [0 1 "i"] [2 7 "traem"]]
                                   ["to the right" [{:type "insert" :index 6 :value " "} (del 3 1)] "itrae m da" [0 5 "itrae"] [6 7 "m"]]]]
      (testing what
        (let [{:keys [text words morphemes syntactic translations glosses lemmas] :as d} (document! ls "itr aem da")
              r (edit! text (first ops) (second ops))]
          (is (= body (-> r :body :text/body)))
          (doseq [ts [words morphemes syntactic]]
            (is (= [w0 w1] (map extent (take 2 ts)))))
          (testing "and deletes nothing"
            (is (every? empty? (vals (-> r :body :reshape :deleted))))
            (doseq [[id v] (map vector (concat translations glosses lemmas)
                                (for [n ["tr" "gl" "le"] i (range 3)] (str n i)))]
              (is (= v (-> (get-span admin-request id) :body :span/value))))
            (is (= (set (vals (:names d)))
                   (into #{} (filter (set (vals (:names d)))) (tree-seq coll? seq (shape d)))))))))))

(deftest words-that-stay-apart
  (let [ls (layers!)]
    (testing "words of two sentences"
      (let [d (document! ls "im er da" [[0 3] [3 8]])]
        (edit! (:text d) (del 2 1))
        (is (= [[0 2 "im"] [2 4 "er"]] (map extent (take 2 (:words d)))))))
    (testing "punctuation"
      (let [d (document! ls "im , da")]
        (edit! (:text d) (del 2 1))
        (is (= [[0 2 "im"] [2 3 ","]] (map extent (take 2 (:words d)))))))
    (testing "a layer without the key"
      (assert-status 204 (call :delete (str "/api/v1/token-layers/" (:w ls) "/config/plaid/splitOnSpace")))
      (let [d (document! ls "im er da")]
        (edit! (:text d) (del 2 1))
        (is (= [[0 2 "im"] [2 4 "er"]] (map extent (take 2 (:words d)))))))))

(deftest a-joined-word-takes-the-provenance-that-most-needs-review
  ;; a save is no review, so machine work merged into a person's word reads
  ;; as machine work
  (let [ls (layers!)
        machine {"prov" "inferred" "provSource" "service:probe"}
        after (fn [m0 m1]
                (let [{:keys [text words]} (document! ls "im er da")]
                  (doseq [[w m] [[(words 0) m0] [(words 1) m1]] :when m]
                    (assert-ok (update-token-metadata admin-request w m)))
                  (let [r (edit! text (del 2 1))
                        m (:metadata (:body (get-token admin-request (words 0))))]
                    (testing "the answer carries it when the save wrote it"
                      (when (not= m m0)
                        (is (= (or m {})
                               (:metadata (first (filter #(= (str (words 0)) (str (:id %))) (-> r :body :reshape :tokens))))))))
                    m)))]
    (is (= (assoc machine "note" "n") (after {"note" "n"} machine)))
    (is (= machine (after machine nil)))
    (is (= machine (after (assoc machine "provConfirmed" true) machine)))
    (is (empty? (after nil nil)))))

(deftest a-join-is-in-the-history-and-comes-back
  (let [ls (layers!)
        {:keys [doc text words] :as d} (document! ls "im er da")
        before (shape d)
        _ (Thread/sleep 20)
        ts (str (Instant/now))
        _ (Thread/sleep 20)
        _ (edit! text (del 2 1))
        joined (shape d)]
    (is (not= before joined))
    (testing "an as-of read before it shows both words"
      (let [at (hread/document-rows-at db doc (Instant/parse ts))
            live (set (map (comp str :id) (:tokens at)))]
        (is (every? (comp live str) (take 2 words)))))
    (testing "a restore to before it brings everything back"
      (assert-ok (call :post (str "/api/v1/documents/" doc "/restore?as-of=" ts)))
      (is (= before (shape d))))))
