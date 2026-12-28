(ns plaid.rest-api.v1.file
  "REST surface for the files a project holds. See `plaid.sql.file`.

  A file takes the project's standing, as a guideline does: reading is a
  project READ, writing a project WRITE. A document's recording is in the list
  and is uploaded, played and deleted under its document
  (`plaid.rest-api.v1.media`). Here it can be downloaded and renamed.

  Files are for downloading. The bytes are always sent as an attachment, never
  to be shown on the apps' origin, whatever type the record names."
  (:require [clojure.string :as str]
            [plaid.media.storage :as storage]
            [plaid.rest-api.v1.auth :as pra]
            [plaid.rest-api.v1.media :as media]
            [plaid.rest-api.v1.middleware :as prm]
            [plaid.rest-api.v1.pagination :as pagination]
            [plaid.sql.file :as file]
            [reitit.coercion.malli])
  (:import [java.util UUID]))

(defn- get-project-id
  "The project this request is about, from either path shape. A file that does
  not exist resolves to nil: 403 to a non-member, as for a guideline."
  [{db :db params :parameters}]
  (or (-> params :path :id)
      (some->> (-> params :path :file-id) (file/project-id db))))

(defn- not-found [file-id]
  {:status 404 :body {:error (str "File not found with id `" file-id "`")}})

(defn- from-result [result on-success]
  (if (:success result)
    (on-success result)
    (prm/op-error result {:extras? true})))

