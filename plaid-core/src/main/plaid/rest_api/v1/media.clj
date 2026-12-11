(ns plaid.rest-api.v1.media
  (:require [clojure.string :as str]
            [plaid.rest-api.v1.auth :as pra]
            [plaid.rest-api.v1.middleware :as prm]
            [plaid.media.duration :as duration]
            [plaid.media.envelope :as envelope]
            [plaid.media.storage :as media]
            [plaid.sql.document :as doc]
            [plaid.sql.common :as psc]
            [plaid.sql.operation :as op]
            [plaid.util.canonical :as canonical]
            [ring.util.response :as response]
            [taoensso.timbre :as log])
  (:import [java.io File]
           [java.nio.channels FileChannel FileChannel$MapMode]
           [java.nio.file OpenOption StandardOpenOption]
           [java.time Instant]))

(def ^:private error-status
  "HTTP status for each `:error-kind` `plaid.media.storage` reports. Reading
  the kind rather than the message is the point: the status used to be
  guessed by matching on the message text, which meant a filesystem failure
  answered 400 with an absolute server path in the body."
  {:unsupported 415
   :too-large   413
   :exists      409
   :not-found   404
   :io          500})

(defn- error-response
  "Turn a storage failure into a response. An unknown kind is a server fault,
  which is what a failure with no kind at all means too."
  [result]
  {:status (get error-status (:error-kind result) 500)
   :body (merge {:error (:error result)}
                (select-keys result [:max-bytes :size]))})

(defn- refused!
  "Throw a storage failure out of an operation's body, so the operation is
  rolled back and answers with the failure's status and fields."
  [result]
  (throw (ex-info (:error result)
                  {:code (get error-status (:error-kind result) 500)
                   :plaid/body (select-keys result [:max-bytes :size])})))

(defn upload!
  "Store `temp-file` as the media of `document-id`, and record it as one
  operation in the audit log (`:media/upload`), so History and Activity say
  who added a recording and when, and the document's version moves, which
  tells a page holding the document that it changed. The recording's length,
  when its header says, is kept in the same transaction
  (`plaid.media.duration`). The file is stored
  before the operation, so the write lock is not held while hundreds of
  megabytes are copied, and taken back out when the operation is refused."
  [db document-id temp-file filename user-id]
  (let [stored (media/store-media-file! document-id temp-file filename)]
    (if-not (:success stored)
      {:success false
       :code (get error-status (:error-kind stored) 500)
       :error (:error stored)
       ;; A recording someone else added since the caller read the document
       ;; is named as such, with its `media-url`, as a delete's
       ;; `media-changed` is, so the page can say so and show it.
       :error-body (cond-> (select-keys stored [:max-bytes :size])
                     (= :exists (:error-kind stored))
                     (assoc :media-exists true
                            :media-url (media/media-url document-id)))}
      (let [result (op/submit-operation!
                    [tx db {:type :media/upload
                            :project (doc/project-id db document-id)
                            :document document-id
                            :description (str "Upload media file \"" filename "\" to document " document-id)
                            :user user-id}]
                    (duration/store! tx document-id (:duration stored))
                    (select-keys stored [:extension :content-type]))]
        (when-not (:success result)
          (media/delete-media-file! document-id))
        result))))

