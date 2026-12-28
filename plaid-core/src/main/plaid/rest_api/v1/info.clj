(ns plaid.rest-api.v1.info
  "What a client has to know about this server before it acts.

  Every limit here is enforced somewhere else and, until now, was learnable
  only by exceeding it. That is fine for a script and bad for a person: a
  browser cannot tell someone their recording is too large until it has spent
  ten minutes uploading it. Clients read this once and can then say what will
  happen before it happens.

  Unauthenticated on purpose. These are the shape of the API, not secrets, and
  a client needs them before it has a session to ask with."
  (:require [plaid.rest-api.v1.batch :as batch]
            [plaid.rest-api.v1.imports :as imports]
            [plaid.media.storage :as media]
            [plaid.query.ast :as query-ast]
            [plaid.query.desugar :as query-desugar]
            [plaid.sql.announcement :as announcement]
            [plaid.sql.comment :as comment]
            [plaid.sql.metadata :as metadata]
            [plaid.server.config :refer [config]]
            [plaid.server.locks :as locks]
            [plaid.sql.file :as file]
            [plaid.sql.guideline :as guideline]
            [plaid.sql.user :as user]
            [plaid.sql.user-data :as user-data]))

(defn- mb->bytes
  "The megabytes of a request's body, 1,048,576 bytes each. A file's are a
  million (`plaid.media.storage/mb->bytes`)."
  [mb]
  (when (number? mb) (* mb 1024 1024)))

(defn limits
  "Server-enforced limits, in the units a client would compare against.

  A limit that this server's configuration does not set is left OUT rather
  than reported as null: a client reads the absence as \"unknown\" and falls
  back to acting and being refused, which is what it did before this existed.
  `project-files-bytes` is left out where there is no such limit, too.
  Reporting the shape of the config is not worth failing the request over."
  []
  (into (sorted-map)
        (remove (comp nil? val))
        {:media-file-bytes       (some-> config :plaid.media/config :max-file-size-mb media/mb->bytes)
         ;; What a project's files may take together where no admin has set
         ;; the project's own. A project's read says which holds for it.
         :project-files-bytes    (file/server-max-bytes)
         :json-body-bytes        (mb->bytes (-> config :plaid.server.http-server :max-json-body-mb))
         :batch-operations       batch/max-batch-ops
         ;; The largest body `POST /imports` takes, its own bound, so an
         ;; importer can say a document is too large before sending it.
         :import-body-bytes      (max imports/max-import-body-bytes
                                      (or (mb->bytes (-> config :plaid.server.http-server :max-json-body-mb))
                                          0))
         :metadata-depth         metadata/max-metadata-depth
         :metadata-key-count     metadata/max-metadata-key-count
         :metadata-string-length metadata/max-metadata-string-length
         :metadata-total-bytes   metadata/max-metadata-total-bytes
         :user-data-value-bytes  (user-data/max-value-bytes)
         ;; What an editor has to know before someone types: a guideline
         ;; refused at save is a page of writing held in a draft.
         :guideline-title-length guideline/max-title-length
         :guideline-body-length  guideline/max-body-length
         ;; A comment box caps what is typed at this, as the guideline
         ;; editor does with the two above.
         :comment-body-length    comment/max-body-length
         ;; And an admin's announcement form, the same way.
         :announcement-title-length announcement/max-title-length
         :announcement-body-length  announcement/max-body-length
         ;; The shortest password any account may be given, so a form can
         ;; say so before the person types it twice.
         :password-min-length    user/min-password-length
         ;; The most branches a query's :or and :seq may expand to, and the
         ;; deepest its clauses may nest. A query compiler (the Grew search)
         ;; refuses past these in its own words before sending.
         :query-branches         query-desugar/query-branch-cap
         :query-clause-depth     query-ast/max-clause-depth
         ;; The window a document lock is held for. A client reads the
         ;; `expires-at` on the acquire response first, since that names the
         ;; moment; this is what it plans with before it has one, and what it
         ;; renews against. Read through `locks/lock-expiration-ms` so the
         ;; number published is the number enforced, default included.
         :lock-expiration-ms     (locks/lock-expiration-ms)}))

(def info-routes
  [["/info"
    {:get {:summary (str "Limits this server enforces, so a client can say what will happen "
                         "before it happens rather than after a request is refused. Sizes are "
                         "in bytes. No authentication: a client needs these before it has a "
                         "session to ask with.")
           :handler (fn [_]
                      {:status 200
                       :body   {:limits (limits)}})}}]])
