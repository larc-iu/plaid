(ns plaid.rest-api.v1.document
  (:require [clojure.string]
            [plaid.sql.datasource :as psd]
            [plaid.rest-api.v1.auth :as pra]
            [plaid.rest-api.v1.metadata :as metadata]
            [plaid.rest-api.v1.middleware :as prm]
            [plaid.rest-api.v1.media :as media]
            [plaid.history.read :as hread]
            [plaid.history.restore :as restore]
            [plaid.server.locks :as locks]
            [plaid.sql.operation :as op]
            [reitit.coercion.malli]
            [plaid.sql.document :as doc])
  (:import (java.time Instant)
           (java.time.format DateTimeParseException)))

;; Defined below; forward-declared so the auth-path history read in
;; get-project-id can be timeout-bounded like the GET handler's read.
(defn get-project-id
  "Resolve the project id for permission checks.

  A route that names its document reads only the path: the doc's project
  on the OLTP `:db`, else, for at-time GETs, audit-log reconstruction at
  `:as-of-ts`, so docs that were deleted from OLTP but existed at `ts`
  still resolve their project (the privilege check then runs against
  CURRENT ACL membership, historical ACL being out of scope per design).
  The create, which names no document, reads the body's `:project-id`."
  [{db :db params :parameters as-of-ts :as-of-ts}]
  (if-let [doc-id (-> params :path :document-id)]
    (or (doc/project-id db doc-id)
        (when as-of-ts
          ;; Reconstruction fallthrough: doc was deleted from
          ;; OLTP but may have existed at ts. A :history/pruned
          ;; throw propagates to wrap-route-as-of (outer to this
          ;; auth middleware) for a structured 400.
          (-> (hread/get-at db doc-id as-of-ts)
              :document/project)))
    (-> params :body :project-id)))

(defn- wrap-resolve-as-of
  "Resolve `:as-of-ts` once for the whole request. The permission check
  (`get-project-id`, for a document deleted since) and the handler both
  read the document at that time, and each would otherwise clamp the time
  out of any batch again. See `plaid.history.read/resolve-time`."
  [handler]
  (fn [{db :db as-of-ts :as-of-ts :as request}]
    (handler (cond-> request
               as-of-ts (assoc :as-of-ts (hread/resolve-time db as-of-ts))))))

