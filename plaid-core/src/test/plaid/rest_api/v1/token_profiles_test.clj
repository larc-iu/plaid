(ns plaid.rest-api.v1.token-profiles-test
  "POST /api/v1/token-layers/:id/profiles: per distinct surface and profile
  (spans, single-token links, child tokens and the metadata keys named), how
  many tokens of the layer have it."
  (:require [clojure.test :refer [deftest is testing use-fixtures]]
            [plaid.fixtures :as fix :refer [with-db with-mount-states with-clean-db
                                            with-rest-handler with-admin with-test-users
                                            api-call admin-request user1-request db]]
            [plaid.sql.common :as psc]
            [plaid.sql.query.exec :as exec]
            [plaid.sql.token-profiles :as profiles]
            [plaid.test-helpers :as h :refer [id]]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

(def ^:private mkeys ["form" "morphType" "prov" "provConfirmed"])

(defn- ask [req layer body]
  (api-call req {:method :post :path (str "/api/v1/token-layers/" layer "/profiles") :body body}))

(defn- project!
  "A project with words, morphemes inside them, a field on each and a
  vocabulary."
  [pname]
  (let [pid (h/create-test-project admin-request pname)
        txtl (id (h/create-text-layer admin-request pid "text"))
        words (id (h/create-token-layer admin-request txtl "words" "non-overlapping"))
        morphs (id (h/create-token-layer-opts admin-request txtl "morphemes" {:parent-token-layer-id words}))
        vocab (id (h/create-vocab-layer admin-request pid "lexicon"))]
    {:pid pid :txtl txtl :words (str words) :morphs (str morphs) :vocab (str vocab)
     :wg (str (id (h/create-span-layer admin-request words "word gloss")))
     :mg (str (id (h/create-span-layer admin-request morphs "gloss")))}))

(defn- document!
  "A document of `body` in project `p`, a word over each [begin end] of
  `words`. Returns [text-id word-ids]."
  [{:keys [pid txtl words]} dname body spans]
  (let [doc (h/create-test-document admin-request pid dname)
        text (id (h/create-text admin-request txtl doc body))]
    [doc text (mapv (fn [[b e]] (str (id (h/create-token admin-request words text b e)))) spans)]))

(defn- morph! [{:keys [morphs]} text [b e] precedence metadata]
  (str (id (h/create-token admin-request morphs text b e precedence metadata))))

(defn- analyze!
  "perro-s: two morphemes, each glossed, the stem linked, the word glossed."
  [p text extent item reverse?]
  (let [mk (fn [k] (case k
                     1 (morph! p text extent 1 {"form" "perro"})
                     2 (morph! p text extent 2 {"form" "s" "morphType" "suffix" "prov" "inferred"})))
        [m1 m2] (if reverse? (let [b (mk 2) a (mk 1)] [a b]) [(mk 1) (mk 2)])]
    (h/create-span admin-request (:mg p) [m1] "dog" {"prov" "inferred" "provConfirmed" true "provSource" "x"})
    (h/create-span admin-request (:mg p) [m2] "PL")
    (h/create-vocab-link admin-request item [m1] {"prov" "inferred"})
    [m1 m2]))

(def ^:private analyzed
  (fn [{:keys [morphs mg]} item vocab]
    {"metadata" {} "spans" [] "links" []
     "children" [{"layer" morphs "begin" 0 "end" 6 "metadata" {"form" "perro"}
                  "spans" [{"layer" mg "value" "dog" "metadata" {"prov" "inferred" "provConfirmed" true}}]
                  "links" [{"item" item "vocab" vocab "metadata" {"prov" "inferred"}}]}
                 {"layer" morphs "begin" 0 "end" 6 "metadata" {"form" "s" "morphType" "suffix" "prov" "inferred"}
                  "spans" [{"layer" mg "value" "PL" "metadata" {}}]
                  "links" []}]}))

(def ^:private bare {"metadata" {} "spans" [] "links" [] "children" []})

(defn- rows-of [resp] (mapv (juxt :value :count :profile) (-> resp :body :profiles)))

(defn- body-of
  "What the request asks: the morpheme layer, both fields, the links."
  [p values & {:as more}]
  (merge {:values values :span-layers [(:wg p) (:mg p)] :child-layers [(:morphs p)]
          :metadata-keys mkeys :vocab-links true}
         more))

(deftest counts-each-distinct-surface-and-profile
  (let [p (project! "P")
        item (str (id (h/create-vocab-item admin-request (:vocab p) "perro")))
        ;; 𝒙 is one code point and two UTF-16 units: the offsets after it are code points
        [_ t1 [_ w1 w2 w3 w4]] (document! p "d1" "𝒙 perros perros gato perros" [[0 1] [2 8] [9 15] [16 20] [21 27]])
        [d2 t2 [v1]] (document! p "d2" "perros" [[0 6]])]
    (analyze! p t1 [2 8] item false)
    ;; the same analysis written in the other order: precedence orders it
    (analyze! p t1 [9 15] item true)
    (analyze! p t2 [0 6] item false)
    ;; a field on gato, a morpheme whose form is stored null, and a link over
    ;; two words, which is no word's own
    (h/create-span admin-request (:wg p) [w3] "cat")
    (morph! p t1 [16 20] nil {"form" nil})
    (h/create-vocab-link admin-request (str (id (h/create-vocab-item admin-request (:vocab p) "gato perros"))) [w3 w4])
    (testing "one row per surface and profile, counted"
      (let [resp (ask admin-request (:words p) (body-of p ["perros" "gato" "𝒙" "nada"]))]
        (fix/assert-status 200 resp)
        (is (false? (-> resp :body :truncated)))
        (is (= [["gato" 1 {"metadata" {} "links" []
                           "spans" [{"layer" (:wg p) "value" "cat" "metadata" {}}]
                           "children" [{"layer" (:morphs p) "begin" 0 "end" 4 "metadata" {"form" nil} "spans" [] "links" []}]}]
                ["perros" 1 bare]
                ["perros" 3 (analyzed p item (:vocab p))]
                ["𝒙" 1 bare]]
               (rows-of resp)))
        (testing "and the same again"
          (is (= (rows-of resp) (rows-of (ask admin-request (:words p) (body-of p ["𝒙" "nada" "gato" "perros"]))))))))
    (testing "a document left out"
      (is (= [["perros" 1 bare] ["perros" 2 (analyzed p item (:vocab p))]]
             (rows-of (ask admin-request (:words p) (body-of p ["perros"] :exclude-documents [(str d2)]))))))
    (testing "only what is asked for"
      (is (= [["perros" 4 bare]]
             (rows-of (ask admin-request (:words p) {:values ["perros"]}))))
      (is (= [["perros" 1 bare]
              ["perros" 3 (let [m {"layer" (:morphs p) "begin" 0 "end" 6 "metadata" {} "spans" [] "links" []}]
                            (assoc bare "children" [m m]))]]
             (rows-of (ask admin-request (:words p) {:values ["perros"] :child-layers [(:morphs p)]})))))
    (testing "no values, no rows"
      (is (= [] (rows-of (ask admin-request (:words p) (body-of p []))))))
    (is (some? v1))
    (is (some? w1))
    (is (some? w2))))

(deftest a-cut-answer-says-so
  (let [p (project! "Cap")
        [_ _ _] (document! p "d1" "a b c" [[0 1] [2 3] [4 5]])]
    (with-redefs [profiles/row-cap 2]
      (let [resp (ask admin-request (:words p) {:values ["a" "b" "c"]})]
        (fix/assert-status 200 resp)
        (is (= [["a" 1 bare] ["b" 1 bare]] (rows-of resp)))
        (is (true? (-> resp :body :truncated)))))))

(deftest canonically-equivalent-spellings-match
  ;; A body stored decomposed, as a core before composing stored it. The row
  ;; carries the surface as stored.
  (let [acute (str (char 0x301))
        decomposed (str "pʰa" acute)
        p (project! "Canon")
        ;; the word takes the space too, which the decomposed body fills
        [_ text _] (document! p "d1" "pʰá ta" [[0 4]])]
    (psc/execute! db {:update :texts :set {:body (str decomposed " ta")} :where [:= :id (str text)]})
    (is (= [[decomposed 1 bare]] (rows-of (ask admin-request (:words p) {:values ["pʰá"]}))))
    (is (= [[decomposed 1 bare]] (rows-of (ask admin-request (:words p) {:values [decomposed]}))))))

(deftest only-a-reader-of-the-project
  (let [p (project! "Private")
        other (project! "Other")]
    (document! p "d1" "a" [[0 1]])
    (testing "a non-member is refused, an unknown layer is a 404 to an admin"
      (fix/assert-status 403 (ask user1-request (:words p) {:values ["a"]}))
      (fix/assert-status 404 (ask admin-request (str (java.util.UUID/randomUUID)) {:values ["a"]})))
    (testing "a reader may ask"
      (h/add-project-reader admin-request (:pid p) "user1@example.com")
      (is (= [["a" 1 bare]] (rows-of (ask user1-request (:words p) {:values ["a"]})))))
    (testing "a layer of another project, or in another role, is a 400"
      (doseq [body [{:values ["a"] :span-layers [(:wg other)]}
                    {:values ["a"] :child-layers [(:morphs other)]}
                    {:values ["a"] :child-layers [(:words p)]}
                    {:values ["a"] :span-layers [(:mg p)]}
                    {:values ["a"] :span-layers [(str (java.util.UUID/randomUUID))]}]]
        (fix/assert-status 400 (ask user1-request (:words p) body))))
    (testing "a malformed body is a 400"
      (fix/assert-status 400 (ask admin-request (:words p) {:values "a"}))
      (fix/assert-status 400 (ask admin-request (:words p) {})))))

(deftest a-read-past-its-time-limit-is-a-422
  (let [p (project! "Slow")]
    (document! p "d1" "a" [[0 1]])
    (binding [exec/*query-timeout-ms* 0]
      (let [resp (ask admin-request (:words p) {:values ["a"]})]
        (fix/assert-status 422 resp)
        (is (= "query-timeout" (-> resp :body :code)))))))

(deftest a-child-inside-two-overlapping-tokens-is-a-child-of-both
  (let [pid (h/create-test-project admin-request "Overlap")
        txtl (id (h/create-text-layer admin-request pid "text"))
        outer (str (id (h/create-token-layer admin-request txtl "outer" "any")))
        inner (str (id (h/create-token-layer admin-request txtl "inner")))
        doc (h/create-test-document admin-request pid "d1")
        text (id (h/create-text admin-request txtl doc "abcdefghij"))]
    (doseq [[b e] [[0 5] [2 8]]] (h/create-token admin-request outer text b e))
    (doseq [[b e] [[3 5] [6 8] [8 10]]] (h/create-token admin-request inner text b e))
    (let [child (fn [b e] {"layer" inner "begin" b "end" e "metadata" {} "spans" [] "links" []})]
      ;; each child's offsets are within its parent
      (is (= [["abcde" 1 (assoc bare "children" [(child 3 5)])]
              ["cdefgh" 1 (assoc bare "children" [(child 1 3) (child 4 6)])]]
             (rows-of (ask admin-request outer {:values ["abcde" "cdefgh"] :child-layers [inner]})))))))

(deftest a-span-over-two-tokens-is-on-each-and-a-link-over-two-on-neither
  ;; As a document read shows them: a span on every token it covers, a link
  ;; over several tokens on none of them. Metadata of any type is part of a
  ;; profile, a nested map's keys in any order being one value.
  (let [p (project! "Two")
        item (str (id (h/create-vocab-item admin-request (:vocab p) "ab")))
        [_ text [w1 w2]] (document! p "d1" "ab ab cd" [[0 2] [3 5] [6 8]])
        m1 (morph! p text [0 2] 1 {"form" 1 "morphType" {"b" 1 "a" [1 2]} "prov" false})
        m2 (morph! p text [3 5] 1 {"morphType" {"a" [1 2] "b" 1} "prov" false "form" 1})]
    (fix/assert-status 201 (h/create-span admin-request (:wg p) [w1 w2] "two"))
    (fix/assert-status 201 (h/create-span admin-request (:mg p) [m1 m2] "MM"))
    (fix/assert-status 201 (h/create-vocab-link admin-request item [m1 m2]))
    (fix/assert-status 201 (h/create-vocab-link admin-request item [w1 w2]))
    (is (= [["ab" 2 {"metadata" {} "links" []
                     "spans" [{"layer" (:wg p) "value" "two" "metadata" {}}]
                     "children" [{"layer" (:morphs p) "begin" 0 "end" 2
                                  "metadata" {"form" 1 "morphType" {"a" [1 2] "b" 1} "prov" false}
                                  "spans" [{"layer" (:mg p) "value" "MM" "metadata" {}}]
                                  "links" []}]}]
            ["cd" 1 bare]]
           (rows-of (ask admin-request (:words p) (body-of p ["ab" "cd"])))))))

(deftest a-read-writes-nothing-and-gives-its-turn-back
  (let [p (project! "Quiet")
        [doc _ _] (document! p "d1" "a b" [[0 1] [2 3]])
        version #(-> (api-call admin-request {:method :get :path (str "/api/v1/documents/" doc)}) :body :version)
        writes #(psc/q db ["SELECT count(*) AS n FROM audit_writes"])
        permits #(.availablePermits ^java.util.concurrent.Semaphore @#'exec/heavy-queries)
        [v w n] [(version) (writes) (permits)]]
    (fix/assert-status 200 (ask admin-request (:words p) (body-of p ["a" "b"])))
    (fix/assert-status 400 (ask admin-request (:words p) {:values ["a"] :span-layers [(str (java.util.UUID/randomUUID))]}))
    (binding [exec/*query-timeout-ms* 0]
      (fix/assert-status 422 (ask admin-request (:words p) {:values ["a"]})))
    (is (= [v w n] [(version) (writes) (permits)]))
    (testing "no reading at a past time, as with a query"
      (fix/assert-status 400 (api-call admin-request {:method :post :body {:values ["a"]}
                                                      :path (str "/api/v1/token-layers/" (:words p) "/profiles?as-of=2020-01-01T00:00:00Z")})))
    (testing "inside a batch, on its connection"
      (let [resp (api-call admin-request {:method :post :path "/api/v1/batch"
                                          :body [{:path (str "/api/v1/token-layers/" (:words p) "/profiles")
                                                  :method "post" :body {:values ["b"]}}]})]
        (fix/assert-status 200 resp)
        (is (= [{:value "b" :count 1 :profile bare}] (-> resp :body first :body :profiles)))))))

(deftest a-reader-of-two-projects-names-a-layer-of-the-other
  (let [p (project! "Mine")
        q (project! "Theirs")]
    (document! p "d1" "a" [[0 1]])
    (doseq [{:keys [pid]} [p q]] (h/add-project-reader admin-request pid "user1@example.com"))
    (doseq [body [{:values ["a"] :span-layers [(:wg q)]}
                  {:values ["a"] :child-layers [(:morphs q)]}
                  {:values ["a"] :child-layers [(:morphs q)] :span-layers [(:mg q)]}]]
      (fix/assert-status 400 (ask user1-request (:words p) body)))))
