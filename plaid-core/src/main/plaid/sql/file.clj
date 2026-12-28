(ns plaid.sql.file
  "Files: what a project holds beside its documents, a document's recording
  among them (the file whose row names the document). See the
  `20261227120000-files` migration for the table and `plaid.media.storage`
  for the bytes.

  Rows are written outside the audited helpers. Each write is an operation of
  the audit log all the same, with a description and no row image, so there
  is no time travel and no undo of one.

  The order of every write is what keeps rows and bytes together. The bytes
  are staged before the operation, so the write lock is not held while
  hundreds of megabytes are copied, and moved into place last inside its
  transaction. They are deleted only after the row's delete has committed.
  That delete, a cascade's too, also writes the id to `deleted_files` (a
  trigger, see `20261228120000-deleted-files`), by which the sweep at the next
  start removes bytes a crash left."
  (:require [clojure.string :as str]
            [plaid.media.envelope :as envelope]
            [plaid.media.storage :as media]
            [plaid.server.config :refer [config]]
            [plaid.sql.common :as psc]
            [plaid.sql.datasource :as psd]
            [plaid.sql.operation :as op :refer [submit-operation!]]
            [plaid.sql.pagination :as pagination]
            [plaid.util.canonical :as canonical]
            [plaid.util.storable-text :as storable]
            [taoensso.timbre :as log])
  (:refer-clojure :exclude [get]))

;; ============================================================
;; Names
;; ============================================================

(def ^:const max-name-length
  "Ceiling on a name, in code points."
  255)

(defn- name-length [^String s] (.codePointCount s 0 (.length s)))

