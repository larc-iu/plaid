(ns plaid.media.storage
  "The bytes of the files projects hold, on disk beside the database, and
  what can be said of a file by looking at it. The rows, and every operation
  that writes one, are `plaid.sql.file`'s.

  Bytes are put in place last inside the transaction that inserts their row,
  and removed after the one that deletes it commits. So a crash at any point
  leaves a row with all its bytes, or bytes with no row. Those of a deleted
  file, which `deleted_files` names, are removed by the sweep at the next
  start. Any others stay: a missing row alone never costs a file its bytes
  (`sweep-orphaned-media!`)."
  (:require [clojure.java.io :as io]
            [clojure.string :as str]
            [plaid.media.duration :as duration]
            [plaid.media.envelope :as envelope]
            [plaid.server.config :refer [config]]
            [plaid.sql.common :as psc]
            [plaid.sql.datasource :as psd]
            [taoensso.timbre :as log])
  (:import [java.io BufferedInputStream File FileInputStream FileOutputStream InputStream]
           [java.nio.file Files Path StandardCopyOption]
           [java.nio.file.attribute FileAttribute]
           [java.security DigestInputStream MessageDigest]
           [java.util HexFormat UUID]
           [org.apache.tika Tika]))

(def error-kinds
  "Every `:error-kind` a failure here reports, and what each one means. The
  kind is the contract with the REST layer, which turns it into a status
  (`plaid.rest-api.v1.media/error-status`).

  The message is for a person to read and must never be the exception's own:
  a NoSuchFileException's message is an absolute server path, and it used to
  go to the client while the route guessed a status by matching on its text.
  Exceptions are logged here instead."
  {:unsupported "not a media file we can store, or an extension we cannot name"
   :too-large   "over the configured upload limit"
   :exists      "the document already has a media file"
   :not-found   "the document has no media file"
   :io          "the filesystem refused the read, write or delete"})

(def special-extension-cases
  "Special cases where MIME subtype doesn't match ideal file extension"
  {"audio/mpeg" "mp3"
   "video/quicktime" "mov"
   "audio/mp4" "m4a"})

(defn mb->bytes
  "A `[media]` setting's megabytes in bytes. A megabyte of a file is a million
  bytes, as the apps show sizes, so that the number written in the config is
  the number people read."
  [mb]
  (long (* mb 1000000)))

(defn get-max-file-size
  "Get maximum file size in bytes from config"
  []
  (mb->bytes (-> config :plaid.media/config :max-file-size-mb)))

(def ^Tika tika-instance
  "Shared Tika instance for content detection"
  (Tika.))

(defn get-media-dir
  "Get the media directory path. Co-located with the SQLite file under
  the parent dir of `:plaid.server.sql/config :main-db-path`."
  []
  (let [db-path (-> config :plaid.server.sql/config :main-db-path)
        parent (or (some-> ^String db-path (java.io.File.) (.getParentFile) (.getPath))
                   "data")]
    (str parent File/separator "media")))

