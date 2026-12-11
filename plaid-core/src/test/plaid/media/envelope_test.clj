(ns plaid.media.envelope-test
  "The waveform envelope core keeps beside a PCM WAV recording
  (`plaid.media.envelope`). The files in `envelope/` are small WAVs of every
  coding and header the browser reads, and some it does not, each with the
  `.peaks` file plaid-igt's peaksOfPcmWav gives for it, checked to the bit
  against the browser's code when they were made. plaid-igt's
  serverEnvelope.test.js reads the same files, so a change on either side
  that is not made on the other fails a test."
  (:require [clojure.java.io :as io]
            [clojure.test :refer [deftest is testing]]
            [plaid.media.envelope :as envelope]
            [plaid.test-helpers :refer [delete-tree!]])
  (:import [java.io File]
           [java.nio ByteBuffer ByteOrder]
           [java.nio.file Files]
           [java.nio.file.attribute FileAttribute]
           [java.util Arrays UUID]))

(def ^:private fixtures (io/file "src/test/plaid/media/envelope"))

(def ^:private read-by-the-browser
  ["pcm8-mono" "pcm16-mono" "pcm16-stereo" "pcm24-stereo" "pcm32-mono"
   "pcm16-3ch" "pcm16-6ch" "ext-pcm16-stereo" "ext-float-stereo"
   "float32-mono" "float32-specials" "chunks-before-data" "data-size-0"
   "data-size-ffffffff" "truncated-mid-frame" "ten-ms" "rate-500" "off-ms"])

(def ^:private not-read
  ["adpcm.wav" "float64.wav" "pcm12.wav" "bad-block-align.wav" "no-data.wav"
   "not-a-wav.mp3" "no-frames.wav"])

(defn- bytes-of ^bytes [^File f] (Files/readAllBytes (.toPath f)))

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
            (let [got (bytes-of (envelope/envelope-file dir id))
                  want (bytes-of (io/file fixtures (str name ".peaks")))]
              (is (= (alength want) (alength got)))
              (testing "the header but for the recording's version, and every peak"
                (is (Arrays/equals (Arrays/copyOfRange want 0 16) (Arrays/copyOfRange got 0 16)))
                (is (Arrays/equals (Arrays/copyOfRange want 32 (alength want))
                                   (Arrays/copyOfRange got 32 (alength got)))))
              (testing "the version is the recording's last-modified time and size"
                (is (= [(.lastModified wav) (.length wav)] (header-longs got)))))))))))

(deftest a-recording-the-browser-does-not-read-gets-none
  (with-dir*
    (fn [dir]
      (doseq [name not-read]
        (testing name
          (let [id (str (UUID/randomUUID))]
            (testing "and loses the one a recording before it had"
              (is (true? (envelope/compute! dir id (io/file fixtures "pcm16-mono.wav"))))
              (is (.exists (envelope/envelope-file dir id))))
            (is (false? (envelope/compute! dir id (io/file fixtures name))))
            (is (not (.exists (envelope/envelope-file dir id))))))))))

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
        (let [head (envelope/read-header (envelope/envelope-file dir id))]
          (is (= {:channels 2 :lanes 2 :media-version version} (select-keys head [:channels :lanes :media-version])))
          (testing "served while the recording is that one"
            (is (= (+ 32 (* 4 (:buckets head))) (:length (envelope/served dir id version false))))
            (is (= (:length head) (:length (envelope/served dir id version true)))))
          (testing "never for another recording"
            (is (nil? (envelope/served dir id "1-2" false)))
            (is (nil? (envelope/served dir id nil false)))))
        (testing "a file cut short or of another version is no envelope"
          (let [f (envelope/envelope-file dir id)
                b (bytes-of f)]
            (io/copy (Arrays/copyOfRange b 0 (dec (alength b))) f)
            (is (nil? (envelope/read-header f)))
            (aset-byte b 4 2)
            (io/copy b f)
            (is (nil? (envelope/read-header f)))))))))

(deftest orphans-are-swept
  (with-dir*
    (fn [dir]
      (let [live (UUID/randomUUID)
            dead (UUID/randomUUID)
            wav (io/file fixtures "pcm8-mono.wav")]
        (envelope/compute! dir (str live) wav)
        (envelope/compute! dir (str dead) wav)
        (spit (io/file (envelope/envelopes-dir dir) (str dead ".7.tmp")) "staged")
        (spit (io/file (envelope/envelopes-dir dir) "stray") "?")
        (is (= 3 (envelope/sweep-orphans! dir #(= live %))))
        (is (= [(str live ".peaks")] (vec (.list (envelope/envelopes-dir dir)))))))))
