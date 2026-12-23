(ns plaid.rest-api.v1.rate-limit
  "Sliding-window rate limiter for the login endpoint, with two buckets:

  1. Per-(IP, username): 10 failures / 15 min — catches password-guessing
     against a single account from a given client.

  2. Per-IP: 100 failures / 15 min — catches credential
     spray, where an attacker rotates the username on every attempt so
     no single per-(IP, username) bucket ever fills. Without this
     bucket, a single hostile IP can keep hammering /login indefinitely
     as long as it never repeats a username.

  Either bucket exceeded → 429. We bucket FAILED login attempts only —
  successful logins clear the per-(IP, username) bucket (but NOT the
  per-IP one; we still want a noisy IP to be throttled regardless of
  any individual success).

  Storage: two in-process atoms. Good enough for a single-node
  deployment; if/when we scale horizontally this needs to move to
  SQLite or Redis.

  Eviction: the bucket being written is pruned on every attempt, while
  a process-wide sweep removes expired inactive buckets at most once a
  minute. Additionally each atom is hard-capped at
  `max-bucket-entries` (50K) — on overflow we evict the bucket with the
  OLDEST newest-timestamp."
  (:require [mount.core :as mount :refer [defstate]]))

(def ^:private window-ms (* 15 60 1000))
(def ^:private max-failures 10)
(def ^:private max-ip-failures
  "Per-IP failure cap. Set deliberately well above the per-(IP,
  username) limit so a single legitimate user mistyping their password
  on a shared corporate NAT can't lock out their whole office."
  100)
(def ^:private max-invite-failures
  "Per-IP cap on failed invite lookups/redemptions. Deliberately its own
  bucket rather than a reuse of the login buckets: the motivating case for
  invites is a whole class behind one NAT, all pasting links from the same
  address, and folding them into the 10-failure login bucket would let one
  student with an expired link lock out everyone else in the room. 30 in 15
  minutes still leaves brute force (160-bit codes) nowhere to go."
  30)

(def ^:private max-bucket-entries
  "Hard cap on the size of each bucket map. Prevents an attacker who
  rotates BOTH IP and username from growing the maps without bound."
  50000)

(def ^:private global-prune-interval-ms 60000)

(defstate ^{:doc "Map of [ip user] -> vector of failure timestamps (ms)."}
  attempt-buckets
  :start (atom {})
  :stop (reset! attempt-buckets {}))

(defstate ^{:doc "Map of ip -> vector of failure timestamps (ms)."}
  ip-buckets
  :start (atom {})
  :stop (reset! ip-buckets {}))

(defonce ^{:private true
           :doc "Fallback atom used when mount hasn't started the defstate
                 yet — keeps tests that don't run (mount/start) (current
                 plaid.fixtures behavior) from blowing up
                 inside the limiter. Production paths go through
                 `attempt-buckets` directly."}
  fallback-atom (atom {}))

(defonce ^{:private true
           :doc "Fallback atom for `ip-buckets`."}
  fallback-ip-atom (atom {}))

(defstate ^{:doc "Map of ip -> vector of failed invite-attempt timestamps (ms)."}
  invite-buckets
  :start (atom {})
  :stop (reset! invite-buckets {}))

(defonce ^{:private true
           :doc "Fallback atom for `invite-buckets`."}
  fallback-invite-atom (atom {}))

(defonce ^{:private true
           :doc "Timestamp of the last global inactive-bucket sweep."}
  last-global-prune-at (atom nil))

(defn- buckets-atom
  "Return whichever atom is live for this caller — the mount-started
  one if available, otherwise the test-only fallback. After
  `(mount/start)` the var holds the bare atom directly; before start
  it holds a `DerefableState` that throws on swap!."
  []
  (if (instance? clojure.lang.IAtom attempt-buckets)
    attempt-buckets
    fallback-atom))

(defn- ip-buckets-atom
  []
  (if (instance? clojure.lang.IAtom ip-buckets)
    ip-buckets
    fallback-ip-atom))

(defn- invite-buckets-atom
  []
  (if (instance? clojure.lang.IAtom invite-buckets)
    invite-buckets
    fallback-invite-atom))