(defn- deleting-in-this-batch?
  "Whether an earlier delete in the same atomic batch already took this
  document's recording. Its file waits for the commit, so it is still on
  disk, but the recording is gone for the rest of the batch."
  [document-id]
  (some #(= document-id (::deletes (meta %)))
        (some-> op/*deferred-files* deref)))

(defn delete!
  "Delete the media of `document-id`, as one operation in the audit log
  (`:media/delete`). The file goes once the operation is durable: in an
  atomic batch a later failure rolls the batch back, and nothing brings a
  file back. A second delete of it in the same batch is refused 404, as a
  delete of anything already gone is.

  `media-version`, when given, names the recording the caller means: the
  `?v=` of the `media-url` it holds. A delete is refused 409 when the stored
  recording is another one (replaced since the caller read the document), and
  the refusal carries the current `media-url`. Without it the delete takes
  whatever is stored. An upload takes no such check: one made over a stale
  page is refused as `:exists` already."
  ([db document-id user-id] (delete! db document-id user-id nil))
  ([db document-id user-id media-version]
   (let [;; The recording the operation checked and deleted. Only that file
         ;; goes after the commit, never one uploaded since.
         deleted (volatile! nil)
         result (op/submit-operation!
                 [tx db {:type :media/delete
                         :project (doc/project-id db document-id)
                         :document document-id
                         :description (str "Delete media file of document " document-id)
                         :user user-id}]
                 (when (or (not (media/media-exists? document-id))
                           (deleting-in-this-batch? document-id))
                   (refused! {:error-kind :not-found :error "No media file found"}))
                 (when (and (some? media-version)
                            (not= media-version (media/media-version document-id)))
                   (throw (ex-info "The recording changed"
                                   {:code 409
                                    :plaid/body {:media-changed true
                                                 :media-url (media/media-url document-id)}})))
                 (vreset! deleted (media/media-version document-id))
                 (duration/store! tx document-id nil)
                 nil)]
     (when (:success result)
       (op/after-commit! (with-meta (fn [] (media/delete-media-file-version! document-id @deleted))
                           {::deletes document-id})))
     result)))

(defn- parse-byte-range [range-header size]
  (when-let [[_ start-str end-str]
             (and (not (str/includes? range-header ","))
                  (re-matches #"bytes=(\d*)-(\d*)" range-header))]
    (try
      (cond
        (zero? size) nil

        ;; Suffix range: bytes=-N means the final N bytes.
        (empty? start-str)
        (let [suffix (Long/parseLong end-str)]
          (when (pos? suffix)
            {:start (max 0 (- size suffix))
             :end (dec size)}))

        :else
        (let [start (Long/parseLong start-str)
              end (if (empty? end-str)
                    (dec size)
                    (min (Long/parseLong end-str) (dec size)))]
          (when (and (< start size) (<= start end))
            {:start start :end end})))
      (catch NumberFormatException _
        nil))))

(defn- mapped-body
  "`length` bytes of `file` from `start`, mapped read-only. http-kit writes a
  ByteBuffer body as it is, and NIO writes a mapped buffer from the page
  cache, so serving a recording costs neither heap nor direct memory of its
  size. An InputStream body is read whole into the heap by http-kit, then
  copied whole into a direct buffer to be written: about twice the file per
  GET, which a few people opening long recordings at once ran out of. The
  mapping outlives the channel and goes with the buffer. A recording is
  replaced or deleted by a rename or an unlink, never written in place, so a
  mapping being served still reads the old bytes."
  ^java.nio.ByteBuffer [^File file start length]
  (with-open [ch (FileChannel/open (.toPath file) (into-array OpenOption [StandardOpenOption/READ]))]
    (.map ch FileChannel$MapMode/READ_ONLY (long start) (long length))))

(defn stream-file-response
  "Create a response for a file with RFC-style single-range support.
  Cache headers are the handler's business (see `media-cache-headers`)."
  [file content-type size range-header]
  (if range-header
    (if-let [{:keys [start end]} (parse-byte-range range-header size)]
      (let [length (inc (- end start))]
        (-> (response/response (mapped-body file start length))
            (response/status 206)
            (response/header "Content-Type" content-type)
            (response/header "Content-Length" (str length))
            (response/header "Content-Range" (str "bytes " start "-" end "/" size))
            (response/header "Accept-Ranges" "bytes")))
      {:status 416
       :headers {"Content-Range" (str "bytes */" size)
                 "Accept-Ranges" "bytes"}
       :body ""})
    (-> (response/response (mapped-body file 0 size))
        (response/header "Content-Type" content-type)
        (response/header "Content-Length" (str size))
        (response/header "Accept-Ranges" "bytes"))))

(defn media-cache-headers
  "The path `/documents/:id/media` never changes across a delete and re-upload,
  and a browser that cached the bytes under it kept serving the deleted file
  for the old hour-long max-age. Same contract as profile pictures now: a
  request naming the file's version (`?v=`, as the document's `media-url`
  carries it) can never go stale and is cached for a year; a bare request must
  revalidate every time, which the ETag turns into a 304 while nothing changed."
  [versioned?]
  {"Cache-Control" (if versioned?
                     "private, max-age=31536000, immutable"
                     "private, no-cache")})

(def media-safety-headers
  "On every media response. A recording is opened straight from its link, on
  the apps' own origin: the browser must take the served type as it is
  (nosniff), and whatever it shows runs no script and reaches no storage of
  the origin (sandbox). An audio or video element plays it all the same."
  {"X-Content-Type-Options" "nosniff"
   "Content-Security-Policy" "sandbox"})

(defn media-etag
  "The same version the document's `media-url` carries, as a validator."
  [{:keys [last-modified size]}]
  (str "\"" last-modified "-" size "\""))

