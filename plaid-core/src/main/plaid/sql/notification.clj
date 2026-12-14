(ns plaid.sql.notification
  "Notifications: notices to one person, shown in the bell of every app. See
  the `20261214120000-notifications` migration for the table.

  A project's maintainer or an admin sends one to members of that project,
  and `send!` writes one row per recipient. Each person sees and changes only
  their own, so every read and write here takes the recipient's id and
  answers nothing for a row of someone else's.

  Writes are NOT routed through `submit-operation!`: like comments and
  announcements they are unaudited, since a notice is a message to a person
  and not part of the record they annotate.

  Retention is dumb on purpose: after a send, each recipient's notices beyond
  their `keep-per-recipient` newest are deleted, read or not."
  (:require [clojure.data.json :as json]
            [plaid.sql.common :as psc]
            [plaid.sql.datasource :as psd]
            [plaid.sql.pagination :as pg]
            [plaid.util.codepoint :as cp]
            [plaid.util.storable-text :as storable])
  (:import (java.nio.charset StandardCharsets))
  (:refer-clojure :exclude [get list]))

(def ^:const max-kind-length
  "Ceiling on a kind, in code points. A kind is a short name such as
  `models.training-failed`."
  100)

(def ^:const max-title-length
  "Ceiling on a title, in code points: one line in the bell, as an
  announcement's title is."
  200)

(def ^:const max-body-length
  "Ceiling on a body, in code points. A notice says what happened in a few
  sentences, and a long text belongs behind its link."
  2000)

(def ^:const max-link-length
  "Ceiling on a link, in code points."
  2000)

(def ^:const max-data-bytes
  "Ceiling on `data`, in UTF-8 bytes of its JSON: room for the handful of
  values an app needs to render a kind, not a payload."
  4096)

(def ^:const keep-per-recipient
  "How many notices each person keeps. A send deletes the recipient's older
  ones past this many."
  100)

;; ============================================================
;; Row mapper
;; ============================================================

(defn- row->notification
  [row]
  (when row
    {:notification/id           (:id row)
     :notification/recipient    (:recipient_id row)
     :notification/project      (:project_id row)
     :notification/project-name (:project_name row)
     :notification/kind         (:kind row)
     :notification/title        (:title row)
     :notification/body         (:body row)
     :notification/link         (:link row)
     :notification/data         (some-> (:data row) json/read-str)
     :notification/created-at   (:created_at row)
     :notification/created-by   (:created_by row)
     :notification/read         (some? (:read_at row))
     :notification/read-at      (:read_at row)}))

;; ============================================================
;; Reads
;; ============================================================

(def ^:private select-base
  {:select    [:n.* [:p.name :project_name]]
   :from      [[:notifications :n]]
   :left-join [[:projects :p] [:= :p.id :n.project_id]]})

(defn get
  "Notification `id` if it is `user-id`'s, else nil."
  [db id user-id]
  (row->notification
   (psc/q1 db (assoc select-base :where [:and [:= :n.id id] [:= :n.recipient_id user-id]]))))

(defn unread-count
  "How many of `user-id`'s notices are unread."
  [db user-id]
  (or (:n (psc/q1 db {:select [[[:count :*] :n]]
                      :from [:notifications]
                      :where [:and [:= :recipient_id user-id] [:= :read_at nil]]}))
      0))

(defn list-page
  "One page of `user-id`'s notices, newest first by `(created_at, id)`."
  [db user-id {:keys [limit cursor-vals]}]
  (let [lim (pg/clamp-limit limit)
        seek (pg/keyset-where [:n.created_at :n.id] cursor-vals :desc)
        rows (psc/q db (assoc select-base
                              :where (cond-> [:and [:= :n.recipient_id user-id]]
                                       seek (conj seek))
                              :order-by [[:n.created_at :desc] [:n.id :desc]]
                              :limit lim))]
    {:entries (mapv row->notification rows)
     :next-cursor (when (= (count rows) lim)
                    (let [r (peek rows)] [(:created_at r) (str (:id r))]))}))

;; ============================================================
;; Validation
;; ============================================================

(defn- bad [msg] (throw (ex-info msg {:code 400})))

(defn- validate-text!
  "Throw a 400 unless `v` is a string holding a visible character, within
  `ceiling` code points, that a text column can store."
  [what v ceiling]
  (when-not (string? v) (bad (str what " must be a string")))
  (when-not (psc/visible? v) (bad (str what " cannot be blank")))
  (when (> (cp/cp-count v) ceiling) (bad (str what " exceeds " ceiling " characters")))
  (storable/assert-storable! what v))

