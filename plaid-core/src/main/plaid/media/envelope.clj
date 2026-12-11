(ns plaid.media.envelope
  "A PCM WAV recording's waveform envelope, computed when the recording is
  stored and kept as a file beside it, so a client can draw the waveform from
  a few kilobytes instead of reading the whole recording first.

  The envelope is the one plaid-igt computes in the browser
  (`peaksOfPcmWav` in plaid-igt's media/waveform.js, with the header read by
  `readWavInfo`), to the bit: 1000 buckets a second of the recording, at most
  4,000,000, each the largest absolute value of the channels averaged, and,
  for a recording of more than one channel, the same for each channel alone.
  Every step is the same IEEE double arithmetic the browser does, rounded to a
  32-bit float where the browser stores one. A change to either side is a
  change to both, and to the backfill script that writes the same file for
  recordings stored before this existed.

  Only integer PCM of 8, 16, 24 and 32 bits and 32-bit float are read, any
  channel count, WAVE_FORMAT_EXTENSIBLE included. Any other recording gets no
  envelope, and the client reads the recording as it always did.

  The envelope, all little-endian:

      0   4  \"PLWE\"
      4   2  format version, 2
      6   2  the recording's channel count
      8   2  lanes: the per-channel envelopes in the file (0, or the channel
             count when it is more than 1)
      10  2  0
      12  4  buckets
      16  8  the recording's last-modified time, in ms
      24  8  the recording's size in bytes
      32     the peaks, in blocks of 2000 buckets (two seconds of sound, the
             last block shorter): each block the block's float32s of the
             channels averaged, then the block's float32s of each lane in
             channel order

  The blocks put each lane's start near the file's start, so a client that
  draws the envelope as it arrives draws every lane from the left together.
  Without lanes the blocks are just the averaged peaks one after the other.

  Two files in `envelopes/` in the media directory, each the envelope gzipped
  (a member with no name, no time and OS 0, deflated at level 1, as the
  backfill writes it): `<document-id>.mix.gz` without lanes, and for a
  recording of more than one channel `<document-id>.lanes.gz` with them. They
  are served gzipped as they are, so nothing compresses them per request.

  The last two header fields are the recording's `media-version`: an envelope
  is served only while they name the recording on disk, so one left behind by
  a replaced recording is never taken for the new one. A client that does not
  know the format version reads the recording instead. Version 1 kept the
  lanes after all of the averaged peaks, in one file not gzipped. It never
  left development.

  Not in the audit log, not in any export or archive: it is derived from the
  recording and computed again whenever a recording is stored."
  (:require [clojure.java.io :as io]
            [taoensso.timbre :as log])
  (:import [java.io BufferedOutputStream File FileOutputStream InputStream OutputStream]
           [java.util.zip CRC32 Deflater DeflaterOutputStream GZIPInputStream]
           [java.nio ByteBuffer ByteOrder]
           [java.nio.channels FileChannel]
           [java.nio.file Files OpenOption StandardCopyOption StandardOpenOption]
           [java.nio.file.attribute FileAttribute]))

(set! *warn-on-reflection* true)

(def format-version 2)
(def header-bytes 32)
(def ^:private magic "PLWE")

(def ^:private buckets-per-second 1000)
(def ^:private max-buckets 4000000)

;; ------------------------------------------------------------------
;; The WAV header, as readWavInfo reads it
;; ------------------------------------------------------------------

(defn- read-at
  "Up to `n` bytes of `ch` from `at`, fewer at the end of the file."
  ^bytes [^FileChannel ch ^long size ^long at ^long n]
  (let [n (max 0 (min n (- size at)))
        buf (ByteBuffer/allocate n)]
    (loop []
      (when (and (.hasRemaining buf)
                 (pos? (.read ch buf (+ at (.position buf)))))
        (recur)))
    (java.util.Arrays/copyOf (.array buf) (.position buf))))

