(ns plaid.sql.last-seen
  "When each user last made a request (`users.last_seen_at`), for an admin's
  list of accounts.

  `wrap-read-jwt` calls `touch!` for every request signed with a user's own
  session or named API token. A delegated or job token is a service at work,
  not the person, and a link token is a URL anyone holding it can open, so
  neither counts. `touch!` only sets the time in memory. A background thread
  (`start!`) writes what changed once a minute, in one transaction off the
  request thread, so no request waits on it and a user's row is written at
  most once a minute. A write that fails is logged and dropped: the time stays
  in memory and goes out with that user's next request. `stop!` writes what is
  left when the server stops cleanly.

  A read takes the later of the stored time and the one in memory (`latest`),
  so the column is current although the row may be a minute behind.

  Not audited, like comments and announcements: it is not project data. The
  audit post-image of a user row leaves the column out
  (`plaid.sql.audit-write`)."
  (:require [plaid.sql.common :as psc]
            [plaid.sql.datasource :as psd]
            [taoensso.timbre :as log])
  (:import [java.util.concurrent Executors ScheduledExecutorService ThreadFactory TimeUnit]))

(def ^:private period-seconds
  "How often the times in memory are written to the database."
  60)

(defonce ^:private state
  ;; `:seen` is user id to the time of their last request. `:pending` is the
  ;; ids whose time changed since the last write.
  (atom {:seen {} :pending #{}}))

(defn touch!
  "Note that `user-id` made a request now. Memory only, never throws."
  [user-id]
  (when user-id
    (let [now (psc/now-iso)]
      (swap! state (fn [s] (-> s
                               (assoc-in [:seen user-id] now)
                               (update :pending conj user-id))))))
  nil)

(defn latest
  "The later of `stored` (the row's `last_seen_at`) and the time in memory for
  `user-id`, or nil when neither has one. The times are fixed-width ISO text,
  so they compare as strings."
  [user-id stored]
  (let [mem (get-in @state [:seen user-id])]
    (cond
      (nil? mem) stored
      (nil? stored) mem
      (pos? (compare mem stored)) mem
      :else stored)))

(defn flush!
  "Write the time of every user whose time changed since the last write to
  `ds`, in one transaction. A failure is logged and the batch dropped. Returns
  how many users it was for."
  [ds]
  (let [[{:keys [seen pending]}] (swap-vals! state assoc :pending #{})]
    (when (seq pending)
      (try
        (psd/with-tx [tx ds]
          (doseq [id pending]
            (psc/execute! tx {:update :users
                              :set {:last_seen_at (get seen id)}
                              :where [:= :id id]})))
        (catch Throwable t
          (log/warn t "Recording when" (count pending) "users were last seen failed, dropped:"
                    (ex-message t)))))
    (count pending)))

(defonce ^:private flusher (atom nil))

(defn stop!
  "Stop the background writer, if one runs, and write what is left to `ds`."
  [ds]
  (when-let [^ScheduledExecutorService exec (first (reset-vals! flusher nil))]
    (.shutdownNow exec)
    (try (.awaitTermination exec 5 TimeUnit/SECONDS)
         (catch InterruptedException _ nil)))
  (when-not (psd/pool-closed? ds)
    (flush! ds)))

(defn start!
  "Write the times in memory to `ds` once a minute on a daemon thread, until
  `stop!`. A writer already running is stopped first."
  [ds]
  (stop! ds)
  (let [exec (Executors/newSingleThreadScheduledExecutor
              (reify ThreadFactory
                (newThread [_ r]
                  (doto (Thread. ^Runnable r "plaid-last-seen") (.setDaemon true)))))]
    (.scheduleWithFixedDelay exec
                             ^Runnable #(try
                                          (when-not (psd/pool-closed? ds)
                                            (flush! ds))
                                          (catch Throwable t
                                            (log/warn t "Recording when users were last seen failed:"
                                                      (ex-message t))))
                             (long period-seconds) (long period-seconds) TimeUnit/SECONDS)
    (reset! flusher exec)
    nil))

(defn reset-state!
  "Forget every time in memory. For tests."
  []
  (reset! state {:seen {} :pending #{}}))
