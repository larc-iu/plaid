(ns plaid.rest-api.v1.vocab-item
  (:require [plaid.rest-api.v1.auth :as pra]
            [plaid.server.log-buffer :as log-buffer]
            [plaid.rest-api.v1.metadata :as metadata]
            [plaid.rest-api.v1.middleware :as prm]
            [reitit.coercion.malli]
            [plaid.sql.document :as doc]
            [plaid.sql.vocab-item :as vocab-item]))

(defn get-vocab-id-from-layer
  "Get vocab layer ID from request parameters (for create operations)"
  [{params :parameters}]
  (-> params :body :vocab-layer-id))

(defn get-vocab-id-from-item
  "Get vocab layer ID from existing vocab item (for operations on existing items)"
  [{db :db params :parameters}]
  (when-let [item-id (-> params :path :id)]
    (when-let [item (vocab-item/get db item-id)]
      (:vocab-item/layer item))))

;; An entry's rights are its vocabulary's home project's roles (2026-11-12),
;; whatever project the caller works from. A writer or maintainer of the
;; home adds entries and edits their fields (acl-shared-vocab-writers,
;; ruled 2026-09-27, kept 2026-11-11). Renaming, merging and deleting
;; entries change what every project linking the vocabulary reads (a
;; rename restates their documents, a delete takes its links out of them),
;; so they need a maintainer of the home. A borrowing project's members
;; change no entry. Linking words to entries is a document's annotation,
;; open to the writers of any linking project (`plaid.rest-api.v1.vocab-link`).
(def ^:private maintainers-only
  "Only a maintainer of the vocabulary's project can rename, merge or delete its entries.")