(defn- u16 ^long [^bytes b ^long at]
  (bit-or (bit-and (aget b at) 0xFF)
          (bit-shift-left (bit-and (aget b (inc at)) 0xFF) 8)))

(defn- u32 ^long [^bytes b ^long at]
  (bit-or (u16 b at) (bit-shift-left (u16 b (+ at 2)) 16)))

(defn- ascii [^bytes b at]
  (String. b (int at) 4 "ISO-8859-1"))

(defn- parse-fmt
  "The fields of a `fmt ` chunk's body the envelope needs, as parseFmt reads
  them, or nil for a body under 16 bytes. `:tag` is the subformat's for
  WAVE_FORMAT_EXTENSIBLE when the chunk is long enough to name it."
  [^bytes body]
  (when (>= (alength body) 16)
    (let [format-tag (u16 body 0)
          extra-size (if (>= (alength body) 18) (u16 body 16) 0)
          extra-length (max 0 (min extra-size (- (alength body) 18)))]
      {:tag (if (and (= format-tag 0xFFFE) (>= extra-length 22))
              (u16 body (+ 18 6))
              format-tag)
       :channels (u16 body 2)
       :sample-rate (u32 body 4)
       :block-align (u16 body 12)
       :bits (u16 body 14)})))

(defn wav-info
  "The header of the WAV open on `ch` (`size` bytes), as plaid-igt's
  readWavInfo reads it: the first `fmt ` chunk's fields, merged with
  `:data-offset` and `:data-size` (nil and 0 without a `data` chunk), or nil
  when the file is no RIFF/WAVE or its `fmt ` chunk is too short. A `data`
  size of 0 or past the file's end is read as the rest of the file."
  [^FileChannel ch ^long size]
  (let [^bytes head (read-at ch size 0 12)]
    (when (and (= 12 (alength head)) (= "RIFF" (ascii head 0)) (= "WAVE" (ascii head 8)))
      (loop [at 12 info nil data-offset nil data-size 0]
        (if (and (<= (+ at 8) size) (not (and info data-offset)))
          (let [^bytes chunk (read-at ch size at 8)]
            (if (< (alength chunk) 8)
              (when info (assoc info :data-offset data-offset :data-size data-size))
              (let [id (ascii chunk 0)
                    length (u32 chunk 4)
                    next-at (+ at 8 length (bit-and length 1))]
                (case id
                  "fmt " (when-let [info (parse-fmt (read-at ch size (+ at 8) (min length 1024)))]
                           (recur next-at info data-offset data-size))
                  "data" (let [offset (+ at 8)]
                           (recur next-at info offset
                                  (min (if (zero? length) size length) (- size offset))))
                  (recur next-at info data-offset data-size)))))
          (when info (assoc info :data-offset data-offset :data-size data-size)))))))

;; ------------------------------------------------------------------
;; The envelope
;; ------------------------------------------------------------------

