(ns plaid.media.storage
  (:require [clojure.java.io :as io]
            [clojure.string :as str]
            [plaid.media.duration :as duration]
            [plaid.media.envelope :as envelope]
            [plaid.server.config :refer [config]]
            [plaid.sql.common :as psc]
            [taoensso.timbre :as log])
  (:import [java.io File]
           [java.nio.file Files StandardCopyOption]
           [java.util UUID]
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

(defn get-max-file-size
  "Get maximum file size in bytes from config"
  []
  (let [max-mb (-> config :plaid.media/config :max-file-size-mb)]
    (* max-mb 1024 1024)))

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

(defn ensure-media-dir!
  "Ensure the media directory exists"
  []
  (let [media-dir (get-media-dir)
        dir-file (io/file media-dir)]
    (when-not (.exists dir-file)
      (.mkdirs dir-file)
      (log/info "Created media directory:" media-dir))
    media-dir))

(def ^:private canonical-media-type
  "Tika reports some formats under IANA/vendor MIME names that browser <audio>/
  <video> elements refuse to play (`canPlayType` returns \"\"). Map those to the
  canonical, widely-supported spelling so an uploaded file actually loads. Keyed
  by the detected subtype after stripping any parameters. Affects both the served
  Content-Type AND the on-disk extension (both derive from this)."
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

(defn get-media-file-path
  "Build the full path for a media file"
  [doc-id extension]
  (let [media-dir (get-media-dir)
        filename (str doc-id "." extension)]
    (str media-dir File/separator filename)))

(defn recording-name?
  "Whether `filename` names a document's recording: `<id>.<ext>`, where the
  extension is whatever core named it from the content type and may hold a
  dot (`prs.sid`), and not a file being staged beside it (`<id>.<n>.upload`
  while an upload is copied in, `<id>.<n>.copy` while a document copy is),
  which is not the document's recording until it is moved into place."
  ([filename]
   (let [filename (str filename)]
     (boolean (and (re-matches #"[0-9a-fA-F-]{36}\..+" filename)
                   (not (re-matches #"[0-9a-fA-F-]{36}\.\d+\.(upload|copy)" filename))))))
  ([filename doc-id]
   (and (recording-name? filename)
        (str/starts-with? filename (str doc-id ".")))))

(defn recording-extension
  "The extension of a recording's file name, everything after `<id>.`."
  [filename]
  (subs filename 37))

(defn find-existing-media-file
  "Find existing media file for document, return [path extension] or nil"
  [doc-id]
  (let [media-dir (get-media-dir)
        dir-file (io/file media-dir)]
    (when (.exists dir-file)
      (->> (.listFiles dir-file)
           (filter #(.isFile %))
           (map #(.getName %))
           (filter #(recording-name? % doc-id))
           first
           (#(when %
               [(str media-dir File/separator %) (recording-extension %)]))))))

(defn media-exists?
  "Check if a media file exists for the given document ID"
  [doc-id]
  (some? (find-existing-media-file doc-id)))

(defn media-version
  "A cache key for the media file currently on disk for `doc-id`, or nil when
  there is none: its last-modified time and size, which a delete and re-upload
  always changes. Cheap (one directory listing, no content sniffing), so the
  document read can afford it."
  [doc-id]
  (when-let [[file-path _] (find-existing-media-file doc-id)]
    (let [file (io/file file-path)]
      (str (.lastModified file) "-" (.length file)))))

(defn media-url
  "The URL clients fetch a document's media from, or nil when it has none. The
  path alone is stable across a delete and re-upload, and a browser that cached
  the bytes under it kept serving the deleted file. The file's version rides
  along as `?v=` so the URL changes the moment the file does, and the media
  route may then let a versioned response be cached for good."
  [doc-id]
  (when-let [v (media-version doc-id)]
    (str "/api/v1/documents/" doc-id "/media?v=" v)))

(def served-types
  "The Content-Type a recording is served with, by the extension it was
  stored under (`get-extension-from-content-type` of the type accepted at
  upload). Every value is an audio or video type, the one the upload's
  detected type maps to. A stored extension not listed here is served as
  application/octet-stream, which a media element still plays. The served type
  is never read from the stored bytes again: a page stored by hand under a
  recording's name is served as that recording's type, with nosniff, never as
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
  "The Content-Type a recording stored under `extension` is served with."
  [extension]
  (get served-types (str/lower-case (str extension)) "application/octet-stream"))

(defn get-media-info
  "Get information about a media file (size, extension, content-type)"
  [doc-id]
  (when-let [[file-path extension] (find-existing-media-file doc-id)]
    (let [file (io/file file-path)]
      (when (.exists file)
        {:file-path file-path
         :extension extension
         :content-type (served-content-type extension)
         :size (.length file)
         :last-modified (.lastModified file)}))))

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

(def ^:private upload-locks
  "A small striped lock table. Plaid enforces one server process per database,
  so process-local serialization is sufficient for the upload check+move."
  (vec (repeatedly 256 #(Object.))))

(defn- upload-lock-for [doc-id]
  (nth upload-locks (mod (hash doc-id) (count upload-locks))))

(defn store-media-file!
  "Store a media file for a document. Returns {:success true ...}, with the
  recording's `:duration` in seconds when its header says (see
  `plaid.media.duration`), or
  {:success false :error-kind <kind> :error <msg>}. See `error-kinds`."
  [doc-id temp-file filename]
  (locking (upload-lock-for doc-id)
    (let [staged-path (volatile! nil)]
      (try
        (cond
          (media-exists? doc-id)
          {:success false :error-kind :exists
           :error "Media file already exists. Delete existing file first."}

          ;; An empty file is no recording, whatever its name says.
          (zero? (.length temp-file))
          {:success false :error-kind :unsupported :error "The file is empty."}

          (> (.length temp-file) (get-max-file-size))
          ;; The sizes ride along so the refusal can say what the limit is.
          {:success false :error-kind :too-large :error "File too large"
           :max-bytes (get-max-file-size) :size (.length temp-file)}

          :else
          (let [validation (validate-media-file temp-file filename)]
            (if (:valid? validation)
              (let [content-type (:content-type validation)
                    extension (get-extension-from-content-type content-type)]
                (if extension
                  (let [media-dir (ensure-media-dir!)
                        file-path (get-media-file-path doc-id extension)
                        final-path (.toPath (io/file file-path))
                        temp-path (Files/createTempFile
                                   (.toPath (io/file media-dir))
                                   (str doc-id ".")
                                   ".upload"
                                   (make-array java.nio.file.attribute.FileAttribute 0))]
                    (vreset! staged-path temp-path)
                    (Files/copy (.toPath temp-file)
                                temp-path
                                (into-array StandardCopyOption [StandardCopyOption/REPLACE_EXISTING]))
                    ;; No REPLACE_EXISTING: even if an unexpected external
                    ;; writer creates the target, this upload cannot overwrite it.
                    (Files/move temp-path final-path (make-array StandardCopyOption 0))
                    (vreset! staged-path nil)
                    (log/info "Stored media file:" file-path "method:" (:method validation))
                    ;; Under the upload lock, so the envelope written is always
                    ;; of the recording now stored. Never fails the upload.
                    (envelope/compute! media-dir doc-id (io/file file-path))
                    {:success true :file-path file-path :extension extension :content-type content-type
                     ;; nil for a format whose header is not read here
                     :duration (duration/seconds (io/file file-path) extension)})
                  {:success false :error-kind :unsupported
                   :error "Could not determine file extension"}))
              {:success false :error-kind :unsupported :error (:error validation)})))
        (catch Exception e
          (log/error e "Failed to store media file for document" doc-id)
          {:success false :error-kind :io :error "Could not store the media file."})
        (finally
          (when-let [path @staged-path]
            (try
              (Files/deleteIfExists path)
              (catch Exception cleanup-error
                (log/warn cleanup-error "Failed to remove staged media upload" path)))))))))

(defn copy-media-file!
  "Copy one document's media file to another document, keeping the
  extension. Staged through a temp file in the media dir and moved into
  place, as `store-media-file!` does, so a crash mid-copy cannot leave a
  truncated file under the target's name. Refuses to overwrite media the
  target already has. Returns {:success true} or {:success false :error msg}."
  [src-doc-id dst-doc-id]
  (locking (upload-lock-for dst-doc-id)
    (let [staged-path (volatile! nil)]
      (try
        (cond
          (media-exists? dst-doc-id)
          {:success false :error-kind :exists
           :error "Media file already exists. Delete existing file first."}

          :else
          (if-let [[src-path extension] (find-existing-media-file src-doc-id)]
            (let [media-dir (ensure-media-dir!)
                  final-path (.toPath (io/file (get-media-file-path dst-doc-id extension)))
                  temp-path (Files/createTempFile
                             (.toPath (io/file media-dir))
                             (str dst-doc-id ".")
                             ".copy"
                             (make-array java.nio.file.attribute.FileAttribute 0))]
              (vreset! staged-path temp-path)
              (Files/copy (.toPath (io/file src-path))
                          temp-path
                          (into-array StandardCopyOption [StandardCopyOption/REPLACE_EXISTING]))
              ;; No REPLACE_EXISTING, as in store-media-file!: this copy
              ;; must never overwrite a file that appeared under the name.
              (Files/move temp-path final-path (make-array StandardCopyOption 0))
              (vreset! staged-path nil)
              (log/info "Copied media file for" src-doc-id "to" dst-doc-id)
              ;; Computed again, not copied: the copy is another file, with
              ;; its own version. Never fails the copy.
              (envelope/compute! media-dir dst-doc-id (.toFile final-path))
              {:success true :extension extension})
            {:success false :error-kind :not-found :error "No media file found"}))
        (catch Exception e
          (log/error e "Failed to copy media file from" src-doc-id "to" dst-doc-id)
          {:success false :error-kind :io :error "Could not copy the media file."})
        (finally
          (when-let [path @staged-path]
            (try
              (Files/deleteIfExists path)
              (catch Exception cleanup-error
                (log/warn cleanup-error "Failed to remove staged media copy" path)))))))))

(declare delete-media-file!)

(defn delete-media-file-version!
  "Delete the media file of `doc-id` only while it is still the recording
  `version` names (`media-version`), under the upload lock, so a recording
  uploaded after the delete that checked `version` is never the one removed.
  Returns as `delete-media-file!` does, with `:error-kind :changed` when
  another recording is there."
  [doc-id version]
  (locking (upload-lock-for doc-id)
    (if (= version (media-version doc-id))
      (delete-media-file! doc-id)
      {:success false :error-kind :changed :error "Another recording is stored now."})))

(defn delete-media-file!
  "Delete a media file for a document, and its waveform envelope with it.
  Returns {:success true} or {:success false :error-kind <kind> :error <msg>}."
  [doc-id]
  (try
    (if-let [[file-path _] (find-existing-media-file doc-id)]
      (let [file (io/file file-path)]
        (if (.delete file)
          (do
            (log/info "Deleted media file:" file-path)
            (envelope/delete! (get-media-dir) doc-id)
            {:success true})
          {:success false :error-kind :io :error "Could not delete the media file."}))
      {:success false :error-kind :not-found :error "No media file found"})
    (catch Exception e
      (log/error e "Failed to delete media file for document" doc-id)
      {:success false :error-kind :io :error "Could not delete the media file."})))

(defn delete-media-files!
  "Best-effort deletion for a collection of document media files. Returns
  counts so callers can surface partial cleanup without failing a committed DB
  transaction. Missing files are ignored."
  [doc-ids]
  (reduce (fn [{:keys [deleted failed] :as result} doc-id]
            (if (media-exists? doc-id)
              (if (:success (delete-media-file! doc-id))
                (assoc result :deleted (inc deleted))
                (assoc result :failed (inc failed)))
              result))
          {:deleted 0 :failed 0}
          doc-ids))

(defn- filename-document-id [^File file]
  (let [filename (.getName file)
        dot (.indexOf filename ".")]
    (when (pos? dot)
      (try
        (UUID/fromString (subs filename 0 dot))
        (catch IllegalArgumentException _
          nil)))))

(defn stats
  "What the media directory holds: file count, total bytes, and how many of
   those files no longer have a documents row behind them.

   Orphans are swept at startup and shutdown (`plaid.server.media-maintenance`),
   so a non-zero count here means files that went stale during this run and
   will be collected at the next boundary. It is reported rather than acted on
   for exactly that reason."
  [db]
  (let [dir (io/file (get-media-dir))
        files (if (.isDirectory dir)
                (filterv #(.isFile ^File %) (or (seq (.listFiles dir)) []))
                [])
        live-docs (into #{} (map :id) (psc/q db {:select [:id] :from :documents}))
        orphans (filterv (fn [^File file]
                           (when-let [doc-id (filename-document-id file)]
                             (not (contains? live-docs doc-id))))
                         files)]
    {:directory    (.getAbsolutePath dir)
     :files        (count files)
     :bytes        (reduce + 0 (map #(.length ^File %) files))
     :orphans      (count orphans)
     :orphan-bytes (reduce + 0 (map #(.length ^File %) orphans))}))

(defn sweep-orphaned-media!
  "Delete media-directory files whose UUID filename prefix has no documents
  row, and the waveform envelopes of such documents. Intended for quiet
  lifecycle boundaries (startup and shutdown), not a periodic hot-path job.
  Logs prominently only when it finds actual orphans."
  [db phase]
  (let [dir (io/file (get-media-dir))
        live-docs (into #{} (map :id) (psc/q db {:select [:id] :from :documents}))
        envelopes (envelope/sweep-orphans! (get-media-dir) #(contains? live-docs %))
        _ (when (pos? envelopes)
            (log/info "Deleted orphaned waveform envelopes" {:phase phase :count envelopes}))
        files (if (.isDirectory dir)
                (or (seq (.listFiles dir)) [])
                [])
        orphans (->> files
                     (filter #(.isFile ^File %))
                     (keep (fn [^File file]
                             (when-let [doc-id (filename-document-id file)]
                               (when-not (contains? live-docs doc-id)
                                 file))))
                     vec)]
    (if (empty? orphans)
      {:found 0 :deleted 0 :failed 0}
      (do
        (log/warn "Found orphaned media files; starting lifecycle sweep"
                  {:phase phase :directory (.getAbsolutePath dir) :count (count orphans)})
        (let [result (reduce (fn [{:keys [deleted failed] :as acc} ^File file]
                               (if (.delete file)
                                 (do
                                   (log/info "Deleted orphaned media file"
                                             {:phase phase :file (.getName file)})
                                   (assoc acc :deleted (inc deleted)))
                                 (do
                                   (log/warn "Could not delete orphaned media file"
                                             {:phase phase :file (.getAbsolutePath file)})
                                   (assoc acc :failed (inc failed)))))
                             {:found (count orphans) :deleted 0 :failed 0}
                             orphans)]
          (log/info "Orphaned media lifecycle sweep complete"
                    (assoc result :phase phase :directory (.getAbsolutePath dir)))
          result)))))

(defn get-media-file
  "Get a media file for streaming. Returns {:success true :file file :content-type ct} or error"
  [doc-id]
  (try
    (if-let [info (get-media-info doc-id)]
      {:success true
       :file (io/file (:file-path info))
       :content-type (:content-type info)
       :size (:size info)
       :last-modified (:last-modified info)}
      {:success false :error-kind :not-found :error "Media file not found"})
    (catch Exception e
      (log/error e "Failed to get media file for document" doc-id)
      {:success false :error-kind :io :error "Could not read the media file."})))