(defn- percent-encoded
  "`s` as RFC 5987 writes a value: its UTF-8 bytes, all but the attribute
  characters as %XX."
  [^String s]
  (str/join (map (fn [b]
                   (let [c (char (bit-and b 0xFF))]
                     (if (re-matches #"[A-Za-z0-9!#$&+.^_`|~-]" (str c))
                       (str c)
                       (format "%%%02X" (bit-and b 0xFF)))))
                 (.getBytes s "UTF-8"))))

(defn content-disposition
  "The header that saves a download as `file-name`: the name itself (RFC
  5987), after a plain one for a client that does not read that, with `_` for
  what a quoted ASCII string cannot hold."
  [file-name]
  (str "attachment; filename=\"" (str/replace file-name #"[^\x20-\x7E]|[\"\\%]" "_")
       "\"; filename*=UTF-8''" (percent-encoded file-name)))

(defn- content-response [{:file/keys [id name type sha256]} headers]
  (let [bytes (storage/bytes-of id)
        etag (str "\"" sha256 "\"")
        common (merge (media/media-cache-headers false)
                      media/media-safety-headers
                      {"ETag" etag
                       "Content-Disposition" (content-disposition name)})]
    (cond
      (nil? (storage/bytes-version id))
      {:status 404 :body {:error "The file's content is missing on the server."}}

      (= (clojure.core/get headers "if-none-match") etag)
      {:status 304 :headers common :body ""}

      :else
      (update (media/stream-file-response bytes type (.length bytes) (clojure.core/get headers "range"))
              :headers merge common))))

(defn- client-id
  "The `id` field of an upload: a UUID, nil when none was sent, or
  `::invalid`, which a field sent twice or as a file is too."
  [sent]
  (cond
    (nil? sent) nil
    (not (string? sent)) ::invalid
    (str/blank? sent) nil
    :else (try (UUID/fromString (str/trim sent))
               (catch IllegalArgumentException _ ::invalid))))

(def file-routes
  [["/projects/:id/files"
    {:openapi    {:security [{:auth []}]}
     :parameters {:path [:map [:id :uuid]]}}

    [""
     {:get {:summary (str "List a project's files, by name, keyset-paginated. Each has its "
                          "<body>type</body> (a label), <body>size</body> in bytes, <body>sha256</body>, and who "
                          "added it and when. A document's recording is one of them, with the "
                          "<body>document</body> (its id and name) and the <body>duration</body> in seconds when "
                          "known.")
            :middleware [[pra/wrap-reader-required get-project-id]]
            :parameters {:query (into [:map] pagination/query-params)}
            :handler (fn [{{{:keys [id]} :path query :query} :parameters db :db}]
                       (pagination/list-response query #(file/list-in-project db id %)))}

      :post {:plaid/idempotency false
             :summary (str "Upload a file of any type to a project, and answer its record. The name is the "
                           "uploaded one without any folder part. An empty file or a blank name is refused 400, "
                           "and a file over the server's limit 413 with <body>max-bytes</body>. One that would take the "
                           "project's files over their limit is refused 413 with <body>project-full</body>, "
                           "<body>project-max-bytes</body> and <body>project-used-bytes</body>. "
                           "<body>id</body>, optional, is the new file's id, a UUIDv7 the client minted (else the "
                           "server mints one). An id in use, or that a deleted file had, is refused with 409 "
                           "and <body>id-taken</body>, so an upload whose answer was lost can be sent again.")
             :middleware [[pra/wrap-writer-required get-project-id]]
             :openapi {:requestBody {:content {"multipart/form-data"
                                               {:schema {:type "object"
                                                         :properties {:file {:type "string"
                                                                             :format "binary"
                                                                             :description "The file to upload"}
                                                                      :id {:type "string"
                                                                           :format "uuid"
                                                                           :description "The new file's id, a UUIDv7"}}
                                                         :required ["file"]}}}}}
             :handler (fn [{{{:keys [id]} :path} :parameters :keys [multipart-params db] user-id :user/id}]
                        (let [{:keys [filename tempfile]} (clojure.core/get multipart-params "file")
                              new-id (client-id (clojure.core/get multipart-params "id"))]
                          (cond
                            (nil? tempfile)
                            {:status 400 :body {:error "No file provided in multipart upload"}}

                            (= ::invalid new-id)
                            {:status 400 :body {:error "id must be a UUIDv7 (RFC 9562)"}}

                            :else
                            (from-result
                             (file/create db id {:id new-id :filename filename :temp-file tempfile} user-id)
                             (fn [result] {:status 201 :body (file/get db (:extra result))})))))}}]]

   ["/files/:file-id"
    {:openapi {:security [{:auth []}]}
     :parameters {:path [:map [:file-id :uuid]]}}

    [""
     {:get {:summary "Read one file's record, without its content."
            :middleware [[pra/wrap-reader-required get-project-id]]
            :handler (fn [{{{:keys [file-id]} :path} :parameters db :db}]
                       (if-let [f (file/get db file-id)]
                         {:status 200 :body f}
                         (not-found file-id)))}

      :patch {:summary (str "Rename a file, a document's recording too, and answer its record. A name is at most "
                            "255 characters, with no slash, backslash or control character. The name it already "
                            "has writes nothing.")
              :middleware [[pra/wrap-writer-required get-project-id]]
              :parameters {:body [:map [:name :string]]}
              :handler (fn [{{{:keys [file-id]} :path {:keys [name]} :body} :parameters
                             db :db user-id :user/id}]
                         (from-result
                          (file/rename db file-id name user-id)
                          (fn [_] {:status 200 :body (file/get db file-id)})))}

      :delete {:summary (str "Delete a file. Its content cannot be brought back. A document's recording is refused "
                             "409 with <body>in-use</body> and the <body>document</body> (its id and name): it is "
                             "deleted from the document, or with it.")
               :middleware [[pra/wrap-writer-required get-project-id]]
               :handler (fn [{{{:keys [file-id]} :path} :parameters db :db user-id :user/id}]
                          (from-result
                           (file/delete db file-id user-id)
                           (fn [_] {:status 204})))}}]

    ["/content"
     {:get {:summary (str "Download a file's content, as an attachment under its name. Takes a byte "
                          "<code>Range</code>, and carries the <body>sha256</body> as its ETag.")
            :middleware [[pra/wrap-reader-required get-project-id]]
            :handler (fn [{{{:keys [file-id]} :path} :parameters headers :headers db :db}]
                       (if-let [f (file/get db file-id)]
                         (content-response f headers)
                         (not-found file-id)))}}]]])
