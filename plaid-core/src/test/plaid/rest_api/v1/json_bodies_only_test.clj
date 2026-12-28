(ns plaid.rest-api.v1.json-bodies-only-test
  "A request body is JSON, on every route, or a file upload on the two routes
  that take one. Any other is refused with 415 before it is read: EDN and
  transit hold keywords and symbols, which HoneySQL writes into a statement
  as SQL."
  (:require [clojure.data.json :as json]
            [clojure.java.io :as io]
            [clojure.string :as str]
            [clojure.test :refer [deftest is testing use-fixtures]]
            [plaid.fixtures :as fix :refer [admin-request api-call with-admin with-clean-db with-db
                                            with-mount-states with-rest-handler]]
            [plaid.rest-api.v1.core :as core]
            [plaid.test-helpers :as h]
            [reitit.core :as r]
            [reitit.ring :as ring]
            [ring.mock.request :as mock])
  (:import (java.awt.image BufferedImage)
           (java.io ByteArrayOutputStream)
           (javax.imageio ImageIO)))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin)
(use-fixtures :each with-clean-db)

(def ^:private methods-of-a-route #{:get :post :put :patch :delete})

(defn- endpoints
  "`[method path upload?]` of every route, its path parameters filled in."
  []
  (for [[path data] (r/routes (ring/router [(core/routes)] {:conflicts nil}))
        [method endpoint] (select-keys data methods-of-a-route)]
    [method
     (str/replace path #":[a-z-]+|\*" (str (random-uuid)))
     (contains? (get-in endpoint [:openapi :requestBody :content]) "multipart/form-data")]))

(defn- send-body [method path content-type ^String body]
  (fix/rest-handler (cond-> (mock/body (admin-request method path) body)
                      content-type (mock/content-type content-type)
                      (nil? content-type) (update :headers dissoc "content-type"))))

(def ^:private not-json
  {"application/edn" "{:name :a}"
   "application/transit+json" "[\"^ \",\"~:name\",\"~:a\"]"
   "application/transit+msgpack" "\u0081"
   "application/x-www-form-urlencoded" "name=a"
   "text/plain" "{\"name\": \"a\"}"
   "application/jsonx" "{\"name\": \"a\"}"
   nil "{\"name\": \"a\"}"})

(deftest every-route-refuses-a-body-that-is-not-json
  (let [routes (endpoints)]
    (is (< 150 (count routes)))
    (is (= 3 (count (filter peek routes))) "the recording's, the project file's and the profile picture's")
    (doseq [[method path upload?] routes
            [content-type body] (cond-> not-json upload? (assoc "application/json" "{}"))
            :let [{:keys [status] :as response} (send-body method path content-type body)]]
      (is (= 415 status) (pr-str method path content-type))
      (is (= (if upload?
               "The request body must be a file upload, sent with Content-Type multipart/form-data."
               "The request body must be JSON, sent with Content-Type application/json.")
             (:error (fix/parse-response-body response)))))))

(deftest a-file-upload-is-refused-where-none-is-taken
  (is (= 415 (:status (send-body :post "/api/v1/projects" "multipart/form-data; boundary=x"
                                 "--x\r\nContent-Disposition: form-data; name=\"name\"\r\n\r\nA\r\n--x--\r\n")))))

(deftest a-json-body-is-read-however-its-type-is-written
  (doseq [content-type ["application/json" "application/json; charset=utf-8" "Application/JSON ;charset=UTF-8"]]
    (is (= 201 (:status (send-body :post "/api/v1/projects" content-type
                                   (json/write-str {:name content-type}))))
        content-type)))

(deftest a-request-with-no-body-needs-no-content-type
  (testing "a write that takes none"
    (is (= 200 (:status (api-call admin-request {:method :post :path "/api/v1/avatar-link"})))))
  (testing "an empty one, whatever its type says"
    (doseq [content-type [nil "application/json" "application/x-www-form-urlencoded" "text/plain"]]
      (is (= 200 (:status (send-body :post "/api/v1/avatar-link" content-type ""))) content-type)))
  (testing "a read whose type is given, as the clients give it"
    (is (= 200 (:status (fix/rest-handler (mock/content-type (admin-request :get "/api/v1/projects")
                                                             "application/json")))))))

(deftest a-batch-still-carries-its-operations
  (is (= [201 201]
         (->> (api-call admin-request {:method :post :path "/api/v1/batch"
                                       :body [{:method "POST" :path "/api/v1/projects" :body {:name "A"}}
                                              {:method "POST" :path "/api/v1/projects" :body {:name "B"}}]})
              :body (mapv :status)))))

(deftest a-picture-is-still-uploaded
  (let [png (let [out (ByteArrayOutputStream.)]
              (ImageIO/write (BufferedImage. 8 8 BufferedImage/TYPE_INT_RGB) "png" out)
              (.toByteArray out))
        body (let [out (ByteArrayOutputStream.)]
               (io/copy (str "--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.png\"\r\n"
                             "Content-Type: image/png\r\n\r\n") out)
               (.write out ^bytes png)
               (io/copy "\r\n--x--\r\n" out)
               (.toByteArray out))
        response (fix/rest-handler (-> (admin-request :put "/api/v1/users/admin@example.com/avatar")
                                       (mock/body body)
                                       (mock/content-type "multipart/form-data; boundary=x")))]
    (is (= 200 (:status response)))))

(deftest the-api-description-names-json-alone-for-a-body
  (let [content-types (->> (:body (h/get-openapi admin-request))
                           :paths vals (mapcat vals) (keep :requestBody) (mapcat (comp keys :content))
                           set)]
    (is (= #{"application/json" "multipart/form-data"} content-types))))