(defn- validate-link!
  "A link is a path inside the apps: it starts with one `/`, and `//` (a
  link to another host) is refused. So is a backslash, a space or a control
  character anywhere in it: a browser drops a tab or a newline from an
  address and reads `\\` as `/`, so `/<tab>\\host` would leave the site."
  [link]
  (validate-text! "Notification link" link max-link-length)
  (when-not (and (= \/ (first link))
                 (not= \/ (second link))
                 (not-any? #(or (= \\ %) (<= (int %) 0x20) (= (int %) 0x7f)) link))
    (bad "Notification link must be a path that starts with one /")))

(defn- data-json
  "The column value for `data`: nil for nil, else its JSON, refused with a
  400 when it is not an object or is too large."
  [data]
  (when (some? data)
    (when-not (map? data) (bad "Notification data must be an object"))
    (let [s (json/write-str data)]
      (when (> (alength (.getBytes ^String s StandardCharsets/UTF_8)) max-data-bytes)
        (bad (str "Notification data exceeds " max-data-bytes " bytes")))
      (storable/assert-storable! "Notification data" s)
      s)))

;; ============================================================
;; Recipients
;; ============================================================

(defn- active-members
  "The active accounts among the members of `project-id` (any role),
  narrowed to maintainers when `maintainers?`, as a set of ids."
  [db project-id maintainers?]
  (into #{}
        (map :user_id)
        (psc/q db {:select-distinct [:pu.user_id]
                   :from [[:project_users :pu]]
                   :join [[:users :u] [:= :u.id :pu.user_id]]
                   :where (cond-> [:and [:= :pu.project_id project-id] [:= :u.deactivated_at nil]]
                            maintainers? (conj [:= :pu.role "maintainer"]))})))

(defn- recipients
  "The ids a send to `to` reaches in `project-id`: every active maintainer
  for \"maintainers\", else the ids listed, each of which must be an active
  member of the project or the whole send is refused."
  [db project-id to]
  (if (= "maintainers" to)
    (active-members db project-id true)
    (let [ids (set to)
          members (active-members db project-id false)]
      (when (empty? ids) (bad "Notification recipients cannot be empty"))
      (when-not (every? members ids)
        (bad "Every recipient must be a member of the project"))
      ids)))

;; ============================================================
;; Writes
;; ============================================================

(defn- prune!
  "Delete `user-id`'s notices past their `keep-per-recipient` newest."
  [tx user-id]
  (psc/execute! tx {:delete-from :notifications
                    :where [:and
                            [:= :recipient_id user-id]
                            [:not-in :id {:select [:id]
                                          :from [:notifications]
                                          :where [:= :recipient_id user-id]
                                          :order-by [[:created_at :desc] [:id :desc]]
                                          :limit keep-per-recipient}]]}))

(defn send!
  "Send a notice in `project-id` as `sender-id`. `attrs` takes `:kind`,
  `:title` and `:to` (required), and `:body`, `:link` and `:data`. `:to` is
  \"maintainers\" or a collection of user ids. Writes one row per recipient,
  prunes each recipient's oldest past `keep-per-recipient`, and returns how
  many were written."
  [db project-id {:keys [kind title body link data to]} sender-id]
  (validate-text! "Notification kind" kind max-kind-length)
  (validate-text! "Notification title" title max-title-length)
  (when (some? body) (validate-text! "Notification body" body max-body-length))
  (when (some? link) (validate-link! link))
  (let [data (data-json data)]
    (psd/with-tx [tx db]
      (let [ids (sort (recipients tx project-id to))
            now (psc/now-iso)
            rows (mapv (fn [uid]
                         {:id           (psc/new-uuid)
                          :recipient_id uid
                          :project_id   project-id
                          :kind         kind
                          :title        title
                          :body         body
                          :link         link
                          :data         data
                          :created_by   sender-id
                          :created_at   now
                          :read_at      nil})
                       ids)]
        (when (seq rows)
          (psc/execute! tx {:insert-into :notifications :values rows})
          (doseq [uid ids] (prune! tx uid)))
        (count rows)))))

(defn mark-read!
  "Mark `user-id`'s notice `id` read. The first call records the time, and a
  later one leaves it. Returns the notice, or nil when `user-id` has none by
  that id."
  [db id user-id]
  (psc/execute! db {:update :notifications
                    :set {:read_at (psc/now-iso)}
                    :where [:and [:= :id id] [:= :recipient_id user-id] [:= :read_at nil]]})
  (get db id user-id))

(defn mark-all-read!
  "Mark every unread notice of `user-id` read. Returns how many changed."
  [db user-id]
  (psc/execute! db {:update :notifications
                    :set {:read_at (psc/now-iso)}
                    :where [:and [:= :recipient_id user-id] [:= :read_at nil]]}))

(defn delete!
  "Delete `user-id`'s notice `id`. True when a row went away."
  [db id user-id]
  (pos? (psc/execute! db {:delete-from :notifications
                          :where [:and [:= :id id] [:= :recipient_id user-id]]})))
