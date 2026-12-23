(ns plaid.rest-api.v1.project-delete-vocab-test
  "Deleting a project deletes its own vocabularies, and is refused while
  another project borrows one (for everyone, admins included). The dry run
  names the vocabularies the delete takes. The background removal takes them
  with their entries, metadata and comments. The history purge keeps the
  history a vocabulary made in the project before it moved away."
  (:require [clojure.test :refer [deftest is testing use-fixtures]]
            [plaid.fixtures :as fix :refer [with-db with-mount-states with-clean-db with-rest-handler
                                            with-admin with-test-users api-call admin-request]]
            [plaid.history.read :as hread]
            [plaid.server.project-removal :as removal]
            [plaid.sql.common :as psc]
            [plaid.test-helpers :as h :refer [id]]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

(defn- call [who method path & [body]]
  (api-call who (cond-> {:method method :path path} (some? body) (assoc :body body))))

(defn- n [table where]
  (:n (psc/q1 fix/db {:select [[[:count :*] :n]] :from [table] :where where})))

(defn- vocab! [pid vname]
  (id (call admin-request :post "/api/v1/vocab-layers" {:name vname :project-id pid})))

(deftest a-borrower-blocks-the-delete-of-the-home
  (let [a (h/create-test-project admin-request "A")
        b (h/create-test-project admin-request "B")
        c (h/create-test-project admin-request "C")
        v (vocab! a "Lex")
        w (vocab! a "Other")]
    (fix/assert-no-content (h/link-vocab-to-project admin-request b v))
    (fix/assert-no-content (h/link-vocab-to-project admin-request c w))
    (doseq [[method path] [[:delete (str "/api/v1/projects/" a)] [:get (str "/api/v1/projects/" a "/deletion")]]]
      (let [resp (call admin-request method path)]
        (is (= 409 (:status resp)) path)
        (is (= {:error "2 other projects use a vocabulary of this project." :other-projects 2} (:body resp)) path)))
    (is (= 2 (n :vocab_layers [:= :project_id a])) "nothing was taken")
    (is (nil? (:deleted_at (psc/fetch-by-id fix/db :projects a))))
    (testing "deleting a borrower is never refused for that"
      (is (= 204 (:status (call admin-request :delete (str "/api/v1/projects/" b)))))
      (is (= 1 (n :project_vocabs [:= :vocab_layer_id v]))))))

(deftest the-delete-takes-the-projects-own-vocabularies
  (let [a (h/create-test-project admin-request "A")
        b (h/create-test-project admin-request "B")
        v (vocab! a "Lex")
        kai (id (call admin-request :post "/api/v1/vocab-items" {:vocab-layer-id v :form "kai" :metadata {"g" "x"}}))
        other (vocab! b "Theirs")]
    (fix/assert-no-content (h/link-vocab-to-project admin-request a other))
    (is (= 201 (:status (call admin-request :post "/api/v1/comments" {:entity-type "vocab-item" :entity-id kai :body "hi"}))))
    (is (= {:vocabularies [{:id v :name "Lex"}]}
           (update (:body (call admin-request :get (str "/api/v1/projects/" a "/deletion")))
                   :vocabularies (partial mapv #(update % :id (comp parse-uuid str))))))
    (fix/assert-no-content (call admin-request :delete (str "/api/v1/projects/" a)))
    (is (zero? (n :vocab_layers [:= :id v])))
    (is (zero? (n :vocab_items [:= :id kai])))
    (is (zero? (n :entity_metadata [:= :entity_id (str kai)])))
    (is (zero? (n :comments [:= :vocab_layer_id v])))
    (testing "a vocabulary it borrowed stays in its home"
      (is (= 1 (n :vocab_layers [:= :id other])))
      (is (= #{(str b)} (set (map (comp str :project_id) (psc/q fix/db {:select [:project_id] :from [:project_vocabs]
                                                                        :where [:= :vocab_layer_id other]}))))))))

(deftest the-purge-keeps-the-history-a-moved-vocabulary-made
  (reset! removal/purge-history? true)
  (try
    (let [a (h/create-test-project admin-request "A")
          b (h/create-test-project admin-request "B")
          moved (vocab! a "Moved")
          stays (vocab! a "Stays")
          _ (id (call admin-request :post "/api/v1/vocab-items" {:vocab-layer-id moved :form "kai"}))
          _ (fix/assert-ok (call admin-request :patch (str "/api/v1/vocab-layers/" moved) {:name "Moved 2"}))
          _ (id (call admin-request :post "/api/v1/vocab-items" {:vocab-layer-id stays :form "kaj"}))
          moved-history (fn [] (set (map :op_id (psc/q fix/db {:select [:op_id] :from [:audit_writes]
                                                               :where [:= :vocab_layer_id moved]}))))
          before (moved-history)]
      (is (= 3 (count before)) "create, an entry and a rename")
      (fix/assert-ok (call admin-request :post (str "/api/v1/vocab-layers/" moved "/move") {:project-id b}))
      (fix/assert-no-content (call admin-request :delete (str "/api/v1/projects/" a "/vocabs/" moved)))
      (fix/assert-no-content (call admin-request :delete (str "/api/v1/projects/" a)))
      (is (zero? (n :projects [:= :id a])))
      (testing "the moved vocabulary's history before the move is kept"
        (is (every? (moved-history) before))
        (is (= 200 (:status (call admin-request :get (str "/api/v1/vocab-layers/" moved "/audit"))))))
      (testing "the history of the vocabulary that went with the project went too"
        (is (zero? (n :audit_writes [:= :vocab_layer_id stays]))))
      (testing "and nothing else of A's history but its delete"
        (is (= ["project/delete"] (mapv :op_type (psc/q fix/db {:select [:op_type] :from [:operations]
                                                                :where [:and [:= :project_id a]
                                                                        [:not [:exists {:select [1] :from [:audit_writes]
                                                                                        :where [:and [:= :audit_writes.op_id :operations.id]
                                                                                                [:= :audit_writes.vocab_layer_id moved]]}]]]}))))))
    (finally (reset! removal/purge-history? false))))

(defn- word!
  "A document of `project` with the one word `kai`. Returns `{:doc :token}`."
  [project]
  (let [tl (id (h/create-text-layer admin-request project "Text"))
        words (id (h/create-token-layer admin-request tl "Words"))
        doc (h/create-test-document admin-request project "Doc")
        text (id (h/create-text admin-request tl doc "kai eats"))]
    {:doc doc :token (id (h/create-token admin-request words text 0 3))}))

(defn- links-at [doc ts]
  (set (map (comp str :id) (:vocab-links (hread/document-rows-at fix/db (str doc) ts)))))

(defn- shown-links-at
  "The links the document's own read as of `ts` shows."
  [doc ts]
  (->> (hread/get-with-layer-data-at fix/db (str doc) ts)
       (tree-seq coll? seq)
       (filter #(and (map? %) (contains? % :vocab-link/id)))
       (map (comp str :vocab-link/id))
       set))

(deftest the-purge-keeps-what-the-home-wrote-in-a-borrowers-documents
  ;; core-audit-history-r2#1: deleting an entry is the home's operation, and
  ;; its purge took the row deleting the borrower's link, so the link came
  ;; back in the borrower's past
  (reset! removal/purge-history? true)
  (try
    (let [p (h/create-test-project admin-request "P")
          q (h/create-test-project admin-request "Q")
          v (vocab! p "Lex")
          kai (id (call admin-request :post "/api/v1/vocab-items" {:vocab-layer-id v :form "kai"}))
          _ (fix/assert-no-content (h/link-vocab-to-project admin-request q v))
          {:keys [doc token]} (word! q)
          link (str (id (h/create-vocab-link admin-request kai [token])))
          linked (h/latest-op-ts)
          _ (fix/assert-no-content (h/delete-vocab-item admin-request kai))
          deleted (h/latest-op-ts)
          version (fn [ts] (:version (:document (hread/document-rows-at fix/db (str doc) ts))))
          before (version deleted)
          own (n :operations [:and [:= :project_id p] [:= :op_type "vocab-item/create"]])]
      (is (= [#{link} #{}] [(links-at doc linked) (links-at doc deleted)]))
      (is (= 1 own))
      (fix/assert-no-content (call admin-request :delete (str "/api/v1/projects/" q "/vocabs/" v)))
      (fix/assert-no-content (call admin-request :delete (str "/api/v1/projects/" p)))
      (removal/sweep-stranded-history! fix/db)
      (is (zero? (n :projects [:= :id p])))
      (is (= [#{link} #{}] [(links-at doc linked) (links-at doc deleted)]))
      (is (= before (version deleted)))
      (testing "the rest of the project's history is gone"
        (is (= #{"vocab-item/delete" "project/delete"}
               (set (map :op_type (psc/q fix/db {:select [:op_type] :from [:operations] :where [:= :project_id p]})))))))
    (finally (reset! removal/purge-history? false))))

(deftest the-purge-keeps-what-the-home-wrote-in-a-borrowers-deleted-document
  ;; a document deleted from a project that is still there is read in its past
  ;; as a living one is, and its row is no longer in `documents`
  (reset! removal/purge-history? true)
  (try
    (let [p (h/create-test-project admin-request "P")
          q (h/create-test-project admin-request "Q")
          v (vocab! p "Lex")
          kai (id (call admin-request :post "/api/v1/vocab-items" {:vocab-layer-id v :form "kai"}))
          _ (fix/assert-no-content (h/link-vocab-to-project admin-request q v))
          {:keys [doc token]} (word! q)
          link (str (id (h/create-vocab-link admin-request kai [token])))
          linked (h/latest-op-ts)
          _ (fix/assert-no-content (h/delete-vocab-item admin-request kai))
          deleted (h/latest-op-ts)
          rows (fn [] (mapv #(hread/document-rows-at fix/db (str doc) %) [linked deleted]))
          _ (fix/assert-no-content (call admin-request :delete (str "/api/v1/documents/" doc)))
          before (rows)]
      (is (= [#{link} #{}] [(links-at doc linked) (links-at doc deleted)]))
      (fix/assert-no-content (call admin-request :delete (str "/api/v1/projects/" q "/vocabs/" v)))
      (fix/assert-no-content (call admin-request :delete (str "/api/v1/projects/" p)))
      (removal/sweep-stranded-history! fix/db)
      (is (= before (rows)))
      (testing "and goes with the project the document was in"
        (fix/assert-no-content (call admin-request :delete (str "/api/v1/projects/" q)))
        (removal/sweep-stranded-history! fix/db)
        (is (= #{"project/delete"} (set (map :op_type (psc/q fix/db {:select [:op_type] :from [:operations] :where [:in :project_id [p q]]})))))))
    (finally (reset! removal/purge-history? false))))

(deftest a-kept-operation-says-nothing-of-the-deleted-projects-documents
  ;; a rename in a vocabulary that has moved away since stays with it, and
  ;; wrote the documents of its first home too
  (reset! removal/purge-history? true)
  (try
    (let [p (h/create-test-project admin-request "P")
          q (h/create-test-project admin-request "Q")
          v (vocab! p "Lex")
          kai (id (call admin-request :post "/api/v1/vocab-items" {:vocab-layer-id v :form "kai"}))
          {:keys [doc token]} (word! p)
          _ (h/create-vocab-link admin-request kai [token])
          _ (h/update-vocab-item admin-request kai "kaj")
          of-doc #(n :audit_writes [:= :document_id doc])]
      (is (= 200 (:status (call admin-request :post (str "/api/v1/vocab-layers/" v "/move") {:project-id q}))))
      (fix/assert-no-content (h/unlink-vocab-from-project admin-request p v))
      (is (pos? (of-doc)))
      (fix/assert-no-content (call admin-request :delete (str "/api/v1/projects/" p)))
      (removal/sweep-stranded-history! fix/db)
      (is (zero? (of-doc)))
      (is (= 404 (:status (call admin-request :get (str "/api/v1/documents/" doc "/audit")))))
      (is (= ["kai" "kaj"] (map #(:form (psc/read-json (:post_image %)))
                                (psc/q fix/db {:select [:post_image] :from [:audit_writes]
                                               :where [:and [:= :target_table "vocab_items"] [:= :target_id (str kai)]]
                                               :order-by [:ts :seq]})))
          "the entry's own history stays"))
    (finally (reset! removal/purge-history? false))))

(deftest a-moved-vocabulary-deleted-later-stays-in-the-documents-past
  ;; core-audit-history-r5#1: its entries were made under the project that is
  ;; gone, and the sweep took them once the vocabulary was no more
  (reset! removal/purge-history? true)
  (try
    (let [a (h/create-test-project admin-request "A")
          b (h/create-test-project admin-request "B")
          v (vocab! a "Lex")
          kai (id (call admin-request :post "/api/v1/vocab-items" {:vocab-layer-id v :form "kai"}))
          stays (vocab! a "Stays")
          _ (fix/assert-ok (call admin-request :post (str "/api/v1/vocab-layers/" v "/move") {:project-id b}))
          {:keys [doc token]} (word! b)
          link (str (id (h/create-vocab-link admin-request kai [token])))
          linked (h/latest-op-ts)]
      (fix/assert-no-content (call admin-request :delete (str "/api/v1/projects/" a "/vocabs/" v)))
      (fix/assert-no-content (call admin-request :delete (str "/api/v1/projects/" a)))
      (is (= #{link} (shown-links-at doc linked)))
      (fix/assert-no-content (h/delete-vocab-layer admin-request v))
      (removal/sweep-stranded-history! fix/db)
      (is (= #{link} (shown-links-at doc linked)))
      (is (= #{} (shown-links-at doc (h/latest-op-ts))))
      (is (zero? (n :audit_writes [:= :vocab_layer_id stays])))
      (testing "and goes with the last project that had it"
        (fix/assert-no-content (call admin-request :delete (str "/api/v1/projects/" b)))
        (removal/sweep-stranded-history! fix/db)
        (is (zero? (n :audit_writes [:= :vocab_layer_id v])))))
    (finally (reset! removal/purge-history? false))))

(deftest an-entry-from-before-a-move-opens-and-undoes-once-the-old-home-is-gone
  ;; core-audit-history-r3#1: it was listed, and its changes and its undo
  ;; answered that there was no such entry
  (reset! removal/purge-history? true)
  (try
    (let [a (h/create-test-project admin-request "A")
          b (h/create-test-project admin-request "B")
          v (vocab! a "Lex")
          kai (id (call admin-request :post "/api/v1/vocab-items" {:vocab-layer-id v :form "kai"}))
          renamed (do (fix/assert-ok (h/update-vocab-item admin-request kai "kaj"))
                      (:id (psc/q1 fix/db {:select [:id] :from [:operations] :where [:= :op_type "vocab-item/merge"]})))
          undo (fn [who entry] (call who :post (str "/api/v1/audit/entries/" entry "/undo")))]
      (fix/assert-ok (call admin-request :post (str "/api/v1/vocab-layers/" v "/move") {:project-id b}))
      (fix/assert-no-content (call admin-request :delete (str "/api/v1/projects/" a "/vocabs/" v)))
      (fix/assert-no-content (call admin-request :delete (str "/api/v1/projects/" a)))
      (is (= 204 (:status (call admin-request :post (str "/api/v1/projects/" b "/maintainers/user1@example.com")))))
      (doseq [who [admin-request fix/user1-request]]
        (let [res (call who :get (str "/api/v1/audit/entries/" renamed "/changes"))]
          (is (= 200 (:status res)) (pr-str (:body res)))))
      (is (= 403 (:status (call fix/user2-request :get (str "/api/v1/audit/entries/" renamed "/changes")))))
      (is (= 200 (:status (undo fix/user1-request renamed))))
      (is (= "kai" (:vocab-item/form (:body (h/get-vocab-item admin-request kai)))))
      (testing "the project's deletion is still no entry"
        (let [gone (:id (psc/q1 fix/db {:select [:id] :from [:operations] :where [:= :op_type "project/delete"]}))]
          (is (= 422 (:status (undo admin-request gone))))
          (is (= 404 (:status (call admin-request :get (str "/api/v1/audit/entries/" gone "/changes"))))))))
    (finally (reset! removal/purge-history? false))))