(defn- validate-name!
  "Throw a 400 unless `v` can be a file's name."
  [v]
  (when-not (string? v)
    (throw (ex-info "File name must be a string" {:code 400})))
  (when-not (psc/visible? v)
    (throw (ex-info "File name cannot be blank" {:code 400})))
  (when (> (name-length v) max-name-length)
    (throw (ex-info (str "File name exceeds " max-name-length " characters")
                    {:code 400 :length (name-length v)})))
  (when (re-find #"[/\\\p{Cc}]" v)
    (throw (ex-info "File name cannot contain a slash, a backslash or a control character" {:code 400})))
  (storable/assert-storable! "File name" v))

(defn- sent-name
  "The name of an upload sent as `filename`: composed, without any folder
  part, control characters as `_`. A browser and both clients send a double
  quote in a multipart file name as %22, so that is read as one."
  ^String [filename]
  (let [n (canonical/nfc (str/replace (str filename) "%22" "\""))
        from (inc (max (.lastIndexOf n "/") (.lastIndexOf n "\\")))]
    (str/replace (subs n from) #"\p{Cc}" "_")))

(defn- recording-name
  "The name of a recording sent as `filename`. A recording is never refused
  for its name: a blank one is named after its `extension`, and a long one is
  cut, keeping the ending."
  [filename extension]
  (let [n (sent-name filename)]
    (cond
      (not (psc/visible? n)) (str "recording." extension)
      (<= (name-length n) max-name-length) n
      :else (let [ending (or (re-find #"\.[^.]{1,20}$" n) "")
                  kept (.offsetByCodePoints n 0 (- max-name-length (name-length ending)))]
              (str (subs n 0 kept) ending)))))

;; ============================================================
;; Reads
;; ============================================================

(def ^:private columns
  "A row with its document's name beside it."
  [:* [{:select [:documents.name] :from [:documents]
        :where [:= :documents.id :files.document_id]} :document_name]])

(defn- row->file [row]
  (when row
    (cond-> {:file/id         (:id row)
             :file/project    (:project_id row)
             :file/name       (:name row)
             :file/type       (:type row)
             :file/size       (:size row)
             :file/sha256     (:sha256 row)
             :file/created-by (:created_by row)
             :file/created-at (:created_at row)}
      (:document_id row) (assoc :file/document {:id (:document_id row) :name (:document_name row)})
      (:duration row)    (assoc :file/duration (:duration row)))))

(defn get
  "Read one file's record by id, or nil."
  [db id]
  (row->file (psc/q1 db {:select columns :from [:files] :where [:= :id id]})))

(defn project-id
  "The project holding this file, or nil."
  [db id]
  (:project_id (psc/fetch-by-id db :files id)))

(defn list-in-project
  "The files of `project-id`, recordings among them, by name,
  keyset-paginated."
  [db project-id {:keys [limit cursor-vals]}]
  (pagination/paginate db {:select      columns
                           :from        :files
                           :base-where  [:= :project_id project-id]
                           :order-by    [:name :id]
                           :limit       limit
                           :cursor-vals cursor-vals
                           :row->entity row->file}))

;; ============================================================
;; How much a project's files may take
;; ============================================================

(defn- max-bytes
  "The limit in force for a project whose `files_max_bytes` is `own`, in
  bytes, or nil for none. nil in `own` is the server's setting. 0 is no limit
  in both."
  [own]
  (let [n (if (nil? own)
            (some-> config :plaid.media/config :max-project-files-mb media/mb->bytes)
            own)]
    (when (and n (pos? n)) n)))

(defn server-max-bytes
  "The limit of a project that has none of its own, in bytes, nil for none."
  []
  (max-bytes nil))

(defn usage
  "What the files of each of `projects`, `projects` rows, take and may take,
  by project id: `{:used-bytes :max-bytes :own-limit}`. `:max-bytes` is nil
  for no limit, and `:own-limit` says whether an admin gave the project a
  limit of its own, \"no limit\" being one. Added up from the rows each
  time, recordings included, so no count is kept that could be wrong."
  [db projects]
  (let [ids (mapv :id projects)
        used (when (seq ids)
               (into {} (map (juxt :project_id :used))
                     (psc/q db {:select [:project_id [[:sum :size] :used]]
                                :from [:files]
                                :where [:in :project_id ids]
                                :group-by [:project_id]})))]
    (into {}
          (map (fn [{:keys [id files_max_bytes]}]
                 [id {:used-bytes (clojure.core/get used id 0)
                      :max-bytes (max-bytes files_max_bytes)
                      :own-limit (some? files_max_bytes)}]))
          projects)))

(defonce ^:private awaited
  ;; The recordings of document copies already made, whose own rows come after
  ;; the copy has committed: the copy's id -> {:project :size}.
  (atom {}))

(defn- awaited-bytes
  "What the recordings still to come of the copies made in project `pid` will
  take. A copy that is not there was rolled back or deleted, and is forgotten:
  whoever asks holds the write lock, so no copy is half made."
  [tx pid]
  (let [here (into {} (filter #(= pid (:project (val %)))) @awaited)]
    (if (empty? here)
      0
      (let [made (into {} (map (juxt :id :file))
                       (psc/q tx {:select [:d.id [:f.id :file]]
                                  :from [[:documents :d]]
                                  :left-join [[:files :f] [:= :f.document_id :d.id]]
                                  :where [:in :d.id (vec (keys here))]}))]
        (swap! awaited #(apply dissoc % (remove (partial contains? made) (keys here))))
        (transduce (keep (fn [[id {:keys [size]}]]
                           (when (and (contains? made id) (nil? (made id))) size)))
                   + 0 here)))))

(defn- used-bytes-of
  "What project `pid`'s files take, with the recordings on their way."
  [tx pid]
  (+ (or (:used (psc/q1 tx {:select [[[:sum :size] :used]] :from [:files] :where [:= :project_id pid]})) 0)
     (awaited-bytes tx pid)))

(defn- refuse-over-limit!
  "Throw the refusal of `size` more bytes in project `pid` when they would
  take its files over its limit: 413, as a file too large is, told from that
  one by `project-full`. Called in the transaction that inserts the row, so
  of two uploads at once the second counts the first. `before` is what the
  files took before this write removed any: a write that leaves them taking no
  more than that is let through, over the limit or not."
  [tx pid size before]
  (when-let [row (psc/fetch-by-id tx :projects pid)]
    (let [max-bytes (max-bytes (:files_max_bytes row))
          used-bytes (used-bytes-of tx pid)]
      (when (and max-bytes (> (+ used-bytes size) (max max-bytes before)))
        (throw (ex-info (str "Over the project's file limit: " used-bytes " of " max-bytes " bytes are used.")
                        {:code 413
                         :plaid/body {:project-full true
                                      :project-max-bytes max-bytes
                                      :project-used-bytes used-bytes
                                      :size size}}))))))

(defn hold-room!
  "Refuse a document's copy, with nothing copied, when its `recording` has no
  room in the project (`refuse-over-limit!`), else keep the room until
  `copy-recording!` has stored it. The copy `doc-id` is made in `tx` and its
  recording after the commit, so the limit is asked here and only here: a copy
  is refused whole or made whole, however the project fills between."
  [tx {:keys [project_id size]} doc-id]
  (refuse-over-limit! tx project_id size 0)
  (swap! awaited assoc doc-id {:project project_id :size size}))

;; ============================================================
;; Storing
;; ============================================================

(def ^:private not-stored "Could not store the file.")

(defn- drop-unnamed-bytes!
  "Remove the bytes this call put in place for file `id`, whose write failed.
  They stay when a row names them after all, or when that cannot be read: a
  commit can fail and yet have landed."
  [db id]
  (try
    (when (nil? (psc/fetch-by-id db :files id))
      (media/delete-bytes! id))
    (catch Exception e
      (log/warn e "Could not tell whether file" id "has a row, so its bytes stay"))))

(defn- insert-with-bytes!
  "Insert `row` and move `staged` into place, last. `put?` is set once the
  bytes are there. A filesystem failure throws a 500, logged here. The caller
  has held the file to the project's limit."
  [tx row staged put?]
  (psc/execute! tx {:insert-into :files :values [(merge row (select-keys staged [:size :sha256]))]})
  (try
    (media/put-in-place! staged (:id row))
    (vreset! put? true)
    (catch java.io.IOException e
      (log/error e "Could not put the bytes of file" (:id row) "in place")
      (throw (ex-info not-stored {:code 500})))))

(defn store!
  "Store `temp-file` as the file `row` describes, as the one operation
  `op-attrs`. `row` lacks the size, the hash, who and when, filled in here.
  `check!` is called with the transaction before the insert, and refuses by
  throwing. Refused too when the project's limit has no room for it. Returns
  `submit-operation*`'s result, `:extra` what `check!` returned."
  [db op-attrs temp-file row check!]
  (if-let [staged (try (media/stage! temp-file)
                       (catch Exception e
                         (log/error e "Could not stage an upload")
                         nil))]
    (let [put? (volatile! false)
          result (try
                   (submit-operation! [tx db op-attrs]
                                      (let [pid (:project_id row)
                                            before (used-bytes-of tx pid)
                                            checked (check! tx)]
                                        (refuse-over-limit! tx pid (:size staged) before)
                                        (insert-with-bytes! tx
                                                            (assoc row
                                                                   :created_by (:user op-attrs)
                                                                   :created_at (op/op-ts))
                                                            staged put?)
                                        checked))
                   (finally (media/unstage! staged)))]
      (when (and @put? (not (:success result)))
        (drop-unnamed-bytes! db (:id row)))
      result)
    {:success false :code 500 :error not-stored}))

(defn- refuse-deleted-id!
  "Throw a 409 when `id`, a client's for a new file, was a deleted file's. A
  record in `deleted_files` then always speaks of bytes someone deleted, and
  never of a later file's: a database put back from a backup made between the
  two would have the sweep remove the only copy of the later one, and a media
  folder put back would show the earlier one's bytes as the later one's."
  [tx id]
  (when (and id (psc/fetch-by-id tx :deleted_files id))
    (throw (psc/id-taken "file" id true))))

(defn create
  "Store `temp-file`, sent as `filename`, as a file of `project-id`. `:id` is
  a client's UUIDv7 for it, else the server mints one. Returns the operation's
  result with the new id as `:extra`."
  [db project-id {:keys [id filename temp-file]} user-id]
  (let [file-name (sent-name filename)
        new-id (or id (psc/new-uuid))
        refusal (or (try (validate-name! file-name)
                         nil
                         (catch clojure.lang.ExceptionInfo e
                           {:code (:code (ex-data e)) :error (ex-message e)}))
                    (when (zero? (.length ^java.io.File temp-file))
                      {:code 400 :error "The file is empty."})
                    (when-let [large (media/too-large temp-file)]
                      {:code 413 :error (:error large) :error-body (select-keys large [:max-bytes :size])}))]
    (if refusal
      (assoc refusal :success false)
      (store! db
              {:type        :file/create
               :project     project-id
               :document    nil
               :description (str "Upload file \"" file-name "\"")
               :user        user-id}
              temp-file
              {:id new-id :project_id project-id :name file-name
               :type (media/label-type temp-file file-name)}
              (fn [tx]
                (psc/claim-ids! tx :files "file" [id])
                (refuse-deleted-id! tx id)
                (when (nil? (psc/fetch-by-id tx :projects project-id))
                  (throw (ex-info (psc/err-msg-not-found "Project" project-id)
                                  {:code 400 :id project-id})))
                new-id)))))

(defn- compute-envelope!
  "The waveform envelope of `doc-id`'s recording, just stored as file `id`.
  Never throws."
  [doc-id id]
  (envelope/compute! (media/get-media-dir) doc-id (media/bytes-of id)))

(defn store-recording!
  "Store `temp-file` as the recording of `doc-id`, as the one operation
  `op-attrs`. `checked` is `media/check-recording`'s answer for it, and
  `taken!` is called, and must throw, when the document has a recording. One
  whose bytes are missing is no recording: it is replaced. The waveform
  envelope is computed before this returns."
  [db op-attrs doc-id temp-file filename {:keys [content-type extension duration]} taken!]
  (let [id (psc/new-uuid)
        result (store! db op-attrs temp-file
                       {:id id :project_id (:project op-attrs) :document_id doc-id
                        :name (recording-name filename extension)
                        :type (media/recording-type content-type)
                        :duration (some-> duration double)}
                       (fn [tx]
                         (when-let [there (media/recording tx doc-id)]
                           (when (media/bytes-version (:id there))
                             (taken! tx))
                           (psc/execute! tx {:delete-from :files :where [:= :id (:id there)]}))
                         {:extension extension :content-type content-type}))]
    (when (:success result)
      (compute-envelope! doc-id id))
    result))

(defn copy-recording!
  "Give document `doc-id`, a copy just made, its own copy of the recording
  `source`, a `files` row. No operation of its own: the document's copy is
  one. Returns `{:success true}` or `{:success false :error msg}`.

  Nothing is stored for a document gone by now, or one that has a recording,
  or in a project being deleted, whose files are already being removed. The
  project's limit was asked when the document was copied (`hold-room!`)."
  [db source doc-id user-id]
  (let [source-bytes (media/bytes-of (:id source))
        id (psc/new-uuid)
        put? (volatile! false)
        failed {:success false :error "Could not copy the media file."}]
    (if-not (.isFile source-bytes)
      (do (swap! awaited dissoc doc-id)
          {:success false :error "No media file found"})
      (try
        (let [staged (media/stage! source-bytes)]
          (try
            (psd/retry-busy
             db "The copy of a recording" 3
             #(psd/with-tx [tx db]
                (when (nil? (psc/q1 tx {:select [:d.id]
                                        :from [[:documents :d]]
                                        :join [[:projects :p] [:= :p.id :d.project_id]]
                                        :where [:and [:= :d.id doc-id] [:= :p.deleted_at nil]]}))
                  (throw (ex-info "The document is gone." {::refused true})))
                (when (media/recording tx doc-id)
                  (throw (ex-info "Media file already exists. Delete existing file first." {::refused true})))
                (insert-with-bytes! tx
                                    (assoc (select-keys source [:project_id :name :type :duration])
                                           :id id
                                           :document_id doc-id
                                           :created_by user-id
                                           :created_at (psc/now-iso))
                                    staged put?)))
            (finally (media/unstage! staged))))
        (compute-envelope! doc-id id)
        {:success true}
        (catch Exception e
          (when @put? (drop-unnamed-bytes! db id))
          (if (::refused (ex-data e))
            (assoc failed :error (ex-message e))
            (do (log/error e "Failed to copy the recording" (:id source) "to document" doc-id)
                failed)))
        (finally (swap! awaited dissoc doc-id))))))

;; ============================================================
;; Renaming and deleting
;; ============================================================

(defn- not-found [id]
  (ex-info (psc/err-msg-not-found "File" id) {:code 404 :id id}))

(defn rename
  "Rename a file. The name it already has writes nothing, no entry either."
  [db id new-name user-id]
  (let [old (:name (psc/fetch-by-id db :files id))]
    (if (and old (= old new-name))
      {:success true}
      (submit-operation! [tx db {:type        :file/rename
                                 :project     (project-id db id)
                                 :document    nil
                                 :description (str "Rename file \"" old "\" to \"" new-name "\"")
                                 :user        user-id}]
                         (when (nil? (psc/fetch-by-id tx :files id))
                           (throw (not-found id)))
                         (validate-name! new-name)
                         (psc/execute! tx {:update :files :set {:name new-name} :where [:= :id id]})
                         nil))))

(defn delete-row!
  "Delete a file's row inside a write's transaction. The caller hands `row` to
  `remove-bytes-after-commit!` once the write has succeeded."
  [tx row]
  (psc/execute! tx {:delete-from :files :where [:= :id (:id row)]}))

(defn remove-bytes-after-commit!
  "Remove the bytes of `row`, a `files` row the write just made deleted, once
  that is durable: at once, or when the atomic batch commits. A recording's
  waveform envelope goes too, unless the document has another recording by
  then, whose envelope it would be. Never throws."
  [db {:keys [id document_id]}]
  (let [db (op/root-db db)]
    (op/after-commit!
     (fn []
       (media/delete-bytes! id)
       (when document_id
         (try
           (when (nil? (media/recording db document_id))
             (envelope/delete! (media/get-media-dir) document_id))
           (catch Exception e
             (log/warn e "Could not remove the waveform envelope of" document_id))))))))

(defn delete
  "Delete a file. A document's recording is in use and refused (409, with the
  document): it is deleted from the document, or with it."
  [db id user-id]
  (let [deleted (volatile! nil)
        result (submit-operation! [tx db {:type        :file/delete
                                          :project     (project-id db id)
                                          :document    nil
                                          :description (str "Delete file \"" (:name (psc/fetch-by-id db :files id)) "\"")
                                          :user        user-id}]
                                  (let [row (psc/fetch-by-id tx :files id)]
                                    (when (nil? row)
                                      (throw (not-found id)))
                                    (when-let [doc-id (:document_id row)]
                                      (throw (ex-info "This file is the recording of a document."
                                                      {:code 409
                                                       :plaid/body {:in-use true
                                                                    :document {:id doc-id
                                                                               :name (:name (psc/fetch-by-id tx :documents doc-id))}}})))
                                    (delete-row! tx row)
                                    (vreset! deleted row)
                                    nil))]
    (when (:success result)
      (remove-bytes-after-commit! db @deleted))
    result))

(defn delete-project-bytes!
  "Remove the bytes of every file of project `pid`, which must be being
  deleted: it takes no more files, and its rows go with it. Returns how many
  could not be removed, which the sweep takes."
  [db pid]
  (let [rows (psc/q db {:select [:f.id :f.document_id]
                        :from [[:files :f]]
                        :join [[:projects :p] [:= :p.id :f.project_id]]
                        :where [:and [:= :f.project_id pid] [:<> :p.deleted_at nil]]})]
    (doseq [{:keys [document_id]} rows :when document_id]
      (envelope/delete! (media/get-media-dir) document_id))
    (count (remove #(media/delete-bytes! (:id %)) rows))))
