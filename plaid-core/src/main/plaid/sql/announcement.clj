(ns plaid.sql.announcement
  "Announcements: messages a server admin posts to every user of the server,
  such as a notice of upcoming downtime. See the `20261204120000-announcements`
  migration for the tables.

  Server-wide, so no project or document is involved anywhere here. Writes
  are NOT routed through `submit-operation!`: like comments and private user
  data they are unaudited, since an announcement is a message to the people
  on the server and not part of the record they annotate. They never bump a
  document version.

  Read state is per user and kept on the server (`announcement_reads`), so a
  person who has dismissed an important announcement on one device is not
  shown it again on another. Marking one read writes a row the first time and
  nothing after, so it can be sent any number of times. Deleting an
  announcement deletes its read rows by FK cascade.

  An announcement whose `expires_at` has passed is kept. The list leaves it
  out unless asked for expired ones too, and a read by id always finds it."
  (:require [plaid.sql.common :as psc]
            [plaid.sql.datasource :as psd]
            [plaid.sql.pagination :as pg]
            [plaid.util.codepoint :as cp]
            [plaid.util.storable-text :as storable])
  (:import (java.time Instant)
           (java.time.format DateTimeParseException))
  (:refer-clojure :exclude [get list update]))

(def ^:const max-title-length
  "Ceiling on a title, in code points. A title is one line in a list or the
  heading of a dialog, not a paragraph."
  200)

(def ^:const max-body-length
  "Ceiling on one body, in code points. The same as a guideline's: a long
  notice fits, and the table cannot become a file dump."
  20000)

;; ============================================================
;; Row mapper
;; ============================================================

(defn- row->announcement
  "External shape, for the user the row was read for. `read_at` comes from a
  join on that user's read row, nil when they have not read it."
  [row]
  (when row
    {:announcement/id         (:id row)
     :announcement/title      (:title row)
     :announcement/body       (:body row)
     :announcement/important  (= 1 (:important row))
     :announcement/expires-at (:expires_at row)
     :announcement/created-at (:created_at row)
     :announcement/created-by (:created_by row)
     :announcement/updated-at (:updated_at row)
     :announcement/read       (some? (:read_at row))
     :announcement/read-at    (:read_at row)}))

;; ============================================================
;; Reads
;; ============================================================

(defn- select-for
  "The SELECT of announcements with `user-id`'s read time beside each."
  [user-id]
  {:select    [:a.* [:r.read_at :read_at]]
   :from      [[:announcements :a]]
   :left-join [[:announcement_reads :r] [:and [:= :r.announcement_id :a.id]
                                         [:= :r.user_id user-id]]]})

(defn get
  "One announcement by id, as `user-id` sees it, or nil."
  [db id user-id]
  (row->announcement (psc/q1 db (assoc (select-for user-id) :where [:= :a.id id]))))

(defn list-page
  "One page of announcements as `user-id` sees them, newest first by
  `(created_at, id)`. Unless `include-expired?`, only those with no expiry or
  one still in the future."
  [db user-id {:keys [limit cursor-vals include-expired?]}]
  (let [lim (pg/clamp-limit limit)
        seek (pg/keyset-where [:a.created_at :a.id] cursor-vals :desc)
        where (cond-> [:and]
                (not include-expired?) (conj [:or [:= :a.expires_at nil]
                                              [:> :a.expires_at (psc/now-iso)]])
                seek (conj seek))
        rows (psc/q db (cond-> (assoc (select-for user-id)
                                      :order-by [[:a.created_at :desc] [:a.id :desc]]
                                      :limit lim)
                         (> (count where) 1) (assoc :where where)))]
    {:entries (mapv row->announcement rows)
     :next-cursor (when (= (count rows) lim)
                    (let [r (peek rows)] [(:created_at r) (str (:id r))]))}))

;; ============================================================
;; Validation
;; ============================================================

(defn- validate-text!
  "Throw a 400 unless `v` is a string holding a visible character, within
  `ceiling` code points, that a text column can store. `what` names the
  field as the caller sees it."
  [what v ceiling]
  (when-not (string? v)
    (throw (ex-info (str what " must be a string") {:code 400})))
  (when-not (psc/visible? v)
    (throw (ex-info (str what " cannot be blank") {:code 400})))
  (when (> (cp/cp-count v) ceiling)
    (throw (ex-info (str what " exceeds " ceiling " characters")
                    {:code 400 :length (cp/cp-count v)})))
  (storable/assert-storable! what v))