(defn- prune-bucket
  "Drop timestamps older than `now - window-ms` from a single bucket
  vector. Returns nil if the bucket is empty after pruning so the
  caller can dissoc the key."
  [now bucket]
  (let [cutoff (- now window-ms)
        kept (filterv #(> % cutoff) bucket)]
    (when (seq kept) kept)))

(defn- prune-all!
  "Walk every bucket once and drop empties. Called by a rate-limited
  opportunistic sweep, never once per login attempt."
  [m now]
  (reduce-kv (fn [acc k v]
               (if-let [pruned (prune-bucket now v)]
                 (assoc acc k pruned)
                 acc))
             {}
             m))

(defn- claim-global-prune!
  "Atomically let at most one caller run the periodic global sweep."
  [now]
  (loop []
    (let [previous @last-global-prune-at]
      (if (and previous
               (<= 0 (- now previous) (dec global-prune-interval-ms)))
        false
        (if (compare-and-set! last-global-prune-at previous now)
          true
          (recur))))))

(defn- maybe-prune-all! [now]
  (when (claim-global-prune! now)
    (swap! (buckets-atom) prune-all! now)
    (swap! (ip-buckets-atom) prune-all! now)
    (swap! (invite-buckets-atom) prune-all! now)))

(defn- enforce-size-cap
  "If `m` is over the entry cap, evict the bucket whose newest timestamp
  is oldest — best cheap LRU approximation we can do inside a swap!.
  The fresh-write key `k` is preserved (we never evict the bucket we're
  in the process of incrementing)."
  [m k]
  (if (<= (count m) max-bucket-entries)
    m
    (let [victim (->> (dissoc m k)
                      (sort-by (fn [[_ ts]] (apply max ts)))
                      ffirst)]
      (if victim
        (dissoc m victim)
        m))))

(defn- client-ip
  "Best-effort client IP. We don't trust X-Forwarded-For here — if a
  proxy fronts the server, the operator should configure the proxy to
  set :remote-addr on the request."
  [request]
  (or (:remote-addr request) "unknown"))

(defn- bucket-key [request username]
  [(client-ip request) (or username "<no-user>")])

(defn- bucket-count-live
  "Count of live (within-window) entries in bucket `b` at time `now`.
  Returns 0 if the bucket is empty or fully expired."
  [now b]
  (count (or (prune-bucket now b) [])))

(defn over-limit?
  "True iff EITHER the per-(ip, username) bucket OR the per-ip bucket
  already exceeds its threshold inside the rolling window.

  Per-(ip, username) catches focused password-guessing; per-ip catches
  credential spray (rotating usernames). We use OR rather
  than AND because either signal is enough to be suspicious."
  ([request username]
   (over-limit? request username (System/currentTimeMillis)))
  ([request username now]
   (let [user-bucket (clojure.core/get @(buckets-atom)
                                       (bucket-key request username)
                                       [])
         ip-bucket (clojure.core/get @(ip-buckets-atom)
                                     (client-ip request)
                                     [])]
     (or (>= (bucket-count-live now user-bucket) max-failures)
         (>= (bucket-count-live now ip-bucket) max-ip-failures)))))

(defn record-failure!
  "Record one failed login attempt against BOTH the per-(ip, username)
  bucket and the per-ip bucket. The two active buckets are pruned on
  every write; a rate-limited global sweep cleans up inactive buckets.
  The hard size cap remains a final bound on memory use."
  ([request username]
   (record-failure! request username (System/currentTimeMillis)))
  ([request username now]
   (let [k (bucket-key request username)
         ip (client-ip request)]
     (maybe-prune-all! now)
     (swap! (buckets-atom)
            (fn [m]
              (let [bucket (or (prune-bucket now (clojure.core/get m k [])) [])
                    next-m (assoc m k (conj bucket now))]
                (enforce-size-cap next-m k))))
     (swap! (ip-buckets-atom)
            (fn [m]
              (let [bucket (or (prune-bucket now (clojure.core/get m ip [])) [])
                    next-m (assoc m ip (conj bucket now))]
                (enforce-size-cap next-m ip)))))))

(defn clear!
  "Clear the (ip, username) bucket on successful login so a momentarily
  forgetful user isn't locked out moments after getting in.

  Deliberately does NOT clear the per-ip bucket: a noisy IP stays under
  scrutiny even after one of the accounts it's targeting finally logs
  in (otherwise an attacker who guesses one account's password could
  use that single success to wipe their spray history)."
  [request username]
  (let [k (bucket-key request username)]
    (swap! (buckets-atom) dissoc k)))

(defn clear-user!
  "Clear `username`'s bucket at every address, once an admin has given the
  account a new password: the failures were guesses at the old one. The per-ip
  buckets stay, as in `clear!`."
  [username]
  (swap! (buckets-atom)
         (fn [m] (into {} (remove (fn [[[_ user] _]] (= user username))) m))))

(defn reset-all!
  "Test hook — clear every bucket (both per-(ip,user) and per-ip) so
  one test's failed-login spam can't leak into the next via the shared
  fallback atoms."
  []
  (reset! (buckets-atom) {})
  (reset! (ip-buckets-atom) {})
  (reset! (invite-buckets-atom) {})
  (reset! last-global-prune-at nil))

(defn- live-entries
  "`[key live-count]` pairs for the buckets in `m` that still hold at least
  one in-window failure."
  [m now]
  (keep (fn [[k v]]
          (let [n (bucket-count-live now v)]
            (when (pos? n) [k n])))
        m))

(defn snapshot
  "Every live rate-limit bucket, with its in-window failure count, the limit
  it is measured against, and whether it is currently blocking. Expired
  timestamps are ignored rather than swept, so this read never mutates.

  Exists for one case: somebody legitimate is locked out and wants to know
  why. Given the threat model here (trusted logged-in users), a blocked
  bucket is far more often a student who mistyped a password six times than
  an attacker."
  ([] (snapshot (System/currentTimeMillis)))
  ([now]
   {:window-ms window-ms
    :logins  (mapv (fn [[[ip username] n]]
                     {:ip ip :user-id username :failures n
                      :limit max-failures :blocked (>= n max-failures)})
                   (live-entries @(buckets-atom) now))
    :ips     (mapv (fn [[ip n]]
                     {:ip ip :failures n
                      :limit max-ip-failures :blocked (>= n max-ip-failures)})
                   (live-entries @(ip-buckets-atom) now))
    :invites (mapv (fn [[ip n]]
                     {:ip ip :failures n
                      :limit max-invite-failures :blocked (>= n max-invite-failures)})
                   (live-entries @(invite-buckets-atom) now))}))

(defn clear-buckets!
  "Forget recorded failures. With no `ip`, clears everything. With an `ip`,
  clears that address's per-IP and invite buckets plus its per-(ip, username)
  buckets — narrowed to one account when `user-id` is given.

  Clearing only ever unblocks. The buckets hold failures, so the worst case
  is that whoever was being throttled gets their full budget back."
  [{:keys [ip user-id]}]
  (if (nil? ip)
    (reset-all!)
    (do
      (swap! (ip-buckets-atom) dissoc ip)
      (swap! (invite-buckets-atom) dissoc ip)
      (swap! (buckets-atom)
             (fn [m]
               (reduce-kv (fn [acc [bucket-ip bucket-user :as k] v]
                            (if (and (= bucket-ip ip)
                                     (or (nil? user-id) (= bucket-user user-id)))
                              acc
                              (assoc acc k v)))
                          {}
                          m)))))
  :cleared)

(defn wrap-login-rate-limit
  "Reitit middleware: short-circuit with 429 once EITHER the per-(IP,
  username) bucket OR the per-IP bucket is full. Body parsing
  has already happened by the time this runs (it sits inside the route
  stack), so we can read the username off `:parameters`. The handler is
  still responsible for calling `record-failure!` on a 4xx auth failure
  and `clear!` on success."
  [handler]
  (fn [request]
    (let [user-id (get-in request [:parameters :body :user-id])]
      (if (over-limit? request user-id)
        {:status 429
         :body {:error "Too many login attempts, retry later"}}
        (handler request)))))

;; ----------------------------------------------------------------
;; Invite lookup / redemption (unauthenticated, so IP is all we have)
;; ----------------------------------------------------------------

(defn record-invite-failure!
  "Record one failed invite lookup or redemption against the per-IP invite
  bucket. Only genuine credential failures count — an unknown, expired,
  revoked, or spent code. A redemption rejected for a taken username or a
  too-short password is a valid code hitting a form-validation error, and
  counting it would punish the exact user the link was minted for."
  ([request] (record-invite-failure! request (System/currentTimeMillis)))
  ([request now]
   (let [ip (client-ip request)]
     (maybe-prune-all! now)
     (swap! (invite-buckets-atom)
            (fn [m]
              (let [bucket (or (prune-bucket now (clojure.core/get m ip [])) [])
                    next-m (assoc m ip (conj bucket now))]
                (enforce-size-cap next-m ip)))))))

(defn over-invite-limit?
  ([request] (over-invite-limit? request (System/currentTimeMillis)))
  ([request now]
   (let [bucket (clojure.core/get @(invite-buckets-atom) (client-ip request) [])]
     (>= (bucket-count-live now bucket) max-invite-failures))))

(defn wrap-invite-rate-limit
  "Reitit middleware: 429 once this IP has burned through its invite-failure
  budget. The handler is responsible for calling `record-invite-failure!`
  when a code turns out to be bad."
  [handler]
  (fn [request]
    (if (over-invite-limit? request)
      {:status 429
       :body {:error "Too many invite attempts, retry later"}}
      (handler request))))