(def ^:private document-required
  "After the gate on a route whose handler would answer for any id (the lock
  routes, which keep no row of their own): an admin naming a document that
  does not exist gets a 404, not an empty answer or a lock on nothing."
  [pra/wrap-entity-required {:table :documents :label "Document"
                             :get-id #(-> % :parameters :path :document-id)}])

(defn get-document-id [{params :parameters}]
  (-> params :path :document-id))

;; ---------------------------------------------------------------------------
;; ?layers=
;;
;; A deep read otherwise returns every layer in the document's project. An app
;; that touches only a couple of them pays for and parses all of it. `?layers=`
;; is a comma-separated list of layer ids of ANY kind (text / token / span /
;; relation); `doc/prune-to-layers` defines what survives.
;;
;; An id that is not a layer of this document's project is a 400 rather than a
;; silently smaller response: a typo'd or stale layer id would otherwise look
;; exactly like "that layer is empty", which is the worst possible failure for
;; a caller using this to decide what to render.
;; ---------------------------------------------------------------------------

(defn- parse-layer-ids
  "Split the comma-separated `?layers=` value into a set of UUIDs. Returns
  `{:layers #{...}}` (nil layers meaning no filter) or `{:invalid \"tok\"}`."
  [raw]
  (if-let [raw (not-empty (some-> raw clojure.string/trim))]
    (let [tokens (->> (clojure.string/split raw #",")
                      (map clojure.string/trim)
                      (remove empty?)
                      distinct)]
      (reduce (fn [acc t]
                (if-let [u (try (java.util.UUID/fromString t) (catch Exception _ nil))]
                  (update acc :layers (fnil conj #{}) u)
                  (reduced {:invalid t})))
              {:layers nil}
              tokens))
    {:layers nil}))

(defn- unknown-layers
  "Ids in `layers` that are not layers of `deep-doc`'s project, sorted for a
  stable error message."
  [deep-doc layers]
  (let [known (->> (doc/layer-ids-by-kind deep-doc) vals (reduce into #{}))]
    (sort (map str (remove known layers)))))

(def document-routes
  ["/documents"

   ["" {:post {:summary (str "Create a new document in a project. Requires <body>project-id</body> and <body>name</body>. "
                             "<body>id</body>, optional, is the new document's id, a UUIDv7 the client minted (else the "
                             "server mints one). An id used before, even by a document since deleted, is refused with "
                             "409 and <body>id-taken</body>. A name another document of the project holds, ignoring case, is refused "
                             "with 422 and <body>name-taken</body>, unless <body>free-name</body> is true, which takes "
                             "the first free name instead: the name itself, else \"name (2)\", \"name (3)\" and on. "
                             "The answer carries the <body>name</body> stored.")
               :middleware [[pra/wrap-writer-required get-project-id]
                            metadata/wrap-inline-metadata-shape-guard]
               :parameters {:body [:map
                                   [:id {:optional true} :uuid]
                                   [:project-id :uuid]
                                   [:name :string]
                                   [:free-name {:optional true} boolean?]
                                   [:metadata {:optional true} [:map-of string? any?]]]}
               :handler (fn [{{{:keys [id project-id name metadata free-name]} :body} :parameters db :db user-id :user/id}]
                          (let [attrs (cond-> {:document/project project-id
                                               :document/name name
                                               :document/free-name? (true? free-name)}
                                        (some? id) (assoc :document/id id))
                                result (doc/create db attrs user-id metadata)]
                            (if (:success result)
                              (prm/assoc-document-version-in-header
                               {:status 201
                                :body {:id (:extra result) :name (:name result)}}
                               db (:extra result))
                              (prm/op-error result {:extras? true}))))}}]

   ["/:document-id"
    {:parameters {:path [:map [:document-id :uuid]]}}

    ["" {:get {:summary (str "Get a document. Set <query>include-body</query> to true in order to "
                             "include all data contained in the document. With a body read, "
                             "<query>layers</query> takes a comma-separated list of layer ids "
                             "(of any kind) and returns only those layers' contents: a layer "
                             "survives when it is named or is an ancestor of a named layer, and "
                             "carries its own texts/tokens/spans/relations/vocabs only when it "
                             "is itself named. <query>as-of</query>, an ISO-8601 instant, reads the "
                             "document as it was at that moment.")
               :middleware [wrap-resolve-as-of
                            [pra/wrap-reader-required get-project-id]]
               :parameters {:query [:map
                                    [:include-body {:optional true} boolean?]
                                    [:layers {:optional true} string?]
                                    ;; Read by `prm/wrap-route-as-of` from the raw
                                    ;; query string. Declared so the API lists it.
                                    [:as-of {:optional true} string?]]}
               :handler (fn [{{{:keys [document-id]} :path
                               {:keys [include-body layers]} :query} :parameters
                              db :db
                              as-of-ts :as-of-ts}]
                          ;; `wrap-route-as-of` injects :as-of-ts when ?as-of=
                          ;; was supplied. In that case serve the read from the
                          ;; audit log (plaid.history.read); the SQL deep-read
                          ;; shape is the contract on both sides. The version
                          ;; header is OLTP-only — at-time reads can't usefully
                          ;; advise OCC against the current row.
                          (let [{:keys [invalid] named :layers} (parse-layer-ids layers)]
                            (cond
                              invalid
                              {:status 400
                               :body {:error (str "Invalid layer id " (pr-str invalid)
                                                  ". ?layers= is a comma-separated list of layer UUIDs.")}}

                              (and named (not include-body))
                              {:status 400
                               :body {:error "?layers= selects which layers a body read returns, so it requires include-body=true."}}

                              :else
                              (let [document (cond
                                               (and as-of-ts include-body)
                                               (hread/get-with-layer-data-at db document-id as-of-ts)
                                               as-of-ts
                                               (hread/get-at db document-id as-of-ts)
                                               ;; The `named` arg only narrows which rows are
                                               ;; fetched; prune-to-layers below is what shapes
                                               ;; the response, on this path and the as-of one
                                               ;; alike.
                                               include-body
                                               (doc/get-with-layer-data db document-id named)
                                               :else
                                               (doc/get db document-id))
                                    bad (when (and named document) (unknown-layers document named))]
                                (cond
                                  (nil? document)
                                  {:status 404 :body {:error "Document not found"}}

                                  (seq bad)
                                  {:status 400
                                   :body {:error (str "No such layer in this document's project: "
                                                      (clojure.string/join ", " bad))}}

                                  :else
                                  (let [body (doc/prune-to-layers document named)]
                                    (if as-of-ts
                                      {:status 200 :body body}
                                      (prm/assoc-document-version-in-header
                                       {:status 200 :body body}
                                       db document-id))))))))}
         :patch {:summary (str "Update a document. Supported keys:\n\n<body>name</body>: update a document's name. "
                               "A name another document of the project holds, ignoring case, is refused with 422 and "
                               "<body>name-taken</body>.")
                 :middleware [[pra/wrap-writer-required get-project-id]
                              [prm/wrap-document-version get-document-id]]
                 :parameters {:body [:map [:name :string]]
                              :query [:map [:document-version {:optional true} :int]]}
                 :handler (fn [{{{:keys [document-id]} :path {:keys [name]} :body} :parameters db :db user-id :user/id}]
                            (let [{:keys [success] :as result} (doc/merge db document-id {:document/name name} user-id)]
                              (if success
                                (prm/assoc-document-version-in-header
                                 {:status 200
                                  :body (doc/get db document-id)}
                                 db document-id)
                                (prm/op-error result {:extras? true}))))}
         :delete {:summary "Delete a document and all data contained."
                  :middleware [[pra/wrap-writer-required get-project-id]
                               [prm/wrap-document-version get-document-id]]
                  :parameters {:query [:map [:document-version {:optional true} :int]]}
                  :handler (fn [{{{:keys [document-id]} :path} :parameters db :db user-id :user/id}]
                             (let [{:keys [success] :as result} (doc/delete db document-id user-id)]
                               (if success
                                 {:status 204}
                                 (prm/op-error result))))}}]

    ["/restore"
     {:post {:summary (str "Restore the document to its state at <query>as-of</query> (an ISO-8601 instant), "
                           "as one operation: what was deleted since then comes back under its original id, "
                           "what was added since is removed, and what changed is set back, across every layer. "
                           "A layer deleted since then, or a vocabulary entry that no longer exists, is skipped and "
                           "reported under <body>skipped</body>. A link whose entry of that time no longer exists, while a link "
                           "lives now under the same id (moved by a merge), stays as it is now and is reported under "
                           "<body>kept</body> ({kind, count, reason}), unless a token it covers now is removed by the restore. "
                           "A name another document holds now stays with it, and the document "
                           "keeps its current name, reported under <body>name-kept</body> ({name, taken}: the name kept and "
                           "the other document's name). The response is a summary of the changes. "
                           "With <query>dry-run</query> true nothing is written and the summary says what would change. "
                           "Requires maintainer privileges.")
             :middleware [[pra/wrap-maintainer-required get-project-id]
                          [prm/wrap-document-version get-document-id]]
             ;; One document: open to a delegated token (`pra/token-scope-gate`).
             :plaid/document-maintainer true
             :parameters {:query [:map
                                  [:as-of :string]
                                  [:dry-run {:optional true} boolean?]
                                  [:document-version {:optional true} :int]]}
             :handler (fn [{{{:keys [document-id]} :path
                             {:keys [as-of dry-run]} :query} :parameters
                            db :db
                            user-id :user/id}]
                        (let [ts (try (Instant/parse as-of)
                                      (catch DateTimeParseException _ nil))]
                          (cond
                            (nil? ts)
                            {:status 400
                             :body {:error (str "Invalid as-of value (expected ISO-8601 instant, e.g. "
                                                "2026-05-28T09:00:00Z): " as-of)}}

                            dry-run
                            (try
                              {:status 200 :body (restore/preview db document-id ts)}
                              (catch clojure.lang.ExceptionInfo e
                                (let [{:keys [code type]} (ex-data e)]
                                  (if (= type :history/pruned)
                                    {:status 400 :body {:error (ex-message e)}}
                                    {:status (or code 500)
                                     :body {:error (if (and code (< code 500)) (ex-message e) "Internal error")}}))))

                            :else
                            (let [{:keys [success extra] :as result} (restore/restore db document-id ts user-id)]
                              (if success
                                (prm/assoc-document-version-in-header
                                 {:status 200 :body extra}
                                 db document-id)
                                (prm/op-error result))))))}}]

    ["/copy"
     {:post {:summary (str "Copy the document and everything in it into a new document of the same "
                           "project, named <body>name</body>, as one operation. Every layer and every "
                           "vocabulary entry the source points at is shared with the copy, whose texts, "
                           "tokens, spans, relations and vocab links are the source's under fresh ids, "
                           "with their metadata. A metadata value that is exactly the id of a copied row, "
                           "or of the source document, is rewritten to the copy's id for it. "
                           "Comments do not travel. The media file does, unless "
                           "<body>include-media</body> is false. If it cannot be copied the copy is otherwise complete, "
                           "and the response carries <body>media-error</body> only for a request sent without an "
                           "Idempotency-Key: with one (as both clients send), read the copy, whose "
                           "<body>media-url</body> is absent when it has no file. "
                           "Requires writer privileges. <body>id</body>, optional, is the copy's id, a UUIDv7 "
                           "the client minted (else the server mints one). An id used before is refused with 409 "
                           "and <body>id-taken</body>. The rows inside the copy always get fresh server ids. "
                           "A name another document of the project holds, ignoring case, is refused with 422 and "
                           "<body>name-taken</body>, unless <body>free-name</body> is true, which takes the first "
                           "free name instead: the name itself, else \"name (2)\", \"name (3)\" and on. The answer "
                           "carries the <body>name</body> stored.")
             :middleware [[pra/wrap-writer-required get-project-id]]
             :parameters {:body [:map
                                 [:id {:optional true} :uuid]
                                 [:name :string]
                                 [:include-media {:optional true} boolean?]
                                 [:free-name {:optional true} boolean?]]}
             :handler (fn [{{{:keys [document-id]} :path
                             {:keys [id name include-media free-name]} :body} :parameters
                            db :db
                            user-id :user/id}]
                        (let [{:keys [success extra] :as result}
                              (doc/copy db document-id name user-id
                                        {:include-media? (if (some? include-media) include-media true)
                                         :id id
                                         :free-name? (true? free-name)})]
                          (if success
                            (prm/assoc-document-version-in-header
                             {:status 201 :body extra}
                             db (:id extra))
                            (prm/op-error result {:extras? true}))))}}]

    ["/lock"
     {:plaid/idempotency false
      :get {:summary "Get information about a document lock"
            :middleware [[pra/wrap-reader-required get-project-id] document-required]
            :handler (fn [{{{:keys [document-id]} :path} :parameters}]
                       (if-let [lock-info (locks/get-lock-info document-id)]
                         {:status 200
                          :body {:user-id (:user-id lock-info)
                                 :expires-at (:expires-at lock-info)}}
                         {:status 204}))}

      :post {:summary (str "Acquire or renew a document lock. Without <body>lock-id</body> this takes the "
                           "lock as a new holder, and answers 423 while anyone holds it, the same user "
                           "included. The answer's <body>lock-id</body> names the holder. Sent back as "
                           "<body>lock-id</body>, it renews that holder's lock while it is live, and "
                           "answers 423 once it has expired or been dropped, even when nobody holds the "
                           "document now. <body>new-lock-id</body> is an acquire that names its own holder "
                           "id, so a client whose answer was lost can release the lock it may hold. "
                           "Sent again while that holder has the lock, it answers 200. An acquire "
                           "waits for a write already under way to commit. Writes carry no lock id: "
                           "they pass for the user who holds the lock.")
             :middleware [[pra/wrap-writer-required get-project-id] document-required]
             :parameters {:query [:map
                                  [:lock-id {:optional true} [:string {:min 1}]]
                                  [:new-lock-id {:optional true} [:string {:min 1}]]]}
             :handler (fn [{{{:keys [document-id]} :path {:keys [lock-id new-lock-id]} :query} :parameters
                            db :db
                            user-id :user/id}]
                        ;; A renewal never takes a free document. An acquire
                        ;; takes one under a fresh id, or under the id the
                        ;; client minted, which lets a client that never heard
                        ;; the answer still release what it may hold.
                        (if (and lock-id new-lock-id)
                          {:status 400
                           :body {:error "Send lock-id to renew or new-lock-id to acquire, not both."}}
                          (let [renewal? (some? lock-id)
                                lock-id (or lock-id new-lock-id (locks/new-lock-id))
                                result (if renewal?
                                         (locks/renew-lock! document-id user-id lock-id)
                                         (op/acquire-document-lock! db document-id user-id lock-id))
                                info (locks/get-lock-info document-id)]
                            ;; Read back only when it is still this holder's, so
                            ;; a lock force-released and taken again in between
                            ;; never answers with the new holder's id.
                            (cond
                              (= :busy result)
                              {:status 503
                               :body psd/busy-body}

                              (and (#{:acquired :refreshed} result) (= lock-id (:lock-id info)))
                              {:status 200
                               :body (select-keys info [:lock-id :user-id :expires-at])}

                              (and (= :lapsed result) (nil? info))
                              {:status 423
                               :body {:error "Document lock has lapsed"}}

                              :else
                              {:status 423
                               :body {:error "Document is locked"
                                      :user-id (:user-id info)}}))))}

      :delete {:summary (str "Release a document lock. <body>lock-id</body> is the id the acquire "
                             "answered with, and only that holder's lock is released. Answers 204 "
                             "either way.")
               :middleware [[pra/wrap-writer-required get-project-id] document-required]
               ;; Optional in the schema so a release without it is told what
               ;; to send, not handed the generic validation message.
               :parameters {:query [:map [:lock-id {:optional true} [:string {:min 1}]]]}
               :handler (fn [{{{:keys [document-id]} :path {:keys [lock-id]} :query} :parameters
                              user-id :user/id}]
                          (if (nil? lock-id)
                            {:status 400
                             :body {:error "Name the lock to release with lock-id, the id its acquire answered with."}}
                            (let [result (locks/release-lock! document-id user-id lock-id)]
                              (case result
                                :released {:status 204}
                                :not-held {:status 204}))))}}]

    ;; Media operations
    (media/media-routes get-project-id)

    ;; Metadata operations
    (metadata/metadata-routes "document" :document-id get-project-id get-document-id doc/get doc/set-metadata doc/delete-metadata doc/patch-metadata)]])