(defn- expiry
  "The column value for an `expires-at` a client sent: nil for nil, else the
  instant in the stored fixed-width form, so the list's comparison with the
  current time is a string comparison that orders as time does. A 400 for
  anything that is not an ISO-8601 instant."
  [v]
  (cond
    (nil? v) nil
    (not (string? v)) (throw (ex-info "Expiry must be an ISO-8601 instant, e.g. 2026-05-28T09:00:00Z"
                                      {:code 400}))
    :else (try (psc/instant->iso (Instant/parse v))
               (catch DateTimeParseException _
                 (throw (ex-info (str "Expiry must be an ISO-8601 instant, e.g. 2026-05-28T09:00:00Z, not "
                                      (pr-str v))
                                 {:code 400}))))))

;; ============================================================
;; Writes
;; ============================================================

(defn create!
  "Post an announcement as `user-id`. `attrs` takes `:title` and `:body`
  (both required), and optionally `:important`, `:expires-at` (an ISO-8601
  instant or nil) and `:id` (a client's UUIDv7, else the server mints one; an
  id already used is a 409 with `id-taken`). Returns the announcement as
  `user-id` sees it, unread."
  [db {:keys [id title body important expires-at]} user-id]
  (validate-text! "Announcement title" title max-title-length)
  (validate-text! "Announcement body" body max-body-length)
  (let [now (psc/now-iso)
        new-id (or id (psc/new-uuid))
        row {:id         new-id
             :title      title
             :body       body
             :important  (if important 1 0)
             :expires_at (expiry expires-at)
             :created_by user-id
             :created_at now
             :updated_at now}]
    ;; The id's check and the insert hold the write lock together, so two
    ;; creates naming one id at once answer one 201 and one 409.
    (psd/with-tx [tx db]
      ;; Not audited, so only a live announcement's id is found taken.
      (psc/claim-ids! tx :announcements "announcement" [id])
      (psc/execute! tx {:insert-into :announcements :values [row]}))
    (get db new-id user-id)))

(defn update!
  "Change an announcement. Every key of `m` is optional and an absent one is
  left alone: `:title`, `:body`, `:important`, and `:expires-at`, where nil
  clears the expiry. `updated_at` moves only when a value does. Returns the
  announcement as `user-id` sees it, or nil when there is none."
  [db id m user-id]
  (when (contains? m :title) (validate-text! "Announcement title" (:title m) max-title-length))
  (when (contains? m :body) (validate-text! "Announcement body" (:body m) max-body-length))
  (let [attrs (cond-> {}
                (contains? m :title) (assoc :title (:title m))
                (contains? m :body) (assoc :body (:body m))
                (contains? m :important) (assoc :important (if (:important m) 1 0))
                (contains? m :expires-at) (assoc :expires_at (expiry (:expires-at m))))
        found? (psd/with-tx [tx db]
                 (when-let [existing (psc/fetch-by-id tx :announcements id)]
                   (let [changed (into {} (remove (fn [[col v]] (= v (clojure.core/get existing col))))
                                       attrs)]
                     (when (seq changed)
                       (psc/execute! tx {:update :announcements
                                         :set (assoc changed :updated_at (psc/now-iso))
                                         :where [:= :id id]})))
                   true))]
    (when found?
      (get db id user-id))))

(defn delete!
  "Delete an announcement and, by FK cascade, every user's read row for it.
  Returns true if a row went away, false if there was none."
  [db id]
  (pos? (psc/execute! db {:delete-from :announcements :where [:= :id id]})))

(defn mark-read!
  "Record that `user-id` has read announcement `id`. The first call writes
  the time, and every later one leaves it as it is. Returns the announcement
  as `user-id` sees it, or nil when there is none."
  [db id user-id]
  (let [found? (psd/with-tx [tx db]
                 (when (psc/fetch-by-id tx :announcements id)
                   (psc/execute! tx {:insert-into :announcement_reads
                                     :values [{:announcement_id id
                                               :user_id user-id
                                               :read_at (psc/now-iso)}]
                                     :on-conflict [:announcement_id :user_id]
                                     :do-nothing true})
                   true))]
    (when found?
      (get db id user-id))))
