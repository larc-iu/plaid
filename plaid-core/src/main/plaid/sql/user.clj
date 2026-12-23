(ns plaid.sql.user
  "Users: the `users` table. The first argument is `db`, a HikariCP
  DataSource (for reads) or a JDBC Connection inside a transaction (for
  writes). Writes open their own transaction via
  `plaid.sql.operation/submit-operation!`."
  (:require [buddy.hashers :as hashers]
            [clojure.string]
            [plaid.sql.audit-write :as psaw]
            [plaid.sql.common :as psc]
            [plaid.sql.crud :as crud]
            [plaid.sql.last-seen :as last-seen]
            [plaid.sql.operation :as op :refer [submit-operation!]]
            [plaid.sql.pagination :as pagination]
            [plaid.sql.service-registry :as service-registry])
  (:refer-clojure :exclude [get merge])
  (:import [java.sql SQLException]))

(def public-keys
  "The externally visible projection of a user record (no password
  fields). `:user/deactivated-at` is included deliberately: deactivated
  users stay listable/inspectable so admins can see and reactivate
  them.

  `:user/id` IS the user's email address: it is what `POST /login`
  authenticates against, it is fixed at creation, and no endpoint can
  change it. `:user/display-name` is the mutable label the apps show."
  [:user/id :user/display-name :user/is-admin :user/deactivated-at :user/avatar-hash])

