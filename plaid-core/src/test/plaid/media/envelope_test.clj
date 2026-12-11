(ns plaid.media.envelope-test
  "The waveform envelope core keeps beside a PCM WAV recording
  (`plaid.media.envelope`). The files in `envelope/` are small WAVs of every
  coding and header the browser reads, and some it does not, each with the
  envelope plaid-igt's peaksOfPcmWav gives for it as a `.peaks` file (the
  envelope with lanes, not gzipped). plaid-igt's serverEnvelope.test.js
  checks each against the browser's code for its WAV, so a change on either
  side that is not made on the other fails a test."
  (:require [clojure.java.io :as io]
            [clojure.test :refer [deftest is testing]]
            [plaid.media.envelope :as envelope]
            [plaid.test-helpers :refer [delete-tree!]])
  (:import [java.io ByteArrayOutputStream File]
           [java.util.zip GZIPInputStream]
           [java.nio ByteBuffer ByteOrder]
           [java.nio.file Files]
           [java.nio.file.attribute FileAttribute]
           [java.util Arrays UUID]))

(def ^:private fixtures (io/file "src/test/plaid/media/envelope"))

(def ^:private read-by-the-browser
  ["pcm8-mono" "pcm16-mono" "pcm16-stereo" "pcm24-stereo" "pcm32-mono"
   "pcm16-3ch" "pcm16-6ch" "ext-pcm16-stereo" "ext-float-stereo"
   "float32-mono" "float32-specials" "chunks-before-data" "data-size-0"
   "data-size-ffffffff" "truncated-mid-frame" "ten-ms" "rate-500" "off-ms"
   "blocks-3ch"])

(def ^:private not-read
  ["adpcm.wav" "float64.wav" "pcm12.wav" "bad-block-align.wav" "no-data.wav"
   "not-a-wav.mp3" "no-frames.wav"])

(defn- bytes-of ^bytes [^File f] (Files/readAllBytes (.toPath f)))

(defn- gunzip ^bytes [^File f]
  (with-open [in (GZIPInputStream. (io/input-stream f))]
    (.readAllBytes in)))

(defn- mix-of
  "The envelope without lanes that `full` (with them) holds: its header with
  lanes 0, and the averaged peaks of each block."
  ^bytes [^bytes full]
  (let [buf (doto (ByteBuffer/wrap full) (.order ByteOrder/LITTLE_ENDIAN))
        lanes (.getShort buf 8)
        buckets (.getInt buf 12)
        out (ByteArrayOutputStream.)
        head (Arrays/copyOf full 32)]
    (aset-byte head 8 0)
    (aset-byte head 9 0)
    (.write out head)
    (loop [from 0 at 32]
      (when (< from buckets)
        (let [n (min 2000 (- buckets from))]
          (.write out full at (* 4 n))
          (recur (+ from n) (+ at (* 4 n (inc lanes)))))))
    (.toByteArray out)))

(defn- with-dir* [f]
  (let [dir (.toFile (Files/createTempDirectory "plaid-envelope-" (make-array FileAttribute 0)))]
    (try (f dir) (finally (delete-tree! (.toPath dir))))))

(defn- header-longs [^bytes b]
  (let [buf (doto (ByteBuffer/wrap b) (.order ByteOrder/LITTLE_ENDIAN))]
    [(.getLong buf 16) (.getLong buf 24)]))

(deftest every-envelope-is-the-browsers-to-the-bit
  (with-dir*
    (fn [dir]
      (doseq [name read-by-the-browser]
        (testing name
          (let [wav (io/file fixtures (str name ".wav"))
                id (str (UUID/randomUUID))]
            (is (true? (envelope/compute! dir id wav)))
            (let [want (bytes-of (io/file fixtures (str name ".peaks")))
                  lanes? (pos? (aget want 8))
                  lanes-file (envelope/envelope-file dir id true)]
              (is (= lanes? (.exists lanes-file)) "a lanes file only for more than one channel")
              (doseq [[what got want] (cond-> [["without lanes" (gunzip (envelope/envelope-file dir id false))
                                                (mix-of want)]]
                                        lanes? (conj ["with lanes" (gunzip lanes-file) want]))]
                (testing what
                  (is (= (alength ^bytes want) (alength ^bytes got)))
                  (testing "the header but for the recording's version, and every peak"
                    (is (Arrays/equals (Arrays/copyOfRange ^bytes want 0 16) (Arrays/copyOfRange ^bytes got 0 16)))
                    (is (Arrays/equals (Arrays/copyOfRange ^bytes want 32 (alength ^bytes want))
                                       (Arrays/copyOfRange ^bytes got 32 (alength ^bytes got)))))
                  (testing "the version is the recording's last-modified time and size"
                    (is (= [(.lastModified wav) (.length wav)] (header-longs got)))))))))))))