(defn- sample-kind
  "How a sample of `info`'s coding is read, as waveform.js's sampleOf: 8, 16,
  24 or 32 for integer PCM of that many bits, -32 for 32-bit float, nil for
  anything else."
  [{:keys [tag bits]}]
  (cond
    (and (= tag 3) (= bits 32)) -32
    (and (= tag 1) (contains? #{8 16 24 32} bits)) bits))

(defn readable
  "`info` with `:kind` and `:frames` when the envelope can be read from it,
  else nil: the conditions peaksOfPcmWav refuses on, and a recording with no
  frames or no sample rate, which has no length to divide into buckets."
  [info]
  (when-let [kind (some-> info sample-kind)]
    (let [{:keys [channels block-align bits data-offset data-size sample-rate]} info
          frames (if (pos? block-align) (quot data-size block-align) 0)]
      (when (and data-offset
                 (pos? channels)
                 (= block-align (* channels (quot bits 8)))
                 (pos? frames)
                 (pos? sample-rate))
        (assoc info :kind kind :frames frames)))))

(defn bucket-count
  "How many buckets an envelope of a recording `frames` long at `rate` has:
  bucketCount in waveform.js of the recording's length, frames over rate.
  Whole frames only: for a file cut off mid-frame Chrome's element can count
  the partial frame, and its own path then draws one bucket more."
  ^long [^long frames ^long rate]
  (let [duration (/ (double frames) (double rate))
        duration (if (or (zero? duration) (Double/isNaN duration)) 1.0 duration)]
    (long (max 1.0 (min (double max-buckets) (Math/ceil (* duration buckets-per-second)))))))

(def ^:private window-samples
  "The most samples of the recording held at once."
  262144)

(def block-buckets
  "Buckets of a block of the file: each block holds the averaged peaks then
  each lane's, for this many buckets."
  2000)

(defn- scale
  "What waveform.js's sampleOf divides an integer sample of `kind` by to
  bring it to -1..1, as the multiplier that does the same: a power of two,
  so the product is exact and the very double the browser's quotient is."
  ^double [kind]
  (case (long kind)
    8 (/ 1.0 128.0)
    16 (/ 1.0 32768.0)
    24 (/ 1.0 8388608.0)
    32 (/ 1.0 2147483648.0)
    -32 1.0))

(defn- decode!
  "The `n` samples in `raw`, into `out`: an int-array of the integers an
  integer PCM's samples are (8-bit made signed, 24-bit sign-extended), or for
  32-bit float a float-array of the floats. A loop per coding, so none asks
  which coding each sample is. `shorts` is a short-array of `n` for 16-bit."
  [kind ^ByteBuffer raw out shorts n]
  (let [n (int n)
        ^bytes b (.array raw)]
    (case (long kind)
      8 (let [^ints out out]
          (dotimes [i n]
            (aset out i (unchecked-int (- (bit-and (long (aget b i)) 0xFF) 128)))))
      16 (let [^ints out out
               ^shorts a shorts]
           (.get (.asShortBuffer (.position raw 0)) a 0 n)
           (dotimes [i n]
             (aset out i (int (aget a i)))))
      24 (let [^ints out out]
           (dotimes [i n]
             (let [at (* 3 i)]
               (aset out i (unchecked-int
                            (bit-or (bit-and (long (aget b at)) 0xFF)
                                    (bit-shift-left (bit-and (long (aget b (inc at))) 0xFF) 8)
                                    (bit-shift-left (long (aget b (+ at 2))) 16)))))))
      32 (.get (.asIntBuffer (.position raw 0)) ^ints out 0 n)
      -32 (.get (.asFloatBuffer (.position raw 0)) ^floats out 0 n))))

;; The two functions below are each a function of their own, called once a
;; bucket, so the JIT compiles their loop alone: inlined in the loop over
;; buckets, which runs once, it ran several times slower. Each is one loop
;; over frames and their channels, so the loop is the function's value: a loop
;; whose value a binding takes is compiled as a function of its own and boxes
;; that value.

(defn- run-peak-int
  "The largest of `most` and the absolute sum of each frame's integer
  samples, over samples `(aget run 0)` to `(aget run 1)` of `samples` (whole
  frames of `(aget run 2)` channels), raising each channel's entry in
  `lane-peaks` to the largest absolute sample on it when `(aget run 3)` lanes
  are kept. The sums are exact, as the browser's sums of the scaled samples
  are."
  ^long [^ints samples ^longs lane-peaks ^longs run ^long most]
  (let [to (aget run 1)
        channels (aget run 2)
        lanes? (pos? (aget run 3))]
    (loop [at (aget run 0) c 0 sum 0 most most]
      (if (< at to)
        (if (< c channels)
          (let [v (long (aget samples (+ at c)))]
            (when lanes?
              (let [a (Math/abs v)]
                (when (> a (aget lane-peaks c))
                  (aset lane-peaks c a)
                  nil)))
            (recur at (inc c) (+ sum v) most))
          (let [a (Math/abs sum)]
            (recur (+ at channels) 0 0 (if (> a most) a most))))
        most))))

(defn- run-peak-float
  "`run-peak-int` for 32-bit float samples, summed in doubles in channel
  order as the browser sums them. A NaN is never the larger, as in the
  browser's comparisons."
  ^double [^floats samples ^doubles lane-peaks ^longs run ^double most]
  (let [to (aget run 1)
        channels (aget run 2)
        lanes? (pos? (aget run 3))]
    (loop [at (aget run 0) c 0 sum 0.0 most most]
      (if (< at to)
        (if (< c channels)
          (let [v (double (aget samples (+ at c)))]
            (when lanes?
              (let [a (Math/abs v)]
                (when (> a (aget lane-peaks c))
                  (aset lane-peaks c a)
                  nil)))
            (recur at (inc c) (+ sum v) most))
          (let [a (Math/abs sum)]
            (recur (+ at channels) 0 0.0 (if (> a most) a most))))
        most))))

(defn- header
  "The file's 32-byte header."
  ^ByteBuffer [channels lanes buckets last-modified size]
  (doto (ByteBuffer/allocate header-bytes)
    (.order ByteOrder/LITTLE_ENDIAN)
    (.put (.getBytes ^String magic "ISO-8859-1"))
    (.putShort (unchecked-short format-version))
    (.putShort (unchecked-short channels))
    (.putShort (unchecked-short lanes))
    (.putShort (short 0))
    (.putInt (unchecked-int buckets))
    (.putLong (long last-modified))
    (.putLong (long size))
    (.flip)))

(defn- put! [^OutputStream out ^ByteBuffer buf]
  (.write out (.array buf) (.arrayOffset buf) (.limit buf)))

;; ------------------------------------------------------------------
;; Gzip, the same bytes on every machine with the same zlib
;; ------------------------------------------------------------------

(def ^:private gzip-level 1)

(def ^:private gzip-header
  "A gzip member's header with no name, no time, no extra flags and OS 0."
  (byte-array [0x1f (unchecked-byte 0x8b) 8 0 0 0 0 0 0 0]))

(defn- gzip-out
  "A stream that gzips what is written to it into `raw`, as one member
  deflated at `gzip-level`. `finish!` writes the trailer and closes `raw`,
  `abandon!` frees the deflater and closes `raw` without a trailer."
  [^OutputStream raw]
  (let [deflater (Deflater. (int gzip-level) true)
        crc (CRC32.)
        n (long-array 1)
        deflating (DeflaterOutputStream. raw deflater 65536)
        out (proxy [OutputStream] []
              (write
                ([b] (if (bytes? b)
                       (let [^bytes b b]
                         (.update crc b 0 (alength b))
                         (aset n 0 (+ (aget n 0) (alength b)))
                         (.write deflating b 0 (alength b)))
                       (throw (UnsupportedOperationException.))))
                ([b off len]
                 (let [^bytes b b off (int off) len (int len)]
                   (.update crc b off len)
                   (aset n 0 (+ (aget n 0) len))
                   (.write deflating b off len)))))]
    (.write raw ^bytes gzip-header)
    {:out out
     :finish! (fn []
                (try
                  (.finish deflating)
                  (let [trailer (doto (ByteBuffer/allocate 8)
                                  (.order ByteOrder/LITTLE_ENDIAN)
                                  (.putInt (unchecked-int (.getValue crc)))
                                  (.putInt (unchecked-int (aget n 0))))]
                    (.write raw (.array trailer)))
                  (finally
                    (.end deflater)
                    (.close raw))))
     :abandon! (fn []
                 (.end deflater)
                 (try (.close raw) (catch Exception _ nil)))}))

(defn- write-envelope!
  "Read the samples of the recording open on `in` (`info` from `readable`)
  and write the envelope's blocks after the headers: the averaged peaks to
  `mix`, and with `lanes` the averaged peaks and each lane's to `full`. Holds
  a window of the recording and a block of each lane, whatever the
  recording's length.

  A bucket's peak is the largest absolute sum of a frame's samples, scaled
  and divided by the channel count once: the browser scales each sample,
  divides each frame's sum and keeps the largest quotient, which is the same
  double, since scaling by a power of two is exact and a correctly rounded
  division by a positive number never changes which of two values is the
  larger. A lane's peak is its largest absolute sample, scaled, likewise."
  [^FileChannel in ^OutputStream mix ^OutputStream full info buckets lanes]
  (let [buckets (long buckets)
        lanes (long lanes)
        kind (long (:kind info))
        channels (long (:channels info))
        block-align (long (:block-align info))
        data-offset (long (:data-offset info))
        frames (long (:frames info))
        per (/ (double frames) (double buckets))
        window-frames (max 1 (quot (long window-samples) channels))
        raw (doto (ByteBuffer/allocate (* window-frames block-align)) (.order ByteOrder/LITTLE_ENDIAN))
        float? (= kind -32)
        k (double (scale kind))
        samples (if float?
                  (float-array (* window-frames channels))
                  (int-array (* window-frames channels)))
        shorts (when (= kind 16) (short-array (* window-frames channels)))
        mono (doto (ByteBuffer/allocate (* 4 (long block-buckets))) (.order ByteOrder/LITTLE_ENDIAN))
        lane-bufs (vec (repeatedly lanes #(doto (ByteBuffer/allocate (* 4 (long block-buckets)))
                                            (.order ByteOrder/LITTLE_ENDIAN))))
        ;; Each lane's largest absolute sample in the bucket so far, and the
        ;; largest absolute sum of a frame: integers for integer PCM.
        ^longs lane-ints (long-array (max 1 lanes))
        ^longs most-int (long-array 1)
        ^doubles lane-doubles (double-array (max 1 lanes))
        ^doubles most-double (double-array 1)
        ;; What `run-peak` reads: the first and last sample, channels, lanes.
        ^longs run (doto (long-array 4) (aset 2 channels) (aset 3 lanes))
        ;; The frames in the window, [w-start w-end).
        ^longs window (long-array 2)
        fill! (fn [^long f]
                (let [n (min window-frames (- frames f))]
                  (.clear raw)
                  (.limit raw (int (* n block-align)))
                  (loop []
                    (when (.hasRemaining raw)
                      (let [got (.read in raw (+ data-offset (* f block-align) (.position raw)))]
                        (when (neg? got)
                          (throw (ex-info "The recording ended before its data did." {})))
                        (recur))))
                  (decode! kind raw samples shorts (* n channels))
                  (aset window 0 f)
                  (aset window 1 (+ f n))))
        flush! (fn []
                 (.flip mono)
                 (put! mix mono)
                 (when full (put! full mono))
                 (.clear mono)
                 (dotimes [c lanes]
                   (let [^ByteBuffer lane (nth lane-bufs c)]
                     (.flip lane)
                     (put! full lane)
                     (.clear lane))))]
    ;; Every loop below but the outermost is a statement, with what it
    ;; finds kept in arrays: a loop whose value is used is compiled as a
    ;; function of its own, boxing that value.
    (loop [i 0 slice-from 0]
      (if (< i buckets)
        (let [start (long (Math/floor (* (double i) per)))
              end (min frames (max (inc start) (long (Math/floor (* (double (inc i)) per)))))]
          (aset most-int 0 0)
          (aset most-double 0 0.0)
          (loop [f start]
            (when (< f end)
              (when (or (< f (aget window 0)) (>= f (aget window 1)))
                (fill! f))
              ;; The frames of this bucket that are in the window.
              (let [w-start (aget window 0)
                    to (min end (aget window 1))]
                (aset run 0 (* (- f w-start) channels))
                (aset run 1 (* (- to w-start) channels))
                (if float?
                  (aset most-double 0 (run-peak-float samples lane-doubles run (aget most-double 0)))
                  (aset most-int 0 (run-peak-int samples lane-ints run (aget most-int 0))))
                (recur to))))
          (.putFloat mono (unchecked-float
                           (if float?
                             (/ (aget most-double 0) channels)
                             (/ (* (double (aget most-int 0)) k) channels))))
          (dotimes [c lanes]
            (.putFloat ^ByteBuffer (nth lane-bufs c)
                       (unchecked-float (if float?
                                          (aget lane-doubles c)
                                          (* (double (aget lane-ints c)) k))))
            (aset lane-ints c 0)
            (aset lane-doubles c 0.0))
          (let [i (inc i)]
            (if (= (- i slice-from) (long block-buckets))
              (do (flush!) (recur i i))
              (recur i slice-from))))
        (when (> i slice-from) (flush!))))))

;; ------------------------------------------------------------------
;; The file beside the recording
;; ------------------------------------------------------------------

(defn envelopes-dir
  "Where envelopes live: a directory of their own inside the media directory,
  so nothing that lists recordings there ever takes one for a recording."
  ^File [media-dir]
  (io/file media-dir "envelopes"))

(defn envelope-file
  "`doc-id`'s envelope file, the averaged peaks alone or with `lanes?` with
  each channel's, whether or not there is one."
  ^File [media-dir doc-id lanes?]
  (io/file (envelopes-dir media-dir) (str doc-id (if lanes? ".lanes.gz" ".mix.gz"))))

(defn delete!
  "Remove `doc-id`'s envelope files, if it has any. Never throws."
  [media-dir doc-id]
  (doseq [lanes? [false true]]
    (try
      (Files/deleteIfExists (.toPath (envelope-file media-dir doc-id lanes?)))
      (catch Exception e
        (log/warn e "Could not delete the waveform envelope of" doc-id)))))

(defn compute!
  "Write the envelope of `recording`, the file just stored as `doc-id`'s, or
  remove the one there when `recording` is no PCM WAV it can be read from.
  Written to a temporary file and moved into place. Returns true when an
  envelope was written. Never throws: a recording without an envelope is
  read by the client as it always was."
  [media-dir doc-id ^File recording]
  (let [dir (envelopes-dir media-dir)
        staged (volatile! [])
        streams (volatile! [])
        stage! (fn [lanes?]
                 (let [path (Files/createTempFile (.toPath dir) (str doc-id ".") ".tmp"
                                                  (make-array FileAttribute 0))
                       w (gzip-out (BufferedOutputStream. (FileOutputStream. (.toFile path)) 65536))]
                   (vswap! staged conj [path (envelope-file media-dir doc-id lanes?)])
                   (vswap! streams conj w)
                   w))]
    (try
      (let [last-modified (.lastModified recording)
            size (.length recording)]
        (with-open [in (FileChannel/open (.toPath recording) (into-array OpenOption [StandardOpenOption/READ]))]
          (if-let [info (readable (wav-info in size))]
            (let [buckets (bucket-count (:frames info) (:sample-rate info))
                  channels (long (:channels info))
                  lanes (if (> channels 1) channels 0)
                  _ (.mkdirs dir)
                  mix (stage! false)
                  full (when (pos? lanes) (stage! true))]
              (put! (:out mix) (header channels 0 buckets last-modified size))
              (when full (put! (:out full) (header channels lanes buckets last-modified size)))
              (write-envelope! in (:out mix) (:out full) info buckets lanes)
              (doseq [w @streams] ((:finish! w)))
              (vreset! streams [])
              ;; A recording of one channel has no lanes file: one left by a
              ;; recording of more goes.
              (when-not full (delete! media-dir doc-id))
              (doseq [[path ^File target] @staged]
                (Files/move path (.toPath target)
                            (into-array StandardCopyOption [StandardCopyOption/REPLACE_EXISTING
                                                            StandardCopyOption/ATOMIC_MOVE])))
              (vreset! staged [])
              true)
            (do (delete! media-dir doc-id)
                false))))
      (catch Exception e
        (log/warn e "Could not compute the waveform envelope of" doc-id)
        (delete! media-dir doc-id)
        false)
      (finally
        (doseq [w @streams] ((:abandon! w)))
        (doseq [[path] @staged]
          (try (Files/deleteIfExists path) (catch Exception _ nil)))))))

(defn read-header
  "The header of the gzipped envelope file `f`, with `:length` its size
  gzipped and `:raw-length` its size as the envelope, or nil when it is
  missing, not this format and version, or its gzip trailer gives another
  size than the header's (a file cut short)."
  [^File f]
  (when (.isFile f)
    (try
      (let [length (.length f)
            ^bytes b (with-open [in (GZIPInputStream. (io/input-stream f))]
                       (.readNBytes in (int header-bytes)))
            ^bytes tail (with-open [ch (FileChannel/open (.toPath f) (into-array OpenOption [StandardOpenOption/READ]))]
                          (read-at ch length (- length 4) 4))]
        (when (and (= header-bytes (alength b))
                   (= 4 (alength tail))
                   (= magic (ascii b 0))
                   (= format-version (u16 b 4)))
          (let [buf (doto (ByteBuffer/wrap b) (.order ByteOrder/LITTLE_ENDIAN))
                channels (u16 b 6)
                lanes (u16 b 8)
                buckets (u32 b 12)
                raw-length (+ header-bytes (* 4 buckets (inc lanes)))]
            ;; The trailer's size is the envelope's modulo 2^32.
            (when (= (u32 tail 0) (bit-and raw-length 0xFFFFFFFF))
              {:channels channels
               :lanes lanes
               :buckets buckets
               :media-version (str (.getLong buf 16) "-" (.getLong buf 24))
               :length length
               :raw-length raw-length}))))
      (catch Exception e
        (log/warn e "Could not read a waveform envelope's header:" (.getPath f))
        nil))))

(defn served
  "What to serve for `doc-id`'s envelope while its recording is the one
  `media-version` names: `{:file :length :raw-length}`, the gzipped file
  without lanes, or with `lanes?` the one with them for a recording of more
  than one channel, or nil when there is no envelope of that recording."
  [media-dir doc-id media-version lanes?]
  (let [mix (envelope-file media-dir doc-id false)]
    (when-let [head (read-header mix)]
      (when (and media-version (= media-version (:media-version head)))
        (if (and lanes? (> (long (:channels head)) 1))
          (let [f (envelope-file media-dir doc-id true)
                full (read-header f)]
            (when (and full (= media-version (:media-version full)))
              (assoc (select-keys full [:length :raw-length]) :file f)))
          (assoc (select-keys head [:length :raw-length]) :file mix))))))

(defn open-raw
  "The envelope in the gzipped file `f`, as a stream of its bytes."
  ^InputStream [^File f]
  (GZIPInputStream. (io/input-stream f) 65536))

(defn sweep-orphans!
  "Delete every file in the envelopes directory whose document `live?` does
  not hold, named by the id its name starts with, and every staged `.tmp`
  file, which a crash or a killed backfill can leave behind for a live
  document. It runs at startup and shutdown only, when nothing is staging one.
  Returns how many went."
  [media-dir live?]
  (let [dir (envelopes-dir media-dir)]
    (reduce (fn [n ^File f]
              (let [name (.getName f)
                    id (try (java.util.UUID/fromString (subs name 0 (min 36 (count name))))
                            (catch Exception _ nil))]
                (if (and (.isFile f)
                         (or (.endsWith name ".tmp") (not (and id (live? id))))
                         (.delete f))
                  (inc n)
                  n)))
            0
            (or (seq (.listFiles dir)) []))))
