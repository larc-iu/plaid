(ns plaid.sql.token-delete-merge-rule-test
  "What a deleted or merged token leaves of the spans and vocabulary links on
  it: the token list stored, the rows gone, and the audit rows written, in
  their order. Spans and links follow one rule, so each case has both."
  (:require [clojure.test :refer :all]
            [plaid.fixtures :refer [db with-db with-mount-states with-rest-handler
                                    admin-request with-admin api-call assert-created
                                    assert-no-content assert-ok with-clean-db]]
            [plaid.sql.common :as psc]
            [plaid.test-helpers :refer :all]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin)
(use-fixtures :each with-clean-db)

(defn- made [resp]
  (assert-created resp)
  (id resp))

(defn- world!
  "Words a, b, c, d over a text with characters past U+FFFF and a combining
  mark, and a span and a link on each token list of `lists`."
  [lists]
  (let [proj (create-test-project admin-request "Rule")
        doc (create-test-document admin-request proj "D")
        tl (made (create-text-layer admin-request proj "T"))
        text (made (create-text admin-request tl doc "𐍈x\u0327😀 xy"))
        words (made (create-token-layer admin-request tl "W"))
        toks (mapv (fn [[b e]] (made (create-token admin-request words text b e)))
                   [[0 1] [1 3] [3 4] [5 7]])
        sl (made (create-span-layer admin-request words "S"))
        rl (made (create-relation-layer admin-request sl "R"))
        entry (made (create-vocab-item admin-request (made (create-vocab-layer admin-request proj "V")) "e"))
        on (fn [ks] (mapv #(nth toks (.indexOf "abcd" (name %))) ks))]
    {:toks (zipmap [:a :b :c :d] toks) :words words :rl rl
     :spans (mapv #(made (create-span admin-request sl (on %) "v" {"m" 1})) lists)
     :links (mapv #(made (create-vocab-link admin-request entry (on %) {"m" 1})) lists)}))

(defn- left
  "The token list, as token names, of each row of `ids`, nil for a row gone."
  [{:keys [toks]} junction fk table ids]
  (let [name-of (zipmap (map str (vals toks)) (keys toks))]
    (mapv (fn [i]
            (when (psc/fetch-by-id db table i)
              (mapv (comp name-of str :token_id)
                    (psc/q db {:select [:token_id] :from [junction] :where [:= fk (str i)] :order-by [:order_idx]}))))
          ids)))

(defn- both-left [{:keys [spans links] :as w}]
  (let [s (left w :span_tokens :span_id :spans spans)]
    (is (= s (left w :vocab_link_tokens :vocab_link_id :vocab_links links)) "links as spans")
    s))

(defn- audit-since
  "The audit rows after the first `n`, as `[table change]`, and the token
  names of each update's image."
  [{:keys [toks]} n]
  (let [name-of (zipmap (map str (vals toks)) (keys toks))]
    (->> (psc/q db {:select [:target_table :change_type :post_image] :from [:audit_writes] :order-by [:ts :seq]})
         (drop n)
         (filter #(#{"spans" "vocab_links" "relations" "tokens"} (:target_table %)))
         (mapv (fn [{:keys [target_table change_type post_image]}]
                 (cond-> [target_table change_type]
                   (and (= "update" change_type) (not= "tokens" target_table))
                   (conj (mapv (comp name-of str) (:tokens (psc/read-json post_image))))))))))

(defn- audit-count [] (:n (psc/q1 db {:select [[[:count :*] :n]] :from [:audit_writes]})))

(defn- metadata-count [type]
  (:n (psc/q1 db {:select [[[:count :*] :n]] :from [:entity_metadata] :where [:= :entity_type type]})))

(deftest a-deleted-token-leaves-spans-and-links-by-one-rule
  (let [{:keys [toks spans rl] :as w} (world! [[:a] [:b :a :c] [:a :b] [:d]])
        _ (made (create-relation admin-request rl (first spans) (last spans) "r"))
        n (audit-count)]
    (assert-no-content (delete-token admin-request (:a toks)))
    (is (= [nil [:b :c] [:b] [:d]] (both-left w)))
    (is (= [["relations" "delete"] ["spans" "delete"]
            ["spans" "update" [:b :c]] ["spans" "update" [:b]]
            ["vocab_links" "update" [:b :c]] ["vocab_links" "update" [:b]]
            ["vocab_links" "delete"] ["tokens" "delete"]]
           (audit-since w n)))
    (is (= [3 3] [(metadata-count "span") (metadata-count "vocab-link")]))))

(deftest several-deleted-tokens-can-use-up-a-list
  (let [{:keys [toks] :as w} (world! [[:c :a] [:a :b :c :d] [:d :b]])
        n (audit-count)]
    (assert-no-content (bulk-delete-tokens admin-request (mapv toks [:a :c])))
    (is (= [nil [:b :d] [:d :b]] (both-left w)))
    (is (= [["spans" "delete"] ["spans" "update" [:b :d]]
            ["vocab_links" "update" [:b :d]] ["vocab_links" "delete"]
            ["tokens" "delete"] ["tokens" "delete"]]
           (audit-since w n)))))

(deftest a-merged-token-hands-over-its-spans-and-links
  (let [{:keys [toks] :as w} (world! [[:b] [:b :a] [:a :c :b] [:c :b] [:a]])
        n (audit-count)]
    (assert-ok (merge-tokens admin-request (:a toks) (:b toks)))
    (is (= [[:a] [:a] [:a :c] [:c :a] [:a]] (both-left w))
        "in the lost token's place, once")
    (let [moved [[:a] [:a] [:a :c] [:c :a]]]
      (is (= (concat (map #(vector "spans" "update" %) moved)
                     (map #(vector "vocab_links" "update" %) moved)
                     [["tokens" "update"] ["tokens" "delete"]])
             (audit-since w n))))
    (is (= [5 5] [(metadata-count "span") (metadata-count "vocab-link")]))))

(deftest a-word-count-cuts-by-code-point
  (let [{:keys [words]} (world! [])
        n (fn [re] (-> (api-call admin-request {:method :post :path "/api/v1/query/token-counts"
                                                :body {:layers [(str words)] :value {:regex re}}})
                       :body :results first last))]
    (is (= [1 1 1 1 2] (map n ["^𐍈$" "^x\u0327$" "^😀$" "^xy$" "^.$"])))))
