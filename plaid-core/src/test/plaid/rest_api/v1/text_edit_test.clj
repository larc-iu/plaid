(ns plaid.rest-api.v1.text-edit-test
  "`PATCH /texts/:id` with `edits` and `base`: edits from the caret, the
  body's digest as a precondition, and the answer's `reshape`."
  (:require [clojure.data.json :as json]
            [clojure.string :as str]
            [clojure.test :refer :all]
            [plaid.fixtures :refer [db rest-handler with-db with-mount-states with-rest-handler admin-request api-call
                                    assert-status assert-ok assert-created assert-bad-request assert-not-found
                                    with-admin with-test-users with-clean-db]]
            [plaid.history.read :as hread]
            [plaid.sql.common :as psc]
            [plaid.test-helpers :refer :all]
            [plaid.algos.text]
            [plaid.util.digest :as digest]
            [ring.mock.request :as mock])
  (:import [java.time Instant]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

(defn- edit-text
  ([text-id body] (edit-text text-id body ""))
  ([text-id body query]
   (api-call admin-request {:method :patch :path (str "/api/v1/texts/" text-id query) :body body})))

(defn- ins [i v] {:type "insert" :index i :value v})
(defn- del [i n] {:type "delete" :index i :value n})

(defn- setup
  "A document with sentences, words, morphemes and glosses over `body`, the
  words at the runs without spaces, each word one morpheme."
  [body & {:keys [other nodes runs split sents ignored]}]
  (let [proj (create-test-project admin-request "EditProj")
        doc (create-test-document admin-request proj "Doc")
        tl (-> (create-text-layer admin-request proj "TL") :body :id)
        sentences (-> (create-token-layer-opts admin-request tl "Sentences" {:overlap-mode "partitioning"}) :body :id)
        words (-> (create-token-layer-opts admin-request tl "Words" {:overlap-mode "non-overlapping"
                                                                     :parent-token-layer-id sentences})
                  :body :id)
        morphemes (-> (create-token-layer-opts admin-request tl "Morphemes" {:parent-token-layer-id words}) :body :id)
        _ (when split
            (assert-status 204 (api-call admin-request {:method :put
                                                        :path (str "/api/v1/token-layers/" words "/config/plaid/splitOnSpace")
                                                        :body true})))
        ;; igt's ignored-tokens rule on the words
        _ (when ignored
            (assert-status 204 (api-call admin-request {:method :put
                                                        :path (str "/api/v1/token-layers/" words "/config/plaid/ignoredTokens")
                                                        :body ignored})))
        ;; another app's layer: beside the words, or (`:child`) nested under them
        others (when other
                 (-> (create-token-layer-opts admin-request tl "Other" {:overlap-mode "non-overlapping"
                                                                        :parent-token-layer-id (if (= other :child) words sentences)})
                     :body :id))
        glosses (-> (create-span-layer admin-request morphemes "Gloss") :body :id)
        text-id (-> (create-text admin-request tl doc body) :body :id)
        _ (assert-created (bulk-create-tokens admin-request (mapv (fn [[b e]] {:token-layer-id sentences :text text-id
                                                                               :begin b :end e})
                                                                  (or sents [[0 (count body)]]))))
        runs (if (= runs :chars)
               (mapv (fn [i] [i (inc i)]) (range (count body)))
               (let [m (re-matcher #"\S+" body)] (loop [out []] (if (.find m) (recur (conj out [(.start m) (.end m)])) out))))
        ws (mapv (fn [[b e]] (-> (create-token admin-request words text-id b e) :body :id)) runs)
        ms (mapv (fn [[b e]] (-> (create-token admin-request morphemes text-id b e) :body :id)) runs)
        gs (mapv (fn [m] (-> (create-span admin-request glosses [m] "G") :body :id)) ms)
        os (when others (mapv (fn [[b e]] (-> (create-token admin-request others text-id b e) :body :id)) runs))
        ;; UMR's nodes: a layer beside the words, overlap allowed, no parent
        node-layer (when nodes
                     (-> (create-token-layer-opts admin-request tl "Nodes" {:overlap-mode "any"}) :body :id))
        ns (when node-layer (mapv (fn [[b e]] (-> (create-token admin-request node-layer text-id b e) :body :id)) runs))]
    {:doc doc :text text-id :words ws :morphemes ms :glosses gs :sentences sentences :others os :nodes ns
     :node-layer node-layer :layers {:text tl :words words :morphemes morphemes :glosses glosses}}))

(defn- extent [id]
  (let [t (get-token admin-request id)]
    (when (= 200 (:status t)) ((juxt :token/begin :token/end :token/value) (:body t)))))

(deftest an-edit-answers-the-text-its-digest-and-what-it-reshaped
  (let [{:keys [text words morphemes glosses]} (setup "hh pumpkin cat")
        base (-> (get-text admin-request text) :body :text/digest)]
    (is (= (digest/text-digest "hh pumpkin cat") base))
    (testing "a word deleted whole"
      (let [res (edit-text text {:edits [(del 2 8)] :base base})
            body (:body res)]
        (assert-ok res)
        (is (= "hh cat" (:text/body body)))
        (is (= (digest/text-digest "hh cat") (:text/digest body)))
        (assert-not-found (get-token admin-request (words 1)))
        (assert-not-found (get-token admin-request (morphemes 1)))
        (assert-not-found (get-span admin-request (glosses 1)))
        (let [{:keys [tokens spans deleted]} (:reshape body)]
          (is (some #(= {:id (str (words 2)) :begin 3 :end 6} (update % :id str)) tokens) (pr-str tokens))
          (is (= #{(str (words 1)) (str (morphemes 1))} (set (map str (:tokens deleted)))))
          (is (= #{(str (glosses 1))} (set (map str (:spans deleted)))))
          (is (empty? spans)))))
    (testing "a stale base is 409 with the stored digest, and nothing is written"
      (let [res (edit-text text {:edits [(ins 0 "x")] :base base})]
        (assert-status 409 res)
        (is (true? (-> res :body :text-changed)))
        (is (= (digest/text-digest "hh cat") (-> res :body :digest)))
        (is (= "hh cat" (-> (get-text admin-request text) :body :text/body)))))
    (testing "without base the edit applies to what is stored"
      (assert-ok (edit-text text {:edits [(del 0 3)]}))
      (is (= "cat" (-> (get-text admin-request text) :body :text/body))))))

(deftest an-edit-is-refused-when-malformed
  (let [{:keys [text]} (setup "a b")]
    (assert-bad-request (edit-text text {:edits [(ins 9 "x")]}))
    (assert-bad-request (edit-text text {:edits [{:type "insert" :index 0}]}))
    (assert-bad-request (edit-text text {:edits "x"}))
    (assert-bad-request (edit-text text {:edits [] :body "x"}))
    (assert-bad-request (edit-text text {:edits [] :base 7}))
    (assert-bad-request (edit-text text {:edits [{:type "insert" :index 0 :value "x" :side "left"}]}))
    (is (= "a b" (-> (get-text admin-request text) :body :text/body)))
    ;; the message names the op in JSON, in the one form both clients print
    ;; it in: keys type, index, length, value, side, then others, no spaces
    (doseq [[op want] [[(ins 9 "x") "Text edit operation out of bounds: {\"type\":\"insert\",\"index\":9,\"value\":\"x\"} (text length is 3 code points)"]
                       [(array-map :value "é\u2028\n" :x 1 :index -1 :type "insert") "Text edit operation out of bounds: {\"type\":\"insert\",\"index\":-1,\"value\":\"é\u2028\\n\",\"x\":1} (text length is 3 code points)"]
                       [nil "Malformed text edit operation: null. Expected"]
                       [{:type "insert" :index 0} "Malformed text edit operation: {\"type\":\"insert\",\"index\":0}. Expected"]
                       [{:type "insert" :index 0 :value "x" :side "left"} "A text edit's side is \"before\" or \"after\": {\"type\":\"insert\",\"index\":0,\"value\":\"x\",\"side\":\"left\"}"]]]
      (is (str/starts-with? (str (:error (:body (edit-text text {:edits [op]})))) want) (pr-str op)))))

(deftest a-null-among-the-edits-is-refused
  ;; it ended the list, so every edit after it was dropped and the save
  ;; answered 200 (REV7-TEXT, seen)
  (let [{:keys [text]} (setup "a b")]
    (doseq [edits [[(ins 0 "A") nil (ins 0 "B")] [nil] [(ins 0 "A") nil]]]
      (let [res (edit-text text {:edits edits})]
        (assert-bad-request res)
        (is (str/starts-with? (str (:error (:body res))) "Malformed text edit operation: null.") (pr-str edits))))
    (is (= "a b" (-> (get-text admin-request text) :body :text/body)))))

(deftest a-restating-edit-bumps-the-version-and-reads-as-a-body-save
  (let [{:keys [text doc]} (setup "a b")
        v (-> (get-document admin-request doc) :body :document/version)
        res (edit-text text {:edits [{:type "replace" :index 0 :length 1 :value "a"}] :base (digest/text-digest "a b")}
                       "?audit-message=Fixed%20a%20typo")]
    (assert-ok res)
    (is (= (inc v) (-> (get-document admin-request doc) :body :document/version)))
    (let [op (psc/q1 db {:select [:op_type :description] :from [:operations]
                         :where [:= :document_id (str doc)] :order-by [[:ts :desc]] :limit 1})]
      (is (= {:op_type "text/update-body" :description "Fixed a typo"} (select-keys op [:op_type :description]))))))

(deftest an-empty-edits-list-writes-nothing
  ;; REV8-CORE-8: it answered 200, bumped the version and wrote an
  ;; operation for a save that changes nothing. It is still answered as a
  ;; save: the text and its digest, 409 on a stale base, 404 for no text.
  (let [{:keys [text doc]} (setup "a b")
        v (-> (get-document admin-request doc) :body :document/version)
        ops #(:n (psc/q1 db {:select [[[:count :*] :n]] :from [:operations] :where [:= :document_id (str doc)]}))
        n (ops)
        res (edit-text text {:edits [] :base (digest/text-digest "a b")})]
    (assert-ok res)
    (is (= "a b" (-> res :body :text/body)))
    (is (= (digest/text-digest "a b") (-> res :body :text/digest)))
    (is (= {:tokens [] :spans [] :vocab-links [] :deleted {:tokens [] :spans [] :relations [] :vocab-links []}}
           (select-keys (-> res :body :reshape) [:tokens :spans :vocab-links :deleted]))
        (pr-str (-> res :body :reshape)))
    (assert-ok (edit-text text {:edits []}))
    (is (= v (-> (get-document admin-request doc) :body :document/version)))
    (is (= n (ops)))
    (let [stale (edit-text text {:edits [] :base (digest/text-digest "x")})]
      (assert-status 409 stale)
      (is (true? (-> stale :body :text-changed))))))

(deftest a-null-among-ops-sent-as-the-body-is-refused
  ;; REV8-CORE-2: `{body: [op, null, op]}` stopped at the null, dropped the
  ;; ops after it and answered 200, as the edits path did before REV7
  (let [{:keys [text doc]} (setup "a b")
        v (-> (get-document admin-request doc) :body :document/version)]
    (doseq [ops [[(ins 0 "A") nil (ins 0 "B")] [nil (ins 0 "A")] [(ins 0 "A") nil] [nil]]]
      (let [res (edit-text text {:body ops})]
        (assert-bad-request res)
        (is (str/starts-with? (str (:error (:body res))) "Malformed text edit operation: null.") (pr-str ops))))
    (is (= "a b" (-> (get-text admin-request text) :body :text/body)))
    (is (= v (-> (get-document admin-request doc) :body :document/version)))))

(deftest a-stale-document-version-is-honored
  (let [{:keys [text doc]} (setup "a b")
        v (-> (get-document admin-request doc) :body :document/version)
        res (edit-text text {:edits [(ins 0 "x")] :base (digest/text-digest "a b")}
                       (str "?document-version=" (dec v)))]
    (assert-status 409 res)
    (is (nil? (-> res :body :text-changed)))))

(deftest a-whole-body-save-takes-base-and-answers-reshape-too
  (let [{:keys [text words]} (setup "the cat sat")]
    (assert-status 409 (edit-text text {:body "the dog sat" :base "nope"}))
    (let [res (edit-text text {:body "the cats sat" :base (digest/text-digest "the cat sat")})]
      (assert-ok res)
      (is (some #{{:id (str (words 2)) :begin 9 :end 12}}
                (map #(update % :id str) (-> res :body :reshape :tokens)))))))

(deftest a-document-read-carries-the-digest
  (let [{:keys [text doc]} (setup "a b")
        read (api-call admin-request {:method :get :path (str "/api/v1/documents/" doc "?include-body=true")})
        texts (for [tl (-> read :body :document/text-layers)] (:text-layer/text tl))]
    (assert-ok read)
    (is (= [(digest/text-digest "a b")] (map :text/digest texts)))
    (is (= text (:text/id (first texts))))))

(deftest reshape-is-what-a-fresh-read-shows
  ;; Over random edits, the answer's reshape patched onto the tokens read
  ;; before gives the tokens read after.
  (let [rng (java.util.Random. 7)
        {:keys [text doc]} (setup "the cat sat on a mat and the dog ran home")
        tokens-of (fn []
                    (let [read (api-call admin-request {:method :get :path (str "/api/v1/documents/" doc "?include-body=true")})]
                      (into {}
                            (for [tl (-> read :body :document/text-layers)
                                  kl (:text-layer/token-layers tl)
                                  t (:token-layer/tokens kl)]
                              [(str (:token/id t)) [(:token/begin t) (:token/end t)]]))))]
    (dotimes [_ 200]
      (let [before (tokens-of)
            {body :text/body base :text/digest} (:body (get-text admin-request text))
            n (count body)
            pos (.nextInt rng (inc n))
            op (case (.nextInt rng 3)
                 0 (ins pos (rand-nth ["a" " " "xy z" "."]))
                 1 (del (min pos (max 0 (dec n))) (min 3 (- n (min pos (max 0 (dec n))))))
                 2 {:type "replace" :index (min pos n) :length (min 2 (- n (min pos n))) :value "Q"})
            res (edit-text text {:edits [op] :base base})
            _ (assert-ok res)
            {:keys [tokens deleted]} (-> res :body :reshape)
            patched (as-> before m
                      (apply dissoc m (map str (:tokens deleted)))
                      ;; a token the save made comes with its layer
                      (reduce (fn [m {:keys [id begin end layer]}]
                                (if (or layer (contains? m (str id))) (assoc m (str id) [begin end]) m))
                              m tokens))]
        (is (= (tokens-of) patched) (pr-str body op))))))

(deftest an-edit-in-a-batch-answers-its-digest-and-reshape
  ;; The edit and a token over the text it types, in one batch, the token
  ;; measured on the body the edit makes.
  (let [{:keys [text words]} (setup "the cat")
        layer (-> (get-token admin-request (words 0)) :body :token/layer)
        res (api-call admin-request {:method :post :path "/api/v1/batch"
                                     :body [{:path (str "/api/v1/texts/" text) :method "patch"
                                             :body {:edits [(ins 7 " sat")] :base (digest/text-digest "the cat")}}
                                            {:path "/api/v1/tokens/bulk" :method "post"
                                             :body [{:token-layer-id layer :text text :begin 8 :end 11}]}]})]
    (assert-ok res)
    (let [sub (-> res :body first :body)]
      (is (= (digest/text-digest "the cat sat") (:text/digest sub)))
      (is (map? (:reshape sub))))
    (is (= [4 7 "cat"] (extent (words 1))))
    (is (= "the cat sat" (-> (get-text admin-request text) :body :text/body)))))

(deftest an-edit-sent-again-with-its-idempotency-key-is-answered-once
  (let [{:keys [text]} (setup "the cat")
        send (fn []
               (let [resp (rest-handler (-> (admin-request :patch (str "/api/v1/texts/" text))
                                            (mock/header "accept" "application/json")
                                            (mock/header "Idempotency-Key" "01a0f0ac-0000-7000-8000-000000000001")
                                            (mock/json-body {:edits [(ins 7 "s")] :base (digest/text-digest "the cat")})))]
                 {:status (:status resp)
                  :headers (:headers resp)
                  :body (let [b (:body resp)] (json/read-str (if (string? b) b (slurp b)) :key-fn keyword))}))
        first-answer (send)
        again (send)]
    (is (= 200 (:status first-answer)))
    (is (= 200 (:status again)))
    (is (= (:body first-answer) (:body again)))
    (is (= "the cats" (-> (get-text admin-request text) :body :text/body)))))

(deftest the-answer-is-the-body-the-save-wrote
  ;; R16: a read after the commit could hold another save's body next to this
  ;; save's reshape. The answer's body and digest are the ones written.
  (let [{:keys [text]} (setup "the cat")
        real-get plaid.sql.text/get
        res (with-redefs [plaid.sql.text/get (fn [db id]
                                               (assoc (real-get db id) :text/body "someone else's"))]
              (edit-text text {:edits [(ins 7 "s")] :base (digest/text-digest "the cat")}))]
    (assert-ok res)
    (is (= "the cats" (-> res :body :text/body)))
    (is (= (digest/text-digest "the cats") (-> res :body :text/digest)))))

(deftest reshape-carries-a-trimmed-spans-value
  ;; R14: a span in the reshape comes with its value, so a page shows a value
  ;; a layer rule's remedy rewrote.
  (let [proj (create-test-project admin-request "SpanValueProj")
        doc (create-test-document admin-request proj "Doc")
        tl (-> (create-text-layer admin-request proj "TL") :body :id)
        words (-> (create-token-layer admin-request tl "W") :body :id)
        sl (-> (create-span-layer admin-request words "S") :body :id)
        text (-> (create-text admin-request tl doc "ab cd") :body :id)
        a (-> (create-token admin-request words text 0 2) :body :id)
        c (-> (create-token admin-request words text 3 5) :body :id)
        _ (assert-created (create-span admin-request sl [a c] "BOTH"))
        res (edit-text text {:edits [(del 0 3)] :base (digest/text-digest "ab cd")})
        spans (-> res :body :reshape :spans)]
    (assert-ok res)
    (is (= [{:tokens [(str c)] :value "BOTH"}] (map #(-> % (dissoc :id) (update :tokens (partial mapv str))) spans)))))

(deftest a-layer-beside-the-words-takes-an-edit-the-plain-way-too
  ;; Luke, 2026-09-30: an edit inside a word or touching it with no
  ;; whitespace grows or shrinks it, and nothing else happens to it. Another
  ;; app's word layer on the same text takes it the same way.
  (let [{:keys [text words morphemes glosses others]} (setup "the cat sat" :other true)
        digest-of #(-> (get-text admin-request text) :body :text/digest)
        all-there (fn [ids] (every? #(= 200 (:status (get-span admin-request %))) ids))]
    (testing "a space typed inside a word"
      (assert-ok (edit-text text {:edits [(ins 5 " ")] :base (digest-of)}))
      (is (= [4 8 "c at"] (extent (words 1))))
      (is (= [4 8 "c at"] (extent (morphemes 1))))
      (is (all-there glosses))
      (is (= [4 8 "c at"] (extent (others 1)))))
    (testing "a whole-body save deleting a space and typing at a word's end"
      (assert-ok (api-call admin-request {:method :patch :path (str "/api/v1/texts/" text) :body {:body "thec at sats"}}))
      (is (= [[0 3 "the"] [3 7 "c at"] [8 12 "sats"]] (map extent words)))
      (is (= [[0 3 "the"] [3 7 "c at"] [8 12 "sats"]] (map extent morphemes)))
      (is (all-there glosses)))
    (testing "a word deleted whole goes with its morpheme and gloss"
      (let [res (edit-text text {:edits [(del 7 5)] :base (digest-of)})]
        (assert-ok res)
        (is (= "thec at" (-> res :body :text/body)))
        (assert-not-found (get-token admin-request (words 2)))
        (assert-not-found (get-token admin-request (morphemes 2)))
        (assert-not-found (get-span admin-request (glosses 2)))
        (is (all-there (take 2 glosses)))))))

(deftest a-layer-under-the-words-follows-them
  ;; H1: igt and ud on one project. ud's syntactic words nest under the words with a coextensive rule. An edit must move them
  ;; with their word, never delete them for not matching it.
  (let [{:keys [text words others]} (setup "dog cat eel" :other :child)
        syn others
        lemma (-> (create-span-layer admin-request (first (map #(:token/layer (:body (get-token admin-request %))) syn)) "Lemma")
                  :body :id)
        lemmas (mapv (fn [s w] (-> (create-span admin-request lemma [s] w) :body :id)) syn ["DOG" "CAT" "EEL"])
        layer-of (:token/layer (:body (get-token admin-request (first syn))))
        _ (assert-status 200 (api-call admin-request {:method :put :path (str "/api/v1/token-layers/" layer-of "/constraints/ud")
                                                      :body {:constraints [{:type "coextensive"}]}}))
        digest-of #(-> (get-text admin-request text) :body :text/digest)
        all-there (fn [ids] (every? #(= 200 (:status (get-span admin-request %))) ids))]
    (testing "a letter typed at a word's end"
      (assert-ok (edit-text text {:edits [(ins 3 "s")] :base (digest-of)}))
      (is (= [0 4 "dogs"] (extent (words 0)) (extent (syn 0))))
      (is (all-there lemmas)))
    (testing "a space typed inside a word"
      (assert-ok (edit-text text {:edits [(ins 6 " ")] :base (digest-of)}))
      (is (= [5 9 "c at"] (extent (words 1)) (extent (syn 1))))
      (is (all-there lemmas)))
    (testing "a whole-body save"
      (assert-ok (api-call admin-request {:method :patch :path (str "/api/v1/texts/" text) :body {:body "dogsc at eels"}}))
      (is (= [[0 4 "dogs"] [4 8 "c at"] [9 13 "eels"]] (map extent words) (map extent syn)))
      (is (all-there lemmas)))))

(deftest nodes-beside-the-words-follow-the-words
  ;; UMR's node layer beside the words: the words decide and each node stays
  ;; on its word.
  (let [{:keys [text words nodes]} (setup "dog cat eel" :nodes true)
        digest-of #(-> (get-text admin-request text) :body :text/digest)]
    (testing "a letter typed at a word's end"
      (assert-ok (edit-text text {:edits [(ins 3 "s")] :base (digest-of)}))
      (is (= [0 4 "dogs"] (extent (words 0)) (extent (nodes 0)))))
    (testing "a space typed inside a word"
      (assert-ok (edit-text text {:edits [(ins 6 " ")] :base (digest-of)}))
      (is (= [5 9 "c at"] (extent (words 1)) (extent (nodes 1)))))
    (testing "a stretch over two words typed over"
      (assert-ok (edit-text text {:edits [{:type "replace" :index 3 :length 3 :value "X"}] :base (digest-of)}))
      (is (= "dogX at eel" (-> (get-text admin-request text) :body :text/body)))
      (is (= [0 4 "dogX"] (extent (words 0)) (extent (nodes 0))))
      (is (= [5 7 "at"] (extent (words 1)) (extent (nodes 1)))))))

(deftest nodes-beside-the-words-take-their-words-outcome
  ;; A node layer beside the words (a UMR-only text, or ud and UMR on one
  ;; text): a node never differs from its word.
  (doseq [[label body edit child] [["a letter typed after `200`" "200 dollars" (ins 3 "x") false]
                                   ["a letter typed after `就` in a text without spaces" "他就去" (ins 2 "x") false]
                                   ["a space typed inside a word" "dog cat eel" (ins 5 " ") false]
                                   ["a stretch over two words typed over" "dog cat eel" {:type "replace" :index 2 :length 3 :value "X"} false]
                                   ["ud's syntactic words under the words" "dog cat eel" (ins 3 "s") true]]]
    (testing label
      (let [{:keys [text words nodes node-layer]} (setup body :nodes true :other (when child :child) :runs (when (= body "他就去") :chars))
            over (when (< 1 (count words))
                   (-> (create-token admin-request node-layer text
                                     (first (extent (words 0))) (second (extent (words 1))))
                       :body :id))
            base (-> (get-text admin-request text) :body :text/digest)]
        (assert-ok (edit-text text {:edits [edit] :base base}))
        ;; a node whose word went (joined into another) keeps the letters it
        ;; has, as nothing goes unless all its letters do
        (doseq [[w n] (map vector words nodes)]
          (if (extent w)
            (is (= (extent w) (extent n)) (str label ": word " (extent w) " node " (extent n)))
            (is (some? (extent n)) (str label ": the node of a word joined into another is kept"))))
        (when (and over (extent (words 0)) (extent (words 1)))
          (is (= [(first (extent (words 0))) (second (extent (words 1)))] (take 2 (extent over)))
              (str label ": a node over two words")))))))

(deftest a-word-layer-that-splits-on-space
  ;; ud (Luke, 2026-09-30): the plain rule, but a space typed inside a word
  ;; splits it, the word and what is as long as it going on the half sharing
  ;; more letters (`split-spaced-words`), the other half a word of its own (2026-10-02). F1:
  ;; `walkdd`, Backspace, ` home` keeps the analysis.
  (let [{:keys [text words others]} (setup "a walkdd cat" :split true :other :child)
        digest-of #(-> (get-text admin-request text) :body :text/digest)]
    (testing "a letter deleted inside and a word typed after"
      (assert-ok (edit-text text {:edits [(del 7 1) (ins 7 " home")] :base (digest-of)}))
      (is (= "a walkd home cat" (-> (get-text admin-request text) :body :text/body)))
      (is (= [2 7 "walkd"] (extent (words 1)) (extent (others 1)))))
    (testing "a space typed inside a word splits it"
      (let [res (edit-text text {:edits [(ins 14 " ")] :base (digest-of)})
            made (filter :layer (-> res :body :reshape :tokens))]
        (assert-ok res)
        (is (= [15 17 "at"] (extent (words 2)) (extent (others 2))))
        ;; Q2-UD-POLISH-2: the other part is a word of its own, with a token
        ;; under it on each layer the word had one as long as it on
        (is (= 3 (count made) (count (distinct (map :layer made)))) "a word, a morpheme and the other layer's token")
        (is (every? #(= [13 14 "c"] (extent (:id %))) made))))
    (testing "a deleted space joins the two words (Luke, 2026-12-29, see `word-join-test`)"
      (assert-ok (edit-text text {:edits [(del 1 1)] :base (digest-of)}))
      (is (= [[0 6 "awalkd"] nil] [(extent (words 0)) (extent (words 1))])))))

(deftest a-split-word-keeps-its-morphemes-and-deals-out-only-syntactic-words
  ;; FX6-SPLIT (N1-CASCADE-5, 2026-10-06): a project whose word layer splits
  ;; on space, with a morpheme layer and a layer of role `syntactic-word`
  ;; under the words. A space typed inside `singers`, analysed as two
  ;; morphemes as long as it (si + ngers, each glossed), leaves both
  ;; morphemes and their glosses on `sing` and gives `ers` a new bare
  ;; morpheme and syntactic word. A multi-word token's two syntactic words
  ;; still go one to each part.
  (let [{:keys [text words morphemes glosses layers]} (setup "singers cant" :split true)
        {word-layer :words morph-layer :morphemes gloss-layer :glosses} layers
        sw (-> (create-token-layer-opts admin-request (:text layers) "Syntactic words" {:parent-token-layer-id word-layer})
               :body :id)
        _ (assert-status 204 (api-call admin-request {:method :put
                                                      :path (str "/api/v1/token-layers/" sw "/config/plaid/role")
                                                      :body "syntactic-word"}))
        ;; singers: a second morpheme as long as it, glossed
        ngers (-> (create-token admin-request morph-layer text 0 7 2) :body :id)
        ngers-gloss (-> (create-span admin-request gloss-layer [ngers] "G2") :body :id)
        sing-sw (-> (create-token admin-request sw text 0 7 0) :body :id)
        ;; cant: ca + nt
        ca (-> (create-token admin-request sw text 8 12 0) :body :id)
        nt (-> (create-token admin-request sw text 8 12 1) :body :id)
        digest-of #(-> (get-text admin-request text) :body :text/digest)
        made-of (fn [res] (->> (-> res :body :reshape :tokens) (filter :layer)
                               (map (fn [{:keys [id layer]}] [(str layer) (extent id)])) set))]
    (testing "singers: the morphemes stay on sing with their glosses"
      (let [res (edit-text text {:edits [(ins 4 " ")] :base (digest-of)})]
        (assert-ok res)
        (is (= "sing ers cant" (-> (get-text admin-request text) :body :text/body)))
        (is (= [0 4 "sing"] (extent (words 0)) (extent (morphemes 0)) (extent ngers) (extent sing-sw)))
        (is (= 200 (:status (get-span admin-request (glosses 0)))))
        (is (= 200 (:status (get-span admin-request ngers-gloss))))
        (is (= #{[(str word-layer) [5 8 "ers"]] [(str morph-layer) [5 8 "ers"]] [(str sw) [5 8 "ers"]]}
               (made-of res)))))
    (testing "cant: the syntactic words go one to each part, the morpheme stays with the word"
      (let [res (edit-text text {:edits [(ins 11 " ")] :base (digest-of)})]
        (assert-ok res)
        (is (= "sing ers ca nt" (-> (get-text admin-request text) :body :text/body)))
        (is (= [9 11 "ca"] (extent ca) (extent (words 1)) (extent (morphemes 1))))
        (is (= [12 14 "nt"] (extent nt)))
        (is (= #{[(str word-layer) [12 14 "nt"]] [(str morph-layer) [12 14 "nt"]]}
               (made-of res)))))))

(deftest a-node-is-never-deleted-while-its-word-stays
  ;; REV2 M3: `cat eel` typed over as `one`: a node goes only with its word.
  (let [{:keys [text words nodes]} (setup "dog cat eel fox." :nodes true)
        base (-> (get-text admin-request text) :body :text/digest)]
    (assert-ok (edit-text text {:edits [{:type "replace" :index 4 :length 7 :value "one"}] :base base}))
    (doseq [[w n] (map vector words nodes)]
      (when (extent w)
        (is (= (extent w) (extent n)) (str "word " (extent w) " node " (extent n)))))))

(deftest a-line-typed-before-the-first-sentence-is-a-sentence-of-its-own
  ;; REV3 N1: the first sentence keeps its id and what hangs off it, and the
  ;; answer names the sentence made
  (let [{:keys [text sentences]} (setup "Hi.\nThe end.")
        base (-> (get-text admin-request text) :body :text/digest)
        res (edit-text text {:edits [(ins 0 "Oh.\n")] :base base})
        sents (->> (psc/q db {:select [:id :begin :end_] :from [:tokens]
                              :where [:and [:= :text_id (str text)] [:= :token_layer_id (str sentences)]]})
                   (sort-by :begin))]
    (assert-ok res)
    (is (= [[0 4] [4 16]] (map (juxt :begin :end_) sents)))
    (is (some #(and (= (str (:id (first sents))) (str (:id %))) (= 0 (:begin %)) (some? (:layer %)))
              (-> res :body :reshape :tokens))
        (pr-str (-> res :body :reshape :tokens)))))

(deftest an-empty-segment-at-a-growing-rows-end-stays-at-its-end
  ;; REV4 R3: legacy data can hold an empty time-alignment segment at a row's
  ;; end; text typed there saves, and the empty segment stays at the row's end
  (let [{:keys [text]} (setup "Hi. The end.")
        tl (:text/layer (:body (get-text admin-request text)))
        rows (-> (create-token-layer-opts admin-request tl "Rows" {:overlap-mode "non-overlapping"}) :body :id)
        r1 (-> (create-token admin-request rows text 0 3) :body :id)
        empty (-> (create-token admin-request rows text 3 3) :body :id)
        r2 (-> (create-token admin-request rows text 4 12) :body :id)
        base (-> (get-text admin-request text) :body :text/digest)]
    (assert-ok (edit-text text {:edits [{:type "insert" :index 3 :value "x" :side "before"}] :base base}))
    (is (= [0 4 "Hi.x"] (extent r1)))
    (is (= [4 4 ""] (extent empty)))
    (is (= [5 13 "The end."] (extent r2)))))

(defn- rows-setup
  "igt's layers as its Media tab has them: sentences, words, morphemes
  under them with igt's rules, and rows beside them, a span
  on every token, and an empty row at each of `points` (legacy data)."
  [body sents words rows points & [split]]
  (let [proj (create-test-project admin-request "RowsProj")
        tl (-> (create-text-layer admin-request proj "TL") :body :id)
        mk-layer (fn [n opts] (-> (create-token-layer-opts admin-request tl n opts) :body :id))
        s (mk-layer "Sentences" {:overlap-mode "partitioning"})
        w (mk-layer "Words" {:overlap-mode "non-overlapping" :parent-token-layer-id s})
        _ (when split
            (assert-status 204 (api-call admin-request {:method :put :path (str "/api/v1/token-layers/" w "/config/plaid/splitOnSpace")
                                                        :body true})))
        m (mk-layer "Morphemes" {:overlap-mode "any" :parent-token-layer-id w})
        a (mk-layer "Rows" {:overlap-mode "non-overlapping"})
        sl (into {} (map (fn [l] [l (-> (create-span-layer admin-request l "V") :body :id)])) [s w m a])
        _ (assert-status 200 (api-call admin-request {:method :put :path (str "/api/v1/token-layers/" m "/constraints/igt")
                                                      :body {:constraints [{:type "coextensive"} {:type "single-link"}]}}))
        doc (create-test-document admin-request proj "Doc")
        text (-> (create-text admin-request tl doc body) :body :id)
        _ (assert-created (bulk-create-tokens admin-request (mapv (fn [[b e]] {:token-layer-id s :text text :begin b :end e}) sents)))
        mk (fn [l b e] (let [t (-> (create-token admin-request l text b e) :body :id)]
                         (create-span admin-request (sl l) [t] "V")
                         t))
        _ (doseq [[b e] words] (mk w b e) (mk m b e))
        rs (mapv (fn [[b e]] (mk a b e)) rows)
        ps (mapv (fn [p] (-> (create-token admin-request a text p p) :body :id)) points)]
    {:text text :rows rs :points ps}))

(deftest an-empty-row-in-whitespace-after-a-row-saves
  ;; REV5 L3, answered 409 until REV-r4d: legacy data with an empty row
  ;; inside the whitespace after a row, text typed there. A row takes the
  ;; text as its sentence does: typed past the space, the next one (Luke,
  ;; 2026-10-15), and the empty row stays before it. A line typed there goes
  ;; to the row before, and the empty row to its end.
  (let [{:keys [text rows points]} (rows-setup "Hi.  Yo. End." [[0 5] [5 9] [9 13]] [[0 3] [5 8] [9 13]]
                                               [[0 3] [5 8] [9 13]] [4])
        r (edit-text text {:edits [(ins 4 "x")]})]
    (is (= 200 (:status r)) (pr-str (:body r)))
    (is (= "Hi. x Yo. End." (:text/body (:body r))))
    (is (= [[0 3] [4 9] [10 14]] (map #(take 2 (extent %)) rows)))
    (is (= [4 4] (take 2 (extent (first points))))))
  (let [{:keys [text rows points]} (rows-setup "Hi.  Yo. End." [[0 5] [5 9] [9 13]] [[0 3] [5 8] [9 13]]
                                               [[0 3] [5 8] [9 13]] [4])
        r (edit-text text {:edits [(ins 4 "x\n")]})]
    (is (= 200 (:status r)) (pr-str (:body r)))
    (is (= "Hi. x\n Yo. End." (:text/body (:body r))))
    (is (= [[0 5] [7 10] [11 15]] (map #(take 2 (extent %)) rows)))
    (is (= [5 5] (take 2 (extent (first points)))))))

(deftest rows-over-sentences-with-their-whitespace-save-text-typed-between-them
  ;; REV2-TEXT-1 and -2: rows as a script or an import may make them, each a
  ;; sentence with its whitespace. Text typed inside the whitespace between
  ;; two of them answered 409 (the next row took it with its sentence, the
  ;; row before kept its end past it), and a row over a sentence of only
  ;; whitespace left the text that sentence took in no row. Text typed in
  ;; the whitespace where such a row meets the next sentence counts as typed
  ;; at the boundary, so each row stays on its sentence (FX-E-TEXT,
  ;; REV4-TEXT-1), and at its edge goes with the sentence that takes it.
  (doseq [[label change want-body want-rows]
          [["one insert" {:edits [(ins 4 "X")]} "Hi. X  The end." [[0 4] [4 15]]]
           ["two inserts" {:edits [(ins 4 "X") (ins 6 "Y")]} "Hi. X Y The end." [[0 4] [4 16]]]
           ["a whole-body save" {:body "Hi. X  The end."} "Hi. X  The end." [[0 4] [4 15]]]
           ["at the row's edge" {:edits [(ins 6 "So ")]} "Hi.   So The end." [[0 6] [6 17]]]]]
    (testing label
      (let [{:keys [text rows]} (rows-setup "Hi.   The end." [[0 6] [6 14]] [[0 3] [6 9] [10 14]] [[0 6] [6 14]] [])
            r (edit-text text change)]
        (is (= 200 (:status r)) (pr-str (:body r)))
        (is (= want-body (:text/body (:body r))))
        (is (= want-rows (map #(vec (take 2 (extent %))) rows))))))
  (let [{:keys [text rows]} (rows-setup "Hi.  The end." [[0 4] [4 5] [5 13]] [[0 3] [5 8] [9 13]] [[0 4] [4 5] [5 13]] [])
        r (edit-text text {:edits [(ins 4 "X")]})]
    (is (= 200 (:status r)) (pr-str (:body r)))
    (is (= [[0 4 "Hi. "] [4 6 "X "] [6 14 "The end."]] (map extent rows)))))

(deftest a-row-keeps-every-letter-and-takes-what-its-sentence-takes-at-its-edge
  ;; REV4-TEXT-2: with ud's splitOnSpace a space typed inside a word a row
  ;; covers left one part of the word out of the row. REV4-TEXT-3: a row over
  ;; part of a sentence did not take text typed at its edge that the
  ;; sentence takes only by the gap-fill (at the end of the text, a line)
  (doseq [[label body sents words rows split change want-body want-rows]
          [["a space typed in a word a row covers" "ab cd. Ef gh." [[0 7] [7 13]] [[0 2] [3 6] [7 9] [10 13]] [[3 6]]
            true {:edits [(ins 4 " ")]} "ab c d. Ef gh." [[3 7]]]
           ["a space typed in a row's last word" "ab cd. Ef gh." [[0 7] [7 13]] [[0 2] [3 6] [7 9] [10 13]] [[0 9]]
            true {:edits [(ins 8 " ")]} "ab cd. E f gh." [[0 10]]]
           ["text typed at the end of the text" "Ab cd." [[0 6]] [[0 2] [3 6]] [[0 2] [3 6]]
            false {:edits [(ins 6 " X")]} "Ab cd. X" [[0 2] [3 8]]]
           ["a line typed after a row ending on a line break" "Ab cd.\nEf." [[0 7] [7 10]] [[0 2] [3 6] [7 10]] [[0 2] [3 7] [7 10]]
            false {:edits [(ins 7 "X\n")]} "Ab cd.\nX\nEf." [[0 2] [3 9] [9 12]]]]]
    (testing label
      (let [{:keys [text rows]} (rows-setup body sents words rows [] split)
            r (edit-text text change)]
        (is (= 200 (:status r)) (pr-str (:body r)))
        (is (= want-body (:text/body (:body r))))
        (is (= want-rows (map #(vec (take 2 (extent %))) rows)))))))

(deftest a-row-keeps-text-typed-in-its-whitespace-off-a-sentence-edge
  ;; A row whose edge sits in the whitespace off a sentence's edge (a script's
  ;; row, the apps make none) keeps the text typed in that whitespace, and
  ;; the row beside it, following its sentence or not, meets it there.
  (doseq [[label body sents words rows change want-body want-rows]
          [["a row over part of a sentence" "Ab cd.   Ef gh." [[0 9] [9 15]] [[0 2] [3 6] [9 11] [12 15]] [[3 9] [9 15]]
            {:edits [(ins 7 "So")]} "Ab cd. So  Ef gh." [[3 11] [11 17]]]
           ["a row ending inside the whitespace" "Hi.   The end." [[0 6] [6 14]] [[0 3] [6 9] [10 14]] [[0 5] [6 14]]
            {:edits [(ins 4 "So")]} "Hi. So  The end." [[0 7] [7 16]]]
           ["a whole-body save" "Hi.   The end." [[0 6] [6 14]] [[0 3] [6 9] [10 14]] [[0 5] [6 14]]
            {:body "Hi. So  The end."} "Hi. So  The end." [[0 7] [7 16]]]
           ["a row holding a line break and the next line's space" "Ab cd.\n Ef gh." [[0 8] [8 14]] [[0 2] [3 6] [8 10] [11 14]]
            [[3 8] [8 14]] {:edits [(ins 7 "So")]} "Ab cd.\nSo Ef gh." [[3 10] [10 16]]]
           ["a row holding the line break after a sentence" "Hi. \nThe end." [[0 5] [5 13]] [[0 3] [5 8] [9 13]]
            [[0 3] [3 13]] {:edits [(ins 4 "So")]} "Hi. So\nThe end." [[0 3] [3 15]]]
           ["a row over part of the next sentence" "Ab cd.  \nEf gh." [[0 9] [9 15]] [[0 2] [3 6] [9 11] [12 15]]
            [[0 6] [7 11]] {:edits [(ins 8 "So")]} "Ab cd.  So\nEf gh." [[0 7] [7 13]]]]]
    (testing label
      (let [{:keys [text rows]} (rows-setup body sents words rows [])
            r (edit-text text change)]
        (is (= 200 (:status r)) (pr-str (:body r)))
        (is (= want-body (:text/body (:body r))))
        (is (= want-rows (map #(vec (take 2 (extent %))) rows)))))))

(deftest a-space-typed-in-a-row-of-a-text-with-no-words-saves
  ;; REV6-TEXT-1: with ud's splitOnSpace on the word layer and no word token
  ;; yet (a transcript typed on the Media tab with Tokenize new text off, or
  ;; in a script without spaces), a space typed inside a row was refused
  ;; with 409: the row was split as a word and the part made overlapped it.
  (doseq [[label change want-body want-rows]
          [["a space in a word" {:edits [(ins 1 " ")]} "A na runs. Ben sits." [[0 10] [11 20]]]
           ["a tab beside a space" {:edits [(ins 4 "\t")]} "Ana \truns. Ben sits." [[0 10] [11 20]]]
           ["a word typed" {:edits [(ins 4 "and ")]} "Ana and runs. Ben sits." [[0 13] [14 23]]]
           ["a whole-body save" {:body "Ana runs fast. Ben sits."} "Ana runs fast. Ben sits." [[0 14] [15 24]]]
           ["Thai" {:edits [(ins 9 " ")]} nil nil]]]
    (testing label
      (let [thai? (= label "Thai")
            body (if thai? "ฉันไปตลาดเมื่อวานนี้ แม่ซื้อผลไม้" "Ana runs. Ben sits.")
            {:keys [text rows]} (if thai?
                                  (rows-setup body [[0 21] [21 33]] [] [[0 20] [21 33]] [] true)
                                  (rows-setup body [[0 10] [10 19]] [] [[0 9] [10 19]] [] true))
            r (edit-text text change)]
        (is (= 200 (:status r)) (pr-str (:body r)))
        (is (= (or want-body "ฉันไปตลาด เมื่อวานนี้ แม่ซื้อผลไม้") (:text/body (:body r))))
        (is (= (or want-rows [[0 21] [22 34]]) (map #(vec (take 2 (extent %))) rows)))))))

(deftest a-row-edge-in-the-whitespace-saves-any-edit
  ;; REV3-TEXT-1: a row ending in the middle of the whitespace after its
  ;; sentence, beside a row beginning there that is not one sentence, made
  ;; every save of the text a 409, an edit anywhere. A row edge off a
  ;; sentence boundary stays where it is.
  (doseq [[label rows change want-rows]
          [["a letter typed in another word" [[0 4] [4 7]] {:edits [(ins 10 "X")]} [[0 4] [4 7]]]
           ["a row over two sentences" [[0 4] [4 11]] {:edits [(ins 10 "X")]} [[0 4] [4 12]]]
           ["a whole-body save" [[0 4] [4 11]] {:body "Ab.\n Cd. EXf."} [[0 4] [4 12]]]
           ["a letter typed in the first row" [[0 4] [4 7]] {:edits [(ins 1 "X")]} [[0 5] [5 8]]]]]
    (testing label
      (let [{:keys [text rows]} (rows-setup "Ab.\n Cd. Ef." [[0 5] [5 9] [9 12]] [[0 2] [5 7] [9 11]] rows [])
            r (edit-text text change)]
        (is (= 200 (:status r)) (pr-str (:body r)))
        (is (= want-rows (map #(vec (take 2 (extent %))) rows)))))))

(deftest an-overlap-refusal-names-the-layer
  ;; REV5 L3: should a rule ever leave two rows over the same text (here the
  ;; step that keeps an empty row at a row's edge is taken away), the save
  ;; is refused with a 409 naming the layer by its name
  (let [{:keys [text]} (rows-setup "Hi.  Yo. End." [[0 5] [5 9] [9 13]] [[0 3] [5 8] [9 13]]
                                   [[0 3] [5 8] [9 13]] [4])
        r (with-redefs [plaid.algos.text.plain/pin-points-to-edges (fn [_ _ _ points] points)]
            (edit-text text {:edits [(ins 4 "x\n")]}))]
    (is (= 409 (:status r)))
    (is (re-find #"layer \"Rows\"" (str (:error (:body r)))) (pr-str (:body r)))
    (is (not (re-find #"[0-9a-f]{8}-[0-9a-f]{4}-" (str (:body r)))) (pr-str (:body r)))))

(deftest an-empty-row-at-a-rows-edge-and-text-typed-there-saves
  ;; REV-r4d: an empty time-alignment row at the end of a row and text typed
  ;; at that point with no `side` answered 500 "The new body could not be
  ;; applied." (the row grew over the empty row)
  (doseq [[at op want] [[3 (ins 3 " Oh") [6 6]] [3 (ins 3 "x") [4 4]] [12 (ins 12 " Oh") [15 15]]]]
    (testing (pr-str at op)
      (let [{:keys [text points]} (rows-setup "Hi. The end." [[0 4] [4 12]] [[0 3] [4 7] [8 12]] [[0 3] [4 12]] [at])
            r (edit-text text {:edits [op]})]
        (is (= 200 (:status r)) (pr-str (:body r)))
        (is (= want (take 2 (extent (first points)))))))))

(deftest an-empty-row-a-row-that-follows-its-sentence-grows-over-saves
  ;; REV-r4d oracle: a row over its sentence follows the sentence, which can
  ;; take text before an empty row that stood apart from the row, not at its
  ;; edge. The empty row goes to the row's edge on the side it stood, where
  ;; it answered 409 for two rows over the same text.
  (let [{:keys [text rows points]} (rows-setup "mat\nكتاب tat" [[0 4] [4 9] [9 12]] [[0 3] [4 8] [9 12]]
                                               [[0 3] [4 8] [9 12]] [8])
        r (api-call admin-request {:method :patch :path (str "/api/v1/texts/" text) :body {:body "XZ XZ XZ"}})]
    (is (= 200 (:status r)) (pr-str (:body r)))
    ;; the body's diff keeps only the space, so every word goes (R42). The
    ;; last sentence, typed over whole, is the one left, it covers the text
    ;; after the gap-fill, and the row over it follows it, with the empty
    ;; row at its start
    (is (= [0 8] (take 2 (extent (peek rows)))))
    (is (= [0 0] (take 2 (extent (first points)))))))

(deftest every-layer-takes-an-edit-the-plain-way-with-no-key
  ;; One rule set (Luke, 2026-10-01): a layer whose config says nothing about
  ;; edits takes them the plain way, as igt's, ud's and UMR's layers do.
  (doseq [[label body edit want] [["a space typed inside a word" "the cat sat" (ins 5 " ") [4 8 "c at"]]
                                  ["a letter typed at a word's end" "the cat sat" (ins 7 "s") [4 8 "cats"]]
                                  ["a deleted space" "the cat sat" (del 7 1) [4 7 "cat"]]]]
    (testing label
      (let [{:keys [text words morphemes glosses]} (setup body)
            base (-> (get-text admin-request text) :body :text/digest)]
        (assert-ok (edit-text text {:edits [edit] :base base}))
        (is (= want (extent (words 1)) (extent (morphemes 1))))
        (is (every? #(= 200 (:status (get-span admin-request %))) glosses))))))

(deftest a-whole-body-save-takes-the-plain-way-with-no-key
  (let [{:keys [text words morphemes glosses]} (setup "the cat sat")]
    (assert-ok (api-call admin-request {:method :patch :path (str "/api/v1/texts/" text) :body {:body "the c at sats"}}))
    (is (= [[0 3 "the"] [4 8 "c at"] [9 13 "sats"]] (map extent words) (map extent morphemes)))
    (is (every? #(= 200 (:status (get-span admin-request %))) glosses))))

(deftest a-plain-api-clients-layers-take-the-plain-way
  ;; a layer made by a script: one root layer, no parent, no partition, no config
  (let [proj (create-test-project admin-request "ApiProj")
        doc (create-test-document admin-request proj "Doc")
        tl (-> (create-text-layer admin-request proj "TL") :body :id)
        toks (-> (create-token-layer admin-request tl "Tokens") :body :id)
        text (-> (create-text admin-request tl doc "the cat sat") :body :id)
        ts (mapv (fn [[b e]] (-> (create-token admin-request toks text b e) :body :id)) [[0 3] [4 7] [8 11]])]
    (assert-ok (edit-text text {:edits [(ins 5 " ") (ins 12 "s")] :base (digest/text-digest "the cat sat")}))
    (is (= [[0 3 "the"] [4 8 "c at"] [9 13 "sats"]] (map extent ts)))
    (assert-ok (api-call admin-request {:method :patch :path (str "/api/v1/texts/" text) :body {:body "the c atsats"}}))
    (is (= [[0 3 "the"] [4 8 "c at"] [8 12 "sats"]] (map extent ts)))))

(deftest umr-only-words-and-nodes-take-the-plain-way
  ;; UMR's own words (no key) and its nodes beside them: the words decide,
  ;; each node keeps to its word, on both paths
  (let [{:keys [text words nodes]} (setup "dog cat eel" :nodes true)
        digest-of #(-> (get-text admin-request text) :body :text/digest)]
    (assert-ok (edit-text text {:edits [(ins 5 " ")] :base (digest-of)}))
    (is (= [4 8 "c at"] (extent (words 1)) (extent (nodes 1))))
    (assert-ok (api-call admin-request {:method :patch :path (str "/api/v1/texts/" text) :body {:body "dogs c at eel"}}))
    (is (= [[0 4 "dogs"] [5 9 "c at"] [10 13 "eel"]] (map extent words) (map extent nodes)))))

(deftest words-typed-over-as-words-go
  ;; R42, superseding Luke's 2026-09-21 ruling that a replaced word keeps its
  ;; annotations: a stretch of whole words typed over deletes each word with
  ;; its node, on both paths, whatever is typed in its place.
  (testing "`不 大` typed over as `x y`"
    (let [{:keys [text words nodes]} (setup "我 不 大 好 。" :nodes true)
          base (-> (get-text admin-request text) :body :text/digest)]
      (assert-ok (edit-text text {:edits [{:type "replace" :index 2 :length 3 :value "x y"}] :base base}))
      (is (= [[0 1 "我"] nil nil [6 7 "好"] [8 9 "。"]] (map extent words) (map extent nodes)))))
  (testing "and as a whole body"
    (let [{:keys [text words nodes]} (setup "我 不 大 好 。" :nodes true)]
      (assert-ok (edit-text text {:body "我 x y 好 。"}))
      (is (= [[0 1 "我"] nil nil [6 7 "好"] [8 9 "。"]] (map extent words) (map extent nodes)))))
  (testing "`cat eel` typed over as `one` deletes both, with the node of `eel` and the relation on it"
    (let [{:keys [text words nodes node-layer]} (setup "dog cat eel fox." :nodes true)
          sl (-> (create-span-layer admin-request node-layer "Concept") :body :id)
          rl (-> (create-relation-layer admin-request sl "Edges") :body :id)
          [sd _ se] (mapv (fn [n] (-> (create-span admin-request sl [n] "C") :body :id)) (take 3 nodes))
          rel (-> (create-relation admin-request rl se sd "ARG0") :body :id)
          base (-> (get-text admin-request text) :body :text/digest)]
      (assert-ok (edit-text text {:edits [{:type "replace" :index 4 :length 7 :value "one"}] :base base}))
      (is (= "dog one fox." (-> (get-text admin-request text) :body :text/body)))
      (is (nil? (extent (words 1))))
      (is (nil? (extent (words 2))))
      (is (nil? (extent (nodes 2))))
      (is (= 404 (:status (get-relation admin-request rel)))))))

(deftest a-root-word-layer-with-a-layer-under-it-decides
  ;; REV-one-rule F6: words a script made on a root layer, morphemes on a
  ;; layer that forbids overlap under them. The words decide, so a word with
  ;; no morphemes grows at its edge, and the morphemes follow their words.
  (let [proj (create-test-project admin-request "RootWordsProj")
        doc (create-test-document admin-request proj "Doc")
        tl (-> (create-text-layer admin-request proj "TL") :body :id)
        s (-> (create-token-layer-opts admin-request tl "S" {:overlap-mode "partitioning"}) :body :id)
        w (-> (create-token-layer-opts admin-request tl "W" {:overlap-mode "non-overlapping"}) :body :id)
        m (-> (create-token-layer-opts admin-request tl "M" {:overlap-mode "non-overlapping" :parent-token-layer-id w}) :body :id)
        text (-> (create-text admin-request tl doc "the dogs ran. cat sat.") :body :id)
        _ (assert-created (bulk-create-tokens admin-request [{:token-layer-id s :text text :begin 0 :end 14}
                                                             {:token-layer-id s :text text :begin 14 :end 22}]))
        ws (mapv (fn [[b e]] (-> (create-token admin-request w text b e) :body :id)) [[0 3] [4 8] [9 13] [14 17] [18 22]])
        ms (mapv (fn [[b e]] (-> (create-token admin-request m text b e) :body :id)) [[4 7] [7 8]])
        base (digest/text-digest "the dogs ran. cat sat.")]
    (assert-ok (edit-text text {:edits [(ins 3 "x") (ins 9 "x") (ins 16 "x")] :base base}))
    (is (= [[0 4 "thex"] [5 10 "dogsx"] [11 15 "ran."] [16 20 "xcat"] [21 25 "sat."]] (map extent ws)))
    (is (= [[5 8 "dog"] [8 10 "sx"]] (map extent ms)))))

(deftest a-head-sentence-is-made-only-on-the-words-partition
  ;; REV-one-rule F7: a document partition of one token beside the sentences
  ;; is never split by a line typed before the first sentence
  (let [{:keys [text sentences]} (setup "Hi.\nThe end." :sents [[0 4] [4 12]])
        tl (:text/layer (:body (get-text admin-request text)))
        dl (-> (create-token-layer-opts admin-request tl "Document" {:overlap-mode "partitioning"}) :body :id)
        _ (assert-created (bulk-create-tokens admin-request [{:token-layer-id dl :text text :begin 0 :end 12}]))
        layer-extents (fn [l] (->> (psc/q db {:select [:begin :end_] :from [:tokens]
                                              :where [:and [:= :text_id (str text)] [:= :token_layer_id (str l)]]})
                                   (map (juxt :begin :end_)) sort))]
    (assert-ok (edit-text text {:edits [(ins 0 "Oh.\n")] :base (digest/text-digest "Hi.\nThe end.")}))
    (is (= [[0 4] [4 8] [8 16]] (layer-extents sentences)))
    (is (= [[0 16]] (layer-extents dl)))))

(deftest a-whole-body-save-never-deletes-a-word-with-a-letter-left
  ;; REV2-one-rule G1: a body save that deletes the space or the sentence
  ;; break between two words, and letters beside it, keeps every word with a
  ;; letter left, as the same change sent as edits does
  (doseq [[old new sents want] [["who reported prior discrimination often." "who reportedimination often." nil
                                 [[0 3 "who"] [4 12 "reported"] nil [12 21 "imination"] [22 28 "often."]]]
                                ["xx yy abc.\ndefb. zz ww." "xx yy abfb. zz ww." [[0 11] [11 23]]
                                 [[0 2 "xx"] [3 5 "yy"] [6 8 "ab"] [8 11 "fb."] [12 14 "zz"] [15 18 "ww."]]]
                                ["人你大。\n见界小天。" "人你小天。" [[0 5] [5 10]]
                                 [[0 2 "人你"] [2 5 "小天。"]]]]]
    (testing (pr-str old)
      (let [{:keys [text words morphemes]} (setup old :sents (or sents [[0 (count old)]]))]
        (assert-ok (edit-text text {:body new}))
        (is (= new (-> (get-text admin-request text) :body :text/body)))
        (is (= want (map extent words)) (pr-str (map extent words)))
        (is (= (map extent words) (map extent morphemes)))))))

(deftest several-words-typed-over-as-one-are-a-delete-and-an-insert
  ;; `the area` typed over as `tlaak` is a delete and an insert (R42). The
  ;; `t` the two share at the start is a letter inside `the`, and a gap over
  ;; two or more words trims only back to a word edge (R60), so `the` does
  ;; not keep it: both words go with their nodes, and `tlaak` is in no word.
  ;; Before R60 `the` kept its `t` and took `tlaak` with its node.
  (let [{:keys [text words nodes]} (setup "see the area now" :nodes true)]
    (assert-ok (edit-text text {:edits [{:type "replace" :index 4 :length 8 :value "tlaak"}]
                                :base (digest/text-digest "see the area now")}))
    (is (= "see tlaak now" (-> (get-text admin-request text) :body :text/body)))
    (is (nil? (extent (words 1))))
    (is (nil? (extent (nodes 1))))
    (is (nil? (extent (words 2))))
    (is (nil? (extent (nodes 2))))
    (is (= [0 3 "see"] (extent (words 0))))
    (is (= [10 13 "now"] (extent (words 3))))))

(deftest text-typed-at-a-sentences-start-belongs-to-that-sentence
  ;; Luke (2026-10-15): text typed after the space between two sentences
  ;; belongs to the sentence that follows, edits and a whole-body save
  ;; alike, and each sentence keeps its id and what is on it. The
  ;; whole-body save's diff types `n The` after `The` (Q3), so the old word
  ;; reads `Then` and the typed `The` is in no word.
  (doseq [[label change the] [["edits" (fn [_] {:edits [(ins 13 "Then ")]}) [18 21 "The"]]
                              ["edits typed a key at a time" (fn [_] {:edits (mapv #(ins (+ 13 %) (str (nth "Then " %))) (range 5))})
                               [18 21 "The"]]
                              ["a whole-body save" (fn [_] {:body "The dog ran. Then The cat sat."}) [13 17 "Then"]]]]
    (testing label
      (let [old "The dog ran. The cat sat."
            {:keys [text sentences words glosses]} (setup old :sents [[0 13] [13 25]])
            sent-ids (->> (psc/q db {:select [:id :begin] :from [:tokens]
                                     :where [:and [:= :text_id (str text)] [:= :token_layer_id (str sentences)]]})
                          (sort-by :begin) (mapv :id))
            translations (-> (create-span-layer admin-request sentences "Translation") :body :id)
            ts (mapv (fn [s v] (-> (create-span admin-request translations [s] v) :body :id)) sent-ids ["T1" "T2"])
            res (edit-text text (assoc (change old) :base (digest/text-digest old)))]
        (assert-ok res)
        (is (= "The dog ran. Then The cat sat." (-> (get-text admin-request text) :body :text/body)))
        (is (= [[0 13 "The dog ran. "] [13 30 "Then The cat sat."]] (map extent sent-ids)))
        (is (= [[0 3 "The"] [4 7 "dog"] [8 12 "ran."] the [22 25 "cat"] [26 30 "sat."]] (map extent words)))
        (is (= ["T1" "T2"] (map #(-> (get-span admin-request %) :body :span/value) ts)))
        (is (every? #(= 200 (:status (get-span admin-request %))) glosses))))))

(deftest a-letter-like-character-is-a-letter-to-the-punctuation-rule
  ;; FX-I-FOLLOW 1: the words' ignored-tokens rule lists `'` as letter-like,
  ;; so a word `'` takes a letter typed against it, as igt reads it as a
  ;; word. Under the default rule it takes none (REV7-IGT-1).
  (doseq [[ignored expect] [[{:type "unicodePunctuation" :whitelist ["'"] :blacklist []} [3 5 "'x"]]
                            [{:type "unicodePunctuation" :whitelist [] :blacklist []} [3 4 "'"]]
                            [nil [3 4 "'"]]]]
    (let [{:keys [text words]} (setup "ab ' cd" :ignored ignored)
          digest (-> (get-text admin-request text) :body :text/digest)]
      (assert-ok (edit-text text {:edits [(ins 4 "x")] :base digest}))
      (is (= "ab 'x cd" (-> (get-text admin-request text) :body :text/body)))
      (is (= expect (extent (words 1))) (pr-str ignored)))))

(deftest punctuation-the-words-rule-leaves-out-stays-out-of-a-word-typed-against
  ;; PROD-PUNCT's second route (Luke, 2026-11-11): `, sipa` typed after
  ;; `kilu ama` made the word `ama,`. Under the words' ignored-tokens rule
  ;; the comma stays out of every word, "Tokenize new text" makes `sipa`,
  ;; and the morpheme and gloss on `ama` stay where they were. With no
  ;; rule, or one that leaves nothing out, as before.
  (doseq [[ignored want] [[{:type "unicodePunctuation" :whitelist [] :blacklist []} [5 8 "ama"]]
                          [{:type "blacklist" :whitelist [] :blacklist []} [5 9 "ama,"]]
                          [nil [5 9 "ama,"]]]]
    (let [{:keys [text words morphemes glosses layers]} (setup "kilu ama" :ignored ignored)
          digest (-> (get-text admin-request text) :body :text/digest)
          res (edit-text text {:edits [(ins 8 ", sipa")] :base digest :tokenize-layer (:words layers)})]
      (assert-ok res)
      (is (= "kilu ama, sipa" (-> (get-text admin-request text) :body :text/body)))
      (is (= [0 4 "kilu"] (extent (words 0))) (pr-str ignored))
      (is (= want (extent (words 1))) (pr-str ignored))
      (is (= want (extent (morphemes 1))) (pr-str ignored))
      (is (= 200 (:status (get-span admin-request (glosses 1)))))
      (is (= [[10 14 "sipa"]] (keep #(when (= (str (:words layers)) (str (:layer %)))
                                       [(:begin %) (:end %) (subs "kilu ama, sipa" (:begin %) (:end %))])
                                    (-> res :body :reshape :tokens)))
          (pr-str ignored)))))

(defn- declare-preserved! [layer keys]
  (assert-status 204 (api-call admin-request {:method :put
                                              :path (str "/api/v1/token-layers/" layer "/config/plaid/preserveOnSplit")
                                              :body keys})))

(defn- put-metadata! [token m]
  (assert-ok (api-call admin-request {:method :put :path (str "/api/v1/tokens/" token "/metadata") :body m})))

(defn- metadata-of [token]
  (:metadata (:body (get-token admin-request token))))

(deftest a-word-split-by-a-typed-space-honours-preserve-on-split
  ;; B3-1: a typed space that splits a word made its new parts, and the new
  ;; tokens under them, as bare rows, though the token split keeps what the
  ;; layer's `preserveOnSplit` names. A machine-parsed word split this way
  ;; left a part with no `prov`, which reads as a person's own work.
  ;; HUNT-igt R4: a token as long as the new part, made under it on each
  ;; layer the word had one as long as it on, is cut from nothing, so it
  ;; takes no keys (a morpheme nobody proposed, whose provDetail named
  ;; another form, read as machine work) and takes the precedence of the
  ;; token it stands beside, never none.
  (let [{:keys [text words morphemes others layers]} (setup "a walk cat" :split true :other :child)
        prov {"prov" "inferred" "provSource" "service:probe" "form" "cat"}]
    (declare-preserved! (:words layers) ["prov" "provSource"])
    (declare-preserved! (:morphemes layers) ["prov"])
    (assert-ok (update-token admin-request (morphemes 2) :precedence 1))
    (doseq [t [(words 2) (morphemes 2) (others 2)]] (put-metadata! t prov))
    (let [res (edit-text text {:edits [(ins 8 " ")] :base (-> (get-text admin-request text) :body :text/digest)})
          made (filter :layer (-> res :body :reshape :tokens))
          by-layer (into {} (map (juxt (comp str :layer) (comp metadata-of :id))) made)]
      (assert-ok res)
      (is (= "a walk c at" (-> (get-text admin-request text) :body :text/body)))
      (is (= 3 (count made)) (pr-str made))
      (testing "the new part of the word takes the keys its layer names, and only those"
        (is (= {"prov" "inferred" "provSource" "service:probe"} (by-layer (str (:words layers))))))
      (testing "a new token under it as long as it is bare, with the precedence of the one beside it"
        (let [m (first (filter #(= (str (:morphemes layers)) (str (:layer %))) made))]
          (is (empty? (by-layer (str (:morphemes layers)))))
          (is (= 1 (-> (get-token admin-request (:id m)) :body :token/precedence)))))
      (testing "a layer that declares nothing gets a bare token"
        (let [other-layer (str (-> (get-token admin-request (others 2)) :body :token/layer))]
          (is (contains? by-layer other-layer))
          (is (empty? (by-layer other-layer)))))
      (testing "the word the part was cut from keeps everything"
        (is (= prov (metadata-of (words 2))))))))

(deftest a-typed-space-numbers-the-new-part-s-token-under-a-word-storing-none
  ;; REV-R4-TOKENS T4: a word whose morpheme stores no precedence gave the
  ;; new part a morpheme storing none. It takes the first stored one's,
  ;; nulls last as the split route reads them, else 1.
  (let [{:keys [text morphemes layers]} (setup "a walk cat" :split true)]
    (is (nil? (-> (get-token admin-request (morphemes 2)) :body :token/precedence)))
    (let [res (edit-text text {:edits [(ins 8 " ")] :base (-> (get-text admin-request text) :body :text/digest)})
          m (first (filter #(= (str (:morphemes layers)) (str (:layer %))) (-> res :body :reshape :tokens)))]
      (assert-ok res)
      (is (some? m))
      (is (= 1 (-> (get-token admin-request (:id m)) :body :token/precedence))))
    (testing "beside a stored one, the stored one's"
      (assert-created (create-token admin-request (:morphemes layers) text 2 6 2))
      (let [res (edit-text text {:edits [(ins 4 " ")] :base (-> (get-text admin-request text) :body :text/digest)})
            m (first (filter #(= (str (:morphemes layers)) (str (:layer %))) (-> res :body :reshape :tokens)))]
        (assert-ok res)
        (is (= "a wa lk c at" (-> (get-text admin-request text) :body :text/body)))
        (is (= 2 (-> (get-token admin-request (:id m)) :body :token/precedence)))))))

(deftest a-token-under-a-split-word-reaching-over-the-cut-honours-preserve-on-split
  ;; The piece of a morpheme that reaches over the cut, made on the other
  ;; part, is cut from that morpheme and takes its keys.
  (let [{:keys [text words morphemes layers]} (setup "catdog" :split true)
        _ (assert-status 204 (delete-token admin-request (morphemes 0)))
        cat (-> (create-token admin-request (:morphemes layers) text 0 3) :body :id)
        dog (-> (create-token admin-request (:morphemes layers) text 3 6) :body :id)]
    (declare-preserved! (:words layers) ["prov"])
    (declare-preserved! (:morphemes layers) ["prov"])
    (put-metadata! (words 0) {"prov" "word"})
    (put-metadata! cat {"prov" "cat"})
    (put-metadata! dog {"prov" "dog"})
    (let [res (edit-text text {:edits [(ins 2 " ")] :base (-> (get-text admin-request text) :body :text/digest)})
          made (filter :layer (-> res :body :reshape :tokens))]
      (assert-ok res)
      (is (= "ca tdog" (-> (get-text admin-request text) :body :text/body)))
      (is (= #{[(str (:words layers)) [0 2 "ca"] {"prov" "word"}]
               [(str (:morphemes layers)) [0 2 "ca"] {"prov" "cat"}]}
             (set (map (fn [{:keys [id layer]}] [(str layer) (extent id) (metadata-of id)]) made)))))))

(deftest a-split-part-s-inherited-keys-are-in-its-history
  ;; REV-ACL-1: the keys a part takes from the word it was cut from went in
  ;; with no audit row, so every as-of read showed the part bare, and a
  ;; restore to any moment after the split deleted them again.
  (let [{:keys [doc text words layers]} (setup "a walk cat" :split true)]
    (declare-preserved! (:words layers) ["prov"])
    (put-metadata! (words 2) {"prov" "inferred"})
    (let [res (edit-text text {:edits [(ins 8 " ")] :base (-> (get-text admin-request text) :body :text/digest)})
          made (:id (first (filter #(= (str (:layer %)) (str (:words layers))) (-> res :body :reshape :tokens))))
          _ (assert-ok res)
          _ (Thread/sleep 20)
          ts (str (Instant/now))
          _ (Thread/sleep 20)
          _ (put-metadata! (words 0) {"x" 1})]
      (is (= {"prov" "inferred"} (metadata-of made)))
      (testing "an as-of read shows the inherited keys"
        (let [at (hread/document-rows-at db doc (Instant/parse ts))
              row (first (filter #(= (str (:id %)) (str made)) (:tokens at)))]
          (is (some? row))
          (is (= {"prov" "inferred"} (:metadata row)))))
      (testing "a restore to after the split keeps them"
        (assert-ok (api-call admin-request {:method :post :path (str "/api/v1/documents/" doc "/restore?as-of=" ts)}))
        (is (= {"prov" "inferred"} (metadata-of made)))))))

(deftest a-mark-typed-over-a-sentence-break-saves
  ;; core-text-tokens-r1#1: this was a 409, the word left outside its sentence
  (let [{:keys [text words sentences]} (setup "The dog.\nCat ran" :sents [[0 9] [9 16]]
                                              :runs nil
                                              :ignored {:type "unicodePunctuation" :whitelist [] :blacklist []})]
    ;; `dog.` as the runs make it, so the mark is cut from the word first
    (assert-ok (edit-text text {:edits [(del 7 1)]}))
    (assert-ok (edit-text text {:edits [{:type "replace" :index 7 :length 2 :value ",c"}]}))
    (is (= "The dog,cat ran" (-> (get-text admin-request text) :body :text/body)))
    (is (= [[0 3 "The"] [4 7 "dog"] [8 11 "cat"] [12 15 "ran"]] (mapv extent words)))
    (is (= [[0 8] [8 15]] (->> (psc/q db {:select [:begin :end_] :from [:tokens]
                                          :where [:= :token_layer_id (str sentences)]})
                               (map (juxt :begin :end_)) sort)))))

(deftest lines-pasted-over-the-first-sentences-leave-the-next-one-its-place
  ;; core-text-tokens-r6#1, in the stored rows and as of before the save
  (let [{:keys [doc text sentences]} (setup "One.\nTwo.\nThree." :sents [[0 5] [5 10] [10 16]])
        sents (fn [] (->> (psc/q db {:select [:id :begin :end_] :from [:tokens]
                                     :where [:= :token_layer_id (str sentences)]})
                          (sort-by :begin) (mapv (juxt (comp str :id) :begin :end_))))
        before (sents)
        third (first (last before))
        at (:ts (psc/q1 db {:select [[[:max :ts] :ts]] :from [:operations]}))]
    (assert-ok (edit-text text {:edits [{:type "replace" :index 0 :length 9 :value "Uno!\nDos!"}]}))
    (let [[head s3 :as after] (sents)]
      (is (= 2 (count after)))
      (is (= [0 10] (subvec head 1)))
      (is (not (some #{(first head)} (map first before))))
      (is (= [third 10 16] s3)))
    (is (= before (->> (hread/document-rows-at db (str doc) at) :tokens
                       (filter #(= (str sentences) (str (:token_layer_id %))))
                       (sort-by :begin) (mapv (juxt (comp str :id) :begin :end_)))))))
