(ns plaid.rest-api.v1.job-lifecycle-test
  "A job's life: start and its refusals, one active job per project, the claim
  order across projects with one slot server-wide, the lease and its
  takeover, every cancel path, every finish transition, decisions, `ahead`,
  and what a project or document delete leaves (CONTRACT 3, SPEC 1 and 12)."
  (:require [clojure.string :as str]
            [clojure.test :refer [deftest is testing use-fixtures]]
            [plaid.fixtures :as fix :refer [with-db with-mount-states with-clean-db
                                            with-rest-handler with-admin with-test-users
                                            admin-request]]
            [plaid.rest-api.v1.job-helpers :as jh :refer [call start! job-id claim! heartbeat! finish! lapse!]]
            [plaid.server.project-removal :as removal]
            [plaid.sql.common :as psc]
            [plaid.sql.job :as job]
            [plaid.test-helpers :as h]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

(defn- get-job [j] (:body (call admin-request :get (str "/api/v1/jobs/" j))))

;; ------------------------------------------------------------------
;; Start
;; ------------------------------------------------------------------

(deftest a-started-job-waits-with-its-documents-in-order
  (let [{:keys [p d1 d2 st]} (jh/world!)
        resp (start! st p {:instructions "Gloss kin terms as in the guide."})
        j (:body resp)]
    (is (= 201 (:status resp)))
    (is (= "waiting" (:job/state j)))
    (is (= "Gloss kin terms as in the guide." (:job/instructions j)))
    (is (not (contains? j :job/tasks)) "a job has no task types")
    (is (= "starter@example.com" (:job/started-by j)))
    (is (= "starter" (:job/started-by-name j)))
    (is (= 120 (:job/lease-s j)))
    (is (= 0 (:job/ahead j)))
    (is (nil? (:job/report j)))
    (is (= [d2 d1] (mapv :document-id (:job/documents j))) "every document, by name")
    (is (= ["a doc" "b doc"] (mapv :name (:job/documents j))))
    (is (= [0 1] (mapv :position (:job/documents j))))
    (is (every? #(= "waiting" (:state %)) (:job/documents j)))
    (is (= {} (:counts (first (:job/documents j)))))
    (is (= [] (:skipped (first (:job/documents j)))))
    (testing "documents named keep their order"
      (fix/assert-ok (call admin-request :post (str "/api/v1/jobs/" (:job/id j) "/cancel")))
      (let [j2 (:body (start! st p {:documents [d1 d2 d1]}))]
        (is (= [d1 d2] (mapv :document-id (:job/documents j2))) "each once")))))

(deftest a-job-for-all-documents-takes-them-in-number-order
  (let [{:keys [st]} (jh/world!)
        p (str (h/create-test-project admin-request "Numbered"))
        names ["Text 10" "(10) c" "Text 2" "(2) b" "(1) a"]
        ids (zipmap names (map #(str (h/create-test-document admin-request p %)) names))
        _ (jh/grant! p "writers" "starter@example.com")
        j (:body (start! st p))]
    (is (= ["(1) a" "(2) b" "(10) c" "Text 2" "Text 10"] (mapv :name (:job/documents j)))
        "a run of digits counts as its number")
    (is (= (mapv ids ["(1) a" "(2) b" "(10) c" "Text 2" "Text 10"]) (mapv :document-id (:job/documents j))))
    (is (= [0 1 2 3 4] (mapv :position (:job/documents j))))
    (testing "documents named keep the order they were named in"
      (fix/assert-ok (call admin-request :post (str "/api/v1/jobs/" (:job/id j) "/cancel")))
      (let [named ["Text 10" "(1) a" "(10) c" "Text 2"]
            j2 (:body (start! st p {:documents (mapv ids named)}))]
        (is (= named (mapv :name (:job/documents j2))))))))

(deftest start-refusals
  (let [{:keys [p st]} (jh/world!)
        empty-project (str (h/create-test-project admin-request "Empty"))
        refused (fn [project body]
                  (let [r (start! admin-request project body)]
                    (is (= 400 (:status r)))
                    (-> r :body :error)))]
    (is (= "Unknown app: ud." (refused p {:app "ud"})))
    (is (= "instructions: say what the job is to do." (refused p {:instructions nil})))
    (is (= "instructions: say what the job is to do." (refused p {:instructions "  \n "})))
    (is (= "documents: 2 are not documents of this project."
           (refused p {:documents ["0197d1a0-0000-7000-8000-0000000000f1" "0197d1a0-0000-7000-8000-0000000000f2"]})))
    (is (= "The instructions are 2,412 characters. A job's instructions are at most 2,000."
           (refused p {:instructions (apply str (repeat 2412 "é"))})))
    (is (= "documents: give at least one document, or leave them out for all." (refused p {:documents []})))
    (is (= "This project has no documents." (refused empty-project {})))
    (testing "2,000 characters of instructions are taken"
      (is (= 201 (:status (start! st p {:instructions (apply str (repeat 2000 "x"))})))))))

;; A job's setup: a JSON object the app sends at the start, kept as sent and
;; returned on every read. Core knows none of its keys (SU).
(def ^:private a-setup
  {:fills [{:id "segmentation" :name "Morphemes"} {:id "L1" :name "Case"}]
   :text false
   :conversation "0197d1a0-2222-7000-8000-000000000001"})

(def ^:private a-setup-read
  {"fills" [{"id" "segmentation" "name" "Morphemes"} {"id" "L1" "name" "Case"}]
   "text" false
   "conversation" "0197d1a0-2222-7000-8000-000000000001"})

(deftest a-setup-is-kept-as-sent-and-on-every-read
  (let [{:keys [p d1 st]} (jh/world!)
        resp (start! st p {:setup a-setup})
        j (job-id resp)
        active #(:body (call st :get (str "/api/v1/projects/" p "/jobs/active")))
        entry #(-> (call st :get (str "/api/v1/projects/" p "/jobs")) :body :entries first)]
    (is (= 201 (:status resp)))
    (is (= a-setup-read (:job/setup (:body resp))) "the start's answer")
    (is (= a-setup-read (:job/setup (get-job j))) "get")
    (is (= a-setup-read (:job/setup (active))) "active")
    (is (= a-setup-read (:job/setup (entry))) "a list entry")
    (is (= a-setup-read (-> (claim! jh/worker-a) :body :job :job/setup)) "the claim")
    (testing "no later call changes it"
      (fix/assert-ok (heartbeat! j jh/worker-a {:setup {:text true}}))
      (fix/assert-ok (call admin-request :put (str "/api/v1/jobs/" j "/documents/" d1)
                           {:worker-id jh/worker-a :state "working" :setup {:text true}}))
      (fix/assert-ok (finish! j jh/worker-a "done" {:setup {:text true}}))
      (is (= 409 (:status (start! st p {:id j :setup {:text true}}))) "a second start under its id")
      (is (= a-setup-read (:job/setup (get-job j)))))
    (testing "its keys and values are not recased or read"
      (let [odd {"camelCase" 1 "kebab-case" [true nil] "snake_case" {"a/b" "x"} "" "é"}
            k (job-id (start! st p {:setup odd}))]
        (is (= odd (:job/setup (get-job k))))
        (is (= {"camelCase" 1 "kebab-case" [true nil] "snake_case" {"a/b" "x"} "" "é"}
               (psc/read-metadata-value (:setup (jh/job-row k)))) "stored as sent")))
    (testing "an empty object is a setup"
      (fix/assert-ok (call admin-request :post (str "/api/v1/jobs/" (:job/id (active)) "/cancel")))
      (is (= {} (:job/setup (:body (start! st p {:setup {}}))))))))

(deftest a-job-with-no-setup-reads-with-none
  (let [{:keys [p st]} (jh/world!)]
    (doseq [body [{} {:setup nil}]]
      (testing (pr-str body)
        (let [j (job-id (start! st p body))]
          (is (nil? (:setup (jh/job-row j))))
          (is (not (contains? (get-job j) :job/setup)) "get")
          (is (not (contains? (:body (call st :get (str "/api/v1/projects/" p "/jobs/active"))) :job/setup)) "active")
          (is (not (contains? (-> (call st :get (str "/api/v1/projects/" p "/jobs")) :body :entries first) :job/setup))
              "a list entry")
          (fix/assert-ok (call admin-request :post (str "/api/v1/jobs/" j "/cancel"))))))))

(deftest setup-refusals
  (let [{:keys [p st]} (jh/world!)
        refused (fn [setup]
                  (let [r (start! st p {:setup setup})]
                    (is (= 400 (:status r)) (pr-str setup))
                    (-> r :body :error)))
        ;; {"n":"..."} is 8 characters around the string
        of-length (fn [n letter] {:n (apply str (repeat (- n 8) letter))})]
    (doseq [v ["fills" 3 true [{:id "L1"}] []]]
      (is (= "setup: give a JSON object." (refused v))))
    (is (= "The setup is 4,013 characters as JSON. A job's setup is at most 4,000."
           (refused (of-length 4013 "é"))) "counted in characters, each as itself")
    (is (= 204 (:status (call st :get (str "/api/v1/projects/" p "/jobs/active")))))
    (testing "4,000 characters are taken"
      (is (= 201 (:status (start! st p {:setup (of-length 4000 "é")})))))))

(deftest at-most-five-hundred-documents
  (let [p (str (h/create-test-project admin-request "Big"))]
    (doseq [i (range 501)]
      (h/create-test-document admin-request p (str "d" i)))
    (let [r (start! admin-request p)]
      (is (= 400 (:status r)))
      (is (= "A job takes at most 500 documents. This one names 501." (-> r :body :error))))))

(deftest one-active-job-per-project
  (let [{:keys [p q st w]} (jh/world!)
        first-job (job-id (start! st p))
        r (start! w p)]
    (is (= 409 (:status r)))
    (is (= {:error "This project already has a job." :code "job-active" :job first-job} (:body r)))
    (is (= 201 (:status (start! admin-request q))) "another project is not held up")
    (testing "a claimed job is still the active one"
      (is (= 200 (:status (claim! jh/worker-a))))
      (is (= 409 (:status (start! w p)))))
    (testing "an ended one is not"
      (fix/assert-ok (finish! first-job jh/worker-a "done"))
      (is (= 201 (:status (start! w p)))))))

(deftest a-client-minted-id
  (let [{:keys [p q st]} (jh/world!)
        id "0197d1a0-1111-7000-8000-000000000001"]
    (is (= id (job-id (start! st p {:id id}))))
    (fix/assert-ok (call admin-request :post (str "/api/v1/jobs/" id "/cancel")))
    (let [r (start! admin-request q {:id id})]
      (is (= 409 (:status r)))
      (is (= "id-taken" (-> r :body :error))))))

(deftest the-list-is-newest-first-and-paged
  (let [{:keys [p st]} (jh/world!)
        ids (vec (for [_ (range 3)]
                   (let [j (job-id (start! st p))]
                     (fix/assert-ok (call admin-request :post (str "/api/v1/jobs/" j "/cancel")))
                     j)))
        page1 (:body (call st :get (str "/api/v1/projects/" p "/jobs?limit=2")))
        page2 (:body (call st :get (str "/api/v1/projects/" p "/jobs?limit=2&cursor=" (:next-cursor page1))))]
    (is (= (reverse ids) (mapv :job/id (concat (:entries page1) (:entries page2)))))
    (is (nil? (:next-cursor page2)))
    (is (not-any? #(contains? % :job/documents) (:entries page1)) "no documents in the list")
    (is (not-any? #(contains? % :job/report) (:entries page1)) "no report in the list")))

(deftest a-list-entry-counts-its-documents
  (let [{:keys [p d1 st]} (jh/world!)
        all (job-id (start! st p))
        _ (fix/assert-ok (call admin-request :post (str "/api/v1/jobs/" all "/cancel")))
        one (job-id (start! st p {:documents [d1]}))
        entries (:entries (:body (call st :get (str "/api/v1/projects/" p "/jobs"))))]
    (is (= [[one 1] [all 2]] (mapv (juxt :job/id :job/document-count) entries)))))

;; A worker that went silent: every read says the lease has lapsed, by the
;; server's clock, and writes nothing (REV-J-C-3).
(deftest every-read-says-whether-the-lease-has-lapsed
  (let [{:keys [p st]} (jh/world!)
        reads (fn [j]
                [(:job/lapsed (get-job j))
                 (:job/lapsed (:body (call st :get (str "/api/v1/projects/" p "/jobs/active"))))
                 (-> (call st :get (str "/api/v1/projects/" p "/jobs")) :body :entries first :job/lapsed)])
        j (job-id (start! st p))]
    (is (= [false false false] (reads j)) "waiting")
    (claim! jh/worker-a)
    (is (= [false false false] (reads j)) "running, the lease live")
    (lapse! j)
    (is (= [true true true] (reads j)) "running, the lease lapsed")
    (is (= "running" (:job/state (get-job j))) "a read settles nothing")
    (is (= "2020-01-01T00:00:00.000000000Z" (:job/heartbeat-at (get-job j))))
    (fix/assert-ok (heartbeat! j jh/worker-a))
    (fix/assert-ok (call st :post (str "/api/v1/jobs/" j "/cancel")))
    (is (= [false false false] (reads j)) "stopping, the lease live")
    (lapse! j)
    (is (= [true true true] (reads j)) "stopping, the lease lapsed")
    (is (= "stopping" (:job/state (get-job j))) "a read settles nothing")
    (fix/assert-ok (call st :post (str "/api/v1/jobs/" j "/cancel")))
    (is (= "cancelled" (:job/state (get-job j))) "a second Stop settles it at once")
    (is (false? (:job/lapsed (get-job j))) "an ended job is not lapsed")))

;; ------------------------------------------------------------------
;; Claim
;; ------------------------------------------------------------------

(deftest the-claim-takes-jobs-in-order-one-at-a-time
  (let [{:keys [p q st]} (jh/world!)
        jp (job-id (start! st p))
        jq (job-id (start! admin-request q))]
    (testing "a waiting job behind another says so"
      (is (= 0 (:job/ahead (get-job jp))))
      (is (= 1 (:job/ahead (get-job jq)))))
    (testing "no claim for an app with no job"
      (is (= 204 (:status (claim! jh/worker-a ["ud"])))))
    (let [r (claim! jh/worker-a)]
      (is (= 200 (:status r)))
      (is (= jp (-> r :body :job :job/id)) "the oldest first")
      (is (= "running" (-> r :body :job :job/state)))
      (is (= "m1" (-> r :body :job :job/model)))
      (is (some? (-> r :body :job :job/started-at)))
      (is (string? (-> r :body :token)))
      (is (= 30 (-> r :body :heartbeat-s)))
      (is (nil? (:job/ahead (get-job jp))) "a running job has no place in the queue")
      (is (= 1 (:job/ahead (get-job jq))) "the running one is still ahead"))
    (testing "one slot: no second job while the first holds its lease"
      (is (= 204 (:status (claim! jh/worker-b)))))
    (testing "the next is taken once the first ends"
      (fix/assert-ok (finish! jp jh/worker-a "done"))
      (is (= jq (-> (claim! jh/worker-b) :body :job :job/id))))
    (testing "the worker is seen, with its model"
      (let [w (:body (call admin-request :get "/api/v1/jobs/worker"))]
        (is (string? (:seen-at w)))
        (is (= "m1" (:model w)))))))

(deftest the-worker-says-what-it-runs
  (let [settings {:version "0.0.0+3fa9c2d1" :model-pool "reallms" :context-window 196608
                  :max-output-tokens 65536 :piece-output-tokens 0 :reasoning-effort "low" :apps ["igt"]}
        claim (fn [body] (call admin-request :post "/api/v1/jobs/claim"
                               (merge {:worker-id jh/worker-a :model "m1" :apps ["igt"]} body)))
        worker (fn [] (:body (call admin-request :get "/api/v1/jobs/worker")))]
    (is (nil? (:settings (worker))) "none before a worker asks")
    (is (= 204 (:status (claim {:settings settings}))))
    (is (= settings (:settings (worker))) "the last claim's settings, as sent")
    (testing "a heartbeat leaves them"
      (let [{:keys [p st]} (jh/world!)
            j (job-id (start! st p))]
        (is (= 200 (:status (claim {:settings settings}))))
        (fix/assert-ok (heartbeat! j jh/worker-a))
        (is (= settings (:settings (worker))))
        (fix/assert-ok (finish! j jh/worker-a "done"))))
    (testing "a claim without settings says none"
      (is (= 204 (:status (claim {}))))
      (is (nil? (:settings (worker)))))
    (testing "refused when not an object or too long, and nothing is kept"
      (is (= 204 (:status (claim {:settings settings}))))
      (let [r (claim {:settings ["igt"]})]
        (is (= 400 (:status r)))
        (is (= "settings: give a JSON object." (-> r :body :error))))
      (let [r (claim {:settings {:version (apply str (repeat 2100 "é"))}})]
        (is (= 400 (:status r)))
        (is (= "The settings are 2,114 characters as JSON. A worker's settings are at most 2,000."
               (-> r :body :error))))
      (is (= settings (:settings (worker)))))))

(deftest a-lapsed-lease-is-taken-over
  (let [{:keys [p st d1]} (jh/world!)
        j (job-id (start! st p))]
    (is (= 200 (:status (claim! jh/worker-a))))
    (lapse! j)
    (let [r (claim! jh/worker-b)]
      (is (= j (-> r :body :job :job/id)) "taken over")
      (is (= "running" (-> r :body :job :job/state))))
    (testing "the old worker's next write is refused"
      (doseq [r [(heartbeat! j jh/worker-a)
                 (call admin-request :put (str "/api/v1/jobs/" j "/documents/" d1)
                       {:worker-id jh/worker-a :state "done"})
                 (call admin-request :post (str "/api/v1/jobs/" j "/decisions")
                       {:worker-id jh/worker-a :decisions []})
                 (finish! j jh/worker-a "done")]]
        (is (= 409 (:status r)))
        (is (= {:error "Another worker holds this job." :code "job-taken"} (:body r)))))
    (is (= 200 (:status (heartbeat! j jh/worker-b))) "the new one goes on")))

(deftest a-lapsed-stopping-job-is-claimed-stopping
  (let [{:keys [p st]} (jh/world!)
        j (job-id (start! st p))]
    (claim! jh/worker-a)
    (fix/assert-ok (call st :post (str "/api/v1/jobs/" j "/cancel")))
    (is (= "stopping" (:job/state (get-job j))))
    (lapse! j)
    (let [r (claim! jh/worker-b)]
      (is (= "stopping" (-> r :body :job :job/state)) "the new worker sees it is to stop"))
    (is (= 200 (:status (finish! j jh/worker-b "cancelled"))))
    (is (= "cancelled" (:job/state (get-job j))))
    (is (= "cancelled" (:job/reason (get-job j))))))

(deftest a-job-taken-up-again-too-often-ends-and-frees-the-slot
  ;; S3-3: a job that crashes its worker at the same point is taken up again
  ;; `resumes-max` times, then the next claim fails it and takes the next job.
  (let [{:keys [p q st]} (jh/world!)
        jp (job-id (start! st p))
        jq (job-id (start! admin-request q))]
    (is (= jp (-> (claim! jh/worker-a) :body :job :job/id)))
    (dotimes [_ job/resumes-max]
      (lapse! jp)
      (is (= jp (-> (claim! jh/worker-a) :body :job :job/id)) "taken up again"))
    (lapse! jp)
    (is (= jq (-> (claim! jh/worker-a) :body :job :job/id)) "the next job is taken")
    (let [failed (get-job jp)]
      (is (= "failed" (:job/state failed)))
      (is (= "worker-lost" (:job/reason failed)))
      (is (nil? (:job/message failed)))
      (is (= "failed" (-> failed :job/report :state)))
      (is (every? #(= "not-reached" (:state %)) (:job/documents failed))))))

(deftest a-stopping-job-taken-up-again-too-often-ends-cancelled
  (let [{:keys [p st]} (jh/world!)
        j (job-id (start! st p))]
    (claim! jh/worker-a)
    (dotimes [_ job/resumes-max]
      (lapse! j)
      (claim! jh/worker-a))
    (fix/assert-ok (call st :post (str "/api/v1/jobs/" j "/cancel")))
    (lapse! j)
    (is (= 204 (:status (claim! jh/worker-a))))
    (is (= ["cancelled" "cancelled"] ((juxt :job/state :job/reason) (get-job j))))))

(deftest the-claim-fails-a-job-whose-starter-cannot-write
  (let [{:keys [p q st]} (jh/world!)
        jp (job-id (start! st p))
        jq (job-id (start! admin-request q))]
    (fix/assert-no-content (call admin-request :delete (str "/api/v1/projects/" p "/writers/starter@example.com")))
    (jh/grant! p "readers" "starter@example.com")
    (let [r (claim! jh/worker-a)]
      (is (= jq (-> r :body :job :job/id)) "the next job is taken"))
    (let [failed (get-job jp)]
      (is (= "failed" (:job/state failed)))
      (is (= "starter-access" (:job/reason failed)))
      (is (some? (:job/finished-at failed)))
      (is (= "failed" (-> failed :job/report :state)))
      (is (nil? (-> failed :job/report :stopped)))
      (is (= 2 (-> failed :job/report :totals :documents-not-reached)))
      (is (every? #(= "not-reached" (:state %)) (:job/documents failed))))))

;; ------------------------------------------------------------------
;; Heartbeat
;; ------------------------------------------------------------------

(deftest a-heartbeat-sets-what-it-names
  (let [{:keys [p st d1]} (jh/world!)
        j (job-id (start! st p))]
    (claim! jh/worker-a)
    (let [r (heartbeat! j jh/worker-a {:phase "working" :message "Sentences 1 to 5 of 40."
                                       :waiting-for "people" :current-document d1})]
      (is (= 200 (:status r)))
      (is (= "running" (-> r :body :state)))
      (is (= 120 (-> r :body :lease-s)))
      (is (string? (-> r :body :token))))
    (let [job (get-job j)]
      (is (= ["working" "Sentences 1 to 5 of 40." "people" d1]
             ((juxt :job/phase :job/message :job/waiting-for :job/current-document) job))))
    (testing "a key left out is left, a null clears"
      (heartbeat! j jh/worker-a {:waiting-for nil})
      (let [job (get-job j)]
        (is (nil? (:job/waiting-for job)))
        (is (= "working" (:job/phase job)))))
    (testing "a stopped job's heartbeat says so"
      (fix/assert-ok (call st :post (str "/api/v1/jobs/" j "/cancel")))
      (is (= "stopping" (-> (heartbeat! j jh/worker-a) :body :state))))
    (testing "a message over 300 characters is refused"
      (is (= 400 (:status (heartbeat! j jh/worker-a {:message (apply str (repeat 301 "x"))})))))
    (testing "an ended job"
      (fix/assert-ok (finish! j jh/worker-a "cancelled"))
      (let [r (heartbeat! j jh/worker-a)]
        (is (= 409 (:status r)))
        (is (= {:error "This job has ended." :code "job-finished"} (:body r)))))))

;; ------------------------------------------------------------------
;; Cancel
;; ------------------------------------------------------------------

(deftest every-cancel-path
  (let [{:keys [p st]} (jh/world!)]
    (testing "a waiting job is cancelled at once, with no report"
      (let [j (job-id (start! st p))
            job (:body (call st :post (str "/api/v1/jobs/" j "/cancel")))]
        (is (= "cancelled" (:job/state job)))
        (is (= "cancelled" (:job/reason job)))
        (is (= "starter@example.com" (:job/cancelled-by job)))
        (is (some? (:job/finished-at job)))
        (is (nil? (:job/report job)))))
    (testing "a running job with a live lease becomes stopping, and a second cancel changes nothing"
      (let [j (job-id (start! st p))]
        (claim! jh/worker-a)
        (is (= "stopping" (:job/state (:body (call st :post (str "/api/v1/jobs/" j "/cancel"))))))
        (let [again (call admin-request :post (str "/api/v1/jobs/" j "/cancel"))]
          (is (= 200 (:status again)))
          (is (= "stopping" (-> again :body :job/state)))
          (is (= "starter@example.com" (-> again :body :job/cancelled-by)) "the first cancel is kept"))
        (fix/assert-ok (finish! j jh/worker-a "cancelled"))))
    (doseq [state ["running" "stopping"]]
      (testing (str "a " state " job with a lapsed lease is cancelled by core, with a report")
        (let [j (job-id (start! st p))
              [d later] (->> (get-job j) :job/documents (map :document-id))]
          (claim! jh/worker-b)
          ;; The checks list a document's sentences too long before any work.
          (fix/assert-ok (call admin-request :put (str "/api/v1/jobs/" j "/documents/" later)
                               {:worker-id jh/worker-b :state "waiting" :counts {:too-long-more 7}
                                :skipped [{:sentence "s1" :sentence-id "w" :reason "too-long" :kind nil}]}))
          (fix/assert-ok (call admin-request :put (str "/api/v1/jobs/" j "/documents/" d)
                               {:worker-id jh/worker-b :state "done" :sentences 10 :targets 8 :done 8
                                :counts {:words 30 :links 12 :changes 40 :deletions 3 :repeated 2 :skipped-more 4
                                         :analyzed 6 :peoples-values-changed 3 :peoples-outside 2 :text-changes 1
                                         :words-added 25 :tokens-changed 2 :too-long-more 5}
                                :skipped [{:sentence "s4" :sentence-id "x" :reason "too-long" :kind nil}
                                          {:sentence "s5" :sentence-id "y" :reason "interrupted" :kind nil}
                                          {:sentence "s6" :sentence-id "z" :reason "no-answer" :kind nil}]}))
          (when (= "stopping" state)
            (fix/assert-ok (call st :post (str "/api/v1/jobs/" j "/cancel"))))
          (lapse! j)
          (let [job (:body (call st :post (str "/api/v1/jobs/" j "/cancel")))
                report (:job/report job)]
            (is (= "cancelled" (:job/state job)))
            (is (= "without-worker" (:stopped report)))
            (is (= "cancelled" (:state report)))
            (is (= {:changed [] :left [] :changed-more 0 :left-more 0} (:harmonize report)))
            (is (= [] (-> report :entries :created)))
            (is (= [] (-> report :entries :lexicons)) "a report core writes names no lexicon")
            (is (= 1 (-> report :totals :documents-done)))
            (is (= 1 (-> report :totals :documents-not-reached)))
            (is (= 6 (-> report :totals :sentences)) "the sentences written in, never those done")
            (is (= 30 (-> report :totals :words)))
            (is (= 1 (-> report :totals :skipped-too-long)) "not those of a document the job never reached")
            (is (= [3 0] (mapv (comp count :skipped) (:documents report))))
            (is (= [5 nil] (mapv (comp :too-long-more :counts) (:documents report))))
            (is (= {:changes 40 :deletions 3 :repeated 2 :skipped-more 4 :skipped-interrupted 1
                    :skipped-no-answer 1 :peoples-values-changed 5 :peoples-outside 2 :text-changes 1
                    :words-added 25 :tokens-changed 2 :too-long-more 5}
                   (select-keys (:totals report) [:changes :deletions :repeated :skipped-more
                                                  :skipped-interrupted :skipped-no-answer
                                                  :peoples-values-changed :peoples-outside :text-changes
                                                  :words-added :tokens-changed :too-long-more]))
                "every total the worker's report holds")
            (is (not (contains? (:entries report) :deleted)) "a job lists no deleted entries")
            (is (= ["done" "not-reached"] (mapv :state (:documents report))))))))
    (testing "an ended job"
      (let [j (job-id (start! st p))]
        (fix/assert-ok (call st :post (str "/api/v1/jobs/" j "/cancel")))
        (let [r (call st :post (str "/api/v1/jobs/" j "/cancel"))]
          (is (= 409 (:status r)))
          (is (= {:error "This job has ended." :code "job-finished"} (:body r))))))))

;; ------------------------------------------------------------------
;; Finish
;; ------------------------------------------------------------------

(defn- running-job!
  "A job of `p` claimed by worker A, in `state` (`running` or `stopping`)."
  [st p state]
  (let [j (job-id (start! st p))]
    (claim! jh/worker-a)
    (when (= "stopping" state)
      (fix/assert-ok (call st :post (str "/api/v1/jobs/" j "/cancel"))))
    j))

(deftest every-finish-transition
  (let [{:keys [p st d1]} (jh/world!)
        allowed {["running" "done"] true ["running" "cancelled"] true ["running" "failed"] true
                 ["stopping" "done"] false ["stopping" "cancelled"] true ["stopping" "failed"] true}]
    (doseq [[[from to] ok?] allowed]
      (testing (str from " to " to)
        (let [j (running-job! st p from)
              _ (heartbeat! j jh/worker-a {:current-document d1 :waiting-for "model"})
              r (finish! j jh/worker-a to {:reason (when (= "failed" to) "no-lexicon")
                                           :report {:state to :totals {:words 3}}})]
          (if ok?
            (do (is (= 200 (:status r)) (pr-str (:body r)))
                (is (= to (-> r :body :job/state)))
                (is (= {:state to :totals {:words 3}} (-> r :body :job/report)) "stored as sent")
                (is (some? (-> r :body :job/finished-at)))
                (is (nil? (-> r :body :job/current-document)))
                (is (nil? (-> r :body :job/waiting-for))))
            (do (is (= 409 (:status r)))
                (is (= {:error (str "This job cannot end as " to " now.") :code "job-state"} (:body r)))
                (fix/assert-ok (finish! j jh/worker-a "cancelled")))))))
    (testing "an ended job cannot end again"
      (let [j (running-job! st p "running")]
        (fix/assert-ok (finish! j jh/worker-a "done"))
        (doseq [to ["done" "cancelled" "failed"]]
          (is (= "job-state" (-> (finish! j jh/worker-a to) :body :code)) to))))
    (testing "a waiting job cannot be finished"
      (let [j (job-id (start! st p))]
        (is (= 409 (:status (finish! j jh/worker-a "done"))))
        (fix/assert-ok (call st :post (str "/api/v1/jobs/" j "/cancel")))))
    (testing "a report over the cap"
      (let [j (running-job! st p "running")
            r (finish! j jh/worker-a "done" {:report {:instructions (apply str (repeat 1000001 "x"))}})]
        (is (= 400 (:status r)))
        (is (str/starts-with? (-> r :body :error) "The report is 1,000,0"))
        (fix/assert-ok (finish! j jh/worker-a "done"))))))

(deftest a-starter-who-loses-the-right-fails-the-job-and-the-worker-reports
  (let [{:keys [p st]} (jh/world!)
        j (running-job! st p "running")]
    (fix/assert-no-content (call admin-request :delete (str "/api/v1/projects/" p "/writers/starter@example.com")))
    (let [r (heartbeat! j jh/worker-a)]
      (is (= 409 (:status r)))
      (is (= {:error "The person who started this job can no longer write in this project."
              :code "job-failed" :reason "starter-access"}
             (:body r)))
      (is (nil? (-> r :body :token)) "no token"))
    (is (= "failed" (:job/state (get-job j))))
    (is (= "job-failed" (-> (heartbeat! j jh/worker-a) :body :code)) "said again until the report is in")
    (let [r (finish! j jh/worker-a "failed" {:report {:state "failed" :reason "starter-access"}})]
      (is (= 200 (:status r)))
      (is (= "starter-access" (-> r :body :job/reason)))
      (is (= {:state "failed" :reason "starter-access"} (-> r :body :job/report))))
    (testing "once"
      (is (= "job-state" (-> (finish! j jh/worker-a "failed") :body :code)))
      (is (= "job-finished" (-> (heartbeat! j jh/worker-a) :body :code))))))

;; ------------------------------------------------------------------
;; Document rows and decisions
;; ------------------------------------------------------------------

(deftest the-worker-writes-a-document-row
  (let [{:keys [p st d1 dq]} (jh/world!)
        j (running-job! st p "running")
        put! (fn [d body] (call admin-request :put (str "/api/v1/jobs/" j "/documents/" d)
                                (merge {:worker-id jh/worker-a} body)))
        r (put! d1 {:state "working" :sentences 40 :targets 32 :done 5 :last-sentence "tok-1"
                    :counts {:words 12} :gloss-group "g-1"})]
    (is (= 200 (:status r)))
    (is (= {:document-id d1 :name "b doc" :position 1 :state "working" :sentences 40 :targets 32 :done 5
            :last-sentence "tok-1" :defers 0 :counts {:words 12} :skipped [] :gloss-group "g-1"
            :harmonize-group nil}
           (dissoc (:body r) :updated-at)))
    (testing "a key left out is left"
      (is (= 40 (-> (put! d1 {:done 10}) :body :sentences))))
    (testing "a null clears"
      (is (nil? (-> (put! d1 {:last-sentence nil}) :body :last-sentence))))
    (testing "a document the job does not hold"
      (let [r (put! dq {:state "done"})]
        (is (= 404 (:status r)))
        (is (= {:error "Document not in job"} (:body r)))))
    (testing "an unknown state"
      (is (= 400 (:status (put! d1 {:state "finished"})))))
    (testing "more than 500 skipped sentences"
      (is (= 400 (:status (put! d1 {:skipped (vec (repeat 501 {:sentence "s1" :reason "failed"}))})))))))

(deftest decisions-add-up-and-are-read-back
  (let [{:keys [p st d1]} (jh/world!)
        j (running-job! st p "running")
        add! (fn [ds] (call admin-request :post (str "/api/v1/jobs/" j "/decisions")
                            {:worker-id jh/worker-a :decisions ds}))
        lookup (fn [forms] (call admin-request :post (str "/api/v1/jobs/" j "/decisions/lookup") {:forms forms}))]
    (is (= 204 (:status (add! [{:form "ka" :key "k1" :analysis "{\"a\":1}" :count 2 :document-id d1 :sentence-id "s-1"}
                               {:form "ka" :key "k2" :analysis "{\"a\":2}" :count 1}
                               {:form "mu" :key "k3" :analysis "{\"a\":3}" :count 1}]))))
    (is (= 204 (:status (add! [{:form "ka" :key "k2" :analysis "{\"a\":2}" :count 4 :document-id d1 :sentence-id "s-9"}]))))
    (let [rows (:body (lookup ["ka" "zz"]))]
      (is (= [["ka" "k2" 5] ["ka" "k1" 2]] (mapv (juxt :form :key :count) rows)) "by count descending")
      (is (= "{\"a\":2}" (:analysis (first rows))) "the analysis as sent")
      (is (nil? (:first-document (first rows))) "first set only on insert")
      (is (= d1 (:first-document (second rows))))
      (is (= "s-1" (:first-sentence (second rows)))))
    (testing "every row, by form and key"
      (let [page1 (:body (call admin-request :get (str "/api/v1/jobs/" j "/decisions?limit=2")))
            page2 (:body (call admin-request :get (str "/api/v1/jobs/" j "/decisions?limit=2&cursor="
                                                       (:next-cursor page1))))]
        (is (= ["k1" "k2" "k3"] (mapv :key (concat (:entries page1) (:entries page2)))))))
    (testing "refusals"
      (is (= {:error "forms: give at least one form."} (:body (lookup []))))
      (is (= 400 (:status (lookup (vec (repeat 1001 "ka"))))))
      (let [r (add! [{:form "ka" :key "k1" :analysis "{}" :count 1}
                     {:form "ka" :key "k9" :analysis (apply str (repeat 4001 "x")) :count 1}])]
        (is (= 400 (:status r)))
        (is (str/starts-with? (-> r :body :error) "decisions[1]: ")))
      (is (= 400 (:status (add! (vec (repeat 1001 {:form "ka" :key "k1" :analysis "{}" :count 1})))))))))

;; LV: the summary row of each piece of a job's work, which the worker keeps
;; among its decisions (form " piece", key a zero-padded sequence number), read
;; by any reader of the job newest first, with no other row of the job.
(deftest pieces-are-read-newest-first
  (let [{:keys [p st r d1]} (jh/world!)
        j (running-job! st p "running")
        add! (fn [ds] (call admin-request :post (str "/api/v1/jobs/" j "/decisions")
                            {:worker-id jh/worker-a :decisions ds}))
        piece (fn [n] {:form " piece" :key (format "%06d" n)
                       :analysis (str "{\"calls\":" n ",\"first_id\":\"s-" n "\",\"note\":\"Note " n ".\"}")
                       :count 1 :document-id d1})
        read (fn [who q] (call who :get (str "/api/v1/jobs/" j "/pieces" q)))]
    (testing "a job with no piece yet"
      (is (= {:entries [] :next-cursor nil} (:body (read r "")))))
    (is (= 204 (:status (add! [(piece 0) (piece 1)
                               {:form "ka" :key "k1" :analysis "{\"a\":1}" :count 2}
                               {:form " piece instructions" :key "000009" :analysis "{}" :count 1}
                               {:form " note x" :key "000008" :analysis "{}" :count 1}]))))
    (is (= 204 (:status (add! [(piece 2)]))))
    (testing "every piece, newest first, its row as JSON, nothing of any other form"
      (let [body (:body (read r ""))]
        (is (= ["000002" "000001" "000000"] (mapv :seq (:entries body))))
        (is (= {:calls 2 :first_id "s-2" :note "Note 2."} (:piece (first (:entries body)))))
        (is (nil? (:next-cursor body)))))
    (testing "a piece sent again is one row"
      (is (= 204 (:status (add! [(piece 2)]))))
      (is (= 3 (count (:entries (:body (read r "")))))))
    (testing "paged"
      (let [page1 (:body (read st "?limit=2"))
            page2 (:body (read st (str "?limit=2&cursor=" (:next-cursor page1))))]
        (is (= ["000002" "000001"] (mapv :seq (:entries page1))))
        (is (= ["000000"] (mapv :seq (:entries page2))))
        (is (nil? (:next-cursor page2)))))
    (testing "read alike once the job has ended"
      (fix/assert-ok (finish! j jh/worker-a "done"))
      (is (= ["000002" "000001" "000000"] (mapv :seq (:entries (:body (read r "")))))))
    (testing "a bad cursor"
      (is (= 400 (:status (read r "?cursor=nope")))))))

(deftest an-ended-job-takes-no-row-or-decision
  ;; REV-J-A-4: a late write from a worker that missed the end would change
  ;; what the job page shows for a finished job.
  (let [{:keys [p st d1]} (jh/world!)
        put! (fn [j] (call admin-request :put (str "/api/v1/jobs/" j "/documents/" d1)
                           {:worker-id jh/worker-a :state "working"}))
        add! (fn [j] (call admin-request :post (str "/api/v1/jobs/" j "/decisions")
                           {:worker-id jh/worker-a :decisions [{:form "ka" :key "k" :analysis "{}" :count 1}]}))
        ended? (fn [r] (and (= 409 (:status r))
                            (= {:error "This job has ended." :code "job-finished"} (:body r))))]
    (doseq [to ["done" "cancelled" "failed"]]
      (testing (str "finished " to " by its worker")
        (let [j (running-job! st p "running")]
          (fix/assert-ok (finish! j jh/worker-a to))
          (is (ended? (put! j)))
          (is (ended? (add! j)))
          (is (= "not-reached" (:state (first (filter #(= d1 (:document-id %)) (:job/documents (get-job j))))))
              "the row as the end left it"))))
    (testing "cancelled by core after its lease lapsed"
      (let [j (running-job! st p "running")]
        (lapse! j)
        (fix/assert-ok (call st :post (str "/api/v1/jobs/" j "/cancel")))
        (is (ended? (put! j)))
        (is (ended? (add! j)))))
    (testing "a stopping job still takes them"
      (let [j (running-job! st p "stopping")]
        (is (= 200 (:status (put! j))))
        (is (= 204 (:status (add! j))))
        (fix/assert-ok (finish! j jh/worker-a "cancelled"))))
    (testing "a job core failed takes them until its worker's finish, which its report needs"
      (let [j (running-job! st p "running")]
        (fix/assert-no-content (call admin-request :delete (str "/api/v1/projects/" p "/writers/starter@example.com")))
        (is (= "job-failed" (-> (heartbeat! j jh/worker-a) :body :code)))
        (is (= 200 (:status (put! j))))
        (is (= 204 (:status (add! j))))
        (fix/assert-ok (finish! j jh/worker-a "failed"))
        (is (ended? (put! j)))
        (is (ended? (add! j)))
        (jh/grant! p "writers" "starter@example.com")))
    (testing "another worker's job is still job-taken"
      (let [j (running-job! st p "running")]
        (fix/assert-ok (finish! j jh/worker-a "done"))
        (is (= "job-taken" (-> (call admin-request :put (str "/api/v1/jobs/" j "/documents/" d1)
                                     {:worker-id jh/worker-b :state "done"})
                               :body :code)))))))

;; ------------------------------------------------------------------
;; What a delete leaves
;; ------------------------------------------------------------------

(deftest a-project-delete-takes-its-jobs
  (let [{:keys [p st]} (jh/world!)
        j (running-job! st p "running")]
    (call admin-request :post (str "/api/v1/jobs/" j "/decisions")
          {:worker-id jh/worker-a :decisions [{:form "ka" :key "k1" :analysis "{}" :count 1}]})
    (fix/assert-no-content (call admin-request :delete (str "/api/v1/projects/" p)))
    (removal/resume! fix/db)
    (is (= 404 (:status (heartbeat! j jh/worker-a))) "the worker's next write")
    (doseq [t [:jobs :job_documents :job_decisions]]
      (is (empty? (psc/q fix/db {:select [:*] :from [t]})) (name t)))))

(deftest a-deleted-documents-row-is-kept-with-no-name
  (let [{:keys [p st d1]} (jh/world!)
        j (job-id (start! st p))]
    (fix/assert-no-content (call admin-request :delete (str "/api/v1/documents/" d1)))
    (let [row (first (filter #(= d1 (:document-id %)) (:job/documents (get-job j))))]
      (is (some? row))
      (is (nil? (:name row))))))

(deftest every-end-settles-the-rows-it-did-not-finish
  ;; REV-J-A-2: the job page reads the rows, so a job that ended shows no
  ;; document "Waiting" or "Working". A row the worker finished keeps its state.
  (let [{:keys [p st d1 d2]} (jh/world!)
        states (fn [j] (into {} (map (juxt :document-id :state)) (:job/documents (get-job j))))
        put! (fn [j worker d state]
               (fix/assert-ok (call admin-request :put (str "/api/v1/jobs/" j "/documents/" d)
                                    {:worker-id worker :state state})))]
    (testing "a waiting job cancelled"
      (let [j (job-id (start! st p))]
        (fix/assert-ok (call st :post (str "/api/v1/jobs/" j "/cancel")))
        (is (= {d1 "not-reached" d2 "not-reached"} (states j)))))
    (doseq [[from to] [["running" "done"] ["running" "cancelled"] ["running" "failed"]
                       ["stopping" "cancelled"] ["stopping" "failed"]]]
      (testing (str "a " from " job its worker finishes " to)
        (let [j (running-job! st p from)]
          (put! j jh/worker-a d2 "working")
          (is (= {d1 "waiting" d2 "working"} (states j)))
          (fix/assert-ok (finish! j jh/worker-a to))
          (is (= {d1 "not-reached" d2 "not-reached"} (states j))))))
    (testing "a deferred row, and a row the worker finished"
      (let [j (running-job! st p "running")]
        (put! j jh/worker-a d2 "done")
        (put! j jh/worker-a d1 "deferred")
        (fix/assert-ok (finish! j jh/worker-a "done"))
        (is (= {d1 "not-reached" d2 "done"} (states j)))))
    (testing "a job failed at a heartbeat, before its worker sends the report"
      (let [j (running-job! st p "running")]
        (put! j jh/worker-a d2 "working")
        (fix/assert-no-content (call admin-request :delete (str "/api/v1/projects/" p "/writers/starter@example.com")))
        (is (= "job-failed" (-> (heartbeat! j jh/worker-a) :body :code)))
        (is (= {d1 "not-reached" d2 "not-reached"} (states j)))
        (jh/grant! p "writers" "starter@example.com")
        (fix/assert-ok (finish! j jh/worker-a "failed"))))))

(deftest an-end-core-decides-clears-the-workers-line
  (let [{:keys [p st]} (jh/world!)
        line {:message "Sentences 1 to 5 of 40."}
        demote! (fn [] (fix/assert-no-content (call admin-request :delete (str "/api/v1/projects/" p "/writers/starter@example.com"))))
        restore! (fn [] (jh/grant! p "writers" "starter@example.com"))]
    (testing "a lapsed lease cancelled by core"
      (let [j (running-job! st p "running")]
        (heartbeat! j jh/worker-a line)
        (lapse! j)
        (let [job (:body (call st :post (str "/api/v1/jobs/" j "/cancel")))]
          (is (= "cancelled" (:job/state job)))
          (is (nil? (:job/message job))))))
    (testing "starter-access at the heartbeat"
      (let [j (running-job! st p "running")]
        (heartbeat! j jh/worker-a line)
        (demote!)
        (is (= "job-failed" (-> (heartbeat! j jh/worker-a) :body :code)))
        (is (nil? (:job/message (get-job j))))
        (restore!)
        (fix/assert-ok (finish! j jh/worker-a "failed"))))
    (testing "starter-access at the claim, for a job whose lease lapsed"
      (let [j (running-job! st p "running")]
        (heartbeat! j jh/worker-a line)
        (lapse! j)
        (demote!)
        (is (= 204 (:status (claim! jh/worker-b))))
        (let [job (get-job j)]
          (is (= ["failed" "starter-access"] [(:job/state job) (:job/reason job)]))
          (is (nil? (:job/message job))))))))
