(ns plaid.rest-api.v1.bulk-gate-parity-test
  "The bulk create gates judge whether any entry's layer and parent lie in
  different projects with three statements per request, where they ran three
  per distinct [layer, parent] pair, 1,500 for 500 annotations, twice a
  request (PERF-WRITE C1). This is authorization, so the answer must be the
  same in every case, not only for honest callers.

  Two proofs. `the-resolvers-answer-as-before` keeps the resolvers as they
  were (`old-entity-resolvers`, copied from before the change) and runs old
  and new side by side over every case and a few thousand random bodies, on
  the same database. `every-caller-gets-the-answer-it-got` sends each case as
  each kind of caller, through the whole route, and compares status, body and
  version header with `bulk_gate_answers.edn`, recorded on the code before
  the change (set PLAID_RECORD_BULK_GATE to a path to record again).

  The resolver comparison feeds ids as UUIDs and as strings, which is all a
  request can carry, since the routes coerce every id before a gate runs.
  It does not cover keywords, vectors or maps, which the old reads handed to
  HoneySQL as SQL. It also cannot see a change to `pra/bulk-resolver` (say,
  taking the last entry that resolves rather than the first), because the
  old resolvers kept here call that same function. The recorded route
  answers catch that one (REV-CORESPEED M3: 72 failures)."
  (:require [clojure.edn :as edn]
            [clojure.java.io :as io]
            [clojure.pprint :as pprint]
            [clojure.string :as str]
            [clojure.test :refer [deftest is testing use-fixtures]]
            [plaid.fixtures :as fix :refer [with-db with-mount-states with-rest-handler with-admin
                                            with-test-users with-clean-db admin-request user1-request
                                            api-call]]
            [plaid.rest-api.v1.auth :as pra]
            [plaid.sql.common :as psc]
            [ring.mock.request :as mock]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

;; ---------------------------------------------------------------------------
;; The resolvers as they were before 2026-12-08, verbatim but for the private
;; `column-of`, reached through its var.
;; ---------------------------------------------------------------------------

(def ^:private column-of @#'pra/column-of)

(defn- old-entity-resolvers
  [{:keys [table path-key create-document create-layer]}]
  (let [row-document (fn [db id] (column-of db table :document_id id))
        project-of-document (fn [db doc-id] (column-of db :documents :project_id doc-id))
        row-project (fn [db id] (project-of-document db (row-document db id)))
        body-id (fn [body k]
                  (let [v (get body k)]
                    (if (sequential? v) (first v) v)))
        create-doc (fn [db body]
                     (let [[k t] create-document]
                       (column-of db t :document_id (body-id body k))))
        layer-project (fn [db body]
                        (let [[k t] create-layer]
                          (column-of db t :project_id (body-id body k))))
        elsewhere? (fn [db body]
                     (when create-layer
                       (let [lp (layer-project db body)
                             dp (some->> (create-doc db body) (project-of-document db))]
                         (and lp dp (not= (str lp) (str dp))))))
        base-project (fn [db body]
                       (if create-layer
                         (layer-project db body)
                         (project-of-document db (create-doc db body))))
        create-project (fn [db body] (when-not (elsewhere? db body) (base-project db body)))
        create-doc-checked (fn [db body] (when-not (elsewhere? db body) (create-doc db body)))
        single (fn [of-row of-body]
                 (fn [{db :db params :parameters}]
                   (if-let [id (get-in params [:path path-key])]
                     (of-row db id)
                     (of-body db (:body params)))))
        bulk-elsewhere? (fn [db entries]
                          (when create-layer
                            (let [[lk] create-layer
                                  [dk] create-document]
                              (->> entries
                                   (into #{} (comp (filter map?) (map (fn [e] [(body-id e lk) (body-id e dk)]))))
                                   (some (fn [[l d]] (elsewhere? db {lk l dk d})))))))
        bulk (fn [of-row of-body]
               (let [resolve (pra/bulk-resolver (fn [db entry]
                                                  (cond
                                                    (map? entry) (of-body db entry)
                                                    (uuid? entry) (of-row db entry))))]
                 (fn [{db :db params :parameters :as request}]
                   (when-not (bulk-elsewhere? db (:body params))
                     (resolve request)))))]
    {:project-id (single row-project create-project)
     :document-id (single row-document create-doc-checked)
     :bulk-project-id (bulk row-project base-project)
     :bulk-document-id (bulk row-document create-doc)
     :bulk-update-project-id (pra/bulk-update-resolver row-project)
     :bulk-update-document-id (pra/bulk-update-resolver row-document)}))

(def ^:private kinds
  "The four kinds whose routes build their resolvers with `entity-resolvers`,
  as their namespaces configure them."
  {:spans {:table :spans :path-key :span-id
           :create-layer [:span-layer-id :span_layers] :create-document [:tokens :tokens]}
   :relations {:table :relations :path-key :relation-id
               :create-layer [:relation-layer-id :relation_layers] :create-document [:source :spans]}
   :tokens {:table :tokens :path-key :token-id
            :create-layer [:token-layer-id :token_layers] :create-document [:text :texts]}
   :vocab-links {:table :vocab_links :path-key :id :create-document [:tokens :tokens]}})

;; ---------------------------------------------------------------------------
;; Three projects: P, Q and H. H is being deleted (hidden), set last.
;; ---------------------------------------------------------------------------

(def ^:private n-words 20)

(defn- id [resp]
  (let [v (-> resp :body :id)]
    (assert v (pr-str resp))
    v))

(defn- world [label]
  (let [project (:id (:body (api-call admin-request {:method :post :path "/api/v1/projects" :body {:name label}})))
        document (id (api-call admin-request {:method :post :path "/api/v1/documents"
                                              :body {:project-id project :name (str label " doc")}}))
        text-layer (id (api-call admin-request {:method :post :path "/api/v1/text-layers"
                                                :body {:project-id project :name "TL"}}))
        token-layer (id (api-call admin-request {:method :post :path "/api/v1/token-layers"
                                                 :body {:text-layer-id text-layer :name "Words"}}))
        span-layer (id (api-call admin-request {:method :post :path "/api/v1/span-layers"
                                                :body {:token-layer-id token-layer :name "Spans"}}))
        relation-layer (id (api-call admin-request {:method :post :path "/api/v1/relation-layers"
                                                    :body {:span-layer-id span-layer :name "Rels"}}))
        body (str/join " " (map #(format "w%02d" %) (range n-words)))
        text (id (api-call admin-request {:method :post :path "/api/v1/texts"
                                          :body {:text-layer-id text-layer :document-id document :body body}}))
        tokens (-> (api-call admin-request {:method :post :path "/api/v1/tokens/bulk"
                                            :body (vec (for [i (range n-words)]
                                                         {:token-layer-id token-layer :text text
                                                          :begin (* 4 i) :end (+ 3 (* 4 i))}))})
                   :body :ids vec)
        spans (-> (api-call admin-request {:method :post :path "/api/v1/spans/bulk"
                                           :body (vec (for [t tokens] {:span-layer-id span-layer :tokens [t] :value "s"}))})
                  :body :ids vec)
        vocab (id (api-call admin-request {:method :post :path "/api/v1/vocab-layers"
                                           :body {:name (str label " vocab") :project-id project}}))
        item (id (api-call admin-request {:method :post :path "/api/v1/vocab-items"
                                          :body {:vocab-layer-id vocab :form "alpha"}}))]
    (assert (= n-words (count tokens) (count spans)))
    {:project project :document document :text-layer text-layer :token-layer token-layer
     :span-layer span-layer :relation-layer relation-layer :text text :tokens tokens :spans spans
     :vocab vocab :item item}))

(defn- worlds!
  "P, Q and H, with every vocabulary readable from every project (each
  borrows the others'), so a vocabulary link is judged on its tokens alone.
  H is hidden last."
  []
  (let [w {:p (world "P") :q (world "Q") :h (world "H")}]
    (doseq [a (vals w) b (vals w) :when (not= a b)]
      (api-call admin-request {:method :post :path (str "/api/v1/projects/" (:project a) "/vocabs/" (:vocab b))}))
    (psc/execute! fix/db {:update :projects :set {:deleted_at "2026-12-08T00:00:00.000000000Z"}
                          :where [:= :id (str (-> w :h :project))]})
    w))

(defn- names
  "Every id of the worlds, as a string, to the name it is shown as."
  [w]
  (into {}
        (for [[wk m] w
              [k v] m
              [i x] (if (vector? v) (map-indexed vector v) [[nil v]])]
          [(str x) (str (name wk) "/" (name k) (when i (str "." i)))])))

;; ---------------------------------------------------------------------------
;; The cases: [label method path body-fn], body-fn of the worlds.
;; ---------------------------------------------------------------------------

(defn- unknown [] (psc/new-uuid))

(defn- span [lw tw i] {:span-layer-id (:span-layer lw) :tokens [(get-in tw [:tokens i])] :value "v"})
(defn- relation [lw sw i j] {:relation-layer-id (:relation-layer lw) :source (get-in sw [:spans i])
                             :target (get-in sw [:spans j]) :value "r"})
(defn- token [lw tw b] {:token-layer-id (:token-layer lw) :text (:text tw) :begin b :end (inc b)})
(defn- link [iw tw i] {:vocab-item (:item iw) :tokens [(get-in tw [:tokens i])]})

(defn- cases []
  (let [S "/api/v1/spans/bulk" R "/api/v1/relations/bulk" T "/api/v1/tokens/bulk" L "/api/v1/vocab-links/bulk"]
    [;; spans, the route PERF-WRITE measured
     ["spans: one in P" :post S (fn [{:keys [p]}] [(span p p 0)])]
     ["spans: twenty in P, each on its own token" :post S (fn [{:keys [p]}] (mapv #(span p p %) (range n-words)))]
     ["spans: empty list" :post S (fn [_] [])]
     ["spans: P's layer, an unknown token" :post S (fn [{:keys [p]}] [{:span-layer-id (:span-layer p) :tokens [(unknown)] :value "v"}])]
     ["spans: an unknown layer, P's token" :post S (fn [{:keys [p]}] [{:span-layer-id (unknown) :tokens [(get-in p [:tokens 0])] :value "v"}])]
     ["spans: P's layer, Q's token" :post S (fn [{:keys [p q]}] [(span p q 0)])]
     ["spans: Q's layer, P's token" :post S (fn [{:keys [p q]}] [(span q p 0)])]
     ["spans: all in Q" :post S (fn [{:keys [q]}] (mapv #(span q q %) (range 5)))]
     ["spans: nineteen in P, then one wholly in Q" :post S (fn [{:keys [p q]}] (conj (mapv #(span p p %) (range 19)) (span q q 0)))]
     ["spans: one wholly in Q, then nineteen in P" :post S (fn [{:keys [p q]}] (into [(span q q 0)] (map #(span p p %) (range 19))))]
     ["spans: nineteen in P, then P's layer on Q's token" :post S (fn [{:keys [p q]}] (conj (mapv #(span p p %) (range 19)) (span p q 3)))]
     ["spans: P's layer on Q's token, then nineteen in P" :post S (fn [{:keys [p q]}] (into [(span p q 3)] (map #(span p p %) (range 19))))]
     ["spans: an unknown layer first, then P" :post S (fn [{:keys [p]}] [{:span-layer-id (unknown) :tokens [(get-in p [:tokens 0])] :value "v"} (span p p 1)])]
     ["spans: an unknown token first, then P" :post S (fn [{:keys [p]}] [{:span-layer-id (:span-layer p) :tokens [(unknown)] :value "v"} (span p p 1)])]
     ["spans: an empty token list, then P" :post S (fn [{:keys [p]}] [{:span-layer-id (:span-layer p) :tokens [] :value "v"} (span p p 1)])]
     ["spans: second token in Q" :post S (fn [{:keys [p q]}] [{:span-layer-id (:span-layer p) :tokens [(get-in p [:tokens 0]) (get-in q [:tokens 1])] :value "v"}])]
     ["spans: all in H, being deleted" :post S (fn [{:keys [h]}] [(span h h 0)])]
     ["spans: P's layer, H's token" :post S (fn [{:keys [p h]}] [(span p h 0)])]
     ["spans: H's layer, P's token" :post S (fn [{:keys [p h]}] [(span h p 0)])]
     ["spans: Q's layer, H's token" :post S (fn [{:keys [q h]}] [(span q h 0)])]
     ["spans: twenty in P, document-version=1" :post (str S "?document-version=1") (fn [{:keys [p]}] (mapv #(span p p %) (range n-words)))]
     ["spans: twenty in P, document-version=999" :post (str S "?document-version=999") (fn [{:keys [p]}] (mapv #(span p p %) (range n-words)))]
     ["spans: twenty in P, document-version=1 claimed for Q's document" :post (str S "?document-version=1&document-version-of={q-doc}") (fn [{:keys [p]}] (mapv #(span p p %) (range n-words)))]
     ["spans: P's layer, Q's token, document-version=1" :post (str S "?document-version=1") (fn [{:keys [p q]}] [(span p q 0)])]
     ["spans: P's layer, an unknown token, document-version=1" :post (str S "?document-version=1") (fn [{:keys [p]}] [{:span-layer-id (:span-layer p) :tokens [(unknown)] :value "v"}])]
     ["spans: empty, document-version=1" :post (str S "?document-version=1") (fn [_] [])]
     ;; the other bulk creates built on the same resolvers
     ["relations: one in P" :post R (fn [{:keys [p]}] [(relation p p 0 1)])]
     ["relations: ten in P" :post R (fn [{:keys [p]}] (mapv #(relation p p % (inc %)) (range 10)))]
     ["relations: P's layer, Q's spans" :post R (fn [{:keys [p q]}] [(relation p q 0 1)])]
     ["relations: Q's layer, P's spans" :post R (fn [{:keys [p q]}] [(relation q p 0 1)])]
     ["relations: nine in P, then one wholly in Q" :post R (fn [{:keys [p q]}] (conj (mapv #(relation p p % (inc %)) (range 9)) (relation q q 0 1)))]
     ["relations: nine in P, then P's layer on Q's spans" :post R (fn [{:keys [p q]}] (conj (mapv #(relation p p % (inc %)) (range 9)) (relation p q 0 1)))]
     ["relations: P's source, Q's target" :post R (fn [{:keys [p q]}] [{:relation-layer-id (:relation-layer p) :source (get-in p [:spans 0]) :target (get-in q [:spans 1]) :value "r"}])]
     ["relations: an unknown source" :post R (fn [{:keys [p]}] [{:relation-layer-id (:relation-layer p) :source (unknown) :target (get-in p [:spans 1]) :value "r"}])]
     ["relations: empty list" :post R (fn [_] [])]
     ["tokens: one in P" :post T (fn [{:keys [p]}] [(token p p 0)])]
     ["tokens: P's layer, Q's text" :post T (fn [{:keys [p q]}] [(token p q 0)])]
     ["tokens: five in P, then one wholly in Q" :post T (fn [{:keys [p q]}] (conj (mapv #(token p p %) (range 5)) (token q q 0)))]
     ["tokens: an unknown text" :post T (fn [{:keys [p]}] [{:token-layer-id (:token-layer p) :text (unknown) :begin 0 :end 1}])]
     ["tokens: empty list" :post T (fn [_] [])]
     ["vocab links: one in P" :post L (fn [{:keys [p]}] [(link p p 0)])]
     ["vocab links: twenty in P" :post L (fn [{:keys [p]}] (mapv #(link p p %) (range n-words)))]
     ["vocab links: P's entry on Q's token" :post L (fn [{:keys [p q]}] [(link p q 0)])]
     ["vocab links: nineteen in P, then one on Q's token" :post L (fn [{:keys [p q]}] (conj (mapv #(link p p %) (range 19)) (link p q 0)))]
     ["vocab links: Q's entry on P's token" :post L (fn [{:keys [p q]}] [(link q p 0)])]
     ["vocab links: an unknown token" :post L (fn [{:keys [p]}] [{:vocab-item (:item p) :tokens [(unknown)]}])]
     ["vocab links: empty list" :post L (fn [_] [])]
     ;; a batch, whose sub-requests go through the same gates
     ["batch: spans in P, then spans with P's layer on Q's token" :post "/api/v1/batch"
      (fn [{:keys [p q]}] [{:path "/api/v1/spans/bulk" :method "POST" :body [(span p p 2)]}
                           {:path "/api/v1/spans/bulk" :method "POST" :body [(span p q 2)]}])]
     ["batch: spans in P twice" :post "/api/v1/batch"
      (fn [{:keys [p]}] [{:path "/api/v1/spans/bulk" :method "POST" :body [(span p p 2)]}
                         {:path "/api/v1/spans/bulk" :method "POST" :body [(span p p 3)]}])]
     ;; deletes, last since they change what the creates name
     ["spans delete: an unknown id" :delete S (fn [_] [(unknown)])]
     ["spans delete: Q's span, then P's" :delete S (fn [{:keys [p q]}] [(get-in q [:spans 19]) (get-in p [:spans 19])])]
     ["spans delete: P's span" :delete S (fn [{:keys [p]}] [(get-in p [:spans 18])])]
     ["relations delete: an unknown id" :delete R (fn [_] [(unknown)])]]))

;; ---------------------------------------------------------------------------
;; Who asks: user1's roles in P and Q, and the credential.
;; ---------------------------------------------------------------------------

(defn- as [token]
  (fn [method path]
    (-> (mock/request method path)
        (mock/header "accept" "application/edn")
        (mock/header "Authorization" (str "Bearer " token)))))

(def ^:private callers
  ;; [label roles-in-p roles-in-q credential]
  [["admin" nil nil :admin]
   ["reader of P" :readers nil :session]
   ["writer of P" :writers nil :session]
   ["maintainer of P" :maintainers nil :session]
   ["non-member" nil nil :session]
   ["writer of P and of Q" :writers :writers :session]
   ["writer of P and Q, token scoped to Q" :writers :writers :scoped-q]
   ["writer of P, token scoped to P" :writers nil :scoped-p]
   ["admin, token scoped to Q" nil nil :admin-scoped-q]
   ["writer of P, named API token" :writers nil :api-token]])

(defn- caller-fn [w credential]
  (case credential
    :admin admin-request
    :session user1-request
    :scoped-q (as (pra/issue-delegated-token! fix/db "fake-secret" "user1@example.com" [(-> w :q :project)]))
    :scoped-p (as (pra/issue-delegated-token! fix/db "fake-secret" "user1@example.com" [(-> w :p :project)]))
    :admin-scoped-q (as (pra/issue-delegated-token! fix/db "fake-secret" "admin@example.com" [(-> w :q :project)]))
    :api-token (as (-> (api-call user1-request {:method :post :path "/api/v1/users/user1@example.com/tokens"
                                                :body {:name "parity"}})
                       :body :token))))

(def ^:private uuid-re #"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")

(defn- normalize
  "A response as recorded: status, body and the version headers, every id
  of the worlds shown by its name and any other id as <id>."
  [nm resp]
  (let [shown {:status (:status resp)
               :body (:body resp)
               :versions (get-in resp [:headers "X-Document-Versions"])
               :omitted (get-in resp [:headers "X-Document-Versions-Omitted"])}]
    (-> (pr-str shown)
        (str/replace (re-pattern (str "#uuid \"(" uuid-re ")\"")) (fn [[_ m]] (pr-str (get nm m "<id>"))))
        (str/replace uuid-re (fn [m] (get nm m "<id>")))
        edn/read-string)))

(defn- send! [who method path body key]
  (let [req (cond-> (mock/json-body (who method path) body)
              key (mock/header "Idempotency-Key" key))
        resp (fix/rest-handler req)]
    {:status (:status resp)
     :headers (:headers resp)
     :body (when-let [b (:body resp)]
             (when-not (= b "") (fix/parse-response-body resp)))}))

(defn- answers-of
  "Every case as every caller, each sent with an Idempotency-Key (so the
  gates run inside the write transaction, as every client sends) and
  without one. A clean database for each caller."
  []
  (vec
   (for [[label p-role q-role credential] callers]
     (do
       (fix/reset-db! fix/db)
       (@#'fix/reset-in-memory-state!)
       (let [w (worlds!)
             nm (names w)
             _ (doseq [[role pk] [[p-role :p] [q-role :q]] :when role]
                 (api-call admin-request {:method :post
                                          :path (str "/api/v1/projects/" (get-in w [pk :project]) "/" (name role)
                                                     "/user1@example.com")}))
             who (caller-fn w credential)
             n (atom 0)]
         [label
          (vec (for [[case-label method path body-fn] (cases)
                     keyed? [true false]]
                 (let [body (body-fn w)
                       path (str/replace path "{q-doc}" (str (-> w :q :document)))]
                   [case-label (if keyed? :keyed :unkeyed)
                    (normalize nm (send! who method path body (when keyed? (str "parity-" (swap! n inc)))))])))])))))

(def ^:private golden "plaid/rest_api/v1/bulk_gate_answers.edn")

(deftest every-caller-gets-the-answer-it-got
  (let [answers (answers-of)]
    (if-let [out (System/getenv "PLAID_RECORD_BULK_GATE")]
      (do (spit out (with-out-str (pprint/pprint answers)))
          (is true (str "recorded to " out)))
      (let [recorded (edn/read-string (slurp (io/resource golden)))]
        (is (= (count recorded) (count answers)))
        (doseq [[[label got] [label' want]] (map vector answers recorded)]
          (is (= label label'))
          (doseq [[[c k g] [c' k' r]] (map vector got want)]
            (testing (str label ", " c ", " (name k))
              (is (= [c k] [c' k']))
              (is (= r g)))))))))

(deftest the-cases-cover-what-they-claim
  ;; Not an equality: that the table above holds the answers it is meant to
  ;; probe, so a world that went wrong cannot make it pass by refusing all.
  (let [recorded (edn/read-string (slurp (io/resource golden)))
        by (into {} (for [[label rows] recorded [c k r] rows] [[label c k] r]))
        status #(:status (by [%1 %2 :keyed]))]
    (is (= 201 (status "writer of P" "spans: one in P")))
    (is (= 201 (status "writer of P" "spans: twenty in P, each on its own token")))
    (is (= 403 (status "reader of P" "spans: one in P")))
    (is (= 403 (status "non-member" "spans: one in P")))
    (is (= 201 (status "maintainer of P" "spans: one in P")))
    (is (= 201 (status "admin" "spans: one in P")))
    (is (= 403 (status "writer of P and Q, token scoped to Q" "spans: one in P")))
    (is (= 201 (status "writer of P, token scoped to P" "spans: one in P")))
    (is (= 201 (status "writer of P, named API token" "spans: one in P")))
    (testing "a layer and a parent in different projects are refused, `unresolved`, many entries or one"
      (doseq [c ["spans: P's layer, Q's token" "spans: nineteen in P, then P's layer on Q's token"
                 "spans: P's layer on Q's token, then nineteen in P" "relations: P's layer, Q's spans"
                 "relations: nine in P, then P's layer on Q's spans" "tokens: P's layer, Q's text"]
              caller ["writer of P" "writer of P and of Q" "maintainer of P"]]
        (is (= 403 (status caller c)) (str caller ", " c))
        (is (true? (get-in (by [caller c :keyed]) [:body :unresolved])) (str caller ", " c))))
    (testing "a list reaching a second project is refused whoever asks"
      (doseq [c ["spans: nineteen in P, then one wholly in Q" "spans: one wholly in Q, then nineteen in P"
                 "relations: nine in P, then one wholly in Q" "tokens: five in P, then one wholly in Q"
                 "vocab links: nineteen in P, then one on Q's token"]
              caller (map first callers)]
        (is (<= 400 (status caller c) 499) (str caller ", " c " answered " (status caller c)))))))

(deftest the-resolvers-answer-as-before
  (let [w (worlds!)
        rng (java.util.Random. 20261208)
        pool (fn [k] (vec (concat (for [wk [:p :q :h]] (get-in w [wk k]))
                                  [(unknown) nil])))
        pools {:span-layer-id (pool :span-layer) :relation-layer-id (pool :relation-layer)
               :token-layer-id (pool :token-layer) :text (pool :text)
               :tokens-of (vec (concat (mapcat #(get-in w [% :tokens]) [:p :q :h]) [(unknown)]))
               :spans-of (vec (concat (mapcat #(get-in w [% :spans]) [:p :q :h]) [(unknown)]))}
        pick (fn [v] (nth v (.nextInt rng (count v))))
        ;; Most ids stay UUIDs, as coercion leaves them. The rest are strings
        ;; in the forms a lookup could wrongly normalise: lower case, upper
        ;; case, padded with spaces and braced. Only lower case names a row,
        ;; so a lookup that lower-cased or trimmed an id would answer
        ;; differently from the old single reads (REV-CORESPEED F2).
        maybe-str (fn [x]
                    (if (nil? x)
                      x
                      (case (.nextInt rng 8)
                        0 (str x)
                        1 (str/upper-case (str x))
                        2 (str " " x " ")
                        3 (str "{" x "}")
                        x)))
        entry (fn [kind]
                (case kind
                  :spans {:span-layer-id (maybe-str (pick (:span-layer-id pools)))
                          :tokens (vec (repeatedly (.nextInt rng 3) #(maybe-str (pick (:tokens-of pools)))))}
                  :relations {:relation-layer-id (maybe-str (pick (:relation-layer-id pools)))
                              :source (maybe-str (pick (:spans-of pools)))}
                  :tokens {:token-layer-id (maybe-str (pick (:token-layer-id pools))) :text (maybe-str (pick (:text pools)))}
                  :vocab-links {:tokens (vec (repeatedly (.nextInt rng 3) #(maybe-str (pick (:tokens-of pools)))))}))
        body (fn [kind]
               (vec (repeatedly (.nextInt rng 25)
                                #(case (.nextInt rng 10)
                                   0 (pick (concat (:tokens-of pools) (:spans-of pools)))
                                   (entry kind)))))
        compared (atom 0)
        outcomes (atom #{})]
    (doseq [[kind conf] kinds]
      (let [old (old-entity-resolvers conf)
            new (pra/entity-resolvers conf)
            bodies (concat (for [[label _ path body-fn] (cases)
                                 :when (str/includes? path (str "/" (name kind) "/"))]
                             (body-fn w))
                           (repeatedly 600 #(body kind)))]
        (testing (name kind)
          (doseq [b bodies
                  k [:bulk-project-id :bulk-document-id :bulk-update-project-id :bulk-update-document-id]]
            (let [request {:db fix/db :parameters {:body b :path {}}}
                  o ((get old k) request)
                  n ((get new k) request)]
              (swap! compared inc)
              (swap! outcomes conj [kind k (some? o)])
              (is (= o n) (pr-str k b)))))))
    (testing "every resolver answered both something and nothing somewhere"
      (doseq [kind (keys kinds) k [:bulk-project-id :bulk-document-id] answered [true false]]
        (is (contains? @outcomes [kind k answered]) (pr-str kind k answered))))
    (is (< 9000 @compared))))
