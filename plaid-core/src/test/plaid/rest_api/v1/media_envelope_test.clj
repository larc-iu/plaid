(ns plaid.rest-api.v1.media-envelope-test
  "`GET /documents/:id/media/envelope`: the waveform envelope core computes
  when a PCM WAV recording is stored (`plaid.media.envelope`). Its life is
  the recording's: an upload makes it, a replacement remakes or removes it,
  a copy carries it, and every delete takes it. It is read as the recording
  is, by the same people, with the same `?v=` and media token. It is kept
  gzipped and sent so to a client that takes gzip, and unpacked to one that
  does not (a ring mock request sends no Accept-Encoding)."
  (:require [clojure.java.io :as io]
            [plaid.fixtures :as fix]
            [clojure.test :refer [deftest is testing use-fixtures]]
            [plaid.fixtures :refer [with-db with-mount-states with-rest-handler rest-handler
                                    with-admin with-test-users admin-request user1-request
                                    user2-request with-clean-db api-call]]
            [plaid.media.envelope :as envelope]
            [plaid.media.storage :as media]
            [plaid.server.middleware :as middleware]
            [plaid.server.config :as config]
            [plaid.test-helpers :refer [delete-tree! create-test-project create-test-document
                                        mp3-file add-project-reader]]
            [ring.mock.request :as mock])
  (:import [java.io File]
           [java.nio.file Files]
           [java.nio.file.attribute FileAttribute]
           [java.util Arrays]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

(def ^:private fixtures (io/file "src/test/plaid/media/envelope"))

(defn- with-media-dir* [f]
  (let [tmp (Files/createTempDirectory "plaid-media-envelope-" (make-array FileAttribute 0))
        cfg {:plaid.server.sql/config {:main-db-path (str (.resolve tmp "plaid.db"))}
             :plaid.media/config {:max-file-size-mb 200}}]
    (try
      (with-redefs [config/config cfg] (f))
      (finally (delete-tree! tmp)))))

(defn- copy-of ^File [name]
  (let [f (File/createTempFile "plaid-recording-" ".tmp")]
    (.deleteOnExit f)
    (io/copy (io/file fixtures name) f)
    f))

(defn- upload! [did ^File file filename]
  (rest-handler (-> (admin-request :put (str "/api/v1/documents/" did "/media"))
                    (assoc :multipart-params
                           {"file" {:filename filename :tempfile file :size (.length file)}}))))

(defn- upload-wav! [did name]
  (upload! did (copy-of name) "clip.wav"))

(defn- envelope-path [did] (str "/api/v1/documents/" did "/media/envelope"))

(defn- body-bytes ^bytes [resp]
  (let [body (:body resp)]
    (if (instance? java.nio.ByteBuffer body)
      (let [b (byte-array (.remaining ^java.nio.ByteBuffer body))]
        (.get (.duplicate ^java.nio.ByteBuffer body) b)
        b)
      (let [out (java.io.ByteArrayOutputStream.)]
        (with-open [in (io/input-stream body)] (io/copy in out))
        (.toByteArray out)))))

(defn- delete-media! [did]
  (api-call admin-request {:method :delete :path (str "/api/v1/documents/" did "/media")}))

(defn- get-envelope
  ([request-fn did] (get-envelope request-fn did nil))
  ([request-fn did query]
   (let [resp (rest-handler (request-fn :get (str (envelope-path did) query)))]
     (cond-> resp (= 200 (:status resp)) (assoc :bytes (body-bytes resp))))))

(defn- envelope-file
  ([did] (envelope-file did false))
  ([did lanes?] (envelope/envelope-file (media/get-media-dir) did lanes?)))

(defn- peaks-of
  "The peaks of a fixture's .peaks file: everything past the header, which
  holds the recording's version."
  [^bytes b]
  (vec (Arrays/copyOfRange b 32 (alength b))))

(defn- lanes-of [^bytes b]
  (.getShort (doto (java.nio.ByteBuffer/wrap b) (.order java.nio.ByteOrder/LITTLE_ENDIAN)) 8))

(defn- gunzip ^bytes [^bytes b]
  (with-open [in (java.util.zip.GZIPInputStream. (java.io.ByteArrayInputStream. b))]
    (.readAllBytes in)))

(defn- fixture-peaks
  "`n` bytes of a fixture envelope's peaks. A fixture of fewer than 2000
  buckets is one block, so its first peaks are the averaged ones."
  [name n]
  (let [b (Files/readAllBytes (.toPath (io/file fixtures name)))]
    (subvec (peaks-of b) 0 n)))

(defn- doc-with-wav! [name]
  (let [pid (create-test-project admin-request "Envelopes")
        did (create-test-document admin-request pid "Recording")]
    (is (= 201 (:status (upload-wav! did name))))
    [pid did]))

(deftest an-uploaded-wav-has-its-envelope
  (with-media-dir*
    (fn []
      (let [[_ did] (doc-with-wav! "pcm16-stereo.wav")
            version (media/media-version fix/db did)
            resp (get-envelope admin-request did (str "?v=" version))
            buckets (.getInt (doto (java.nio.ByteBuffer/wrap (:bytes resp))
                               (.order java.nio.ByteOrder/LITTLE_ENDIAN))
                             12)]
        (is (= 200 (:status resp)))
        (testing "the header and the averaged envelope, with no lanes unless asked"
          (is (= (+ 32 (* 4 buckets)) (alength ^bytes (:bytes resp))))
          (is (zero? (lanes-of (:bytes resp))))
          (is (= (fixture-peaks "pcm16-stereo.peaks" (* 4 buckets)) (peaks-of (:bytes resp)))))
        (testing "with lanes=true, each channel's too"
          (let [lanes (get-envelope admin-request did (str "?v=" version "&lanes=true"))]
            (is (= (+ 32 (* 3 4 buckets)) (alength ^bytes (:bytes lanes))))
            (is (= 2 (lanes-of (:bytes lanes))))
            (is (= (fixture-peaks "pcm16-stereo.peaks" (* 3 4 buckets)) (peaks-of (:bytes lanes))))
            (is (not= (get-in resp [:headers "ETag"]) (get-in lanes [:headers "ETag"])))))
        (testing "binary, cached for a year as the versioned recording is"
          (is (= "application/octet-stream" (get-in resp [:headers "Content-Type"])))
          (is (= "private, max-age=31536000, immutable" (get-in resp [:headers "Cache-Control"])))
          (is (= (str (+ 32 (* 4 buckets))) (str (get-in resp [:headers "Content-Length"])))))
        (testing "a matching If-None-Match is 304"
          (is (= 304 (:status (rest-handler (-> (admin-request :get (str (envelope-path did) "?v=" version))
                                                (mock/header "if-none-match" (get-in resp [:headers "ETag"]))))))))
        (testing "without v it is served, but not cached for long"
          (let [bare (get-envelope admin-request did)]
            (is (= 200 (:status bare)))
            (is (not= "private, max-age=31536000, immutable" (get-in bare [:headers "Cache-Control"])))))
        (testing "a v naming another recording is 404"
          (is (= 404 (:status (get-envelope admin-request did "?v=1-2")))))))))

(deftest it-is-sent-gzipped-as-it-is-kept
  (with-media-dir*
    (fn []
      (let [[_ did] (doc-with-wav! "pcm16-stereo.wav")
            version (media/media-version fix/db did)
            gz-get (fn [query & [etag]]
                     (rest-handler (cond-> (-> (admin-request :get (str (envelope-path did) query))
                                               (mock/header "accept-encoding" "gzip, deflate, br"))
                                     etag (mock/header "if-none-match" etag))))]
        (doseq [[query lanes?] [[(str "?v=" version) false] [(str "?v=" version "&lanes=true") true]]]
          (testing (if lanes? "with lanes" "without lanes")
            (let [resp (gz-get query)
                  sent (body-bytes resp)
                  kept (Files/readAllBytes (.toPath (envelope-file did lanes?)))
                  plain (get-envelope admin-request did query)]
              (is (= 200 (:status resp)))
              (is (= "gzip" (get-in resp [:headers "Content-Encoding"])))
              (is (= "Accept-Encoding" (get-in resp [:headers "Vary"])))
              (testing "the file as it is kept, its length the gzipped one"
                (is (Arrays/equals kept sent))
                (is (= (str (alength kept)) (str (get-in resp [:headers "Content-Length"])))))
              (testing "unpacked, what a client without gzip gets"
                (is (nil? (get-in plain [:headers "Content-Encoding"])))
                (is (Arrays/equals ^bytes (:bytes plain) (gunzip sent))))
              (testing "its own ETag, and 304 for it"
                (let [etag (get-in resp [:headers "ETag"])]
                  (is (re-find #"-gz\"$" etag))
                  (is (= 304 (:status (gz-get query etag))))
                  (testing "not for the unpacked one's"
                    (is (= 200 (:status (gz-get query (get-in plain [:headers "ETag"]))))))))
              (testing "core's response gzip leaves it alone"
                (let [wrapped ((middleware/wrap-gzip-response (constantly resp))
                               {:headers {"accept-encoding" "gzip"}})]
                  (is (identical? (:body resp) (:body wrapped)))
                  (is (= (:headers resp) (:headers wrapped))))))))))))

(deftest no-envelope-is-404
  (with-media-dir*
    (fn []
      (let [pid (create-test-project admin-request "Envelopes")
            did (create-test-document admin-request pid "Recording")]
        (testing "no recording"
          (is (= 404 (:status (get-envelope admin-request did)))))
        (testing "a recording that is no WAV"
          (let [mp3 (mp3-file "abc")]
            (is (= 201 (:status (upload! did mp3 "clip.mp3"))))
            (is (= 404 (:status (get-envelope admin-request did))))))
        (testing "a WAV stored whose samples the browser does not read"
          (let [d2 (create-test-document admin-request pid "12-bit")]
            (is (= 201 (:status (upload-wav! d2 "pcm12.wav"))))
            (is (= 404 (:status (get-envelope admin-request d2))))
            (is (not (.exists (envelope-file d2))))))))))

(deftest the-envelope-follows-the-recording
  (with-media-dir*
    (fn []
      (let [[pid did] (doc-with-wav! "pcm16-mono.wav")]
        (is (.exists (envelope-file did)))
        (testing "a replacement by another WAV is its envelope"
          (is (= 204 (:status (delete-media! did))))
          (is (= 201 (:status (upload-wav! did "pcm8-mono.wav"))))
          (let [resp (get-envelope admin-request did (str "?v=" (media/media-version fix/db did)))]
            (is (= 200 (:status resp)))
            (is (= (peaks-of (Files/readAllBytes (.toPath (io/file fixtures "pcm8-mono.peaks"))))
                   (peaks-of (:bytes resp))))))
        (testing "a copy carries it, made from the copy's own recording"
          (let [res (api-call admin-request {:method :post :path (str "/api/v1/documents/" did "/copy")
                                             :body {:name "Copy"}})
                copy-id (some (:body res) [:id :document/id])
                resp (get-envelope admin-request copy-id (str "?v=" (media/media-version fix/db copy-id)))]
            (is (= 200 (:status resp)))
            (is (= (peaks-of (Files/readAllBytes (.toPath (io/file fixtures "pcm8-mono.peaks"))))
                   (peaks-of (:bytes resp))))
            (testing "unless the copy leaves the recording behind"
              (let [bare (some (:body (api-call admin-request {:method :post
                                                               :path (str "/api/v1/documents/" did "/copy")
                                                               :body {:name "Bare" :include-media false}}))
                               [:id :document/id])]
                (is (not (.exists (envelope-file bare))))))
            (testing "a document delete takes it"
              (is (= 204 (:status (api-call admin-request {:method :delete
                                                           :path (str "/api/v1/documents/" copy-id)}))))
              (is (not (.exists (envelope-file copy-id)))))))
        (testing "a recording that is no WAV in its place has none"
          (is (= 204 (:status (delete-media! did))))
          (is (= 201 (:status (upload! did (mp3-file "x") "clip.mp3"))))
          (is (not (.exists (envelope-file did))))
          (is (= 204 (:status (delete-media! did))))
          (is (= 201 (:status (upload-wav! did "pcm16-mono.wav"))))
          (is (.exists (envelope-file did))))
        (testing "deleting the recording takes it"
          (is (= 204 (:status (delete-media! did))))
          (is (not (.exists (envelope-file did))))
          (is (= 404 (:status (get-envelope admin-request did)))))
        (testing "a project delete takes every one"
          (let [d2 (create-test-document admin-request pid "Another")]
            (is (= 201 (:status (upload-wav! d2 "pcm24-stereo.wav"))))
            (is (.exists (envelope-file d2)))
            (is (.exists (envelope-file d2 true)))
            (is (= 204 (:status (api-call admin-request {:method :delete
                                                         :path (str "/api/v1/projects/" pid)}))))
            (is (not (.exists (envelope-file d2))))
            (is (not (.exists (envelope-file d2 true))))))
        (testing "an envelope whose document is gone is swept"
          (let [stray (envelope-file (java.util.UUID/randomUUID))]
            (spit stray "stray")
            (media/sweep-orphaned-media! fix/db :test)
            (is (not (.exists stray)))))))))

(deftest it-is-read-as-the-recording-is
  (with-media-dir*
    (fn []
      (let [[pid did] (doc-with-wav! "pcm16-mono.wav")]
        (testing "a stranger is refused"
          (is (= 403 (:status (get-envelope user1-request did)))))
        (testing "a reader reads it"
          (add-project-reader admin-request pid "user1@example.com")
          (is (= 200 (:status (get-envelope user1-request did)))))
        (testing "an id that is no document: 403 to a non-member, 404 to an admin"
          (let [unknown (java.util.UUID/randomUUID)]
            (is (= 403 (:status (get-envelope user2-request unknown))))
            (is (= 404 (:status (get-envelope admin-request unknown))))))
        (testing "the media link's token opens it with no header"
          (let [url (get-in (api-call admin-request {:method :post
                                                     :path (str "/api/v1/documents/" did "/media/link")})
                            [:body :url])
                token (second (re-find #"media-token=([^&]+)" url))
                anon (fn [method path] (mock/request method path))]
            (is (= 200 (:status (get-envelope anon did (str "?media-token=" token)))))
            (testing "and only for its own document"
              (let [[_ other] (doc-with-wav! "pcm8-mono.wav")]
                (is (= 401 (:status (get-envelope anon other (str "?media-token=" token)))))))))))))
