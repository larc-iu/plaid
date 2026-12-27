(ns plaid.media.storage-test
  "The bytes of files on disk, and what is said of a file by looking at it.
  What a crash leaves behind is `plaid.media.file-sweep-test`'s."
  (:require [clojure.test :refer [deftest is testing]]
            [plaid.media.storage :as media]
            [plaid.sql.common :as psc]
            [plaid.test-helpers :refer [staged-names with-temp-media]])
  (:import [java.io File]))

(deftest staged-bytes-are-put-in-place-whole
  (with-temp-media
    (fn []
      (let [source (doto (File/createTempFile "plaid-stage-" ".tmp") (.deleteOnExit) (spit "abc"))
            id (psc/new-uuid)
            staged (media/stage! source)]
        (is (= 3 (:size staged)))
        (is (= "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" (:sha256 staged)))
        (is (not (.exists (media/bytes-of id))) "nothing is in place yet")
        (media/put-in-place! staged id)
        (is (= "abc" (slurp (media/bytes-of id))))
        (is (empty? (staged-names)))
        (testing "unstaging what is in place does nothing"
          (media/unstage! staged)
          (is (.exists (media/bytes-of id))))
        (testing "bytes there are never overwritten"
          (spit source "others")
          (let [again (media/stage! source)
                refusal (try (media/put-in-place! again id) nil
                             (catch clojure.lang.ExceptionInfo e (ex-data e)))]
            (is (= 409 (:code refusal)))
            (is (true? (get-in refusal [:plaid/body :deleted])))
            (is (= "abc" (slurp (media/bytes-of id))))
            (media/unstage! again)
            (is (empty? (staged-names)))))
        (testing "nothing to delete is no failure"
          (is (true? (media/delete-bytes! id)))
          (is (true? (media/delete-bytes! id)))
          (is (nil? (media/bytes-version id))))))))

(deftest a-stored-type-reads-back-as-the-type-it-is-served-with
  (doseq [[ext served] media/served-types]
    (testing ext
      (is (= served (media/recording-type served)))
      (is (= served (media/served-content-type (media/get-extension-from-content-type served)))))))

(deftest canonicalize-content-type-maps-browser-hostile-mimes
  ;; Tika reports WAV as "audio/vnd.wave", which browser <audio>/<video>
  ;; elements refuse to play (canPlayType => ""). Serving/storing must
  ;; normalize it (and a few siblings) to the canonical playable spelling,
  ;; case-insensitively and after stripping parameters, while passing
  ;; already-canonical and unknown types through untouched.
  (is (= "audio/wav" (media/canonicalize-content-type "audio/vnd.wave")))
  (is (= "audio/wav" (media/canonicalize-content-type "audio/wave")))
  (is (= "audio/wav" (media/canonicalize-content-type "audio/x-wav")))
  (is (= "audio/wav" (media/canonicalize-content-type "AUDIO/VND.WAVE; charset=binary")))
  (is (= "audio/ogg" (media/canonicalize-content-type "audio/vorbis")))
  (is (= "audio/flac" (media/canonicalize-content-type "audio/x-flac")))
  (is (= "audio/mpeg" (media/canonicalize-content-type "audio/mpeg")))
  (is (= "video/mp4" (media/canonicalize-content-type "video/mp4")))
  (is (nil? (media/canonicalize-content-type nil)))
  ;; The canonical WAV type must also map to a sane on-disk extension.
  (is (= "wav" (media/get-extension-from-content-type "audio/wav"))))