(def ^:private canonical-media-type
  "Tika reports some formats under IANA/vendor MIME names that browser <audio>/
  <video> elements refuse to play (`canPlayType` returns \"\"). Map those to the
  canonical, widely-supported spelling so an uploaded file actually loads. Keyed
  by the detected subtype after stripping any parameters. Affects both the served
  Content-Type and the reader of its length (both derive from this)."
  {"audio/vnd.wave" "audio/wav"       ; Tika's name for WAV — unplayable as-is
   "audio/wave" "audio/wav"
   "audio/x-wav" "audio/wav"
   "audio/vorbis" "audio/ogg"          ; bare Vorbis stream name → its Ogg container
   "audio/x-flac" "audio/flac"})

(defn canonicalize-content-type
  "Normalize a detected MIME type to a browser-playable canonical form. Nil-safe;
  lower-cases and strips parameters before lookup, passes through unknowns."
  [content-type]
  (when content-type
    (let [base (-> content-type (str/split #";") first str/trim str/lower-case)]
      (get canonical-media-type base base))))

(defn detect-content-type
  "Use Apache Tika to detect actual content type from file content, normalized to
  a browser-playable canonical MIME type (see `canonical-media-type`)."
  [file-path-or-stream]
  (try
    (canonicalize-content-type (.detect tika-instance file-path-or-stream))
    (catch Exception e
      (log/warn "Failed to detect content type:" (.getMessage e))
      nil)))

(defn detect-bytes-type
  "The canonical type of `file` read from its bytes alone, as
  `detect-content-type` reads it, with no hint from the file's name: a page
  named talk.mp3 is a page."
  [^File file]
  (with-open [in (java.io.BufferedInputStream. (java.io.FileInputStream. file))]
    (detect-content-type in)))

(defn is-media-type?
  "Check if a MIME type is video or audio"
  [mime-type]
  (and mime-type
       (or (.startsWith mime-type "video/")
           (.startsWith mime-type "audio/"))))

(defn mime-to-extension
  "Convert MIME type to file extension, handling special cases"
  [mime-type]
  (or (get special-extension-cases mime-type)
      (when mime-type
        (let [subtype (last (.split mime-type "/"))]
          ;; Handle common variations
          (case subtype
            "x-msvideo" "avi"
            "x-matroska" "mkv"
            subtype)))))

(defn get-extension-from-content-type
  "Extract file extension from MIME type"
  [content-type]
  (when content-type
    (let [mime-type (-> content-type
                        (str/split #";")
                        first
                        str/trim
                        str/lower-case)]
      (mime-to-extension mime-type))))

;; ------------------------------------------------------------------
;; The bytes of a file: `media/files/<id>`, one copy per `files` row
;; ------------------------------------------------------------------

(defn files-dir
  "Where the bytes of every file live, each under its row's id with no
  extension. A folder of its own, so nothing that reads the media directory
  itself takes one of them for something else."
  ^File []
  (io/file (get-media-dir) "files"))

(defn- staging-dir
  "Where an upload or a copy is written before it is moved into place. In
  the files folder, so the move is a rename. What a crash leaves here is
  swept."
  ^File []
  (io/file (files-dir) ".staging"))

(defn bytes-of
  "The file holding the bytes of file `file-id`, whether or not it is there."
  ^File [file-id]
  (io/file (files-dir) (str file-id)))

(defn stage!
  "Copy `source` into the staging folder. Returns `{:path :size :sha256}`.
  The copy is on the disk when this returns, not only in its cache, so a row
  that outlives a power cut has its bytes. Throws when the filesystem refuses."
  [^File source]
  (let [dir (.toPath (staging-dir))
        _ (Files/createDirectories dir (make-array FileAttribute 0))
        path (Files/createTempFile dir "" "" (make-array FileAttribute 0))]
    (try
      (let [digest (MessageDigest/getInstance "SHA-256")]
        (with-open [out (FileOutputStream. (.toFile path))]
          (with-open [in (DigestInputStream. (io/input-stream source) digest)]
            (io/copy in out :buffer-size 65536))
          (.force (.getChannel out) true))
        {:path path
         :size (Files/size path)
         :sha256 (.formatHex (HexFormat/of) (.digest digest))})
      (catch Exception e
        (Files/deleteIfExists path)
        (throw e)))))

(defn unstage!
  "Remove what is left of a staged copy: nothing once it is in place."
  [{:keys [path]}]
  (try
    (Files/deleteIfExists path)
    (catch Exception e
      (log/warn e "Could not remove a staged file" path))))

(defn put-in-place!
  "Move a staged copy to where file `file-id`'s bytes live. Call it last in
  the transaction that inserts the row, after `psc/claim-ids!`: the write
  lock then keeps every other upload away, and no row points at the path.

  Bytes already there are those of a deleted file, not removed yet. They are
  never overwritten, or that removal would take the new file's bytes: the id
  counts as used (409)."
  [{:keys [^Path path]} file-id]
  (let [target (bytes-of file-id)]
    (when (.exists target)
      (throw (psc/id-taken "file" file-id true)))
    (Files/move path (.toPath target)
                (into-array StandardCopyOption [StandardCopyOption/ATOMIC_MOVE]))))

(defn delete-bytes!
  "Remove the bytes of file `file-id`. True unless the filesystem refused,
  which is logged. Bytes left of a deleted file are the sweep's. Never throws."
  [file-id]
  (try
    (Files/deleteIfExists (.toPath (bytes-of file-id)))
    true
    (catch Exception e
      (log/warn e "Could not delete the bytes of file" file-id)
      false)))

(defn bytes-version
  "A cache key for the bytes of file `file-id`: their last-modified time and
  size. nil, and logged, when they are missing."
  [file-id]
  (let [f (bytes-of file-id)]
    (if (.isFile f)
      (str (.lastModified f) "-" (.length f))
      (do (log/error "The bytes of file" file-id "are missing") nil))))

;; ------------------------------------------------------------------
;; A document's recording: the file whose row names the document
;; ------------------------------------------------------------------

(defn recording
  "The `files` row that is `doc-id`'s recording, or nil."
  [db doc-id]
  (psc/fetch-by-id db :files :document_id doc-id))

(defn media-version
  "The version of `doc-id`'s recording (`bytes-version`), or nil when there
  is none. A delete and re-upload always changes it."
  [db doc-id]
  (some-> (recording db doc-id) :id bytes-version))

(defn- url-of-version [doc-id version]
  (str "/api/v1/documents/" doc-id "/media?v=" version))

(defn media-url
  "The URL clients fetch a document's media from, or nil when it has none. The
  path alone is stable across a delete and re-upload, and a browser that cached
  the bytes under it kept serving the deleted file. The file's version rides
  along as `?v=` so the URL changes the moment the file does, and the media
  route may then let a versioned response be cached for good."
  [db doc-id]
  (some->> (media-version db doc-id) (url-of-version doc-id)))

(defn document-fields
  "What a read of document `doc-id` says of its recording: its
  `:document/media-url`, and its `:document/media-duration` in seconds when
  the file's header gave one. Empty when it has none, or none whose bytes
  are there."
  [db doc-id]
  (let [{:keys [id duration]} (recording db doc-id)
        version (some-> id bytes-version)]
    (cond-> {}
      version (assoc :document/media-url (url-of-version doc-id version))
      (and version duration) (assoc :document/media-duration duration))))

(def served-types
  "The Content-Type a recording is served with, by the extension that belongs
  to its stored type (`get-extension-from-content-type`). Every value is an
  audio or video type. A type whose extension is not listed here is served as
  application/octet-stream, which a media element still plays. The served type
  is never read from the stored bytes again: a page stored by hand in a
  recording's place is served as that recording's type, with nosniff, never as
  a page."
  {"mp3" "audio/mpeg"
   "wav" "audio/wav"
   "m4a" "audio/mp4"
   "aac" "audio/aac"
   "x-aac" "audio/x-aac"
   "ogg" "audio/ogg"
   "flac" "audio/flac"
   "x-aiff" "audio/x-aiff"
   "amr" "audio/amr"
   "amr-wb" "audio/amr-wb"
   "basic" "audio/basic"
   "ac3" "audio/ac3"
   "x-caf" "audio/x-caf"
   "mp4" "video/mp4"
   "mov" "video/quicktime"
   "webm" "video/webm"
   "mkv" "video/x-matroska"
   "avi" "video/x-msvideo"
   "mpeg" "video/mpeg"
   "3gpp" "video/3gpp"
   "3gpp2" "video/3gpp2"
   "x-m4v" "video/x-m4v"
   "x-flv" "video/x-flv"
   "x-ms-asf" "video/x-ms-asf"})

(defn served-content-type
  "The Content-Type a recording of extension `extension` is served with."
  [extension]
  (get served-types (str/lower-case (str extension)) "application/octet-stream"))

(defn recording-type
  "The type stored for a recording accepted as `content-type`: the one it is
  served with, else (an extension `served-types` does not list) the detected
  one itself."
  [content-type]
  (get served-types (str/lower-case (str (get-extension-from-content-type content-type))) content-type))

(defn get-media-info
  "What the media route says of the recording whose `files` row is `row`:
  its file, the type it is served with, its size and last-modified time. nil
  when its bytes are missing."
  [{:keys [id type]}]
  (let [file (bytes-of id)]
    (when (bytes-version id)
      {:file file
       :content-type (served-content-type (get-extension-from-content-type type))
       :size (.length file)
       :last-modified (.lastModified file)})))

(def ^:private wav-format-names
  "Names for the WAV format tags a refusal may have to name. Any other tag is
  named by its number."
  {0x0002 "MS ADPCM"
   0x0006 "A-law"
   0x0007 "mu-law"
   0x0011 "IMA ADPCM"
   0x0031 "GSM 6.10"
   0x0040 "G.721 ADPCM"
   0x0045 "G.726 ADPCM"
   0x0050 "MPEG"
   0x0055 "MP3"})

(def ^:private playable-wav-tags
  "WAV format tags Chrome and Firefox play: PCM (1), IEEE float (3, 32-bit
  only, see `unplayable-wav-error`), A-law (6) and mu-law (7)."
  #{0x0001 0x0003 0x0006 0x0007})

(def ^:private wave-format-extensible 0xFFFE)

(defn wav-coding
  "The coding a RIFF/WAVE file's `fmt ` chunk declares, as `{:tag :bits}`, or
  nil when the file is not a WAV or has no readable `fmt ` chunk. For
  WAVE_FORMAT_EXTENSIBLE the tag is the subformat's (the first two bytes of its
  GUID), which is what says how the samples are coded. `:bits` is the bits a
  sample, nil when the chunk is too short to say. Reads only the chunk headers."
  [^File file]
  (try
    (with-open [raf (java.io.RandomAccessFile. file "r")]
      (let [len (.length raf)
            u32 (fn [^bytes b at]
                  (bit-or (bit-and (aget b at) 0xFF)
                          (bit-shift-left (bit-and (aget b (+ at 1)) 0xFF) 8)
                          (bit-shift-left (bit-and (aget b (+ at 2)) 0xFF) 16)
                          (bit-shift-left (bit-and (long (aget b (+ at 3))) 0xFF) 24)))
            u16 (fn [^bytes b at]
                  (bit-or (bit-and (aget b at) 0xFF)
                          (bit-shift-left (bit-and (aget b (+ at 1)) 0xFF) 8)))
            id (fn [^bytes b at] (String. b (int at) 4 "ISO-8859-1"))
            head (byte-array 12)]
        (when (>= len 12)
          (.readFully raf head)
          (when (and (= "RIFF" (id head 0)) (= "WAVE" (id head 8)))
            (loop [at 12]
              (when (<= (+ at 8) len)
                (let [chunk (byte-array 8)]
                  (.seek raf at)
                  (.readFully raf chunk)
                  (let [size (u32 chunk 4)]
                    (if (= "fmt " (id chunk 0))
                      (when (>= size 2)
                        (let [body (byte-array (min size 40 (- len at 8)))]
                          (.readFully raf body)
                          (let [tag (u16 body 0)]
                            {:tag (if (and (= tag wave-format-extensible) (>= (alength body) 26))
                                    (u16 body 24)
                                    tag)
                             :bits (when (>= (alength body) 16) (u16 body 14))})))
                      (recur (+ at 8 size (mod size 2))))))))))))
    (catch Exception e
      (log/warn "Could not read a WAV header:" (.getMessage e))
      nil)))

(defn unplayable-wav-error
  "The refusal for a WAV whose samples browsers cannot decode, or nil when
  `file` is not a WAV or is one they play. Tika names every WAV audio/wav
  whatever its coding, and an IMA ADPCM one was stored and then never played.
  Float is played at 32 bits only: Chrome has no decoder for 64-bit float."
  [file]
  (when-let [{:keys [tag bits]} (wav-coding file)]
    (when-let [coding (cond
                        (not (contains? playable-wav-tags tag))
                        (get wav-format-names tag (str "format " tag))

                        (and (= tag 0x0003) (= bits 64))
                        "64-bit float")]
      (str "WAV encoded as " coding " cannot be played in a browser. "
           "Only PCM, 32-bit float, A-law and mu-law WAV are accepted."))))

(def ^:private named-by-extension
  "What content detection answers for real recordings it cannot call audio or
  video from their bytes: nothing better than application/octet-stream (an MP3
  that starts with padding), every WebM and Matroska file, and an Ogg holding
  Opus. Only for these does the file name's extension decide, from
  `media-extensions`. Every other type that is not audio or video is refused
  whatever the name: a page named talk.mp3 is text/html."
  #{"application/octet-stream" "application/x-matroska" "application/ogg"})

(def ^:private media-extensions
  #{"mp4" "mp3" "wav" "mov" "avi" "mkv" "webm" "aac" "m4a" "ogg" "flac"})

(def not-media-error
  "The refusal of a file that is not audio or video."
  "Not an audio or video file.")

(defn validate-media-file
  "Validate a media file by its bytes (Tika content detection), and by its
  name only where the bytes do not say (`named-by-extension`)."
  [temp-file filename]
  (let [detected-type (detect-bytes-type temp-file)
        filename-ext (when filename (last (str/split filename #"\.")))
        ;; Check if detected type is a media type
        is-detected-media? (is-media-type? detected-type)
        ;; Check if we can determine extension from detected type
        detected-extension (when detected-type (get-extension-from-content-type detected-type))
        wav-error (unplayable-wav-error temp-file)]

    (log/debug "File validation - detected:" detected-type "is-media:" is-detected-media?
               "filename:" filename "ext:" filename-ext)

    (cond
      ;; A WAV is refused by its coding, whatever its name or Tika says.
      wav-error
      {:valid? false
       :error wav-error
       :detected detected-type
       :filename-ext filename-ext}

      ;; If Tika detected a media type and we can map it to an extension, use it
      (and is-detected-media? detected-extension)
      {:valid? true :content-type detected-type :method :tika-detection}

      ;; If Tika detected media but we can't map extension, use filename extension
      (and is-detected-media? filename-ext)
      {:valid? true :content-type detected-type :method :tika-with-filename-ext}

      ;; The bytes do not say, and the name is a recording's.
      (and (or (nil? detected-type) (contains? named-by-extension detected-type))
           filename-ext
           (contains? media-extensions (str/lower-case filename-ext)))
      {:valid? true
       :content-type (str (if (contains? #{"mp3" "wav" "aac" "m4a" "ogg" "flac"} (str/lower-case filename-ext))
                            "audio/" "video/")
                          (str/lower-case filename-ext))
       :method :filename-only}

      :else
      {:valid? false
       :error not-media-error
       :detected detected-type
       :filename-ext filename-ext})))

(def octet-stream "application/octet-stream")

(defn label-type
  "The type a project file is listed with, from its bytes and `filename`
  together. A label only: no file is served to be shown."
  [^File file ^String filename]
  (or (try
        (with-open [in (BufferedInputStream. (FileInputStream. file))]
          (canonicalize-content-type (.detect tika-instance ^InputStream in filename)))
        (catch Exception e
          (log/warn "Failed to detect content type:" (.getMessage e))
          nil))
      octet-stream))

(defn too-large
  "The refusal of a `file` over the upload limit, or nil. The sizes ride
  along so the refusal can say what the limit is."
  [^File file]
  (let [max-bytes (get-max-file-size)]
    (when (> (.length file) max-bytes)
      {:error-kind :too-large :error "File too large" :max-bytes max-bytes :size (.length file)})))

(defn check-recording
  "Whether `file` can be stored as a recording. `{:content-type :extension
  :duration}`, the length in seconds nil for a format whose header is not
  read (`plaid.media.duration`), or `{:error-kind :error}`. See `error-kinds`."
  [^File file filename]
  (if (zero? (.length file))
    ;; An empty file is no recording, whatever its name says.
    {:error-kind :unsupported :error "The file is empty."}
    (or (too-large file)
        (let [{:keys [valid? content-type error method]} (validate-media-file file filename)
              extension (when valid? (get-extension-from-content-type content-type))]
          (cond
            (not valid?) {:error-kind :unsupported :error error}
            (nil? extension) {:error-kind :unsupported :error "Could not determine file extension"}
            :else (do (log/debug "Accepted a recording, method:" method)
                      {:content-type content-type
                       :extension extension
                       :duration (duration/seconds file extension)}))))))

(defn- uuid-name
  "The id a file in the files folder is named by, or nil."
  [^File file]
  (try
    (UUID/fromString (.getName file))
    (catch IllegalArgumentException _ nil)))

(defn- plain-files [^File dir]
  (filterv #(.isFile ^File %) (or (seq (.listFiles dir)) [])))

(defn- rowless
  "Those of `files` named by an id with no `files` row: `:orphans`, whose
  deletion this database records (`deleted_files`), and `:unclaimed`, of
  which it knows nothing."
  [db files]
  (let [ids (fn [table] (into #{} (map :id) (psc/q db {:select [:id] :from table})))
        live (ids :files)
        deleted (ids :deleted_files)
        {orphans true unclaimed false}
        (group-by #(contains? deleted (uuid-name %))
                  (filter #(when-let [id (uuid-name %)] (not (contains? live id))) files))]
    {:orphans (vec orphans) :unclaimed (vec unclaimed)}))

(defn- total-bytes [files]
  (reduce + 0 (map #(.length ^File %) files)))

(defn stats
  "What the files folder holds: file count, total bytes, and how many of
   those files have no row behind them, in two counts.

   `:orphans` are deleted files whose bytes could not be removed. The sweep at
   startup and shutdown (`plaid.server.media-maintenance`) tries again, so
   they are reported here and not acted on.

   `:unclaimed` are files this database knows nothing of. The server never
   deletes them (`sweep-orphaned-media!`), so what becomes of them is the
   operator's to say."
  [db]
  (let [dir (files-dir)
        files (plain-files dir)
        {:keys [orphans unclaimed]} (rowless db files)]
    {:directory       (.getAbsolutePath dir)
     :files           (count files)
     :bytes           (total-bytes files)
     :orphans         (count orphans)
     :orphan-bytes    (total-bytes orphans)
     :unclaimed       (count unclaimed)
     :unclaimed-bytes (total-bytes unclaimed)}))

(defn- sweep-files!
  "Delete staged copies and the bytes of deleted files, and log how many
  files are unclaimed. Listed and compared under the write lock: an upload
  moves its bytes into place inside its own transaction, so no file seen here
  is waiting for its row."
  [db phase]
  (let [{:keys [staged orphans unclaimed]}
        (psd/with-tx [tx db]
          (assoc (rowless tx (plain-files (files-dir)))
                 :staged (plain-files (staging-dir))))
        delete (fn [^File file]
                 (or (.delete file)
                     (do (log/warn "Could not delete the bytes of a deleted file"
                                   {:phase phase :file (.getAbsolutePath file)})
                         false)))
        deleted (count (filterv delete orphans))]
    (run! delete staged)
    (when (or (seq staged) (seq orphans))
      (log/warn "Swept files left by an upload or a delete cut short"
                {:phase phase :staged (count staged) :orphans (count orphans) :deleted deleted}))
    (when (seq unclaimed)
      (log/warn "The files folder holds files this database knows nothing of. They are left alone"
                {:phase phase :count (count unclaimed) :bytes (total-bytes unclaimed)}))
    {:found (count orphans) :deleted deleted :failed (- (count orphans) deleted)}))

(defn sweep-orphaned-media!
  "Finish what a crash cut short: delete the bytes of deleted files, every
  staged copy, and the waveform envelopes of documents that are gone. Intended
  for quiet lifecycle boundaries (startup and shutdown), not a periodic
  hot-path job. Skipped, and logged, when the write lock cannot be had. Files
  directly in the media directory are not this server's and stay.

  Bytes with no `files` row go ONLY when this database records the deletion of
  their file (`deleted_files`). A missing row by itself proves nothing: with a
  backup put back, every file uploaded since has none, and its bytes may be
  the only copy. So those stay for good, as do the bytes of an upload killed
  between their move into place and its commit."
  [db phase]
  (let [live-docs (into #{} (map :id) (psc/q db {:select [:id] :from :documents}))
        envelopes (envelope/sweep-orphans! (get-media-dir) #(contains? live-docs %))]
    (when (pos? envelopes)
      (log/info "Deleted orphaned waveform envelopes" {:phase phase :count envelopes}))
    (try
      (sweep-files! db phase)
      (catch Exception e
        (if (psd/sqlite-busy? e)
          (do (log/warn e "The database was busy, so no file was swept" {:phase phase})
              {:found 0 :deleted 0 :failed 0})
          (throw e))))))

(defn get-media-file
  "Get a document's recording for streaming. Returns {:success true :file file :content-type ct} or error"
  [db doc-id]
  (try
    (if-let [info (some-> (recording db doc-id) get-media-info)]
      (assoc info :success true)
      {:success false :error-kind :not-found :error "Media file not found"})
    (catch Exception e
      (log/error e "Failed to get media file for document" doc-id)
      {:success false :error-kind :io :error "Could not read the media file."})))
