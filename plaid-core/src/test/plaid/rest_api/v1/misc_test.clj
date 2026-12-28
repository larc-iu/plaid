(ns plaid.rest-api.v1.misc-test
  (:require [clojure.test :refer :all]
            [plaid.fixtures :refer [with-db
                                    with-mount-states with-rest-handler admin-request
                                    assert-ok
                                    with-admin with-clean-db]]
            [plaid.media.avatar :as avatar]
            [plaid.media.storage :as media]
            [plaid.query.ast :as ast]
            [plaid.server.config :as config]
            [plaid.server.locks :as locks]
            [plaid.sql.announcement :as announcement]
            [plaid.sql.comment :as comment]
            [plaid.sql.guideline :as guideline]
            [plaid.sql.user :as user]
            [plaid.test-helpers :refer :all]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin)
(use-fixtures :each with-clean-db)

(deftest health-endpoint
  (testing "GET /health returns 200 with status"
    (let [res (get-health)]
      (assert-ok res)
      (is (= "healthy" (-> res :body :status)))
      (is (some? (-> res :body :timestamp))))))

(deftest info-endpoint
  (testing "GET /info reports the limits, unauthenticated"
    (let [res (get-info)
          limits (-> res :body :limits)]
      (assert-ok res)
      ;; The limits that are code constants are always reported. The ones that
      ;; come from configuration are reported when configured and omitted when
      ;; not, so a client reads absence as "unknown" rather than as zero.
      (doseq [k [:batch-operations :metadata-depth :metadata-key-count
                 :metadata-string-length :metadata-total-bytes
                 :user-data-value-bytes :lock-expiration-ms
                 :guideline-title-length :guideline-body-length
                 :comment-body-length :announcement-title-length
                 :announcement-body-length :password-min-length]]
        (is (pos-int? (get limits k)) (str k " should be a positive number")))
      (doseq [[k v] limits]
        (is (pos-int? v) (str k " should be a positive number, not " (pr-str v))))
      (is (not-any? nil? (vals limits)) "an unset limit is omitted, never null")))

  (testing "the guideline caps are the ones the writes actually enforce"
    ;; The editor caps the title at the number it reads here; without them an
    ;; over-long body is only discovered by the save being refused.
    (let [limits (-> (get-info) :body :limits)]
      (is (= guideline/max-title-length (:guideline-title-length limits)))
      (is (= guideline/max-body-length (:guideline-body-length limits)))
      (is (= comment/max-body-length (:comment-body-length limits)))
      (is (= announcement/max-title-length (:announcement-title-length limits)))
      (is (= announcement/max-body-length (:announcement-body-length limits)))))

  (testing "the query limits are the ones the query engine enforces"
    ;; The Grew compilers read these instead of copying them.
    (let [limits (-> (get-info) :body :limits)
          ors (fn [n] {"find" ["?s"]
                       "where" [(into ["or"] (for [i (range n)]
                                               [["span" "?s" {"layer" "pos" "value" (str "V" i)}]]))]})
          nested (fn [n] {"find" ["?s"]
                          "where" [["span" "?s" {"layer" "pos"}]
                                   (nth (iterate (fn [c] ["not" c]) ["span" "?s" {"layer" "pos" "value" "X"}]) n)]})
          refused? (fn [raw] (try (ast/expand raw) false
                                  (catch clojure.lang.ExceptionInfo _ true)))
          branches (:query-branches limits)
          depth (:query-clause-depth limits)]
      (is (pos-int? branches))
      (is (pos-int? depth))
      (is (not (refused? (ors branches))))
      (is (refused? (ors (inc branches))))
      (is (not (refused? (nested depth))))
      (is (refused? (nested (inc depth))))))

  (testing "the password minimum is the one every password write enforces"
    (is (= 8 user/min-password-length))
    (is (= user/min-password-length (-> (get-info) :body :limits :password-min-length))))

  (testing "the lock window is the one the lock table actually enforces"
    ;; Both clients carried a hard-coded 60000 for this because there was
    ;; nowhere to read it. It comes from the same call `acquire-lock!` makes,
    ;; so a server that tunes it publishes what it tunes.
    (is (= (locks/lock-expiration-ms)
           (-> (get-info) :body :limits :lock-expiration-ms)))
    (with-redefs [config/config {:plaid.server.locks/config {:expiration-ms 90000}}]
      (is (= 90000 (-> (get-info) :body :limits :lock-expiration-ms))))))

(deftest info-publishes-the-configured-private-data-cap
  ;; The cap the assistants and the composer read before they write, so it
  ;; has to be the one the store enforces (`[user_data] max_value_mb`).
  (is (= (* 5 1024 1024) (-> (get-info) :body :limits :user-data-value-bytes)))
  (with-redefs [config/config (assoc-in (if (map? config/config) config/config {}) [:plaid.sql.user-data/config :max-value-mb] 20)]
    (is (= (* 20 1024 1024) (-> (get-info) :body :limits :user-data-value-bytes)))))

(deftest a-files-megabyte-is-a-million-bytes
  ;; The apps show sizes in units of a thousand, so a setting of 200 reads
  ;; "200 MB" on every page (209.7 MB when a megabyte was 1,048,576 bytes).
  (with-redefs [config/config {:plaid.media/config {:max-file-size-mb 200 :max-project-files-mb 5000
                                                    :avatar-max-upload-mb 5}}]
    (is (= {:media-file-bytes 200000000 :project-files-bytes 5000000000}
           (select-keys (-> (get-info) :body :limits) [:media-file-bytes :project-files-bytes])))
    (is (= 200000000 (media/get-max-file-size)))
    (is (= 5000000 (avatar/max-upload-bytes))))
  (testing "a fraction is a whole number of bytes"
    (with-redefs [config/config {:plaid.media/config {:max-file-size-mb 0.5}}]
      (is (= 500000 (-> (get-info) :body :limits :media-file-bytes))))))

(deftest openapi-endpoint
  (testing "GET /openapi.json returns valid spec structure"
    (let [res (get-openapi admin-request)]
      (assert-ok res)
      (is (some? (-> res :body :openapi)))
      (is (some? (-> res :body :paths)))
      (is (some? (-> res :body :info)))))
  (testing "the document GET lists as-of, which it reads"
    (let [params (-> (get-openapi admin-request) :body :paths
                     (get "/api/v1/documents/{document-id}") :get :parameters)]
      (is (some #(and (= "as-of" (name (:name %))) (= "query" (name (:in %))) (not (:required %))) params)
          (pr-str (map :name params))))))
