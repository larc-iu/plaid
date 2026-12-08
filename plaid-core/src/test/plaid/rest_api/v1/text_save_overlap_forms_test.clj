(ns plaid.rest-api.v1.text-save-overlap-forms-test
  "A save that would leave two tokens of a non-overlapping layer over the
  same text is refused, whichever form it comes in: edits with a base, a
  whole body, or ops sent as the body. Ops sent as the body were not
  checked, so \"Tokenize new text\" could make a word around a zero-width
  token and store it (REV-C8 F2)."
  (:require [clojure.test :refer [deftest is testing use-fixtures]]
            [plaid.fixtures :refer [with-db with-mount-states with-rest-handler with-admin
                                    with-test-users with-clean-db admin-request api-call]]
            [plaid.util.digest :as digest]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

(defn- id [resp]
  (let [v (-> resp :body :id)]
    (assert v (pr-str resp))
    v))

(defn- post [path body] (api-call admin-request {:method :post :path path :body body}))

(defn- setup
  "Text \"ab cd\" with a non-overlapping root layer R holding [0,2] and the
  zero-width [4,4]."
  []
  (let [project (id (post "/api/v1/projects" {:name "forms"}))
        doc (id (post "/api/v1/documents" {:project-id project :name "d"}))
        tl (id (post "/api/v1/text-layers" {:project-id project :name "TL"}))
        text (id (post "/api/v1/texts" {:text-layer-id tl :document-id doc :body "ab cd"}))
        r (id (post "/api/v1/token-layers" {:text-layer-id tl :name "R" :overlap-mode "non-overlapping"}))]
    (is (= 201 (:status (post "/api/v1/tokens" {:token-layer-id r :text text :begin 0 :end 2}))))
    (is (= 201 (:status (post "/api/v1/tokens" {:token-layer-id r :text text :begin 4 :end 4}))))
    {:text text :r r :doc doc}))

(defn- extents [{:keys [doc r]}]
  (let [body (:body (api-call admin-request {:method :get :path (str "/api/v1/documents/" doc "?include-body=true")}))
        layers (for [tl (:document/text-layers body) tok (:text-layer/token-layers tl)] tok)
        tokens (:token-layer/tokens (first (filter #(= (str r) (str (:token-layer/id %))) layers)))]
    (sort (map (juxt :token/begin :token/end) tokens))))

(defn- save [{:keys [text]} body]
  (api-call admin-request {:method :patch :path (str "/api/v1/texts/" text) :body body}))

(def ^:private typed [{:type "insert" :index 4 :value "xx"}])

(deftest each-form-refuses-a-word-around-a-zero-width-token
  (doseq [[label body-of] [["edits with a base" (fn [w] {:edits typed :base (digest/text-digest "ab cd") :tokenize-layer (:r w)})]
                           ["a whole body" (fn [w] {:body "ab cxxd" :tokenize-layer (:r w)})]
                           ["ops sent as the body" (fn [w] {:body typed :tokenize-layer (:r w)})]]]
    (testing label
      (let [w (setup)
            before (extents w)
            res (save w (body-of w))]
        (is (= 409 (:status res)) (pr-str (:body res)))
        (is (= "The change would leave two tokens of layer \"R\" over the same text, which the layer does not allow."
               (-> res :body :error)))
        (is (= before (extents w)) "nothing written")
        (is (= [[0 2] [4 4]] before))))))

(deftest each-form-saves-the-same-edit-where-nothing-would-overlap
  ;; Without the zero-width token the three forms store one result.
  (doseq [[label body-of] [["edits with a base" (fn [w] {:edits typed :base (digest/text-digest "ab cd") :tokenize-layer (:r w)})]
                           ["a whole body" (fn [w] {:body "ab cxxd" :tokenize-layer (:r w)})]
                           ["ops sent as the body" (fn [w] {:body typed :tokenize-layer (:r w)})]]]
    (testing label
      (let [w (setup)
            zero (some #(when (= [4 4] [(:token/begin %) (:token/end %)]) (:token/id %))
                       (for [tl (:document/text-layers (:body (api-call admin-request {:method :get :path (str "/api/v1/documents/" (:doc w) "?include-body=true")})))
                             l (:text-layer/token-layers tl)
                             t (:token-layer/tokens l)]
                         t))
            _ (is (= 204 (:status (api-call admin-request {:method :delete :path (str "/api/v1/tokens/" zero)}))))
            res (save w (body-of w))]
        (is (= 200 (:status res)) (pr-str (:body res)))
        (is (= [[0 2] [3 7]] (extents w)))))))
