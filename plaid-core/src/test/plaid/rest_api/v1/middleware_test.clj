(ns plaid.rest-api.v1.middleware-test
  (:require [clojure.test :refer :all]
            [clojure.data.json :as json]
            [clojure.string]
            [ring.mock.request :as mock]
            [taoensso.timbre :as log]
            [plaid.fixtures :refer [with-db
                                    with-mount-states with-rest-handler admin-request api-call
                                    assert-status assert-created assert-ok assert-no-content
                                    with-admin with-test-users with-clean-db]]
            [plaid.fixtures :as fix]
            [plaid.media.storage :as media]
            [plaid.rest-api.v1.middleware :as mw]
            [plaid.sql.common :as psc]
            [plaid.test-helpers :refer :all]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

(deftest document-version-conflict-detection
  (let [proj (create-test-project admin-request "VersionConflictProj")
        doc (create-test-document admin-request proj "Doc")
        tl-res (create-text-layer admin-request proj "TL")
        tl (-> tl-res :body :id)
        _ (assert-created tl-res)
        text-res (create-text admin-request tl doc "original text")
        text-id (-> text-res :body :id)
        _ (assert-created text-res)]

    (testing "Write with current document-version succeeds"
      (let [doc-res (get-document admin-request doc)
            _ (assert-ok doc-res)
            version (-> doc-res :body :document/version)
            update-res (api-call admin-request {:method :patch
                                                :path (str "/api/v1/texts/" text-id "?document-version=" version)
                                                :body {:body "updated text"}})]
        (assert-ok update-res)))

    (testing "Write with stale document-version returns 409"
      (let [doc-res (get-document admin-request doc)
            _ (assert-ok doc-res)
            stale-version (-> doc-res :body :document/version)
            ;; Advance the version
            _ (assert-ok (update-text admin-request text-id "another update"))
            ;; Now try with stale version
            conflict-res (api-call admin-request {:method :patch
                                                  :path (str "/api/v1/texts/" text-id "?document-version=" stale-version)
                                                  :body {:body "should fail"}})]
        (assert-status 409 conflict-res)
        (is (some? (-> conflict-res :body :error)))))))

(deftest document-version-on-bulk-span-create
  ;; The bulk span route resolves its document from the first span's tokens.
  ;; It read them under the wrong key, so a client that stamped the current
  ;; document-version on a bulk create was refused as "no document was found
  ;; with the provided version" (found by the igt restore, 2026-09-05).
  (let [proj (create-test-project admin-request "VersionBulkSpanProj")
        doc (create-test-document admin-request proj "Doc")
        tl (-> (create-text-layer admin-request proj "TL") :body :id)
        text-id (-> (create-text admin-request tl doc "one two") :body :id)
        tok-layer (-> (create-token-layer admin-request tl "Tokens") :body :id)
        tok (-> (create-token admin-request tok-layer text-id 0 3) :body :id)
        span-layer (-> (create-span-layer admin-request tok-layer "POS") :body :id)
        version (-> (get-document admin-request doc) :body :document/version)]
    (testing "a bulk span create with the current document-version succeeds"
      (let [res (api-call admin-request {:method :post
                                         :path (str "/api/v1/spans/bulk?document-version=" version)
                                         :body [{:span-layer-id span-layer :tokens [tok] :value "NOUN"}]})]
        (assert-created res)
        (is (= 1 (count (-> res :body :ids))))))
    (testing "and with a stale one it is refused as a conflict, not as a missing document"
      (let [res (api-call admin-request {:method :post
                                         :path (str "/api/v1/spans/bulk?document-version=" version)
                                         :body [{:span-layer-id span-layer :tokens [tok] :value "VERB"}]})]
        (assert-status 409 res)))))

(deftest document-version-header-on-get
  (let [proj (create-test-project admin-request "VersionHeaderProj")
        doc (create-test-document admin-request proj "Doc")]

    (testing "GET document returns X-Document-Versions header"
      (let [res (get-document admin-request doc)]
        (assert-ok res)
        (is (some? (get-in res [:headers "X-Document-Versions"])))))))

(defn- parse-version-header
  "Parse X-Document-Versions header from a response, returning {doc-id version}.
  v2 used audit-id UUIDs as the version; the SQL port uses integer document
  versions, so we keep the value as a Long without further coercion."
  [response]
  (when-let [h (get-in response [:headers "X-Document-Versions"])]
    (let [m (json/read-str h)]
      (into {} (map (fn [[k v]] [(java.util.UUID/fromString k) v])) m))))

(deftest document-version-header-on-write-responses
  (let [proj (create-test-project admin-request "VersionWriteProj")
        doc (create-test-document admin-request proj "Doc")
        tl-res (create-text-layer admin-request proj "TL")
        tl (-> tl-res :body :id)
        _ (assert-created tl-res)
        text-res (create-text admin-request tl doc "hello world")
        text-id (-> text-res :body :id)
        _ (assert-created text-res)
        tkl-res (create-token-layer admin-request tl "TKL")
        tkl (-> tkl-res :body :id)
        _ (assert-created tkl-res)
        tok1 (create-token admin-request tkl text-id 0 5)
        tok1-id (-> tok1 :body :id)
        _ (assert-created tok1)
        tok2 (create-token admin-request tkl text-id 6 11)
        tok2-id (-> tok2 :body :id)
        _ (assert-created tok2)
        sl-res (create-span-layer admin-request tkl "SL")
        sl (-> sl-res :body :id)
        _ (assert-created sl-res)
        span1-res (create-span admin-request sl [tok1-id] "A")
        span1-id (-> span1-res :body :id)
        _ (assert-created span1-res)
        span2-res (create-span admin-request sl [tok2-id] "B")
        span2-id (-> span2-res :body :id)
        _ (assert-created span2-res)
        rl-res (create-relation-layer admin-request sl "RL")
        rl (-> rl-res :body :id)
        _ (assert-created rl-res)]

    (testing "Relation create response includes X-Document-Versions header"
      (let [res (create-relation admin-request rl span1-id span2-id "dep")
            _ (assert-created res)
            versions (parse-version-header res)]
        (is (some? versions) "Response must include X-Document-Versions header")
        (is (contains? versions doc) "Version map must contain the affected document ID")))

    (testing "Span create response includes X-Document-Versions header"
      (let [res (create-span admin-request sl [tok1-id] "C")
            _ (assert-created res)
            versions (parse-version-header res)]
        (is (some? versions))
        (is (contains? versions doc))))

    (testing "Text update response includes X-Document-Versions header"
      (let [res (api-call admin-request {:method :patch
                                         :path (str "/api/v1/texts/" text-id)
                                         :body {:body "updated text"}})
            _ (assert-ok res)
            versions (parse-version-header res)]
        (is (some? versions))
        (is (contains? versions doc))))))

(deftest document-version-sequential-writes-with-version-tracking
  (let [proj (create-test-project admin-request "SeqWriteProj")
        doc (create-test-document admin-request proj "Doc")
        tl-res (create-text-layer admin-request proj "TL")
        tl (-> tl-res :body :id)
        _ (assert-created tl-res)
        text-res (create-text admin-request tl doc "abc def ghi")
        text-id (-> text-res :body :id)
        _ (assert-created text-res)
        tkl-res (create-token-layer admin-request tl "TKL")
        tkl (-> tkl-res :body :id)
        _ (assert-created tkl-res)
        tok1 (create-token admin-request tkl text-id 0 3)
        tok1-id (-> tok1 :body :id)
        tok2 (create-token admin-request tkl text-id 4 7)
        tok2-id (-> tok2 :body :id)
        tok3 (create-token admin-request tkl text-id 8 11)
        tok3-id (-> tok3 :body :id)
        sl-res (create-span-layer admin-request tkl "SL")
        sl (-> sl-res :body :id)
        _ (assert-created sl-res)
        s1 (-> (create-span admin-request sl [tok1-id] "A") :body :id)
        s2 (-> (create-span admin-request sl [tok2-id] "B") :body :id)
        s3 (-> (create-span admin-request sl [tok3-id] "C") :body :id)
        rl-res (create-relation-layer admin-request sl "RL")
        rl (-> rl-res :body :id)
        _ (assert-created rl-res)]

    (testing "Sequential writes using version from previous response succeed"
      ;; Get initial version
      (let [doc-res (get-document admin-request doc)
            _ (assert-ok doc-res)
            v0 (-> doc-res :body :document/version)

            ;; First write with v0
            r1 (api-call admin-request {:method :post
                                        :path (str "/api/v1/relations?document-version=" v0)
                                        :body {:relation-layer-id rl :source s1 :target s2 :value "rel1"}})
            _ (assert-created r1)
            r1-id (-> r1 :body :id)
            v1 (get (parse-version-header r1) doc)]
        (is (some? v1) "First write must return updated version")
        (is (not= v0 v1) "Version must change after write")

        ;; Second write using v1 from the header — this is the exact scenario
        ;; that was failing (client sent stale v0 for second request → 409)
        (let [r2 (api-call admin-request {:method :post
                                          :path (str "/api/v1/relations?document-version=" v1)
                                          :body {:relation-layer-id rl :source s2 :target s3 :value "rel2"}})
              _ (assert-created r2)
              v2 (get (parse-version-header r2) doc)]
          (is (some? v2) "Second write must return updated version")
          (is (not= v1 v2) "Version must change again after second write")

          ;; Third write using v2
          (let [r3 (api-call admin-request {:method :delete
                                            :path (str "/api/v1/relations/" r1-id "?document-version=" v2)})]
            (assert-no-content r3)
            (let [v3 (get (parse-version-header r3) doc)]
              (is (some? v3) "Delete must also return updated version")
              (is (not= v2 v3)))))))))

(deftest document-version-stale-after-write-without-header-update
  (let [proj (create-test-project admin-request "StaleVersionProj")
        doc (create-test-document admin-request proj "Doc")
        tl-res (create-text-layer admin-request proj "TL")
        tl (-> tl-res :body :id)
        _ (assert-created tl-res)
        text-res (create-text admin-request tl doc "foo bar")
        text-id (-> text-res :body :id)
        _ (assert-created text-res)
        tkl-res (create-token-layer admin-request tl "TKL")
        tkl (-> tkl-res :body :id)
        _ (assert-created tkl-res)
        tok1 (create-token admin-request tkl text-id 0 3)
        tok1-id (-> tok1 :body :id)
        tok2 (create-token admin-request tkl text-id 4 7)
        tok2-id (-> tok2 :body :id)
        sl-res (create-span-layer admin-request tkl "SL")
        sl (-> sl-res :body :id)
        _ (assert-created sl-res)
        s1 (-> (create-span admin-request sl [tok1-id] "A") :body :id)
        s2 (-> (create-span admin-request sl [tok2-id] "B") :body :id)
        rl-res (create-relation-layer admin-request sl "RL")
        rl (-> rl-res :body :id)
        _ (assert-created rl-res)]

    (testing "Reusing stale version after a write returns 409"
      (let [doc-res (get-document admin-request doc)
            v0 (-> doc-res :body :document/version)

            ;; First write succeeds, version advances
            r1 (api-call admin-request {:method :post
                                        :path (str "/api/v1/relations?document-version=" v0)
                                        :body {:relation-layer-id rl :source s1 :target s2 :value "dep"}})
            _ (assert-created r1)]

        ;; Second write with the SAME (now stale) version must fail
        (let [r2 (api-call admin-request {:method :post
                                          :path (str "/api/v1/relations?document-version=" v0)
                                          :body {:relation-layer-id rl :source s2 :target s1 :value "dep2"}})]
          (assert-status 409 r2))))))

(deftest document-version-must-be-an-integer
  ;; A version that is not an integer is refused with 400 rather than
  ;; silently bypassing the check.
  (let [proj (create-test-project admin-request "UuidVersionProj")
        doc (create-test-document admin-request proj "Doc")
        tl-res (create-text-layer admin-request proj "TL")
        tl (-> tl-res :body :id)
        _ (assert-created tl-res)
        text-res (create-text admin-request tl doc "hello")
        text-id (-> text-res :body :id)
        _ (assert-created text-res)
        bad-version "550e8400-e29b-41d4-a716-446655440000"]

    (doseq [v [bad-version "550E8400-E29B-41D4-A716-446655440000" "1.5" "x"]]
      (testing v
        (let [res (api-call admin-request {:method :patch
                                           :path (str "/api/v1/texts/" text-id "?document-version=" v)
                                           :body {:body "updated"}})]
          (assert-status 400 res)
          (is (string? (-> res :body :error))))))
    (is (= "hello" (-> (api-call admin-request {:method :get :path (str "/api/v1/texts/" text-id)})
                       :body :text/body))
        "nothing was written")))

(deftest atomic-batch-surfaces-merged-document-versions-header
  ;; Each sub-response sets X-Document-Versions on itself; previously those
  ;; headers were buried inside body[*].headers and clients never read them.
  ;; The atomic batch handler must now surface the merged map on the outer
  ;; response so clients can advance their OCC state.
  (let [proj (create-test-project admin-request "BatchVersionProj")
        doc1 (create-test-document admin-request proj "Doc1")
        doc2 (create-test-document admin-request proj "Doc2")
        tl-res (create-text-layer admin-request proj "TL")
        tl (-> tl-res :body :id)
        _ (assert-created tl-res)
        text1-res (create-text admin-request tl doc1 "doc1 text")
        text1-id (-> text1-res :body :id)
        _ (assert-created text1-res)
        text2-res (create-text admin-request tl doc2 "doc2 text")
        text2-id (-> text2-res :body :id)
        _ (assert-created text2-res)
        ;; Run two writes against two different documents in one batch.
        batch-res (api-call admin-request
                            {:method :post
                             :path "/api/v1/batch"
                             :body [{:path (str "/api/v1/texts/" text1-id)
                                     :method "patch"
                                     :body {:body "doc1 updated"}}
                                    {:path (str "/api/v1/texts/" text2-id)
                                     :method "patch"
                                     :body {:body "doc2 updated"}}]})]
    (assert-ok batch-res)
    (testing "Batch response carries merged X-Document-Versions header"
      (let [versions (parse-version-header batch-res)]
        (is (some? versions)
            "Outer batch response must include X-Document-Versions header")
        (is (contains? versions doc1) "Header must include doc1's id")
        (is (contains? versions doc2) "Header must include doc2's id")
        (is (every? integer? (vals versions))
            "Versions must be integer document.version values")))))

(deftest atomic-batch-document-versions-header-last-write-wins
  ;; When two sub-requests touch the same document, the merged outer
  ;; header should reflect the LATEST committed version (last-write-wins).
  (let [proj (create-test-project admin-request "BatchVersionLwwProj")
        doc (create-test-document admin-request proj "Doc")
        tl-res (create-text-layer admin-request proj "TL")
        tl (-> tl-res :body :id)
        _ (assert-created tl-res)
        text-res (create-text admin-request tl doc "original")
        text-id (-> text-res :body :id)
        _ (assert-created text-res)
        ;; Two writes against the same doc — final outer version must
        ;; match the second sub-response (not the first).
        batch-res (api-call admin-request
                            {:method :post
                             :path "/api/v1/batch"
                             :body [{:path (str "/api/v1/texts/" text-id)
                                     :method "patch"
                                     :body {:body "first edit"}}
                                    {:path (str "/api/v1/texts/" text-id)
                                     :method "patch"
                                     :body {:body "second edit"}}]})]
    (assert-ok batch-res)
    (let [outer-versions (parse-version-header batch-res)
          ;; Fetch the current doc version directly so we know the truth.
          doc-res (get-document admin-request doc)
          live-version (-> doc-res :body :document/version)]
      (is (= live-version (get outer-versions doc))
          "Merged header must reflect the latest committed doc version"))))

;; ============================================================
;; Debug-log redaction
;; ============================================================

(defn- capture-debug-lines
  "Run `f` with Timbre at debug and every line collected. Returns the lines.
  `log/*config*` is bound rather than set so the console stays where it is
  for every other namespace's output."
  [f]
  (let [lines (atom [])]
    (binding [log/*config* (merge log/*config*
                                  {:min-level :debug
                                   :appenders {:println {:enabled? false}
                                               :capture {:enabled? true
                                                         :min-level :debug
                                                         :fn (fn [{:keys [msg_]}]
                                                               (swap! lines conj (str (force msg_))))}}})]
      (f))
    @lines))

(deftest invite-codes-do-not-reach-the-debug-log
  ;; An invite code is a credential: it creates an account, or sets a
  ;; password on an existing one. It rode in the clear through
  ;; wrap-request-debug, in the body of the request that redeems one and in
  ;; the 201 body that mints one.
  (testing "the key is redacted wherever it sits in a shape"
    (let [redacted (mw/redact-sensitive {:code "ABCD-EFGH"
                                         :status-code 404
                                         :nested [{:invite/code "IJKL-MNOP"}]})]
      (is (= "<redacted>" (:code redacted)))
      (is (= "<redacted>" (-> redacted :nested first :invite/code)))
      (is (= 404 (:status-code redacted))
          "an HTTP status is not a credential")))

  (testing "a minted code is nowhere in the lines the mint request logged"
    (let [code (atom nil)
          lines (capture-debug-lines
                 (fn []
                   (let [resp (api-call admin-request {:method :post
                                                       :path "/api/v1/invites"
                                                       :body {:note "redaction test"}})]
                     (assert-created resp)
                     (reset! code (-> resp :body :code)))))]
      (is (string? @code))
      (is (some #(clojure.string/includes? % "/api/v1/invites") lines)
          "the request dump ran, so the assertion below means something")
      (is (not-any? #(clojure.string/includes? % @code) lines)
          "the code must appear in the response and nowhere in the log")
      (is (some #(clojure.string/includes? % "<redacted>") lines))))

  (testing "and neither is the code a lookup sends back in"
    (let [resp (api-call admin-request {:method :post
                                        :path "/api/v1/invites"
                                        :body {:note "redaction test"}})
          code (-> resp :body :code)
          lines (capture-debug-lines
                 (fn []
                   (assert-ok (api-call (fn [method path]
                                          (-> (mock/request method path)
                                              (mock/header "accept" "application/edn")))
                                        {:method :post
                                         :path "/api/v1/invites/lookup"
                                         :body {:code code}}))))]
      (is (not-any? #(clojure.string/includes? % code) lines)))))

;; ============================================================
;; What answering X-Document-Versions costs
;; ============================================================

(deftest the-version-header-asks-the-documents-table-and-nothing-else
  ;; Every write response carries the versions of the documents it touched,
  ;; and it used to read them through `plaid.sql.document/get`: a listing of
  ;; the whole media directory plus a metadata query, per document, on every
  ;; write there is. A cross-document bulk paid it N times.
  (let [proj (create-test-project admin-request "VersionHeaderCostProj")
        doc1 (create-test-document admin-request proj "Doc1")
        doc2 (create-test-document admin-request proj "Doc2")
        tl (-> (create-text-layer admin-request proj "TL") :body :id)
        text1 (-> (create-text admin-request tl doc1 "one") :body :id)
        text2 (-> (create-text admin-request tl doc2 "two") :body :id)
        real-find media/find-existing-media-file
        walks (atom 0)]
    (with-redefs [media/find-existing-media-file (fn [doc-id]
                                                   (swap! walks inc)
                                                   (real-find doc-id))]
      (let [res (api-call admin-request
                          {:method :post
                           :path "/api/v1/batch"
                           :body [{:path (str "/api/v1/texts/" text1)
                                   :method "patch"
                                   :body {:body "one edited"}}
                                  {:path (str "/api/v1/texts/" text2)
                                   :method "patch"
                                   :body {:body "two edited"}}]})
            versions (parse-version-header res)]
        (assert-ok res)
        (testing "both documents' versions still come back"
          (is (contains? versions doc1))
          (is (contains? versions doc2))
          (is (every? integer? (vals versions))))
        (testing "and no media directory was walked to find them"
          (is (zero? @walks)))))))

(deftest document-versions-is-one-query-for-many-documents
  (let [proj (create-test-project admin-request "VersionBatchReadProj")
        docs (mapv #(create-test-document admin-request proj (str "Doc" %)) (range 3))
        real-q psc/q
        queries (atom 0)
        ;; `q`'s two-arity delegates to its three-arity through the var, so
        ;; count the calls the caller makes and pass the inner one through.
        counting-q (fn ([db query] (swap! queries inc) (real-q db query))
                     ([db query opts] (real-q db query opts)))]
    (with-redefs [psc/q counting-q]
      (let [versions (psc/document-versions fix/db docs)]
        (is (= 1 @queries) "one SELECT, whatever the number of documents")
        (is (= (set docs) (set (keys versions))))
        (is (every? integer? (vals versions)))))
    (testing "an id with no document is simply absent"
      (is (= {} (psc/document-versions fix/db [(psc/new-uuid)]))))
    (testing "and no ids means no query at all"
      (reset! queries 0)
      (with-redefs [psc/q counting-q]
        (is (= {} (psc/document-versions fix/db [])))
        (is (zero? @queries))))))

(deftest an-empty-bulk-write-with-a-version-is-answered-for-its-empty-list
  ;; An empty list names no document to check the version of. It used to
  ;; answer "document-version was provided but this request names no
  ;; document", true but not what is wrong with it. Every other route that
  ;; takes a version requires an id in its path or body.
  (let [proj (create-test-project admin-request "EmptyBulkVersionProj")
        _ (create-test-document admin-request proj "Doc")
        send (fn [method path] (api-call admin-request {:method method
                                                        :path (str "/api/v1/" path "/bulk?document-version=1")
                                                        :body []}))]
    (doseq [[path noun updates?] [["spans" "Span" true]
                                  ["relations" "Relation" true]
                                  ["tokens" "Token" true]
                                  ["vocab-links" "Vocab link" false]]]
      (testing path
        (doseq [method (cond-> [:post] updates? (conj :patch))
                :let [res (send method path)]]
          (is (= [400 (str noun " list is empty")] [(:status res) (-> res :body :error)]) method))
        (is (= 204 (:status (send :delete path))) "a bulk delete of nothing is no refusal")))))

(deftest a-versioned-write-naming-what-was-deleted-is-a-conflict
  ;; A first gloss on a word another user just deleted used to answer 400
  ;; "document-version was provided but this request names no document": the
  ;; resolver found no document for a token that is gone. For a client that
  ;; sent a version, that is the document changing under it, and a 409 is
  ;; what makes it refetch and say so.
  (let [proj (create-test-project admin-request "GoneTargetVersionProj")
        doc (create-test-document admin-request proj "Doc")
        _ (assert-no-content (add-project-writer admin-request proj "user1@example.com"))
        tl (-> (create-text-layer admin-request proj "TL") :body :id)
        tokl (-> (create-token-layer admin-request tl "Tokens") :body :id)
        sl (-> (create-span-layer admin-request tokl "Gloss") :body :id)
        rl (-> (create-relation-layer admin-request sl "Deps") :body :id)
        text (-> (create-text admin-request tl doc "ab cd ef") :body :id)
        [t1 t2 t3] (mapv #(-> (create-token admin-request tokl text (first %) (second %)) :body :id)
                         [[0 2] [3 5] [6 8]])
        s1 (-> (create-span admin-request sl [t1] "A") :body :id)
        s3 (-> (create-span admin-request sl [t3] "C") :body :id)
        vocab (-> (create-vocab-layer admin-request proj "GoneTargetVocab") :body :id)
        item (-> (create-vocab-item admin-request vocab "ab") :body :id)
        _ (assert-no-content (delete-span admin-request s1))
        _ (assert-no-content (delete-token admin-request t2))
        v (psc/document-version fix/db doc)
        versioned (fn [path body]
                    (fix/api-call fix/user1-request {:method :post
                                                     :path (str path "?document-version=" v)
                                                     :body body}))]

    (testing "a gloss on a deleted word"
      (let [r (versioned "/api/v1/spans" {:span-layer-id sl :tokens [t2] :value "B"})]
        (is (= 409 (:status r)))
        (is (clojure.string/includes? (-> r :body :error) "no longer in the document"))))

    (testing "a bulk create whose words are all deleted"
      (is (= 409 (:status (versioned "/api/v1/spans/bulk" [{:span-layer-id sl :tokens [t2] :value "B"}])))))

    (testing "a relation from a deleted span"
      (is (= 409 (:status (versioned "/api/v1/relations" {:relation-layer-id rl :source s1 :target s3
                                                          :value "dep"})))))

    (testing "a link on a deleted word is refused at the writer gate, which cannot tell a gone id from another project's"
      (is (= 403 (:status (versioned "/api/v1/vocab-links" {:vocab-item item :tokens [t2]})))))

    (testing "nothing was written, and the document is where it was"
      (is (= v (psc/document-version fix/db doc))))

    (testing "a versioned request naming nothing is still a 400"
      (let [r (fix/api-call admin-request {:method :post
                                           :path (str "/api/v1/spans/bulk?document-version=" v)
                                           :body []})]
        (is (= 400 (:status r)))
        (is (= "Span list is empty" (-> r :body :error)))))))

(deftest a-bulk-create-naming-one-deleted-thing-keeps-its-answer
  ;; REV-CA-1: the gate refusing a create whose parent lies in another
  ;; project must not refuse a bulk whose entry names a parent or layer that
  ;; is gone. The first entry that resolves judges the bulk, so a writer
  ;; hears the route's own 400, or 409 when they sent a version that is now
  ;; stale, and igt and plaid-agent refetch and retry.
  (let [proj (create-test-project admin-request "BulkGoneProj")
        doc (create-test-document admin-request proj "Doc")
        _ (assert-no-content (add-project-writer admin-request proj "user1@example.com"))
        tl (-> (create-text-layer admin-request proj "TL") :body :id)
        tokl (-> (create-token-layer admin-request tl "Tokens") :body :id)
        sl (-> (create-span-layer admin-request tokl "Gloss") :body :id)
        gone-sl (-> (create-span-layer admin-request tokl "Gone") :body :id)
        text (-> (create-text admin-request tl doc "ab cd ef") :body :id)
        [t1 t2] (mapv #(-> (create-token admin-request tokl text (first %) (second %)) :body :id)
                      [[0 2] [3 5]])
        vocab (-> (create-vocab-layer admin-request proj "BulkGoneVocab") :body :id)
        item (-> (create-vocab-item admin-request vocab "ab") :body :id)
        stale (psc/document-version fix/db doc)
        _ (assert-no-content (delete-token admin-request t1))
        _ (assert-no-content (fix/api-call admin-request {:method :delete
                                                          :path (str "/api/v1/span-layers/" gone-sl)}))
        now (psc/document-version fix/db doc)
        post (fn [path body & [version]]
               (fix/api-call fix/user1-request {:method :post
                                                :path (cond-> path version (str "?document-version=" version))
                                                :body body}))]

    (testing "links whose first word was deleted"
      (let [body [{:vocab-item item :tokens [t1]} {:vocab-item item :tokens [t2]}]
            r (post "/api/v1/vocab-links/bulk" body)]
        (is (= 400 (:status r)))
        (is (nil? (-> r :body :unresolved)))
        (is (= 409 (:status (post "/api/v1/vocab-links/bulk" body stale))))))

    (testing "glosses whose first word was deleted"
      (let [body [{:span-layer-id sl :tokens [t1] :value "A"} {:span-layer-id sl :tokens [t2] :value "B"}]]
        (is (= 400 (:status (post "/api/v1/spans/bulk" body))))
        (is (= 409 (:status (post "/api/v1/spans/bulk" body stale))))))

    (testing "glosses whose first entry names a deleted layer"
      (let [body [{:span-layer-id gone-sl :tokens [t2] :value "A"} {:span-layer-id sl :tokens [t2] :value "B"}]
            r (post "/api/v1/spans/bulk" body)]
        (is (not= 403 (:status r)))
        (is (nil? (-> r :body :unresolved)))
        (is (= 409 (:status (post "/api/v1/spans/bulk" body stale))))))

    (testing "nothing was written"
      (is (= now (psc/document-version fix/db doc))))))

(deftest any-password-secret-or-token-key-is-redacted
  ;; REV-FX-H1-4: `current-password` was logged in clear at debug level, since
  ;; the list matched whole key names only.
  (let [redacted (mw/redact-sensitive {:current-password "wrong-CURRENT-guess"
                                       :new-password "n"
                                       :client-secret "s"
                                       :api-token "t"
                                       :delegated/token "d"
                                       :tokens ["01890000-0000-7000-8000-000000000001"]
                                       :token-layer "L"
                                       :status-code 404})]
    (doseq [k [:current-password :new-password :client-secret :api-token :delegated/token]]
      (is (= "<redacted>" (get redacted k)) (str k)))
    (testing "a list of token ids, a layer id and a status are not secrets"
      (is (= ["01890000-0000-7000-8000-000000000001"] (:tokens redacted)))
      (is (= "L" (:token-layer redacted)))
      (is (= 404 (:status-code redacted))))))

(deftest a-strict-claim-on-one-document-does-not-check-another
  ;; H20-1: both clients stamp a client in strict mode on document A with A's
  ;; version on every write. A write to document B was checked against B's
  ;; version and refused with "modified since you last fetched it", however
  ;; often B was fetched. `document-version-of` names the document the claim
  ;; is about: a write that resolves to another document goes unchecked, as it
  ;; would without strict mode.
  (let [proj (create-test-project admin-request "StrictOtherProj")
        tl (-> (create-text-layer admin-request proj "TL") :body :id)
        tokl (-> (create-token-layer admin-request tl "Words") :body :id)
        sl (-> (create-span-layer admin-request tokl "POS") :body :id)
        doc! (fn [n]
               (let [d (create-test-document admin-request proj n)
                     t (-> (create-text admin-request tl d "one two") :body :id)
                     k (-> (create-token admin-request tokl t 0 3) :body :id)]
                 {:doc d :span (-> (create-span admin-request sl [k] "X") :body :id)}))
        a (doc! "Doc A")
        b (doc! "Doc B")
        _ (assert-ok (update-span admin-request (:span b) :value "Y"))
        va (psc/document-version fix/db (:doc a))
        vb (psc/document-version fix/db (:doc b))
        patch (fn [span q] (api-call admin-request {:method :patch :path (str "/api/v1/spans/" span "?" q)
                                                    :body {:value "Z"}}))]
    (is (not= va vb) "B is ahead of A")
    (testing "a claim on A does not check a write to B"
      (is (= 200 (:status (patch (:span b) (str "document-version=" va "&document-version-of=" (:doc a)))))))
    (testing "a claim on A still checks a write to A"
      (is (= 409 (:status (patch (:span a) (str "document-version=" (dec va) "&document-version-of=" (:doc a))))))
      (is (= 200 (:status (patch (:span a) (str "document-version=" va "&document-version-of=" (:doc a)))))))
    (testing "a claim that names no document is checked against the write's document, as before"
      (is (= 409 (:status (patch (:span b) (str "document-version=" va))))))
    (testing "a bulk update over two other documents gets the bulk route's own refusal"
      (let [r (api-call admin-request {:method :patch
                                       :path (str "/api/v1/spans/bulk?document-version="
                                                  (psc/document-version fix/db (:doc a))
                                                  "&document-version-of=" (random-uuid))
                                       :body [{:id (:span a) :value "Q"} {:id (:span b) :value "Q"}]})]
        (is (= 400 (:status r)) (pr-str (:body r)))))
    (testing "a bulk update that reaches A through B's entry first is still refused"
      (let [r (api-call admin-request {:method :patch
                                       :path (str "/api/v1/spans/bulk?document-version="
                                                  (psc/document-version fix/db (:doc a))
                                                  "&document-version-of=" (:doc a))
                                       :body [{:id (:span b) :value "Q"} {:id (:span a) :value "Q"}]})]
        (is (= 400 (:status r)) (pr-str (:body r)))))
    (testing "a single write to B with a stale claim on A goes through, one to A with it does not"
      (is (= 200 (:status (patch (:span b) (str "document-version=1&document-version-of=" (:doc a)))))))
    (testing "in a batch, the claim on A checks A's write and not B's"
      (let [_ (assert-ok (update-span admin-request (:span b) :value "W"))
            v (psc/document-version fix/db (:doc a))
            _ (is (not= v (psc/document-version fix/db (:doc b))) "B is not at A's version")
            q (str "?document-version=" v "&document-version-of=" (:doc a))
            r (api-call admin-request {:method :post :path "/api/v1/batch"
                                       :body [{:path (str "/api/v1/spans/" (:span a) q) :method "patch" :body {:value "P"}}
                                              {:path (str "/api/v1/spans/" (:span b) q) :method "patch" :body {:value "P"}}]})]
        (assert-ok r)))))