(deftest the-gzip-is-the-same-bytes-every-time
  (with-dir*
    (fn [dir]
      (let [wav (io/file fixtures "blocks-3ch.wav")
            a (str (UUID/randomUUID))
            b (str (UUID/randomUUID))]
        (envelope/compute! dir a wav)
        (envelope/compute! dir b wav)
        (doseq [lanes? [false true]]
          (let [got (bytes-of (envelope/envelope-file dir a lanes?))]
            (is (Arrays/equals got (bytes-of (envelope/envelope-file dir b lanes?))))
            (testing "a member with no name, no time and OS 0"
              (is (= [0x1f 0x8b 8 0 0 0 0 0 0 0] (map #(bit-and % 0xFF) (take 10 got)))))))))))

(deftest a-recording-the-browser-does-not-read-gets-none
  (with-dir*
    (fn [dir]
      (doseq [name not-read]
        (testing name
          (let [id (str (UUID/randomUUID))]
            (testing "and loses the one a recording before it had"
              (is (true? (envelope/compute! dir id (io/file fixtures "pcm16-mono.wav"))))
              (is (.exists (envelope/envelope-file dir id false))))
            (is (false? (envelope/compute! dir id (io/file fixtures name))))
            (is (not (.exists (envelope/envelope-file dir id false))))))))))

(deftest a-recording-of-one-channel-leaves-no-lanes-behind
  (with-dir*
    (fn [dir]
      (let [id (str (UUID/randomUUID))]
        (envelope/compute! dir id (io/file fixtures "pcm16-stereo.wav"))
        (is (.exists (envelope/envelope-file dir id true)))
        (envelope/compute! dir id (io/file fixtures "pcm16-mono.wav"))
        (is (.exists (envelope/envelope-file dir id false)))
        (is (not (.exists (envelope/envelope-file dir id true))))))))

(deftest a-missing-recording-is-no-error
  (with-dir*
    (fn [dir]
      (is (false? (envelope/compute! dir "x" (io/file dir "gone.wav"))))
      (testing "and leaves nothing staged"
        (is (empty? (.list (envelope/envelopes-dir dir))))))))

(deftest the-header-names-the-recording
  (with-dir*
    (fn [dir]
      (let [wav (io/file fixtures "pcm16-stereo.wav")
            id (str (UUID/randomUUID))
            version (str (.lastModified wav) "-" (.length wav))]
        (envelope/compute! dir id wav)
        (let [mix (envelope/envelope-file dir id false)
              full (envelope/envelope-file dir id true)
              head (envelope/read-header mix)]
          (is (= {:channels 2 :lanes 0 :media-version version :raw-length (+ 32 (* 4 (:buckets head)))
                  :length (.length mix)}
                 (select-keys head [:channels :lanes :media-version :raw-length :length])))
          (is (= {:channels 2 :lanes 2} (select-keys (envelope/read-header full) [:channels :lanes])))
          (testing "served while the recording is that one"
            (is (= mix (:file (envelope/served dir id version false))))
            (is (= full (:file (envelope/served dir id version true))))
            (is (= (+ 32 (* 4 3 (:buckets head))) (:raw-length (envelope/served dir id version true)))))
          (testing "never for another recording"
            (is (nil? (envelope/served dir id "1-2" false)))
            (is (nil? (envelope/served dir id nil false)))))
        (testing "a file cut short is no envelope"
          (let [f (envelope/envelope-file dir id true)
                b (bytes-of f)]
            (io/copy (Arrays/copyOfRange b 0 (- (alength b) 9)) f)
            (is (nil? (envelope/read-header f)))
            (is (nil? (envelope/served dir id version true)))))))))

(deftest a-recording-of-one-channel-is-served-without-lanes-when-they-are-asked-for
  (with-dir*
    (fn [dir]
      (let [wav (io/file fixtures "pcm16-mono.wav")
            id (str (UUID/randomUUID))
            version (str (.lastModified wav) "-" (.length wav))]
        (envelope/compute! dir id wav)
        (is (= (envelope/envelope-file dir id false) (:file (envelope/served dir id version true))))))))

(deftest orphans-are-swept
  (with-dir*
    (fn [dir]
      (let [live (UUID/randomUUID)
            dead (UUID/randomUUID)
            wav (io/file fixtures "pcm8-mono.wav")]
        (envelope/compute! dir (str live) wav)
        (envelope/compute! dir (str dead) (io/file fixtures "pcm16-stereo.wav"))
        (spit (io/file (envelope/envelopes-dir dir) (str dead ".7.tmp")) "staged")
        (spit (io/file (envelope/envelopes-dir dir) "stray") "?")
        (spit (io/file (envelope/envelopes-dir dir) (str live ".8.tmp")) "")
        (spit (io/file (envelope/envelopes-dir dir) (str live ".backfill-12-0.tmp")) "")
        (is (= 6 (envelope/sweep-orphans! dir #(= live %))))
        (is (= [(str live ".mix.gz")] (vec (.list (envelope/envelopes-dir dir)))))))))
