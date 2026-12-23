(ns plaid.sql.vocab-item-metadata-audit-test
  "Task #74: when vocab-item/create was given metadata, the old code path
  emitted an :insert audit row WITHOUT the metadata folded into post_image,
  followed by a synthetic :update row from `metadata/insert-metadata!`.
  ETL replay sees a freshly-created entity \"updated\" milliseconds later
  — noisy and a parity break vs. span/vocab-link/relation/token create
  (which got the fold in Wave 5 via task #59).

  Fix: mirror the Wave 5 pattern — do a raw INSERT, call
  `metadata/insert-metadata!` with `{:skip-parent-audit? true}`, then emit
  one `:insert` audit row whose post_image carries `:metadata`."
  (:require [clojure.test :refer [deftest is testing use-fixtures]]
            [plaid.sql.common :as psc]
            [plaid.sql.metadata :as metadata]
            [plaid.sql.vocab-item :as vocab-item]
            [plaid.fixtures :refer [db with-db with-mount-states with-rest-handler
                                    admin-request with-admin with-clean-db]]
            [plaid.test-helpers :refer [create-test-project create-vocab-layer
                                        create-vocab-item delete-vocab-item-metadata get-audit-tally
                                        get-project-audit id patch-vocab-item-metadata
                                        update-vocab-item-metadata]]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin)
(use-fixtures :each with-clean-db)

(deftest vocab-item-create-with-metadata-emits-single-folded-insert
  (testing "vocab-item/create with metadata emits exactly ONE
            :vocab_items audit row with change_type :insert and
            :metadata folded into post_image — NOT a separate :update"
    (let [vocab (-> (create-vocab-layer admin-request (create-test-project admin-request "P") "VocabItemMetaFoldVocab")
                    :body :id)
          metadata {:pos "noun" :gloss "greeting"}
          item-res (create-vocab-item admin-request vocab "hello" metadata)
          item-id (-> item-res :body :id)
          op (psc/q1 db {:select [:*] :from [:operations]
                         :where [:and
                                 [:= :op_type "vocab-item/create"]
                                 [:= :description (str "Create vocab item '" "hello" "'")]]
                         :order-by [[:ts :desc]] :limit 1})
          _ (is (some? op) "vocab-item/create op recorded")
          writes (psc/q db {:select [:*] :from [:audit_writes]
                            :where [:and
                                    [:= :op_id (:id op)]
                                    [:= :target_table "vocab_items"]
                                    [:= :target_id (str item-id)]]
                            :order-by [:seq]})]
      (is (= 1 (count writes))
          (str "expected exactly ONE :vocab_items audit row for the create op, got "
               (count writes) " (change_types: "
               (mapv :change_type writes) ")"))
      (let [w (first writes)]
        (is (= "insert" (:change_type w))
            "the sole row carries change_type :insert (no follow-up :update)")
        (is (nil? (:pre_image w)) "insert has no pre-image")
        (let [post (psc/read-json (:post_image w))]
          (is (some? post) "post-image present")
          (is (= "hello" (:form post)) "post-image includes form")
          (is (some? (:metadata post))
              (str "post-image carries :metadata — was " post))
          ;; clojure.data.json round-trips map keys as strings.
          (let [md (:metadata post)
                ks (set (map name (keys md)))]
            (is (= #{"pos" "gloss"} ks)
                (str "metadata keys round-tripped: " ks))))))))

(deftest vocab-item-create-without-metadata-still-emits-insert
  (testing "create with no metadata still emits a single :insert audit
            row, no extras"
    (let [vocab (-> (create-vocab-layer admin-request (create-test-project admin-request "P") "VocabItemNoMetaVocab")
                    :body :id)
          item-res (create-vocab-item admin-request vocab "bare")
          item-id (-> item-res :body :id)
          op (psc/q1 db {:select [:*] :from [:operations]
                         :where [:and
                                 [:= :op_type "vocab-item/create"]
                                 [:= :description (str "Create vocab item '" "bare" "'")]]
                         :order-by [[:ts :desc]] :limit 1})
          writes (psc/q db {:select [:*] :from [:audit_writes]
                            :where [:and
                                    [:= :op_id (:id op)]
                                    [:= :target_table "vocab_items"]
                                    [:= :target_id (str item-id)]]
                            :order-by [:seq]})]
      (is (= 1 (count writes))
          (str "expected exactly 1 :vocab_items audit row, got " (count writes)))
      (is (= "insert" (:change_type (first writes))))
      (let [post (psc/read-json (:post_image (first writes)))]
        (is (nil? (:metadata post))
            "no :metadata folded when none was supplied")))))

(deftest the-entry-list-reads-metadata-once-and-as-each-entry-does
  ;; A vocabulary's entry list read each entry's metadata with its own query.
  ;; It reads them together now, and every entry is what its own read gives.
  (let [vocab (-> (create-vocab-layer admin-request (create-test-project admin-request "P") "ListMetaVocab") :body :id)
        ids (vec (for [i (range 12)]
                   (-> (if (even? i)
                         (create-vocab-item admin-request vocab (str "w" i) {:gloss (str "g" i) :n i})
                         (create-vocab-item admin-request vocab (str "w" i)))
                       :body :id)))
        per-entry-reads (atom 0)
        listed (let [real metadata/get-metadata]
                 (with-redefs [metadata/get-metadata (fn [& args] (swap! per-entry-reads inc) (apply real args))]
                   (vocab-item/get-all-in-layer db vocab)))]
    (is (= 0 @per-entry-reads))
    (is (= (mapv #(vocab-item/get db %) ids) listed))
    (is (= {"gloss" "g2" "n" 2} (:metadata (nth listed 2))))
    (is (not (contains? (nth listed 1) :metadata)))))

(deftest an-entrys-field-writes-are-the-homes
  ;; core-audit-history-r1#1: set, patched and deleted fields named no
  ;; project, so the home's History and its activity counts left them out
  (let [home (create-test-project admin-request "P")
        item (id (create-vocab-item admin-request (id (create-vocab-layer admin-request home "Lex")) "kai"))
        ops (fn [] (:operations (first (:entries (:body (get-audit-tally admin-request home))))))
        before (ops)]
    (is (= 200 (:status (update-vocab-item-metadata admin-request item {"pos" "N"}))))
    (is (= 200 (:status (patch-vocab-item-metadata admin-request item [{:op "set" :path ["pos"] :value "V"}]))))
    (is (= 200 (:status (delete-vocab-item-metadata admin-request item))))
    (let [written (psc/q db {:select [:op_type :project_id] :from [:operations]
                             :where [:like :op_type "vocab-item/%metadata"]})
          listed (set (map (comp :op/type) (mapcat :audit/ops (:entries (:body (get-project-audit admin-request home))))))]
      (is (= 3 (count written)))
      (is (= #{(str home)} (set (map (comp str :project_id) written))))
      (is (every? (set (map (comp str symbol) listed)) (map :op_type written)) (pr-str listed)))
    (is (= (+ 3 before) (ops)))))
