(ns plaid.rest-api.v1.imports-test
  "`POST /imports`. A project made in one request is the project the small
  routes make, a refusal of any part leaves nothing behind, and what the
  small routes refuse is refused here with the same status and body (with
  `at` added), for every rule and every kind of caller.

  The parity tests send the same body twice on the same database state: once
  as the small routes take it (each request `compile-import` makes, on its
  own, as a client sends them, until one is refused) and once as one import.
  The database is reset between the two, so both meet the same ids."
  (:require [clojure.string :as str]
            [clojure.test :refer [deftest is testing use-fixtures]]
            [clojure.walk :refer [stringify-keys]]
            [ring.mock.request :as mock]
            [plaid.rest-api.v1.auth :as auth]
            [plaid.rest-api.v1.imports :as imports]
            [plaid.server.middleware :as server-middleware]
            [plaid.rest-api.v1.middleware :as prm]
            [plaid.sql.datasource :as psd]
            [plaid.sql.common :as psc]
            [plaid.fixtures :as fixtures
             :refer [with-db with-mount-states with-rest-handler rest-handler
                     with-admin with-test-users admin-request user1-request]]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each fixtures/with-clean-db)

(defn- id [] (str (psc/new-uuid)))

(defn- as-token [token]
  (fn [method path]
    (-> (mock/request method path)
        (mock/header "accept" "application/edn")
        (mock/header "Authorization" (str "Bearer " token)))))

(defn- answer [resp]
  {:status (:status resp)
   :headers (:headers resp)
   :body (let [b (:body resp)
               text (if (string? b) b (some-> b slurp))]
           (when-not (str/blank? text) (read-string text)))})

(defn- send-import [request-fn body & {:keys [query key]}]
  (answer (rest-handler (cond-> (-> (request-fn :post (str "/api/v1/imports" (when query (str "?" query))))
                                    (mock/json-body body))
                          key (mock/header "idempotency-key" key)))))

(defn- get-json [request-fn path]
  (answer (rest-handler (request-fn :get path))))

(defn- small-routes
  "What the small routes answer to `body`: each request `compile-import`
  makes for it, sent on its own, until one is refused. The refusal, or
  `{:status :ok}`."
  [request-fn body & {:keys [query]}]
  (loop [ops (imports/compile-import body (constantly true))]
    (if-let [{:keys [method path body]} (first ops)]
      (let [path (cond-> path
                   query (str (if (str/includes? path "?") "&" "?") query))
            resp (answer (rest-handler (cond-> (request-fn (keyword method) path)
                                         (some? body) (mock/json-body body))))]
        (if (>= (:status resp) 300)
          (select-keys resp [:status :body])
          (recur (rest ops))))
      {:status :ok})))

(defn- count-rows [table]
  (:n (psc/q1 fixtures/db {:select [[:%count.* :n]] :from [table]})))

(defn- table-counts []
  (into {} (for [t [:projects :documents :texts :text_layers :token_layers :span_layers
                    :relation_layers :tokens :spans :relations :operations
                    :vocab_layers :vocab_items :vocab_links :project_vocabs :comments :guidelines]]
             [t (count-rows t)])))

;; ---------------------------------------------------------------------------
;; Bodies

(defn- ids []
  (into {} (for [k [:project :text-layer :sentences :words :morphemes :alignment
                    :translation :gloss :pos]]
             [k (id)])))

(defn- igt-project
  "A project shaped as Plaid IGT sets one up: sentences, words, morphemes,
  time alignment, a translation on the sentences, a gloss on the words, and
  a part of speech with a closed list."
  [ids & {:keys [name] :or {name "Imported"}}]
  {:id (:project ids)
   :name name
   :config {:igt {:initialized true :documentMetadata [{:name "Speaker"}]}}
   :text-layers
   [{:id (:text-layer ids) :name "Main Text" :config {:plaid {:role "baseline"}}
     :token-layers
     [{:id (:sentences ids) :name "Sentences" :overlap-mode "partitioning"
       :config {:plaid {:role "sentence"}}
       :span-layers [{:id (:translation ids) :name "Translation"
                      :config {:igt {:scope "Sentence"}}
                      :constraints {:igt [{:type "single-span"}]}}]}
      {:id (:words ids) :name "Main Tokens" :overlap-mode "non-overlapping"
       :parent-token-layer (:sentences ids)
       :config {:plaid {:role "word"}}
       :constraints {:igt [{:type "single-link"}]}
       :span-layers [{:id (:gloss ids) :name "Gloss" :config {:igt {:scope "Word"}}
                      :constraints {:igt [{:type "single-span"}]}}
                     {:id (:pos ids) :name "POS" :config {:igt {:scope "Word"}}
                      :constraints {:igt [{:type "single-span"}
                                          {:type "value-set" :values ["N" "V"] :delimiters "" :parts "all"}]}}]}
      {:id (:morphemes ids) :name "Main Morphemes" :overlap-mode "any"
       :parent-token-layer (:words ids)
       :config {:plaid {:role "morpheme"}}
       :constraints {:igt [{:type "coextensive"} {:type "single-link"}]}}
      {:id (:alignment ids) :name "Time Alignment" :overlap-mode "non-overlapping"
       :config {:plaid {:role "time-alignment"}}}]}]})

(defn- igt-document
  "One document: 'ab cd. ef' in two sentences, three words, a morpheme on
  the first, one alignment token, a translation on each sentence, a gloss on
  each word and a part of speech on the first."
  [ids & {:keys [name] :or {name "Story"}}]
  (let [s1 (id) s2 (id) w1 (id) w2 (id) w3 (id)]
    {:id (id) :name name :metadata {:Speaker "A"}
     :text-layers
     [{:id (:text-layer ids)
       :text {:id (id) :body "ab cd. ef"}
       :token-layers
       [{:id (:sentences ids)
         :tokens [{:id s1 :begin 0 :end 7} {:id s2 :begin 7 :end 9}]
         :span-layers [{:id (:translation ids)
                        :spans [{:id (id) :tokens [s1] :value "one"}
                                {:id (id) :tokens [s2] :value "two"}]}]}
        {:id (:words ids)
         :tokens [{:id w1 :begin 0 :end 2 :metadata {:Ortho "AB"}}
                  {:id w2 :begin 3 :end 5}
                  {:id w3 :begin 7 :end 9}]
         :span-layers [{:id (:gloss ids)
                        :spans [{:id (id) :tokens [w1] :value "x"}
                                {:id (id) :tokens [w2] :value "y"}
                                {:id (id) :tokens [w3] :value "z"}]}
                       {:id (:pos ids) :spans [{:id (id) :tokens [w1] :value "N"}]}]}
        {:id (:morphemes ids)
         :tokens [{:id (id) :begin 0 :end 2 :precedence 1 :metadata {:form "ab"}}]}
        {:id (:alignment ids)
         :tokens [{:id (id) :begin 0 :end 7 :metadata {:timeBegin 0.5 :timeEnd 1.25}}]}]}]}))

(defn- tokens-of [doc layer-index] (get-in doc [:text-layers 0 :token-layers layer-index :tokens]))

(defn- lexicon
  "A vocabulary made in the body: an entry, a sense under it naming it in
  its metadata, a second entry, and a comment on the first."
  [vid & {:keys [name first-item] :or {name "Lexicon"}}]
  (let [e1 (or first-item (id)) s1 (id) e2 (id)]
    {:id vid :name name
     :config {:igt {:fields {:gloss {:inline true :role "gloss"}}}}
     :items [{:id e1 :form "ab" :metadata {:morphType "root"}}
             {:id s1 :form "ab" :metadata {:parent e1 :senseOrder 1 :gloss "x"}}
             {:id e2 :form "cd"}]
     :comments [{:id (id) :entity-type "vocab-item" :entity-id e1 :body "check" :anchor-label "ab"}]}))

(defn- item-of [vocab i] (get-in vocab [:items i :id]))

(defn- with-links-and-comments
  "Document `d` with a link from its first word to `item`, a link over its
  second and third words to `item2`, and a comment on the document and on
  its first word."
  [d item item2]
  (let [[w1 w2 w3] (map :id (tokens-of d 1))]
    (assoc d
           :vocab-links [{:id (id) :vocab-item item :tokens [w1] :metadata {:provenance {:by "human"}}}
                         {:id (id) :vocab-item item2 :tokens [w2 w3]}]
           :comments [{:id (id) :entity-type "document" :entity-id (:id d) :body "a note"}
                      {:id (id) :entity-type "token" :entity-id w1 :body "on a word"}])))

;; ---------------------------------------------------------------------------
;; The happy path

(deftest makes-a-project-in-one-request
  (let [ids (ids)
        doc (igt-document ids)
        r (send-import admin-request {:project (igt-project ids) :documents [doc]})]
    (is (= 201 (:status r)) (pr-str (:body r)))
    (is (= {:project-id (:project ids) :documents [{:id (:id doc) :name "Story"}]} (:body r)))
    (testing "the project reads back as the small routes would have made it"
      (let [p (:body (get-json admin-request (str "/api/v1/projects/" (:project ids))))
            tl (first (:project/text-layers p))
            [s w] (:text-layer/token-layers tl)
            layer (fn [x] (:body (get-json admin-request (str "/api/v1/token-layers/" (:token-layer/id x)))))]
        (is (= "Imported" (:project/name p)))
        (is (= (stringify-keys {:igt {:initialized true :documentMetadata [{:name "Speaker"}]}})
               (stringify-keys (:config p))))
        (is (= ["Sentences" "Main Tokens" "Main Morphemes" "Time Alignment"]
               (map :token-layer/name (:text-layer/token-layers tl))))
        (is (= :partitioning (keyword (:token-layer/overlap-mode (layer s)))))
        (is (= (:sentences ids) (str (:token-layer/parent-token-layer (layer w)))))
        (is (= (stringify-keys {:igt [{:type "single-link"}]}) (stringify-keys (:constraints w))))))
    (testing "the document holds every row"
      (let [d (:body (get-json admin-request (str "/api/v1/documents/" (:id doc) "?include-body=true")))
            tl (first (:document/text-layers d))
            [s w m a] (:text-layer/token-layers tl)]
        (is (= "ab cd. ef" (-> tl :text-layer/text :text/body)))
        (is (= {"Speaker" "A"} (stringify-keys (:metadata d))))
        (is (= [[0 7] [7 9]] (map (juxt :token/begin :token/end) (:token-layer/tokens s))))
        (is (= ["one" "two"] (map :span/value (-> s :token-layer/span-layers first :span-layer/spans))))
        (is (= 3 (count (:token-layer/tokens w))))
        (is (= 1 (count (:token-layer/tokens m))))
        (is (= {"timeBegin" 0.5 "timeEnd" 1.25} (stringify-keys (:metadata (first (:token-layer/tokens a))))))))))

;; PLAN-SHAPE gives `value` as optional, while the bulk routes require the key.
(deftest a-span-and-a-relation-without-a-value-go-in-as-null
  (let [ids (ids)
        links (id)
        project (update-in (igt-project ids) [:text-layers 0 :token-layers 0 :span-layers 0]
                           assoc :relation-layers [{:id links :name "Links"}])
        doc (igt-document ids)
        [s1 s2] (map :id (tokens-of doc 0))
        [a b] [(id) (id)]
        doc (assoc-in doc [:text-layers 0 :token-layers 0 :span-layers 0]
                      {:id (:translation ids)
                       :spans [{:id a :tokens [s1]} {:id b :tokens [s2]}]
                       :relation-layers [{:id links :relations [{:id (id) :source a :target b}]}]})
        r (send-import admin-request {:project project :documents [doc]})]
    (is (= 201 (:status r)) (pr-str (:body r)))
    (let [d (:body (get-json admin-request (str "/api/v1/documents/" (:id doc) "?include-body=true")))
          sl (-> d :document/text-layers first :text-layer/token-layers first
                 :token-layer/span-layers first)]
      (is (= [nil nil] (map :span/value (:span-layer/spans sl))))
      (is (= [nil] (map :relation/value (-> sl :span-layer/relation-layers first
                                            :relation-layer/relations)))))))

(deftest makes-a-project-with-its-lexicon-guidelines-links-and-comments
  (let [ids (ids)
        vid (id)
        lex (lexicon vid)
        doc (with-links-and-comments (igt-document ids) (item-of lex 1) (item-of lex 2))
        g (id)
        body {:project (assoc (igt-project ids)
                              :vocabs [lex]
                              :guidelines [{:id g :title "Glossing" :body "Use Leipzig." :pinned true}])
              :documents [doc]}
        small (do (is (= :ok (:status (small-routes admin-request body))))
                  (table-counts))]
    (fixtures/reset-db! fixtures/db)
    (let [r (send-import admin-request body)]
      (is (= 201 (:status r)) (pr-str (:body r)))
      (is (= (dissoc small :operations) (dissoc (table-counts) :operations))
          "the same rows as the small routes make"))
    (testing "the vocabulary is the project's, its entries in the order sent"
      (let [p (:body (get-json admin-request (str "/api/v1/projects/" (:project ids))))
            v (:body (get-json admin-request (str "/api/v1/vocab-layers/" vid "?include-items=true")))]
        (is (= [vid] (map (comp str :vocab/id) (:project/vocabs p))))
        (is (= (:project ids) (str (:vocab/project v))))
        (is (= (stringify-keys {:igt {:fields {:gloss {:inline true :role "gloss"}}}}) (stringify-keys (:config v))))
        (is (= (map :id (:items lex)) (map (comp str :vocab-item/id) (:vocab/items v))))
        (is (= (item-of lex 0) (get-in (stringify-keys (second (:vocab/items v))) ["metadata" "parent"])))))
    (testing "the links, the comments and the guideline"
      (let [d (:body (get-json admin-request (str "/api/v1/documents/" (:id doc) "?include-body=true")))
            words (nth (:text-layer/token-layers (first (:document/text-layers d))) 1)
            links (mapcat :vocab-layer/vocab-links (:token-layer/vocabs words))]
        (is (= (set (map :id (:vocab-links doc))) (set (map (comp str :vocab-link/id) links))))
        (is (= 3 (count-rows :comments)))
        (is (= g (str (:id (psc/q1 fixtures/db {:select [:id] :from [:guidelines]})))))))))

(deftest a-borrowed-vocabulary-is-linked
  (let [q-ids (ids) qv (id) p-ids (ids)
        _ (is (= 201 (:status (send-import admin-request {:project (assoc (igt-project q-ids :name "Q") :vocabs [(lexicon qv)])}))))
        q-item (str (:id (psc/q1 fixtures/db {:select [:id] :from [:vocab_items] :limit 1})))
        doc (igt-document p-ids)
        w1 (:id (first (tokens-of doc 1)))
        r (send-import admin-request {:project (assoc (igt-project p-ids) :vocabs [{:id qv :link true}])
                                      :documents [(assoc doc :vocab-links [{:id (id) :vocab-item q-item :tokens [w1]}])]})]
    (is (= 201 (:status r)) (pr-str (:body r)))
    (is (= 2 (count-rows :project_vocabs)))
    (is (= 1 (count-rows :vocab_links)))
    (testing "a borrowed vocabulary takes no config or comments from here"
      (let [before (table-counts)
            r (send-import admin-request {:project {:id (:project p-ids)
                                                    :vocabs [{:id qv :link true :config {:igt {:x 1}}}]}})]
        (is (= 400 (:status r)))
        (is (= "project.vocabs[0]" (get-in r [:body :at])))
        (is (= before (table-counts)))))
    (testing "a borrowed vocabulary its importer may write takes entries and cells (a lexicon added to)"
      (let [r (send-import admin-request {:project {:id (:project p-ids)
                                                    :vocabs [{:id qv :link true
                                                              :set-config [{:namespace "igt" :key "tagsets"
                                                                            :value {} :expected nil}]
                                                              :items [{:id (id) :form "zz"}]}]}})]
        (is (= 201 (:status r)) (pr-str (:body r)))
        (is (= 4 (:n (psc/q1 fixtures/db {:select [[:%count.* :n]] :from [:vocab_items] :where [:= :vocab_layer_id qv]}))))))
    (testing "nor is one of another project written as this project's"
      (let [before (table-counts)
            r (send-import admin-request {:project {:id (:project p-ids)
                                                    :vocabs [{:id qv :items [{:id (id) :form "zz"}]}]}})]
        (is (= 400 (:status r)) "an admin: 400, as for a layer of another project")
        (is (= "project.vocabs[0]" (get-in r [:body :at])))
        (is (= before (table-counts)))))
    (testing "an existing vocabulary of this project takes entries and cells in a later request"
      (let [pv (id)
            _ (is (= 201 (:status (send-import admin-request {:project {:id (:project p-ids) :vocabs [(lexicon pv :name "Mine")]}}))))
            r (send-import admin-request {:project {:id (:project p-ids)
                                                    :vocabs [{:id pv
                                                              :set-config [{:namespace "igt" :key "tagsets" :value {} :expected nil}]
                                                              :items [{:id (id) :form "ef"}]}]}})]
        (is (= 201 (:status r)) (pr-str (:body r)))
        (is (= 4 (:n (psc/q1 fixtures/db {:select [[:%count.* :n]] :from [:vocab_items] :where [:= :vocab_layer_id pv]}))))))))

(deftest an-addition-to-a-vocabulary-read-before
  (let [ids (ids) vid (id) lex (lexicon vid)
        _ (is (= 201 (:status (send-import admin-request {:project (assoc (igt-project ids) :vocabs [lex])}))))
        read-time #(str (:vocab/time-modified (:body (get-json admin-request (str "/api/v1/vocab-layers/" vid)))))
        t0 (read-time)
        new-item (id)
        body (fn [t] {:project {:id (:project ids)
                                :vocabs [{:id vid :expected {:time-modified t}
                                          :items [{:id new-item :form "ef"}]
                                          :set-item-metadata [{:id (item-of lex 2) :metadata {:gloss "z" :note/x 1}}]}]}})]
    (testing "values set on entries go as the bulk update sets them, compared with the small routes"
      (let [b (assoc-in (body t0) [:project :vocabs 0 :expected] nil)
            b (update-in b [:project :vocabs 0] dissoc :expected)
            small (do (is (= :ok (:status (small-routes admin-request b))))
                      (get-json admin-request (str "/api/v1/vocab-items/" (item-of lex 2))))]
        (is (= {"gloss" "z" "note/x" 1} (stringify-keys (:metadata (:body small)))))))
    (fixtures/reset-db! fixtures/db)
    (is (= 201 (:status (send-import admin-request {:project (assoc (igt-project ids) :vocabs [lex])}))))
    (let [t1 (read-time)]
      (testing "a vocabulary as it was read takes the addition"
        (let [r (send-import admin-request (body t1))]
          (is (= 201 (:status r)) (pr-str (:body r)))
          (is (= {"gloss" "z" "note/x" 1}
                 (stringify-keys (:metadata (:body (get-json admin-request (str "/api/v1/vocab-items/" (item-of lex 2))))))))))
      (testing "one changed since it was read refuses the whole import"
        (let [before (table-counts)
              r (send-import admin-request (assoc-in (body t1) [:project :vocabs 0 :items 0 :id] (id)))]
          (is (= 409 (:status r)))
          (is (= "project.vocabs[0]" (get-in r [:body :at])))
          (is (= before (table-counts)))))
      (testing "expected on a vocabulary the import makes"
        (let [r (send-import admin-request {:project {:id (:project ids)
                                                      :vocabs [(assoc (lexicon (id) :name "N") :expected {:time-modified nil})]}})]
          (is (= 400 (:status r))))))))

(deftest a-comment-goes-with-what-it-is-about
  (let [ids (ids)
        vid (id)
        lex (lexicon vid)
        other (igt-document ids :name "Other")]
    (testing "a document's comment about a row of another document of the body"
      (let [d (assoc (igt-document ids) :comments [{:id (id) :entity-type "token"
                                                    :entity-id (:id (first (tokens-of other 1))) :body "x"}])
            r (send-import admin-request {:project (igt-project ids) :documents [d other]})]
        (is (= 400 (:status r)))
        (is (= "documents[0].comments[0]" (get-in r [:body :at])))
        (is (= 0 (count-rows :projects)))))
    (testing "a vocabulary's comment about something other than an entry"
      (let [r (send-import admin-request {:project (assoc (igt-project ids)
                                                          :vocabs [(assoc lex :comments [{:id (id) :entity-type "document"
                                                                                          :entity-id (id) :body "x"}])])})]
        (is (= 400 (:status r)))
        (is (= "project.vocabs[0].comments[0]" (get-in r [:body :at])))))
    (testing "a vocabulary's comment about another vocabulary's entry"
      (let [lex2 (lexicon (id) :name "Two")
            r (send-import admin-request {:project (assoc (igt-project ids)
                                                          :vocabs [lex (assoc lex2 :comments [{:id (id) :entity-type "vocab-item"
                                                                                               :entity-id (item-of lex 0) :body "x"}])])})]
        (is (= 400 (:status r)))
        (is (= "project.vocabs[1].comments[0]" (get-in r [:body :at])))
        (is (= 0 (count-rows :projects)))))
    (testing "a vocabulary both made and borrowed"
      (let [r (send-import admin-request {:project (assoc (igt-project ids) :vocabs [(assoc lex :link true)])})]
        (is (= 400 (:status r)))
        (is (= 0 (count-rows :projects)))))))

(deftest history-shows-one-operation
  (let [ids (ids)
        gid (str (random-uuid))
        r (send-import admin-request {:project (igt-project ids) :documents [(igt-document ids)]}
                       :query (str "group-id=" gid "&group-kind=import&group-message=Import%20ELAN%20corpus&group-ref=format:elan"))
        groups (psc/q fixtures/db {:select [:group_id [[:count :*] :n]] :from [:operations] :group-by [:group_id]})
        group (psc/q1 fixtures/db {:select [:*] :from [:operation_groups]})]
    (is (= 201 (:status r)))
    (is (= 1 (count groups)) "every write is filed under the one group")
    (is (= gid (str (:group_id (first groups)))))
    (is (= ["import" "Import ELAN corpus" "format:elan"] [(:kind group) (:message group) (:ref group)]))))

(deftest an-addition-to-an-existing-project
  (let [ids (ids)
        _ (is (= 201 (:status (send-import admin-request {:project (igt-project ids) :documents [(igt-document ids)]}))))
        old-doc (:id (first (:documents (:body (send-import admin-request {:project {:id (:project ids)} :documents [(igt-document ids :name "Two")]})))))
        field (id)
        r (send-import admin-request
                       {:project {:id (:project ids)
                                  :set-config [{:namespace "igt" :key "languages" :value {:object "x"} :expected nil}]
                                  :text-layers [{:id (:text-layer ids)
                                                 :token-layers [{:id (:words ids)
                                                                 :set-config [{:namespace "igt" :key "orthographies"
                                                                               :value [{:name "IPA"}] :expected nil}]
                                                                 :span-layers [{:id field :name "Note"
                                                                                :config {:igt {:scope "Word"}}}]}]}]}
                        :deleted-documents [old-doc]
                        :documents [(igt-document ids :name "Fresh")]})]
    (testing "new layers under existing ones, cells compared and set, a document replaced"
      (is (= 201 (:status r)) (pr-str (:body r)))
      (is (= ["Fresh"] (map :name (get-in r [:body :documents]))))
      (is (= 2 (count-rows :documents)))
      (is (= 1 (:n (psc/q1 fixtures/db {:select [[:%count.* :n]] :from [:span_layers] :where [:= :name "Note"]})))))
    (testing "free-name takes the first free name"
      (let [r (send-import admin-request {:project {:id (:project ids)}
                                          :documents [(assoc (igt-document ids :name "story") :free-name true)]})]
        (is (= 201 (:status r)))
        (is (= ["story (2)"] (map :name (get-in r [:body :documents]))))))
    (testing "a cell that no longer holds what was read refuses the whole addition"
      (let [before (table-counts)
            r (send-import admin-request
                           {:project {:id (:project ids)
                                      :set-config [{:namespace "igt" :key "languages" :value {:object "y"} :expected nil}]}
                            :documents [(igt-document ids :name "Three")]})]
        (is (= 409 (:status r)))
        (is (= "project" (get-in r [:body :at])))
        (is (= before (table-counts)))))
    (testing "a document to replace that is gone refuses it"
      (let [before (table-counts)
            r (send-import admin-request {:project {:id (:project ids)} :deleted-documents [old-doc]
                                          :documents [(igt-document ids :name "Four")]})]
        (is (<= 400 (:status r) 499))
        (is (= "deleted-documents[0]" (get-in r [:body :at])))
        (is (= before (table-counts)))))))

;; ---------------------------------------------------------------------------
;; Refusals: the small routes' own, nothing left behind

(defn- same-refusal
  "Send `body` through the small routes and as one import from the same
  database state (`world` builds it after each reset), as the caller
  `(request-fn)`. Asserts both answer the same status and, on a refusal, the
  same body (`at` aside), and that a refused import leaves the tables as
  they were. Answers the import's answer."
  [label body & {:keys [world request-fn query] :or {world (constantly nil) request-fn (constantly admin-request)}}]
  (fixtures/reset-db! fixtures/db)
  (world)
  (let [small (small-routes (request-fn) body :query query)]
    (fixtures/reset-db! fixtures/db)
    (world)
    (let [caller (request-fn)
          before (table-counts)
          r (send-import caller body :query query)]
      (testing label
        (is (= (:status small) (if (= 201 (:status r)) :ok (:status r)))
            (str "small " (pr-str small) " import " (pr-str (:body r))))
        (when (not= :ok (:status small))
          (is (= (:body small) (dissoc (:body r) :at)))
          (is (string? (get-in r [:body :error])))
          (is (= before (table-counts)) "the import wrote nothing")))
      r)))

(defn- with-doc [ids f] {:project (igt-project ids) :documents [(f (igt-document ids))]})

(deftest the-small-routes-refusals
  (let [ids (ids)]
    (same-refusal "a token past the end of its text: 400"
                  (with-doc ids #(assoc-in % [:text-layers 0 :token-layers 1 :tokens 2 :end] 99)))
    (same-refusal "two words overlapping on a non-overlapping layer"
                  (with-doc ids #(assoc-in % [:text-layers 0 :token-layers 1 :tokens 1 :begin] 1)))
    (same-refusal "sentences that do not tile the text"
                  (with-doc ids #(assoc-in % [:text-layers 0 :token-layers 0 :tokens 1 :end] 8)))
    (same-refusal "a word across two sentences"
                  (with-doc ids #(assoc-in % [:text-layers 0 :token-layers 1 :tokens 2 :begin] 5)))
    (same-refusal "a zero-width word"
                  (with-doc ids #(assoc-in % [:text-layers 0 :token-layers 1 :tokens 2 :end] 7)))
    (same-refusal "a morpheme narrower than its word on a coextensive layer: 422 with violations"
                  (with-doc ids #(assoc-in % [:text-layers 0 :token-layers 2 :tokens 0 :end] 1)))
    (same-refusal "two glosses on one word: 422 with violations"
                  (with-doc ids (fn [d]
                                  (update-in d [:text-layers 0 :token-layers 1 :span-layers 0 :spans]
                                             conj {:id (id) :tokens [(:id (first (tokens-of d 1)))] :value "w"}))))
    (same-refusal "an off-list part of speech written by a person: 422"
                  (with-doc ids #(assoc-in % [:text-layers 0 :token-layers 1 :span-layers 1 :spans 0 :value] "ADJ")))
    (let [r (same-refusal "an off-list part of speech an import wrote: taken, as the small routes take it"
                          (with-doc ids #(assoc-in % [:text-layers 0 :token-layers 1 :span-layers 1 :spans 0 :value] "ADJ"))
                          :query (str "group-id=" (random-uuid) "&group-kind=import"))]
      (is (= 201 (:status r))))
    (same-refusal "a span on a token that does not exist"
                  (with-doc ids #(assoc-in % [:text-layers 0 :token-layers 1 :span-layers 0 :spans 0 :tokens] [(id)])))
    (same-refusal "an id that is not a UUIDv7: 400"
                  (with-doc ids #(assoc % :id (str (random-uuid)))))
    (same-refusal "an id already used: 409 id-taken"
                  (let [d (igt-document ids)]
                    {:project (igt-project ids)
                     :documents [d (assoc (igt-document ids :name "Other") :id (:id d))]}))
    (same-refusal "two documents of one name: 422 name-taken"
                  {:project (igt-project ids) :documents [(igt-document ids) (igt-document ids)]})
    (same-refusal "a document name of nothing but spaces: 400"
                  (with-doc ids #(assoc % :name "   ")))
    (same-refusal "a metadata key past its length: 400"
                  (with-doc ids #(assoc % :metadata {(keyword (apply str (repeat 201 "k"))) 1})))
    (same-refusal "a metadata key with a control character: 400"
                  (with-doc ids #(assoc-in % [:text-layers 0 :token-layers 1 :tokens 0 :metadata] {(keyword "a\u0001b") 1})))
    (same-refusal "a project name of nothing but spaces: 400"
                  {:project (assoc (igt-project ids) :name " ")})
    (same-refusal "a nested layer that partitions: 400"
                  {:project (assoc-in (igt-project ids) [:text-layers 0 :token-layers 1 :overlap-mode] "partitioning")})
    (same-refusal "an unknown constraint type: 400"
                  {:project (assoc-in (igt-project ids) [:text-layers 0 :token-layers 1 :constraints] {:igt [{:type "nonsense"}]})})
    (let [vid (id)
          lex (lexicon vid)
          with-lex (fn [f] (let [d (with-links-and-comments (igt-document ids) (item-of lex 1) (item-of lex 2))]
                             (f {:project (assoc (igt-project ids) :vocabs [lex]) :documents [d]})))]
      (same-refusal "a whole lexicon, links and comments: taken" (with-lex identity))
      (same-refusal "a vocabulary name of nothing but spaces: 400"
                    (with-lex #(assoc-in % [:project :vocabs 0 :name] "  ")))
      (same-refusal "an entry id used twice: 400"
                    (with-lex #(assoc-in % [:project :vocabs 0 :items 2 :id] (item-of lex 0))))
      (same-refusal "an entry id that is not a UUIDv7: 400"
                    (with-lex #(assoc-in % [:project :vocabs 0 :items 2 :id] (str (random-uuid)))))
      (same-refusal "an entry whose metadata key has a control character: 400"
                    (with-lex #(assoc-in % [:project :vocabs 0 :items 0 :metadata] {(keyword "a\u0001b") 1})))
      (same-refusal "a link to an entry that does not exist"
                    (with-lex #(assoc-in % [:documents 0 :vocab-links 0 :vocab-item] (id))))
      (same-refusal "a link on a token that does not exist"
                    (with-lex #(assoc-in % [:documents 0 :vocab-links 0 :tokens] [(id)])))
      (same-refusal "two links on one word, which holds one: 422 with violations"
                    (with-lex #(update-in % [:documents 0 :vocab-links] conj
                                          {:id (id) :vocab-item (item-of lex 0)
                                           :tokens [(get-in % [:documents 0 :vocab-links 0 :tokens 0])]})))
      (same-refusal "a comment's caption past 200 characters: 400"
                    (with-lex #(assoc-in % [:documents 0 :comments 0 :anchor-label] (apply str (repeat 201 "a")))))
      (same-refusal "a comment id used twice: 409 id-taken"
                    (with-lex #(assoc-in % [:documents 0 :comments 1 :id] (get-in % [:documents 0 :comments 0 :id]))))
      (same-refusal "a guideline with no title: 400"
                    (with-lex #(assoc-in % [:project :guidelines] [{:id (id) :title "   "}])))
      (same-refusal "a guideline id that is not a UUIDv7: 400"
                    (with-lex #(assoc-in % [:project :guidelines] [{:id (str (random-uuid)) :title "T"}]))))))

(deftest a-body-is-stored-composed-with-code-point-offsets
  ;; A decomposed acute, and a Gothic letter (two UTF-16 units, one code
  ;; point): the text is composed, and the offsets count code points.
  (let [ids (ids)
        body (str "ka" "́" " " "𐌰" "a. ef")
        doc (fn [d] (-> d
                        (assoc-in [:text-layers 0 :text :body] body)
                        (assoc-in [:text-layers 0 :token-layers]
                                  [{:id (:sentences ids) :tokens [{:id (id) :begin 0 :end 7} {:id (id) :begin 7 :end 9}]}
                                   {:id (:words ids) :tokens [{:id (id) :begin 0 :end 2} {:id (id) :begin 3 :end 5}
                                                              {:id (id) :begin 7 :end 9}]}])))
        b (with-doc ids doc)
        read-back (fn []
                    (let [d (:body (get-json admin-request (str "/api/v1/documents/" (get-in b [:documents 0 :id]) "?include-body=true")))
                          tl (first (:document/text-layers d))]
                      [(-> tl :text-layer/text :text/body)
                       (mapv (fn [l] (mapv (juxt :token/begin :token/end) (:token-layer/tokens l)))
                             (take 2 (:text-layer/token-layers tl)))]))]
    (is (= :ok (:status (small-routes admin-request b))))
    (let [small (read-back)]
      (fixtures/reset-db! fixtures/db)
      (is (= 201 (:status (send-import admin-request b))))
      (is (= small (read-back)))
      (is (= "ká" (subs (first small) 0 2)) "composed"))))

;; ---------------------------------------------------------------------------
;; Authorization, for each kind of caller

(defn- world!
  "Project P made by admin with one document and a vocabulary (`:vocab` of
  `p-ids`, its first entry `:item`), user1 holding `role` on it (or none),
  and project Q of admin's, with a vocabulary (`:vocab` of `q-ids`), that
  user1 holds nothing on."
  [p-ids q-ids role]
  (is (= :ok (:status (small-routes admin-request {:project (assoc (igt-project p-ids)
                                                                   :vocabs [(lexicon (:vocab p-ids) :first-item (:item p-ids))])
                                                   :documents [(igt-document p-ids :name "Kept")]}))))
  (is (= :ok (:status (small-routes admin-request {:project (assoc (igt-project q-ids :name "Q")
                                                                   :vocabs [(lexicon (:vocab q-ids))])}))))
  (when role
    (rest-handler (admin-request :post (str "/api/v1/projects/" (:project p-ids) "/" role "/user1@example.com")))))

(defn- callers
  "Each kind of caller: `[role-of-user1-on-P (fn [] request-fn)]`. user1
  with a role on P or none, scoped tokens for P and Q held by a writer of
  P, admin, admin scoped to Q, and named API tokens."
  [p-ids q-ids]
  (let [named (fn [] (let [r (answer (rest-handler (-> (user1-request :post "/api/v1/users/user1@example.com/tokens")
                                                       (mock/json-body {:name "script"}))))]
                       (as-token (get-in r [:body :token]))))]
    {"admin" [nil (constantly admin-request)]
     "maintainer" ["maintainers" (constantly user1-request)]
     "writer" ["writers" (constantly user1-request)]
     "reader" ["readers" (constantly user1-request)]
     "nobody" [nil (constantly user1-request)]
     "writer's token for P" ["writers" (fn [] (as-token (auth/issue-delegated-token! fixtures/db "fake-secret" "user1@example.com" [(:project p-ids)])))]
     "writer's token for Q" ["writers" (fn [] (as-token (auth/issue-delegated-token! fixtures/db "fake-secret" "user1@example.com" [(:project q-ids)])))]
     "admin's token for Q" [nil (fn [] (as-token (auth/issue-delegated-token! fixtures/db "fake-secret" "admin@example.com" [(:project q-ids)])))]
     "writer's API token" ["writers" named]
     "maintainer's API token" ["maintainers" named]}))

(deftest every-caller-meets-the-small-routes-gates
  (let [p-ids (assoc (ids) :vocab (id) :item (id))
        q-ids (assoc (ids) :vocab (id))
        bodies {"a new project" {:project (igt-project (ids) :name "New")}
                "documents into P" {:project {:id (:project p-ids)} :documents [(igt-document p-ids :name "Added")]}
                "a field into P" {:project {:id (:project p-ids)
                                            :text-layers [{:id (:text-layer p-ids)
                                                           :token-layers [{:id (:words p-ids)
                                                                           :span-layers [{:id (id) :name "New field"
                                                                                          :config {:igt {:scope "Word"}}}]}]}]}}
                "a cell of P" {:project {:id (:project p-ids)
                                         :set-config [{:namespace "igt" :key "languages" :value {:object "x"} :expected nil}]}}
                "a vocabulary into P" {:project {:id (:project p-ids) :vocabs [(lexicon (id) :name "New lexicon")]}}
                "entries into P's vocabulary" {:project {:id (:project p-ids)
                                                         :vocabs [{:id (:vocab p-ids) :items [{:id (id) :form "zz"}]}]}}
                "a cell of P's vocabulary" {:project {:id (:project p-ids)
                                                      :vocabs [{:id (:vocab p-ids)
                                                                :set-config [{:namespace "igt" :key "tagsets"
                                                                              :value {} :expected nil}]}]}}
                "a comment on P's entry" {:project {:id (:project p-ids)
                                                    :vocabs [{:id (:vocab p-ids)
                                                              :comments [{:id (id) :entity-type "vocab-item"
                                                                          :entity-id (:item p-ids) :body "hm"}]}]}}
                "a document linking P's entry, with comments" {:project {:id (:project p-ids)}
                                                               :documents [(with-links-and-comments
                                                                             (igt-document p-ids :name "Linked")
                                                                             (:item p-ids) (:item p-ids))]}
                "a guideline into P" {:project {:id (:project p-ids) :guidelines [{:id (id) :title "Rules"}]}}
                "P borrowing Q's vocabulary" {:project {:id (:project p-ids) :vocabs [{:id (:vocab q-ids) :link true}]}}
                "entries into Q's vocabulary, borrowed" {:project {:id (:project p-ids)
                                                                   :vocabs [{:id (:vocab q-ids) :link true
                                                                             :items [{:id (id) :form "zz"}]}]}}}
        outcomes (atom {})]
    (doseq [[caller [role request-fn]] (callers p-ids q-ids)
            [what body] bodies]
      (let [r (same-refusal (str caller ", " what) body
                            :world #(world! p-ids q-ids role)
                            :request-fn request-fn)]
        (swap! outcomes assoc [caller what] (:status r))))
    (testing "a body that reaches past its own project is refused whole, 403 to all but an admin"
      (doseq [[caller [role request-fn]] (callers p-ids q-ids)
              [what body] {"documents into an unknown project"
                           {:project {:id (id)} :documents [(igt-document (assoc p-ids :project (id)) :name "Lost")]}
                           "documents into P on Q's layers"
                           {:project {:id (:project p-ids)} :documents [(igt-document q-ids :name "Astray")]}}]
        (fixtures/reset-db! fixtures/db)
        (world! p-ids q-ids role)
        (let [caller-fn (request-fn)
              before (table-counts)
              r (send-import caller-fn body)]
          (swap! outcomes assoc [caller what] (:status r))
          (is (contains? #{400 403} (:status r)) (str caller ", " what ": " (pr-str (:body r))))
          (when (= "admin" caller) (is (= 400 (:status r))))
          (is (= before (table-counts))))))
    (testing "the outcomes are the small routes' (shown for the report)"
      (is (= 201 (@outcomes ["writer" "documents into P"])))
      (is (= 403 (@outcomes ["writer" "a field into P"])))
      (is (= 201 (@outcomes ["maintainer" "a field into P"])))
      (is (= 403 (@outcomes ["reader" "documents into P"])))
      (is (= 403 (@outcomes ["writer's token for Q" "documents into P"])))
      (is (= 201 (@outcomes ["writer's token for P" "documents into P"])))
      (is (= 403 (@outcomes ["writer" "a vocabulary into P"])))
      (is (= 201 (@outcomes ["maintainer" "a vocabulary into P"])))
      (is (= 201 (@outcomes ["writer" "entries into P's vocabulary"])))
      (is (= 403 (@outcomes ["reader" "entries into P's vocabulary"])))
      (is (= 201 (@outcomes ["writer" "a document linking P's entry, with comments"])))
      (is (= 201 (@outcomes ["writer" "a guideline into P"])))
      (is (= 403 (@outcomes ["maintainer" "P borrowing Q's vocabulary"])))
      (is (= 201 (@outcomes ["admin" "P borrowing Q's vocabulary"])))
      (is (= 403 (@outcomes ["maintainer" "entries into Q's vocabulary, borrowed"])))
      (is (= 201 (@outcomes ["admin" "entries into Q's vocabulary, borrowed"]))))
    ;; The table, for whoever wants to read it.
    (when-let [f (System/getenv "PLAID_IMPORT_AUTH_OUT")]
      (spit f (pr-str (into (sorted-map) @outcomes))))))

;; ---------------------------------------------------------------------------
;; Idempotency, batches, empty bodies

(deftest an-idempotency-key-writes-once
  (let [ids-1 (ids)
        body {:project (igt-project ids-1) :documents [(igt-document ids-1)]}
        first-r (send-import admin-request body :key "import-key-0001")
        after (table-counts)
        again (send-import admin-request body :key "import-key-0001")]
    (is (= 201 (:status first-r)))
    (is (= 201 (:status again)))
    (is (= "true" (get-in again [:headers "Idempotent-Replayed"])))
    (is (= (:body first-r) (:body again)))
    (is (= after (table-counts)) "the resend wrote nothing")
    (testing "the same key for another import is refused"
      (let [r (send-import admin-request {:project (igt-project (ids) :name "Else")} :key "import-key-0001")]
        (is (= 422 (:status r)))
        (is (= after (table-counts)))))
    (testing "a refused import keeps no answer: its key runs again"
      (let [bad {:project (igt-project (ids) :name " ")}
            r1 (send-import admin-request bad :key "import-key-0002")
            r2 (send-import admin-request bad :key "import-key-0002")]
        (is (= 400 (:status r1) (:status r2)))
        (is (nil? (get-in r2 [:headers "Idempotent-Replayed"])))))))

(deftest an-import-is-not-a-batch-operation
  (let [ids (ids)
        r (answer (rest-handler (-> (admin-request :post "/api/v1/batch")
                                    (mock/json-body [{:path "/api/v1/imports" :method "post"
                                                      :body {:project (igt-project ids)}}]))))]
    (is (= 400 (:status r)))
    (is (= 0 (count-rows :projects)))))

(deftest a-body-that-writes-nothing-or-is-misshapen
  (is (= 400 (:status (send-import admin-request {:project {:id (id)}}))))
  (testing "an unknown key is refused, not dropped"
    (is (= 400 (:status (send-import admin-request {:project {:id (id) :name "X" :colour "red"}}))))
    (is (= 400 (:status (send-import admin-request {:project {:id (id) :name "X"} :documents [{:id (id) :name "D" :txt "?"}]}))))
    (is (= 0 (count-rows :projects)))))

;; ---------------------------------------------------------------------------
;; Size, shape and one project

(defn- many-tokens
  "The document with `n` morphemes on its first word, each as wide as it."
  [ids n]
  (let [d (igt-document ids)]
    (assoc-in d [:text-layers 0 :token-layers 2 :tokens]
              (vec (for [i (range n)] {:id (id) :begin 0 :end 2 :precedence (inc i)})))))

(deftest a-document-is-written-whole-however-many-rows
  ;; One document, one transaction: no count of rows refuses it.
  (let [ids (ids)
        body {:project (igt-project ids) :documents [(many-tokens ids 12000)]}
        r (send-import admin-request body)]
    (is (= 201 (:status r)) (pr-str (:body r)))
    (is (= 12000 (:n (psc/q1 fixtures/db {:select [[:%count.* :n]] :from [:tokens]
                                          :where [:= :token_layer_id (:morphemes ids)]}))))))

(deftest the-route-has-a-body-cap-of-its-own
  (let [handler (server-middleware/wrap-json-body-cap (constantly {:status 200}) (* 10 1024 1024)
                                                      {imports/path imports/max-import-body-bytes})
        req (fn [uri bytes] {:uri uri :headers {"content-type" "application/json"
                                                "content-length" (str bytes)}})
        twelve-mb (* 12 1024 1024)]
    (is (= 200 (:status (handler (req "/api/v1/imports" twelve-mb)))))
    (is (= 413 (:status (handler (req "/api/v1/documents" twelve-mb)))))
    (is (= 413 (:status (handler (req "/api/v1/imports" (inc imports/max-import-body-bytes))))))
    (testing "the cap is published"
      (is (<= imports/max-import-body-bytes
              (get-in (get-json admin-request "/api/v1/info") [:body :limits :import-body-bytes]))))))

(deftest config-is-for-what-the-import-makes
  (let [ids (ids)
        _ (is (= 201 (:status (send-import admin-request {:project (igt-project ids)}))))
        r (send-import admin-request {:project {:id (:project ids) :config {:igt {:k 2}}}})]
    (is (= 400 (:status r)))
    (is (= "project" (get-in r [:body :at])))
    (let [r (send-import admin-request {:project {:id (:project ids)
                                                  :text-layers [{:id (:text-layer ids) :config {:igt {:k 2}}}]}})]
      (is (= 400 (:status r)))
      (is (= "project.text-layers[0]" (get-in r [:body :at]))))))

(deftest a-parent-comes-before-its-children
  (testing "a token layer listed before the parent the body makes for it"
    (let [ids (ids)
          r (send-import admin-request (update-in {:project (igt-project ids)} [:project :text-layers 0 :token-layers]
                                                  (fn [ls] (vec (cons (second ls) (cons (first ls) (drop 2 ls)))))))]
      (is (= 400 (:status r)))
      (is (re-find #"List a parent layer before its children" (get-in r [:body :error])))
      (is (= 0 (count-rows :projects)))))
  (testing "a document listing word tokens before its sentences"
    (let [ids (ids)
          d (update-in (igt-document ids) [:text-layers 0 :token-layers]
                       (fn [ls] (vec (cons (second ls) (cons (first ls) (drop 2 ls))))))
          r (send-import admin-request {:project (igt-project ids) :documents [d]})]
      (is (= 400 (:status r)))
      (is (= "documents[0].text-layers[0].token-layers[0]" (get-in r [:body :at])))
      (is (re-find #"before those of its parent layer" (get-in r [:body :error])))
      (is (= 0 (count-rows :projects))))))

(deftest an-import-writes-into-one-project
  ;; user1 maintains P and Q, so each part alone would pass its gate.
  (let [p-ids (ids) q-ids (ids)]
    (is (= :ok (:status (small-routes admin-request {:project (igt-project p-ids)}))))
    (is (= :ok (:status (small-routes admin-request {:project (igt-project q-ids :name "Q") :documents [(igt-document q-ids)]}))))
    (doseq [p [p-ids q-ids]]
      (rest-handler (admin-request :post (str "/api/v1/projects/" (:project p) "/maintainers/user1@example.com"))))
    (let [before (table-counts)
          q-doc (:doc (psc/q1 fixtures/db {:select [[:id :doc]] :from [:documents]
                                           :where [:= :project_id (:project q-ids)]}))]
      (testing "a new layer under another project's layer"
        (let [r (send-import user1-request {:project {:id (:project p-ids)
                                                      :text-layers [{:id (:text-layer q-ids)
                                                                     :token-layers [{:id (id) :name "Elsewhere"}]}]}})]
          (is (= 403 (:status r)))
          (is (= "project.text-layers[0]" (get-in r [:body :at])))))
      (testing "a document of another project to delete"
        (is (some? q-doc))
        (let [r (send-import user1-request {:project {:id (:project p-ids)} :deleted-documents [(str q-doc)]})]
          (is (= 403 (:status r)))
          (is (= "deleted-documents[0]" (get-in r [:body :at])))
          (testing "in the very words an unknown id gets, so it says nothing of the other project"
            (let [unknown (send-import user1-request {:project {:id (:project p-ids)} :deleted-documents [(id)]})]
              (is (= 403 (:status unknown)))
              (is (= (dissoc (:body unknown) :at) (dissoc (:body r) :at)))))))
      (is (= before (table-counts))))))

(deftest token-layers-read-back-in-the-order-given
  (let [ids (ids)
        order [(:words ids) (:alignment ids) (:sentences ids) (:morphemes ids)]
        body {:project (assoc-in (igt-project ids) [:text-layers 0 :token-layer-order] order)
              :documents [(igt-document ids)]}
        names #(map :token-layer/name
                    (:text-layer/token-layers
                     (first (:project/text-layers
                             (:body (get-json admin-request (str "/api/v1/projects/" (:project ids))))))))
        small (do (is (= :ok (:status (small-routes admin-request body)))) (names))]
    (fixtures/reset-db! fixtures/db)
    (is (= 201 (:status (send-import admin-request body))))
    (is (= ["Main Tokens" "Time Alignment" "Sentences" "Main Morphemes"] small (names)))
    (testing "an order that is not of the layers listed"
      (fixtures/reset-db! fixtures/db)
      (let [r (send-import admin-request (assoc-in body [:project :text-layers 0 :token-layer-order] (take 3 order)))]
        (is (= 400 (:status r)))
        (is (= 0 (count-rows :projects)))))))

(deftest a-config-cell-of-false-is-stored-false
  (let [ids (ids)
        body {:project (-> (igt-project ids)
                           (assoc-in [:config :plaid] {:tartan false})
                           (assoc-in [:text-layers 0 :token-layers 1 :config :igt] {:tokenizeNewText false}))}]
    (is (= 201 (:status (send-import admin-request body))))
    (let [p (:body (get-json admin-request (str "/api/v1/projects/" (:project ids))))
          w (second (:text-layer/token-layers (first (:project/text-layers p))))]
      (is (false? (get-in (stringify-keys (:config p)) ["plaid" "tartan"])))
      (is (false? (get-in (stringify-keys (:config w)) ["igt" "tokenizeNewText"]))))))

(deftest a-config-key-with-a-slash-is-stored-whole
  (let [ids (ids)
        body {:project (assoc (igt-project ids) :config {(keyword "ns/x") {(keyword "k/y") 1}})}
        small (do (is (= :ok (:status (small-routes admin-request body))))
                  (:config (:body (get-json admin-request (str "/api/v1/projects/" (:project ids))))))]
    (fixtures/reset-db! fixtures/db)
    (is (= 201 (:status (send-import admin-request body))))
    (let [mine (:config (:body (get-json admin-request (str "/api/v1/projects/" (:project ids)))))]
      (is (= small mine))
      (is (= {"ns/x" {"k/y" 1}} (select-keys (stringify-keys mine) ["ns/x"]))))))

;; ---------------------------------------------------------------------------
;; One import read at a time, and the busy answer's code

(deftest one-import-body-is-read-at-a-time
  (let [entered (promise)
        go-on (promise)
        handler (imports/wrap-one-at-a-time
                 (fn [req]
                   (when (:hold req) (deliver entered true) @go-on)
                   (when (:boom req) (throw (ex-info "boom" {})))
                   {:status 201}))
        req (fn [& {:as extra}] (merge {:uri imports/path :request-method :post} extra))
        first-one (future (handler (req :hold true)))]
    @entered
    (testing "a second import while one is in flight is answered busy at once, with its code"
      (let [r (handler (req))]
        (is (= 503 (:status r)))
        (is (re-find #"\"code\":\"database-busy\"" (:body r)))))
    (testing "other routes are not held up"
      (is (= 201 (:status (handler {:uri "/api/v1/documents" :request-method :post})))))
    (deliver go-on true)
    (is (= 201 (:status @first-one)))
    (testing "the slot is given back after a success and after a throw"
      (is (= 201 (:status (handler (req)))))
      (is (thrown? Exception (handler (req :boom true))))
      (is (= 201 (:status (handler (req))))))))

(deftest every-busy-answer-carries-its-code
  (is (= "database-busy" (:code psd/busy-body)))
  (testing "a write whose operation met the lock"
    (is (= {:error "Database busy, please retry" :code "database-busy"}
           (:body (prm/op-error {:success false :error "Database busy, please retry" :code 503
                                 :error-body {:code "database-busy"}})))))
  (testing "a route that threw on the lock"
    (let [busy (org.sqlite.SQLiteException. "database is locked" org.sqlite.SQLiteErrorCode/SQLITE_BUSY)
          r ((prm/wrap-sqlite-busy-503 (fn [_] (throw busy))) {:request-method :post :uri "/x"})]
      (is (= 503 (:status r)))
      (is (= "database-busy" (get-in r [:body :code]))))))

(deftest expected-tells-a-caller-nothing-of-a-vocabulary-it-cannot-read
  ;; user1 maintains P and holds nothing on Q. A stale `expected` on Q's
  ;; vocabulary answers what the link route answers without it, as for an
  ;; id nobody has, and never the 409 that would say the vocabulary exists.
  (let [p-ids (assoc (ids) :vocab (id) :item (id))
        q-ids (assoc (ids) :vocab (id))
        body (fn [vid] {:project {:id (:project p-ids)
                                  :vocabs [{:id vid :link true :expected {:time-modified "x"}}]}})]
    (doseq [[what vid] [["Q's vocabulary" (:vocab q-ids)] ["an unknown id" (id)]]]
      (let [r (same-refusal (str "a maintainer of P, a stale expected on " what)
                            (update-in (body vid) [:project :vocabs 0] dissoc :expected)
                            :world #(world! p-ids q-ids "maintainers")
                            :request-fn (constantly user1-request))]
        (fixtures/reset-db! fixtures/db)
        (world! p-ids q-ids "maintainers")
        (let [stale (send-import user1-request (body vid))]
          (is (= (:status r) (:status stale)) what)
          (is (= (dissoc (:body r) :at) (dissoc (:body stale) :at)) what))))
    (testing "an admin, who reads it, is told it changed"
      (fixtures/reset-db! fixtures/db)
      (world! p-ids q-ids nil)
      (is (= 409 (:status (send-import admin-request (body (:vocab q-ids)))))))))

(deftest a-borrowed-lexicon-cut-across-requests
  ;; The sender cuts a lexicon too large for one request into requests that
  ;; each name the vocabulary again with `link`. user1 maintains P and writes
  ;; Q, whose vocabulary P borrows: each request is taken.
  (let [p-ids (assoc (ids) :vocab (id) :item (id))
        q-ids (assoc (ids) :vocab (id))
        part (fn [n] {:project {:id (:project p-ids)
                                :vocabs [{:id (:vocab q-ids) :link true
                                          :items (vec (for [i (range n)] {:id (id) :form (str "w" i)}))}]}})]
    (world! p-ids q-ids "maintainers")
    (rest-handler (admin-request :post (str "/api/v1/projects/" (:project q-ids) "/writers/user1@example.com")))
    (is (= 201 (:status (send-import user1-request (part 3)))))
    (let [r (send-import user1-request (part 2))]
      (is (= 201 (:status r)) (pr-str (:body r))))
    (testing "without link, the same entries read as this project's and are refused"
      (let [r (send-import user1-request (update-in (part 2) [:project :vocabs 0] dissoc :link))]
        (is (= 403 (:status r)))))
    (is (= 8 (:n (psc/q1 fixtures/db {:select [[:%count.* :n]] :from [:vocab_items]
                                      :where [:= :vocab_layer_id (:vocab q-ids)]}))))))