(def ^:private id-edges
  "Whitespace, control and format characters at either end of an id: NBSP,
  the BOM, zero-width and bidi marks as well as ASCII blanks."
  #"\A[\p{Z}\p{Cc}\p{Cf}]+|[\p{Z}\p{Cc}\p{Cf}]+\z")

(defn normalize-id
  "The one spelling of a user id, which is an email address: trimmed of every
  whitespace, control and format character at either end and lowercased in the
  root locale, in NFC before and after (a capital with no composed form, such
  as J̌, lowercases to one that has one, ǰ). An id is normalized everywhere it
  enters core, the routes by `plaid.rest-api.v1.schema/user-id` and account
  creation here, so two accounts never differ only in case, composition or an
  invisible character at an end, and `B@X.COM` signs in, is granted and is
  found as `b@x.com`. Both clients write the same rule (`normalizeUserId`,
  `normalize_user_id`), held to it by `user_id_cases.json`. Anything but a
  string comes back unchanged."
  [id]
  (if (string? id)
    (let [nfc #(java.text.Normalizer/normalize ^String % java.text.Normalizer$Form/NFC)]
      (nfc (.toLowerCase ^String (clojure.string/replace (nfc id) id-edges "") java.util.Locale/ROOT)))
    id))

(defn- row->user
  "Translate a `users` row (snake_case column keys) to the namespaced
  shape the rest of the system expects. Returns nil on nil input."
  [row]
  (when row
    {:user/id               (:id row)
     ;; Free-form, NOT NULL, not unique. The `username` column the schema
     ;; still carries is a frozen mirror of `id` that nothing reads (see the
     ;; user-display-name migration) — deliberately not projected here.
     :user/display-name     (:display_name row)
     :user/password-hash    (:password_hash row)
     :user/password-changes (or (:password_changes row) 0)
     ;; SQLite stores booleans as 0/1 INTEGERs.
     :user/is-admin         (boolean (and (some? (:is_admin row))
                                          (not (zero? (long (:is_admin row))))))
     ;; nil = active; an ISO ts = deactivated at that moment. Users are
     ;; never hard-deleted (audit attribution must survive).
     :user/deactivated-at   (:deactivated_at row)
     ;; SHA-256 of the stored profile picture, or nil for "no picture". The
     ;; pixels live in `user_avatars`, and only this digest is on the user row, so
     ;; clients can tell whether to render an image (and build a cache-busting
     ;; URL) without a second request. See `plaid.media.avatar`.
     :user/avatar-hash      (:avatar_hash row)
     ;; When the user last made a request, as last written. Not in
     ;; `public-keys`: only an admin's list of accounts gives it
     ;; (`get-all`'s `:last-seen?`), merged with the time in memory.
     :user/last-seen-at     (:last_seen_at row)}))

;; reads ---------------------------------------------------------------------------

(defn get-internal
  "Get a user by ID with all fields (including sensitive ones)."
  [db id]
  (row->user (psc/fetch-by-id db :users id)))

(defn get
  "Get a user by ID formatted for external consumption."
  [db id]
  (when-let [user (get-internal db id)]
    (select-keys user public-keys)))

(defn admin? [user-record]
  (boolean (:user/is-admin user-record)))

;; SQLite's lower() folds ASCII only, so the display-name half of a search is
;; matched here, in full Unicode and in NFC on both sides (H2-11-1). The roster
;; is small, and ids are stored already normalized, so the id half stays in SQL.
(defn- display-name-matches
  "The ids of every user whose display name, lowercased in the root locale and
  in NFC like `normalize-id`, contains `q` (already normalized)."
  [db q]
  (into []
        (comp (filter #(clojure.string/includes? (normalize-id (:display_name %)) q))
              (map :id))
        (psc/q db {:select [:id :display_name] :from [:users]})))

(defn get-all
  "Get all users formatted for external consumption, ordered by display
  name.

  Bare arity `([db])` returns a plain seq of public user maps (used by
  admin seeding in `server/sql.clj`).

  Paginated arity `([db opts])` keyset-paginates on `(display_name, id)`
  and returns the uniform `{:entries [...] :next-cursor <raw-vals-or-nil>}`
  envelope. Display names are NOT unique, so the id — which is unique, and
  is the user's email address — rides along as the tiebreaker that makes
  the order total. Index: `idx_users_display_name_id`.

  An optional `:q` filters to users whose display name contains that
  text, or whose email starts with it, or, when the text has an `@` in
  it, whose email contains it (all case-insensitive). Both, because the
  project-permissions UI is used to find a colleague by whichever of the
  two the searcher happens to know. Not any part of the email: a one-letter
  search such as \"c\" matched every account by its \".com\". The text is
  matched as typed, so `_` and `%` in it are not wildcards, and in any script
  and either composition (`display-name-matches`).

  `:last-seen?` adds `:user/last-seen-at`, when the user last made a request
  (`plaid.sql.last-seen`), to every entry. Only an admin's read asks for it."
  ([db]
   (->> (psc/q db {:select [:*] :from [:users] :order-by [:display_name :id]})
        (map row->user)
        (map #(select-keys % public-keys))))
  ([db {:keys [limit cursor-vals q last-seen?]}]
   (pagination/paginate db (cond-> {:from :users
                                    :order-by [:display_name :id]
                                    :limit limit
                                    :cursor-vals cursor-vals
                                    :row->entity (fn [row]
                                                   (let [u (row->user row)]
                                                     (cond-> (select-keys u public-keys)
                                                       last-seen? (assoc :user/last-seen-at
                                                                         (last-seen/latest (:user/id u)
                                                                                           (:user/last-seen-at u))))))}
                             (not (clojure.string/blank? q))
                             (assoc :base-where
                                    (let [q (normalize-id q)
                                          by-name (display-name-matches db q)]
                                      (cond-> [:or
                                               (if (clojure.string/includes? q "@")
                                                 [:> [:instr [:lower :id] q] 0]
                                                 [:= [:instr [:lower :id] q] 1])]
                                        (seq by-name) (conj [:in :id by-name]))))))))

(defn get-avatar
  "Fetch `id`'s stored profile picture as
  `{:content-type <mime> :bytes <byte-array> :hash <hex>}`, or nil when the
  user has none. The hash is read from `users` rather than recomputed, so it is
  always the same value the user record advertises."
  [db id]
  (when-let [row (psc/q1 db {:select [:ua.content_type :ua.bytes :u.avatar_hash]
                             :from [[:user_avatars :ua]]
                             :join [[:users :u] [:= :u.id :ua.user_id]]
                             :where [:= :ua.user_id id]})]
    {:content-type (:content_type row)
     :bytes (:bytes row)
     :hash (:avatar_hash row)}))

;; writes --------------------------------------------------------------------------

(defn- account-taken-violation?
  "True iff `e` (or any cause in its chain) is the SQLite uniqueness
  violation for an account that already exists. Two columns can report it
  and both mean the same thing, because a row always inserts `username`
  equal to `id`: the PK index on `users.id` and the UNIQUE index on
  `users.username`, whichever SQLite happens to check first.

  NARROW on purpose: a CHECK violation on `is_admin IN (0,1)` would also
  raise SQLState 23000 with `SQLITE_CONSTRAINT` in the message, but that is
  NOT 'account taken' — it's a real server bug that must surface as a 500
  with its original message, not be silently re-projected to 409. We match
  on the SQLite message tail because it's the cleanest portable
  distinguisher across sqlite-jdbc versions; the extended result code
  SQLITE_CONSTRAINT_UNIQUE (2067) is driver-specific and not exposed
  uniformly.

  Walks the cause chain because next.jdbc may wrap the driver
  exception."
  [^Throwable e]
  (loop [^Throwable t e]
    (cond
      (nil? t) false
      (instance? SQLException t)
      (let [^SQLException sqle t
            msg (or (.getMessage sqle) "")]
        (or (.contains msg "UNIQUE constraint failed: users.username")
            (.contains msg "UNIQUE constraint failed: users.id")
            (recur (.getCause t))))
      :else (recur (.getCause t)))))

(def ^:private email-pattern
  "Deliberately permissive: one @, no whitespace around it, and a dot in the
  domain. Anything stricter starts turning away addresses that genuinely
  deliver (RFC 5322 allows quoted local parts, and new TLDs keep arriving),
  and the only thing this check is really here to catch is someone typing a
  bare name into a field the whole instance treats as an email. No space,
  control or format character anywhere in it (a no-break space, a zero-width
  space, a bidi mark), so no two accounts differ by one nobody can see."
  #"^[^@\s\p{Z}\p{Cc}\p{Cf}]+@[^@\s\p{Z}\p{Cc}\p{Cf}]+\.[^@\s\p{Z}\p{Cc}\p{Cf}]+$")

(defn assert-valid-email!
  "A user's ID IS their email address in Plaid: it is what `POST /login`
  authenticates against and it is fixed for the life of the account. Every
  account-creating surface collects one (`PLAID_ADMIN_EMAIL` at bootstrap,
  the admin's POST /users form, invite redemption), so the rule lives here at
  the single chokepoint they all pass through rather than being restated, and
  drifting, at each caller.

  Enforced on create ONLY — there is no rename. An account made before this
  rule keeps working: login fetches by id, it never revalidates it.

  Throws ex-info with :code 400. Callers must already be inside
  `submit-operation!`, which is what projects that into a 400 response."
  [email]
  (psc/assert-valid-length! email)
  (when-not (re-matches email-pattern email)
    (throw (ex-info "User ID must be an email address"
                    {:code 400 :email email})))
  true)

(defn default-display-name
  "The display name a brand-new account starts with: the local part of its
  email address (\"alice@x.edu\" -> \"alice\"). A person can change it
  whenever they like; this only has to be recognizable on day one. Falls back
  to the whole string if there is no local part to take, so the NOT NULL
  column can never end up empty."
  [email]
  (let [local (first (clojure.string/split (str email) #"@"))]
    (if (clojure.string/blank? local) (str email) local)))

(defn assert-valid-display-name!
  "Display names are free-form: any string within the project-wide length
  limits that holds a visible character (`psc/visible?`). Deliberately NOT
  unique and deliberately not email-shaped.
  Throws ex-info with :code 400; call inside `submit-operation!`."
  [display-name]
  (psc/assert-valid-length! display-name)
  (when-not (psc/visible? display-name)
    (throw (ex-info "Display name cannot be blank" {:code 400})))
  true)

(def min-password-length
  "The shortest password any account may be given, by an admin, by its owner,
  through an invite or reset link, or at first startup. Every password write in
  this namespace checks it, and `GET /info` publishes it for the browser to ask
  the same. A password set before the minimum rose still logs in, since login
  compares hashes and never looks at length."
  8)

(defn- assert-valid-password!
  "Throw a 400 unless `password` is at least `min-password-length` characters
  and not only whitespace."
  [password]
  (when-not (and (string? password) (>= (count password) min-password-length))
    (throw (ex-info (str "Password must be at least " min-password-length " characters")
                    {:code 400})))
  (when (clojure.string/blank? password)
    (throw (ex-info "Password cannot be blank" {:code 400}))))

(defn insert-user-row!
  "Insert a fresh user row inside a tx. `id` is the account's email address.
  `display-name` is optional: nil takes `default-display-name`.

  PUBLIC because invite redemption (plaid.sql.invite/redeem!) creates the
  account inside its own `:invite/redeem` op, alongside the project grant and
  the use-count bump, so all three commit or none do. Callers MUST already be
  inside `submit-operation!` (crud/insert! asserts it). Relies on the users
  table's PRIMARY KEY (id) + UNIQUE (username) constraints — racing
  SELECT-then-INSERT was wrong inside SAVEPOINTs (no BEGIN IMMEDIATE
  lock), so we let the DB enforce uniqueness and translate ONLY the
  account-taken constraint exception to a 409. Any other constraint
  violation (CHECK on is_admin, etc.) is re-thrown so the outer
  submit-operation* catch projects it to 500 with the original SQLException
  message — important for diagnostics.

  `username` is written equal to `id` and never read again: it survives only
  as a UNIQUE-indexed column SQLite cannot drop without a full table rebuild.
  See the user-display-name migration."
  ([tx id is-admin password] (insert-user-row! tx id is-admin password nil))
  ([tx id is-admin password display-name]
   (let [id (normalize-id id)]
     (assert-valid-email! id)
     (assert-valid-password! password)
     (let [display-name (if (and (string? display-name) (psc/visible? display-name))
                          (clojure.string/trim display-name)
                          (default-display-name id))
           _ (assert-valid-display-name! display-name)
           password-hash (hashers/derive password)
           row {:id               id
                :username         id
                :display_name     display-name
                :password_hash    password-hash
                :password_changes 0
                :is_admin         (if is-admin 1 0)}]
       (try
         (crud/insert! tx :users row)
         (catch SQLException e
           (if (account-taken-violation? e)
             (throw (ex-info (psc/err-msg-already-exists "User" id) {:id id :code 409}))
             (throw e))))
       id))))

(defn create
  "Create a new user. `id` is the account's email address, which is also what
  they log in with and cannot be changed afterwards. It is stored as
  `normalize-id` spells it. `display-name` is optional (nil takes the local
  part of the email).
  `acting-user-id` attributes the op in the audit log — nil ONLY for the
  bootstrap admin created at first startup, where no actor exists yet.
  Returns {:success true :extra id} or {:success false ...}."
  ([db id is-admin password acting-user-id]
   (create db id is-admin password acting-user-id nil))
  ([db id is-admin password acting-user-id display-name]
   (let [id (normalize-id id)]
     (submit-operation! [tx db {:type :user/create
                                :project nil
                                :document nil
                                :description (str "Create user " id)
                                :user acting-user-id}]
                        (let [created (insert-user-row! tx id is-admin password display-name)]
                          ;; The first admin is created by no one. Once the
                          ;; account exists the operation is put down to it, so
                          ;; a new server's activity names a person and not an
                          ;; operation older than accounts.
                          (when (nil? acting-user-id)
                            (psc/execute! tx {:update :operations :set {:user_id created}
                                              :where [:= :id (:id psaw/*op*)]}))
                          created)))))

(defn- count-other-admins
  "Count global admins OTHER than `eid` who can sign in. Used to enforce the
  'at least one global admin must remain' invariant on the user
  delete + demote paths. A deactivated admin keeps `is_admin` and cannot act."
  [tx eid]
  (or (:c (psc/q1 tx {:select [[[:count :*] :c]]
                      :from [:users]
                      :where [:and [:= :is_admin 1] [:<> :id eid] [:= :deactivated_at nil]]}))
      0))

(defn- revoke-reset-links!
  "Revoke `eid`'s unused password reset links, in the caller's op tx: each was
  made for a password that has since been set another way."
  [tx eid]
  (let [ts (psc/now-iso)]
    (doseq [{:keys [id]} (psc/q tx {:select [:id]
                                    :from [:invites]
                                    :where [:and
                                            [:= :target_user_id eid]
                                            [:= :uses 0]
                                            [:= :revoked_at nil]]})]
      (crud/update-by-id! tx :invites id {:revoked_at ts}))))

(defn merge
  "Update mutable fields on a user. `m` may include :user/display-name,
  :user/is-admin, and/or :password (raw, which gets hashed).
  `acting-user-id` attributes the op (the admin or the user themselves).

  There is deliberately no way to change `:user/id`: it is the address the
  account logs in with, and rewriting it would silently lock the user out
  (`POST /login` fetches by primary key). Correcting a mistyped address means
  creating the right account and deactivating the wrong one."
  [db eid m acting-user-id]
  (submit-operation! [tx db {:type :user/update
                             :project nil
                             :document nil
                             :description (str "Update user " eid)
                             :user acting-user-id}]
                     (when-let [n (:user/display-name m)]
                       (assert-valid-display-name! n))
                     (when (some? (:password m))
                       (assert-valid-password! (:password m)))
                     (let [intern (get-internal tx eid)]
                       (when (nil? intern)
                         (throw (ex-info (psc/err-msg-not-found "User" eid) {:code 404 :id eid})))
                       ;; Refuse to demote the LAST global
                       ;; admin. We only block the (admin -> non-admin)
                       ;; transition when no other admin exists; promoting
                       ;; or no-op demotion is fine. Sits inside the body
                       ;; so submit-operation* projects it to 400.
                       (when (and (contains? m :user/is-admin)
                                  (false? (:user/is-admin m))
                                  (:user/is-admin intern)
                                  (zero? (count-other-admins tx eid)))
                         (throw (ex-info (str "Cannot remove admin status from the last admin (" eid ")")
                                         {:code 400 :id eid})))
                       (let [attrs {}
                             attrs (if-some [new-password (:password m)]
                                     (-> attrs
                                         (assoc :password_hash (hashers/derive new-password))
                                         (assoc :password_changes (inc (or (:user/password-changes intern) 0))))
                                     attrs)
                             attrs (cond-> attrs
                                     ;; trimmed as `insert-user-row!` trims it (ACL6-5)
                                     (some? (:user/display-name m))
                                     (assoc :display_name (clojure.string/trim (:user/display-name m)))

                                     (some? (:user/is-admin m))
                                     (assoc :is_admin (if (:user/is-admin m) 1 0)))]
                         (when (seq attrs)
                           (crud/update-by-id! tx :users eid attrs))
                         (when (some? (:password m))
                           (revoke-reset-links! tx eid))
                         ;; An admin runs services on any project. Without the
                         ;; status, the ids claimed where they have no role
                         ;; are free for the next account, as on deactivation.
                         (when (and (:user/is-admin intern) (false? (:user/is-admin m)))
                           (service-registry/release-where-no-role! tx eid))
                         eid))))

(defn set-password-in-tx!
  "Set `eid`'s password to `password` and bump `password_changes`, inside the
  caller's already-open operation tx. Bumping the counter is what makes every
  JWT the user currently holds stop validating, so a password reset genuinely
  ends whatever sessions the old password was protecting.

  This is the in-tx twin of `(merge db eid {:password ...} actor)`. Invite
  redemption needs it because the reset has to be atomic with consuming the
  invite: opening a second operation would allow a password change that the
  invite's use-count bump never recorded, leaving a single-use reset link
  live after it had already worked. It revokes the account's other reset
  links, so the caller records the use of its own link first.

  404s if the user is missing. Returns `eid`."
  [tx eid password]
  (assert-valid-password! password)
  (let [intern (get-internal tx eid)]
    (when (nil? intern)
      (throw (ex-info (psc/err-msg-not-found "User" eid) {:code 404 :id eid})))
    (crud/update-by-id! tx :users eid
                        {:password_hash    (hashers/derive password)
                         :password_changes (inc (or (:user/password-changes intern) 0))})
    (revoke-reset-links! tx eid)
    eid))

;; Profile pictures.
;;
;; Both writes below touch two tables in one operation, and only one of the two
;; goes through the audited helpers. `users.avatar_hash` does, so the audit log
;; records that the picture changed and who changed it. `user_avatars.bytes`
;; does NOT: `record-audit-write!` persists the full post-image of every row it
;; touches, so routing the BLOB through it would write a copy of the picture
;; into `audit_writes` on every change. The digest is the durable record. The
;; pixels are current-state only.
;;
;; They carry their own op types (`:user/set-avatar`, `:user/delete-avatar`)
;; rather than `:user/update`: the audit log is read by op type, and a picture
;; change and a rename are not the same act to anyone reading it.

(defn set-avatar!
  "Store `avatar` (as produced by `plaid.media.avatar/normalize`) as `eid`'s
  profile picture, replacing any existing one. `acting-user-id` attributes the
  op (the user themselves, or an admin). Returns `{:success true :extra <hash>}`."
  [db eid {:keys [content-type bytes hash]} acting-user-id]
  (submit-operation! [tx db {:type :user/set-avatar
                             :project nil
                             :document nil
                             :description (str "Set profile picture for user " eid)
                             :user acting-user-id}]
                     (when (nil? (get-internal tx eid))
                       (throw (ex-info (psc/err-msg-not-found "User" eid) {:code 404 :id eid})))
                     (psc/execute! tx {:insert-into :user_avatars
                                       :values [{:user_id      eid
                                                 :content_type content-type
                                                 :bytes        bytes
                                                 :updated_at   (psc/now-iso)}]
                                       :on-conflict :user_id
                                       :do-update-set [:content_type :bytes :updated_at]})
                     (crud/update-by-id! tx :users eid {:avatar_hash hash})
                     hash))

(defn delete-avatar!
  "Remove `eid`'s profile picture. 404s when the user has none, so a repeated
  delete is distinguishable from a successful one. Returns `{:success true}`."
  [db eid acting-user-id]
  (submit-operation! [tx db {:type :user/delete-avatar
                             :project nil
                             :document nil
                             :description (str "Remove profile picture for user " eid)
                             :user acting-user-id}]
                     (let [intern (get-internal tx eid)]
                       (when (nil? intern)
                         (throw (ex-info (psc/err-msg-not-found "User" eid) {:code 404 :id eid})))
                       (when (nil? (:user/avatar-hash intern))
                         (throw (ex-info (str "User " eid " has no profile picture")
                                         {:code 404 :id eid})))
                       (psc/execute! tx {:delete-from :user_avatars :where [:= :user_id eid]})
                       (crud/update-by-id! tx :users eid {:avatar_hash nil})
                       eid)))

(defn- audit-and-cascade-project-memberships!
  "For every project this user was a member of, snapshot the ACL,
  explicitly delete the user's project_users row(s), and emit a
  synthetic :projects audit so the membership transition is visible
  in `audit_writes` (vs. silently swept by FK ON DELETE CASCADE).

  Each project's removal is an operation of its own under that project,
  of the type a maintainer's removal of that role has
  (`:project/remove-writer` and so on), nested in the deactivation and
  committed with it, so the project's History and Activity say who left
  it and when (ACL6-1). Filed under no project, the deactivation was in
  the instance-wide log only.

  `requiring-resolve` dodges the project ↔ user namespace cycle (project
  already requires user; the reverse static require would be circular)."
  [tx user-id acting-user-id]
  (let [snapshot (requiring-resolve 'plaid.sql.project/fetch-project-acl-snapshot)
        emit-audit (requiring-resolve 'plaid.sql.project/audit-project-acl-change!)
        memberships (psc/q tx {:select-distinct [:project_id :role]
                               :from [:project_users]
                               :where [:= :user_id user-id]})]
    (doseq [[pid rows] (group-by :project_id memberships)]
      (let [role (:role (first rows))
            r (binding [op/*custom-description* nil]
                (submit-operation! [inner tx {:type (keyword "project" (str "remove-" role))
                                              :project pid
                                              :document nil
                                              :description (str "Remove " role " " user-id " from project " pid
                                                                ": account deactivated")
                                              :user acting-user-id}]
                                   (let [pre-acl (snapshot inner pid)]
                                     ;; Explicit DELETE before the user row goes — keeps the FK
                                     ;; CASCADE that fires on the user delete a no-op (the rows are
                                     ;; already gone), and lets `audit-project-acl-change!` see the
                                     ;; new post-state cleanly.
                                     (psc/execute! inner {:delete-from :project_users
                                                          :where [:and
                                                                  [:= :project_id pid]
                                                                  [:= :user_id user-id]]})
                                     (emit-audit inner pid pre-acl))))]
        (when-not (:success r)
          (throw (ex-info (:error r) {:code (:code r)})))))))

(defn- projects-where-user-is-sole-maintainer
  "Return project ids for which `eid` is the ONLY user holding the
  'maintainer' role. Used by `deactivate` to reject the FK-cascade-driven
  loss of the last maintainer — without this guard, the cascade would
  silently leave a project unrecoverable.

  The question is asked here about every project at once, and by
  `plaid.sql.project`'s role writes about the one project they touch. One
  query answers both (`requiring-resolve` for the same namespace-cycle
  reason as the cascade helpers above)."
  [tx eid]
  ((requiring-resolve 'plaid.sql.project/sole-maintainer-project-ids) tx eid nil))

(defn- revoke-all-api-tokens!
  "Soft-revoke every active API token owned by `user-id`, inside the
  caller's op tx (audited :update rows under the caller's op — vs
  api-token/revoke! which opens its own op). Part of deactivation: a
  deactivated user's machine credentials must die with their login."
  [tx user-id ts]
  (let [token-ids (->> (psc/q tx {:select [:id]
                                  :from [:api_tokens]
                                  :where [:and
                                          [:= :user_id user-id]
                                          [:= :revoked_at nil]]})
                       (mapv :id))]
    (doseq [tid token-ids]
      (crud/update-by-id! tx :api_tokens tid {:revoked_at ts}))))

(declare deactivate*)

(defn deactivate
  "Deactivate a user by ID (the DELETE /users/:id semantics). Users are
  NEVER hard-deleted: `operations.user_id`/`operations.token_id` FKs
  deliberately block it because audit attribution must survive forever.
  Deactivation instead:
    - sets `deactivated_at` (audited :update; login + JWT validation
      reject deactivated users),
    - bumps `password_changes` so live session tokens die immediately
      (belt and braces alongside the JWT-validation check),
    - strips project memberships (audited
      synthetic rows, same as the old delete),
    - revokes all the user's API tokens (audited),
    - releases every service id the user claimed (unaudited, as claims
      are), so another account can run a service under it,
    - deletes the notifications the user received (unaudited, as
      notifications are).
  The email address stays reserved. Reversible via `reactivate` (which does
  NOT restore memberships, tokens or notifications)."
  [db eid acting-user-id]
  ;; The per-project removals are operations nested in this one: their audit
  ;; events wait for the commit, as `plaid.sql.project/remove-vocab`'s do.
  (if op/*deferred-events*
    (deactivate* db eid acting-user-id)
    (let [events (atom [])
          r (binding [op/*deferred-events* events]
              (deactivate* db eid acting-user-id))]
      (when (:success r)
        (op/flush-deferred-events! @events))
      r)))

(defn- deactivate*
  [db eid acting-user-id]
  (submit-operation! [tx db {:type :user/deactivate
                             :project nil
                             :document nil
                             :description (str "Deactivate user " eid)
                             :user acting-user-id}]
                     (let [existing (psc/fetch-by-id tx :users eid)]
                       (when (nil? existing)
                         (throw (ex-info (psc/err-msg-not-found "User" eid) {:code 404 :id eid})))
                       (when (some? (:deactivated_at existing))
                         (throw (ex-info (str "User " eid " is already deactivated")
                                         {:code 400 :id eid})))
                       ;; Refuse deactivation if it would leave
                       ;; the system or any project without a required
                       ;; principal. Two distinct invariants, both
                       ;; reported as 400:
                       ;;   - last global admin must remain;
                       ;;   - every project must keep >=1 maintainer.
                       ;; `existing` is the raw users row (SQLite INTEGER
                       ;; for is_admin), so coerce to boolean here.
                       (when (and (boolean (and (some? (:is_admin existing))
                                                (not (zero? (long (:is_admin existing))))))
                                  (zero? (count-other-admins tx eid)))
                         (throw (ex-info (str "Cannot deactivate the last admin (" eid ")")
                                         {:code 400 :id eid})))
                       (let [orphan-projects (projects-where-user-is-sole-maintainer tx eid)]
                         (when (seq orphan-projects)
                           ;; Named by project, not id: an id in the message
                           ;; is all a screen can drop, and the reason with it.
                           (let [names (->> (psc/fetch-ids tx :projects orphan-projects)
                                            (map #(str "\"" (:name %) "\""))
                                            sort)]
                             (throw (ex-info
                                     (str "Cannot deactivate " eid
                                          ": they are the only maintainer of "
                                          (clojure.string/join ", " names) ".")
                                     {:code 400 :id eid :projects orphan-projects})))))
                       (audit-and-cascade-project-memberships! tx eid acting-user-id)
                       (let [ts (:ts psaw/*op*)]
                         (revoke-all-api-tokens! tx eid ts)
                         (service-registry/release-all-of! tx eid)
                         ;; Their notifications go with the account
                         ;; (unaudited, as notifications are).
                         (psc/execute! tx {:delete-from :notifications :where [:= :recipient_id eid]})
                         (crud/update-by-id! tx :users eid
                                             {:deactivated_at ts
                                              :password_changes (inc (or (:password_changes existing) 0))}))
                       eid)))

(defn reactivate
  "Clear a user's `deactivated_at`, restoring their ability to log in.
  Does NOT restore project memberships or API
  tokens — those were genuinely removed (audited) at deactivation and
  must be re-granted deliberately. `password_changes` keeps its bumped
  value (it's a monotonic counter; old tokens stay dead)."
  [db eid acting-user-id]
  (submit-operation! [tx db {:type :user/reactivate
                             :project nil
                             :document nil
                             :description (str "Reactivate user " eid)
                             :user acting-user-id}]
                     (let [existing (psc/fetch-by-id tx :users eid)]
                       (when (nil? existing)
                         (throw (ex-info (psc/err-msg-not-found "User" eid) {:code 404 :id eid})))
                       (when (nil? (:deactivated_at existing))
                         (throw (ex-info (str "User " eid " is not deactivated")
                                         {:code 400 :id eid})))
                       (crud/update-by-id! tx :users eid {:deactivated_at nil})
                       eid)))