(defn media-routes
  "The media routes under a document. `get-project-id` is the document
  routes' own resolver: no media route takes `?as-of=`, so it reads the
  path's document."
  [get-project-id]
  ["/media"
   {:parameters {:path [:map [:document-id :uuid]]}}

   [""
    {:get {:summary (str "Get media file for a document. Fetch it through the document's "
                         "<body>media-url</body>, whose <body>?v=</body> names the file's version: that "
                         "response may be cached for a year and still changes the moment the file is "
                         "replaced. A bare request is served with an ETag and must revalidate. "
                         "A request with no Authorization header may carry <body>media-token</body> "
                         "from a media link (POST <body>/media/link</body>) instead. "
                         "The Content-Type is the audio or video type of the stored file's "
                         "extension, else application/octet-stream, and every response carries "
                         "<body>X-Content-Type-Options: nosniff</body> and "
                         "<body>Content-Security-Policy: sandbox</body>.")
           ;; `wrap-read-jwt` reads `?media-token=` here and on no other route.
           :plaid/link-token pra/media-audience
           :parameters {:query [:map [:media-token {:optional true} string?]]}
           :middleware [[pra/wrap-reader-required get-project-id]]
           :handler (fn [{{{:keys [document-id]} :path} :parameters headers :headers
                          query-params :query-params}]
                      (let [result (media/get-media-file document-id)
                            range-header (get headers "range")]
                        (if (:success result)
                          (let [etag (media-etag result)
                                ;; Blank counts as absent: `?v=` with nothing after
                                ;; it names no particular file.
                                cache (media-cache-headers
                                       (not (str/blank? (get query-params "v"))))]
                            (if (= (get headers "if-none-match") etag)
                              {:status 304 :headers (merge cache media-safety-headers {"ETag" etag}) :body ""}
                              (-> (stream-file-response
                                   (:file result)
                                   (:content-type result)
                                   (:size result)
                                   range-header)
                                  (update :headers merge cache media-safety-headers {"ETag" etag}))))
                          (error-response result))))}

     :put {:plaid/idempotency false
           :summary (str "Upload a media file for a document. Uses Apache Tika for content validation: "
                         "a file whose bytes read as anything but audio or video (a page, a picture, "
                         "text) is refused 415 whatever its name, and so is an empty file. The name's extension decides only "
                         "where the bytes do not say (application/octet-stream, Matroska or WebM, Ogg). "
                         "A document that already has one refuses it 409, with "
                         "<body>media-exists</body> and the current <body>media-url</body>. "
                         "A WAV whose samples are not PCM, 32-bit float, A-law or mu-law (IMA or MS ADPCM, GSM, "
                         "64-bit float and the rest), which browsers cannot play, is refused 415 with an "
                         "<body>error</body> naming its coding.")
           ;; An admin naming a document that does not exist gets a 404, not
           ;; the 500 of a duration row for no document (ACL1-2).
           :middleware [[pra/wrap-writer-required get-project-id]
                        [pra/wrap-entity-required {:table :documents :label "Document"
                                                   :get-id #(-> % :parameters :path :document-id)}]]
           :parameters {:path [:map [:document-id :uuid]]}
           :openapi {:requestBody {:content {"multipart/form-data"
                                             {:schema {:type "object"
                                                       :properties {:file {:type "string"
                                                                           :format "binary"
                                                                           :description "Media file to upload (audio or video)"}}
                                                       :required ["file"]}}}}}
           :handler (fn [{{{:keys [document-id]} :path} :parameters db :db user-id :user/id :as request}]
                      (let [multipart-params (:multipart-params request)
                            file (get multipart-params "file")]
                        (log/debug "Request keys:" (keys request))
                        (log/debug "File data:" file)
                        (if file
                          (let [;; composed, as all stored text is: it
                                ;; names the upload in History, and macOS
                                ;; sends file names decomposed
                                filename (some-> (:filename file) canonical/nfc)
                                temp-file (:tempfile file)]
                            (log/debug "File details - filename:" filename "temp-file exists:" (some? temp-file))
                            (if temp-file
                              (let [result (upload! db document-id temp-file filename user-id)]
                                (if (:success result)
                                  (prm/assoc-document-version-in-header
                                   {:status 201
                                    :body (merge {:message "Media file uploaded successfully"}
                                                 (:extra result))}
                                   db document-id)
                                  {:status (:code result 500)
                                   :body (prm/error-body result)}))
                              {:status 400
                               :body {:error "Invalid file upload - no temp file"}}))
                          {:status 400
                           :body {:error "No file provided in multipart upload"}})))}

     :delete {:summary (str "Delete media file for a document. <body>media-version</body> names the "
                            "recording meant, the <body>?v=</body> of the document's "
                            "<body>media-url</body>: when the stored recording is another one, the "
                            "delete is refused 409 with <body>media-changed</body> and the current "
                            "<body>media-url</body>. Without it the stored recording is deleted.")
              :middleware [[pra/wrap-writer-required get-project-id]]
              :parameters {:query [:map [:media-version {:optional true} [:string {:min 1}]]]}
              :handler (fn [{{{:keys [document-id]} :path {:keys [media-version]} :query} :parameters
                             db :db user-id :user/id}]
                         (let [result (delete! db document-id user-id media-version)]
                           (if (:success result)
                             (prm/assoc-document-version-in-header {:status 204} db document-id)
                             {:status (:code result 500)
                              :body (prm/error-body result)})))}}]

   ["/envelope"
    {:get {:summary (str "Get the waveform envelope of the document's recording, computed when a PCM WAV "
                         "recording was stored: a little-endian binary file of a 32-byte header (\"PLWE\", "
                         "format version 2, channel count, lanes, 0, buckets, the recording's last-modified time "
                         "and size) and 1000 float32 peaks a second of the channels averaged, with "
                         "<body>lanes=true</body> and as many for each channel of a recording of more than one, "
                         "in blocks of 2000 buckets, each the averaged peaks then each lane's. "
                         "Sent gzipped (<body>Content-Encoding: gzip</body>) to a client that accepts it. "
                         "404 when the recording has none (any other format, or none computed), and when "
                         "<body>v</body> names another recording than the one stored. Fetch it with the "
                         "<body>?v=</body> of the document's <body>media-url</body>: that response may be "
                         "cached for a year. Takes <body>media-token</body> as the media route does. "
                         "Writes nothing.")
           :plaid/link-token pra/media-audience
           :parameters {:query [:map
                                [:media-token {:optional true} string?]
                                [:v {:optional true} string?]
                                [:lanes {:optional true} boolean?]]}
           :middleware [[pra/wrap-reader-required get-project-id]]
           :handler (fn [{{{:keys [document-id]} :path {:keys [v lanes]} :query} :parameters
                          headers :headers}]
                      (let [version (media/media-version document-id)
                            served (when (and version (or (str/blank? v) (= v version)))
                                     (envelope/served (media/get-media-dir) document-id version (boolean lanes)))]
                        (if-let [{:keys [file length raw-length]} served]
                          ;; Kept gzipped, and sent so as it is. A client that
                          ;; does not take gzip gets it unpacked as it is read.
                          (let [gzip? (boolean (re-find #"\bgzip\b" (or (get headers "accept-encoding") "")))
                                etag (str "\"" version "-e" envelope/format-version (when lanes "-lanes")
                                          (when gzip? "-gz") "\"")
                                cache (media-cache-headers (not (str/blank? v)))
                                common (merge cache media-safety-headers {"ETag" etag
                                                                          "Vary" "Accept-Encoding"})]
                            (cond
                              (= (get headers "if-none-match") etag)
                              {:status 304 :headers common :body ""}

                              gzip?
                              {:status 200
                               :headers (merge common {"Content-Type" "application/octet-stream"
                                                       "Content-Encoding" "gzip"
                                                       "Content-Length" (str length)})
                               :body (mapped-body file 0 length)}

                              :else
                              {:status 200
                               :headers (merge common {"Content-Type" "application/octet-stream"
                                                       "Content-Length" (str raw-length)})
                               :body (envelope/open-raw file)}))
                          {:status 404 :body {:error "No waveform envelope for this recording"}})))}}]

   ["/link"
    {:post {:plaid/idempotency false
            :summary (str "Get a link that plays the document's recording without an Authorization "
                          "header, for an audio or video element, which cannot send one. "
                          "<body>url</body> is the <body>media-url</body> with a "
                          "<body>media-token</body> added. The token in it opens only this recording, "
                          "for the caller, and is refused on every other route. It expires at "
                          "<body>expires-at</body>, and sooner when the caller signs out, changes "
                          "password or loses access to the project. Writes nothing. "
                          "404 when the document has no recording.")
            :middleware [[pra/wrap-reader-required get-project-id]]
            :handler (fn [{{{:keys [document-id]} :path} :parameters
                           db :db user-id :user/id secret-key :secret-key jwt-data :jwt-data}]
                       (if-let [url (media/media-url document-id)]
                         (if-let [{:keys [token exp]} (pra/issue-media-token! db secret-key user-id
                                                                              document-id jwt-data)]
                           {:status 200
                            :body {:url (str url "&media-token=" token)
                                   :expires-at (psc/instant->iso (Instant/ofEpochSecond exp))}}
                           {:status 401 :body {:error "Token invalid because user does not exist."}})
                         {:status 404 :body {:error "No media file found"}}))}}]])