(defn- maintainer-refusal
  "The 403 when the caller does not maintain the home of every vocabulary in
  `layer-ids` and is no admin, or nil (`pra/vocab-maintainer?`, which under
  a delegated token asks for the home in scope). Every caller has already
  passed the writer gate on these vocabularies."
  [db layer-ids {user-id :user/id record :user/record}]
  (when-not (every? #(pra/vocab-maintainer? db % user-id record) (distinct layer-ids))
    {:status 403 :body {:error maintainers-only}}))

;; Bulk auth resolvers. Create reads :vocab-layer-id off an entry, delete
;; and update look the layer up from the entry's item id. All three take
;; the first entry that RESOLVES (`pra/bulk-resolver`); the handler then
;; checks every distinct layer.
(def bulk-get-layer-id
  (pra/bulk-resolver (fn [_db entry] (:vocab-layer-id entry))))

(def bulk-get-layer-id-from-item
  (pra/bulk-resolver (fn [db id]
                       (when (uuid? id)
                         (:vocab-item/layer (vocab-item/get db id))))))

(def bulk-get-layer-id-from-entry
  "The vocab layer the writer gate checks for a bulk update, resolved from
  the first entry that resolves (`pra/bulk-update-resolver`), as the token,
  span and relation bulk updates resolve theirs."
  (pra/bulk-update-resolver (fn [db id] (:vocab-item/layer (vocab-item/get db id)))))

;; A strict-mode client stamps `?document-version=` on every write. An entry
;; belongs to no document, so the stamp alone names nothing to check, and a
;; create that ignored it let "+ Create" make an entry for a document that
;; had already moved on (V1 H1-6). So a stamp is checked when `?document-id=`
;; or `?document-version-of=` (which both clients send with every stamp) says
;; which document it is for, and refused when neither does, except inside a
;; batch, where the batch's other writes (the link the entry is made for)
;; carry the check, as they do for every other write that names no document.
(def ^:private document-query
  [:map
   [:document-version {:optional true} :int]
   [:document-id {:optional true} :uuid]])

(def ^:private unplaced-version
  (str "document-version names no document on an entry create. Send document-id or document-version-of with it, "
       "or create the entry in a batch with the link it is for."))

(defn- document-project-id
  "The project of the document `?document-id=` names, nil when there is none."
  [{db :db params :parameters}]
  (doc/project-id db (-> params :query :document-id)))

(defn- wrap-entry-document-version
  "The check of `document-query`. Naming a document takes read access to it,
  as reading its version does, so a caller without it cannot learn the
  version (or whether the document exists) from a 201 against a 409. A
  document that is gone answers an admin 409, as a versioned write naming a
  gone id does (see `assert-document-version!`), and everyone else 403."
  [handler]
  (let [versioned (-> handler
                      (prm/wrap-document-version #(get-in % [:parameters :query :document-id]))
                      (pra/wrap-reader-required document-project-id))]
    (fn [request]
      (let [{:keys [document-version document-id]} (get-in request [:parameters :query])
            ;; an operation of a batch, not a single write sent with an
            ;; Idempotency-Key, which runs in the same transaction shell
            in-batch? (get request log-buffer/sub-request-key)
            document-id (or document-id
                            (when (and document-version (not in-batch?))
                              (prm/claimed-document request)))]
        (cond
          document-id (versioned (assoc-in request [:parameters :query :document-id] document-id))
          (nil? document-version) (handler request)
          in-batch? (handler request)
          :else {:status 400 :body {:error unplaced-version}})))))

(def vocab-item-routes
  ["/vocab-items"

   [""
    {:post {:summary (str "Create a new vocab item. An entry belongs to no document: <query>document-version</query> "
                          "is checked against <query>document-id</query>, else <query>document-version-of</query>, and refused without either outside a batch. "
                          "<body>id</body>, optional, is the new item's id, a UUIDv7 the client minted (else the server "
                          "mints one). An id used before, even by an item since deleted, is refused with 409 and "
                          "<body>id-taken</body>.")
            :middleware [[pra/wrap-vocab-writer-required get-vocab-id-from-layer]
                         metadata/wrap-inline-metadata-shape-guard
                         wrap-entry-document-version]
            :parameters {:query document-query
                         :body [:map
                                [:id {:optional true} :uuid]
                                [:vocab-layer-id :uuid]
                                [:form string?]
                                [:metadata {:optional true} [:map-of string? any?]]]}
            :handler (fn [{{{:keys [id vocab-layer-id form metadata]} :body {:keys [document-id]} :query} :parameters
                           db :db
                           user-id :user/id :as req}]
                       (let [attrs (cond-> {:vocab-item/layer vocab-layer-id
                                            :vocab-item/form form}
                                     (some? id) (assoc :vocab-item/id id))
                             result (vocab-item/create db attrs user-id metadata document-id)]
                         (if (:success result)
                           {:status 201
                            :body {:id (:extra result)}}
                           (prm/op-error result {:extras? true}))))}}]

   ["/bulk" {:conflicting true
             :post {:summary (str "Create multiple vocab items in a single operation. Provide an array of objects whose keys are:\n"
                                  "<body>vocab-layer-id</body>, the vocab layer to create the item in\n"
                                  "<body>form</body>, the item's form\n"
                                  "<body>metadata</body>, an optional map of metadata\n"
                                  "<body>id</body>, optional, the new item's id, a UUIDv7 the client minted (else the server mints one). An id used before is refused with 409 and <body>id-taken</body>, and one named twice with 400.\n"
                                  "Entries may target different vocab layers of one project; the user must be a writer or maintainer of that project. Entries in vocabularies of two projects are refused with 400. "
                                  "<query>document-version</query> is checked against <query>document-id</query>, as on a single create.")
                    ;; vocab-WRITER on the first entry's layer is the coarse
                    ;; gate; the handler then checks write access on EVERY
                    ;; distinct layer, which the single-id middleware can't.
                    :middleware [[pra/wrap-bulk-of-something "Vocab item"]
                                 [pra/wrap-vocab-writer-required bulk-get-layer-id]
                                 metadata/wrap-inline-metadata-shape-guard
                                 wrap-entry-document-version]
                    :parameters {:query document-query
                                 :body [:sequential
                                        [:map
                                         [:id {:optional true} :uuid]
                                         [:vocab-layer-id :uuid]
                                         [:form string?]
                                         [:metadata {:optional true} [:map-of string? any?]]]]}
                    :handler (fn [{{items :body {:keys [document-id]} :query} :parameters db :db user-id :user/id}]
                               (or (pra/vocab-layers-refusal db (map :vocab-layer-id items) user-id)
                                   (let [attrs-vec (mapv (fn [{:keys [id vocab-layer-id form metadata]}]
                                                           (cond-> {:vocab-item/layer vocab-layer-id
                                                                    :vocab-item/form form}
                                                             (some? id) (assoc :vocab-item/id id)
                                                             metadata (assoc :metadata metadata)))
                                                         items)
                                         result (vocab-item/bulk-create db attrs-vec user-id document-id)]
                                     (if (:success result)
                                       {:status 201 :body {:ids (:extra result)}}
                                       (prm/op-error result {:extras? true})))))}
             :patch {:summary (str "Update multiple vocab items in a single operation. Provide an array of objects whose keys are:\n"
                                   "<body>id</body>, the vocab item to update\n"
                                   "<body>form</body>, an optional new form (set only when the key is present)\n"
                                   "<body>metadata</body>, an optional list of metadata ops, as for PATCH on one entry's metadata\n"
                                   "Entries may target different vocab layers of one project; the user must be a writer or maintainer of that project, and a maintainer of it when a form changes. Entries in vocabularies of two projects are refused with 400. An unknown id refuses the whole update, and an id may appear only once. "
                                   "Only an entry whose form actually changes restates the documents linking it; every document so restated has its version bumped, and their new versions are returned in X-Document-Versions (past fifty documents, only their number, in X-Document-Versions-Omitted).")
                     ;; Same two-step gate as the other bulk verbs: the coarse
                     ;; vocab-WRITER check runs on the first entry's layer, and
                     ;; the handler then checks every distinct layer.
                     :middleware [[pra/wrap-bulk-of-something "Vocab item"]
                                  [pra/wrap-vocab-writer-required bulk-get-layer-id-from-entry]
                                  metadata/wrap-inline-metadata-shape-guard]
                     :parameters {:body [:sequential
                                         [:map
                                          [:id :uuid]
                                          [:form {:optional true} string?]
                                          [:metadata {:optional true} metadata/metadata-ops-schema]]]}
                     :handler (fn [{{items :body} :parameters db :db user-id :user/id :as req}]
                                (let [attrs-vec (mapv (fn [{:keys [id form metadata]}]
                                                        (cond-> {:id id}
                                                          (some? form) (assoc :vocab-item/form form)
                                                          metadata (assoc :metadata metadata)))
                                                      items)]
                                  (or (pra/vocab-layers-refusal db (vocab-item/get-layer-ids db (map :id items)) user-id)
                                      (maintainer-refusal db (vocab-item/renamed-layer-ids db attrs-vec) req)
                                      (let [{:keys [success extra documents] :as result}
                                            (vocab-item/bulk-merge db attrs-vec user-id)]
                                        (if success
                                          (prm/assoc-document-versions-in-header
                                           {:status 200 :body {:count (count extra)}} db (pra/readable-document-ids req documents))
                                          (prm/op-error result))))))}
             :delete {:summary (str "Delete multiple vocab items in a single operation. Provide an array of IDs, of vocabularies of one project (else 400). Needs maintainer rights on that project. "
                                    "Each item's descendant vocab links are deleted too. Every document holding a link to the entry has its version bumped, and their new versions are returned in X-Document-Versions (past fifty documents, only their number, in X-Document-Versions-Omitted).")
                      :middleware [[pra/wrap-bulk-delete-of-nothing bulk-get-layer-id-from-item]
                                   [pra/wrap-vocab-writer-required bulk-get-layer-id-from-item]]
                      :parameters {:body [:sequential :uuid]}
                      :handler (fn [{{ids :body} :parameters db :db user-id :user/id :as req}]
                                 (or (pra/vocab-layers-refusal db (vocab-item/get-layer-ids db ids) user-id)
                                     (maintainer-refusal db (vocab-item/get-layer-ids db ids) req)
                                     (let [{:keys [success documents] :as result} (vocab-item/bulk-delete db ids user-id)]
                                       (if success
                                         (prm/assoc-document-versions-in-header
                                          {:status 204} db (pra/readable-document-ids req documents))
                                         (prm/op-error result)))))}}]

   ["/:id"
    {:conflicting true
     :parameters {:path [:map [:id :uuid]]}
     :get {:summary "Get a vocab item by ID"
           :middleware [[pra/wrap-vocab-reader-required get-vocab-id-from-item]]
           :handler (fn [{{{:keys [id]} :path} :parameters
                          db :db :as req}]
                      (let [vi (vocab-item/get db id)]
                        (if vi
                          {:status 200
                           :body vi}
                          {:status 404
                           :body {:error "Vocab item not found"}})))}

     :patch {:summary (str "Update a vocab item's form. A document read carries the entry's form on "
                           "every link to it, so a rename restates those documents. Every document holding a link to the entry has its version bumped, and their new versions are returned in X-Document-Versions (past fifty documents, only their number, in X-Document-Versions-Omitted). "
                           "Changing the form needs maintainer rights on the vocabulary's home project.")
             :middleware [[pra/wrap-vocab-writer-required get-vocab-id-from-item]]
             :parameters {:body [:map [:form string?]]}
             :handler (fn [{{{:keys [id]} :path {:keys [form]} :body} :parameters
                            db :db
                            user-id :user/id :as req}]
                        (or (maintainer-refusal db (vocab-item/renamed-layer-ids db [{:id id :vocab-item/form form}]) req)
                            (let [result (vocab-item/merge db id {:vocab-item/form form} user-id)]
                              (if (:success result)
                                ;; A rename restates every document that links this
                                ;; entry, so their versions moved: tell the client,
                                ;; or its next write to one of them is refused for a
                                ;; change it made itself.
                                (prm/assoc-document-versions-in-header
                                 {:status 200
                                  :body (vocab-item/get db id)}
                                 db (pra/readable-document-ids req (:documents result)))
                                (prm/op-error result {:message nil})))))}

     :delete {:summary (str "Delete a vocab item, and every link to it. Every document holding a link to the entry has its version bumped, and their new versions are returned in X-Document-Versions (past fifty documents, only their number, in X-Document-Versions-Omitted). "
                            "Needs maintainer rights on the vocabulary's home project. With <query>expected-link-count</query> the delete is refused with a 409 "
                            "when the entry no longer has that many links, so a delete confirmed over a count does not take a link made since. "
                            "The 409 body carries the number it has now as <body>links</body>.")
              :middleware [[pra/wrap-vocab-maintainer-required get-vocab-id-from-item maintainers-only]]
              :parameters {:query [:map [:expected-link-count {:optional true} [:int {:min 0}]]]}
              :handler (fn [{{{:keys [id]} :path {:keys [expected-link-count]} :query} :parameters
                             db :db
                             user-id :user/id :as req}]
                         (let [{:keys [success code error documents links]}
                               (vocab-item/delete db id user-id expected-link-count)]
                           (if success
                             (prm/assoc-document-versions-in-header
                              {:status 204} db (pra/readable-document-ids req documents))
                             {:status (or code 500)
                              :body (cond-> {:error (or error "Internal server error")}
                                      links (assoc :links links))})))}}]

   ["/:id/merge"
    {:conflicting true
     :parameters {:path [:map [:id :uuid]]}
     :post {:summary (str "Merge entries into this one, in one operation. The body is <body>losers</body>, the ids of the entries to merge. "
                          "Every link to a loser is moved to this entry, keeping its id and metadata, except a link on words this entry is already linked to, which is deleted. "
                          "The losers are then deleted. Links are read when the merge runs, so a link made after the caller looked is moved too. "
                          "Every loser must be in this entry's vocabulary. A loser that no longer exists is skipped, so repeating a merge changes nothing. "
                          "Metadata naming a loser by its id, in the vocabulary's other entries and in the documents of every project the vocabulary is linked to, is rewritten to name this entry. A reference to a loser in this entry's own metadata is the caller's to rewrite, in the same batch. "
                          "Needs maintainer rights on the vocabulary's home project. Answers {moved, duplicates, removed}: the links moved, the links deleted as duplicates, and the ids of the entries deleted. "
                          "Every document holding a moved or deleted link has its version bumped, and their new versions are returned in X-Document-Versions (past fifty documents, only their number, in X-Document-Versions-Omitted).")
            :middleware [[pra/wrap-vocab-maintainer-required get-vocab-id-from-item maintainers-only]]
            :parameters {:body [:map [:losers [:sequential :uuid]]]}
            :handler (fn [{{{:keys [id]} :path {:keys [losers]} :body} :parameters
                           db :db
                           user-id :user/id :as req}]
                       (let [{:keys [success extra documents] :as result}
                             (vocab-item/merge-into db id losers user-id)]
                         (if success
                           (prm/assoc-document-versions-in-header
                            {:status 200 :body extra} db (pra/readable-document-ids req documents))
                           (prm/op-error result))))}}]

   ;; Metadata operations. A vocab item has no document, so no
   ;; ?document-version, and its gate is vocab write access.
   ["/:id/metadata"
    (assoc (metadata/metadata-route-data
            {:entity-type "vocab item"
             :entity-id-key :id
             :writer-middleware [pra/wrap-vocab-writer-required get-vocab-id-from-item]
             :get-fn vocab-item/get
             :set-fn vocab-item/set-metadata
             :patch-fn vocab-item/patch-metadata
             :delete-fn vocab-item/delete-metadata})
           :parameters {:path [:map [:id :uuid]]})]])
