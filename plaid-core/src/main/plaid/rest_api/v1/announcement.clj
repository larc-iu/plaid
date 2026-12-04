(ns plaid.rest-api.v1.announcement
  "REST surface for announcements, the messages a server admin posts to every
  user of the server. See `plaid.sql.announcement` for the model.

  ## Permissions

  Any signed-in user reads them and marks them read for themselves. Only an
  admin posts, changes or deletes one, and anyone else is refused with 403
  before the id is looked at. An unknown id is 404 to everyone: every user
  may read every announcement, so the status tells nobody anything they could
  not list.

  A delegated (scoped) token is refused on every route here, as on every
  route with no project behind it (`pra/token-scope-gate`). A named API token
  acts as its owner, so an admin's may post: an announcement grants nothing
  and outlives nothing a revoke should end.

  Writes are not audited (see the SQL namespace), and every answer carries
  `read` and `read-at` for the caller."
  (:require [plaid.rest-api.v1.auth :as pra]
            [plaid.rest-api.v1.pagination :as pagination]
            [plaid.sql.announcement :as pan]
            [reitit.coercion.malli]))

(defn- not-found [id]
  {:status 404 :body {:error (str "Announcement not found with id `" id "`")}})

(defn- refusal [e]
  {:status (or (:code (ex-data e)) 500)
   :body (merge {:error (ex-message e)} (:plaid/body (ex-data e)))})

(def ^:private expiry-doc
  (str "<body>expires-at</body> is an ISO-8601 instant, after which the announcement is left out of "
       "the list unless <query>include-expired</query> is given, or null for one that never expires."))

(def announcement-routes
  ["/announcements"
   {:openapi {:security [{:auth []}]}}

   [""
    {:get {:summary (str "List announcements, newest first; keyset-paginated. Each carries "
                         "<code>read</code> and <code>read-at</code> for the caller. Leaves out "
                         "those whose <code>expires-at</code> has passed, unless "
                         "<query>include-expired</query> is true.")
           :parameters {:query (into [:map [:include-expired {:optional true} boolean?]]
                                     pagination/query-params)}
           :handler (fn [{{query :query} :parameters db :db :as request}]
                      (pagination/list-response
                       query
                       (fn [opts]
                         (pan/list-page db (pra/->user-id request)
                                        (assoc opts :include-expired? (true? (:include-expired query)))))))}
     :post {:summary (str "Post an announcement to every user of the server. Admin only. "
                          "<body>title</body> is plain text (at most 200 characters) and "
                          "<body>body</body> Markdown (at most 20000), both required. "
                          "<body>important</body> (default false) asks the apps to show it in a "
                          "dialog once per user. " expiry-doc " Not audited. "
                          "<body>id</body>, optional, is the new announcement's id, a UUIDv7 the "
                          "client minted (else the server mints one). An id already used is refused "
                          "with 409 and <body>id-taken</body>.")
            :middleware [pra/wrap-admin-required]
            :parameters {:body [:map
                                [:id {:optional true} :uuid]
                                [:title string?]
                                [:body string?]
                                [:important {:optional true} boolean?]
                                [:expires-at {:optional true} [:maybe string?]]]}
            :handler (fn [{{body :body} :parameters db :db :as request}]
                       (try
                         {:status 201 :body (pan/create! db body (pra/->user-id request))}
                         (catch clojure.lang.ExceptionInfo e (refusal e))))}}]

   ["/:announcement-id"
    {:parameters {:path [:map [:announcement-id :uuid]]}}

    [""
     {:get {:summary "Read one announcement, expired or not, with the caller's read state."
            :handler (fn [{{{:keys [announcement-id]} :path} :parameters db :db :as request}]
                       (if-let [a (pan/get db announcement-id (pra/->user-id request))]
                         {:status 200 :body a}
                         (not-found announcement-id)))}

      :patch {:summary (str "Change an announcement. Admin only. Every field is optional and one "
                            "left out is unchanged: <body>title</body>, <body>body</body>, "
                            "<body>important</body> and <body>expires-at</body>, where null clears "
                            "the expiry. Read state is kept.")
              :middleware [pra/wrap-admin-required]
              :parameters {:body [:map
                                  [:title {:optional true} string?]
                                  [:body {:optional true} string?]
                                  [:important {:optional true} boolean?]
                                  [:expires-at {:optional true} [:maybe string?]]]}
              :handler (fn [{{{:keys [announcement-id]} :path body :body} :parameters db :db :as request}]
                         (try
                           (if-let [a (pan/update! db announcement-id body (pra/->user-id request))]
                             {:status 200 :body a}
                             (not-found announcement-id))
                           (catch clojure.lang.ExceptionInfo e (refusal e))))}

      :delete {:summary "Delete an announcement and every user's read state for it. Admin only."
               :middleware [pra/wrap-admin-required]
               :handler (fn [{{{:keys [announcement-id]} :path} :parameters db :db}]
                          (if (pan/delete! db announcement-id)
                            {:status 204}
                            (not-found announcement-id)))}}]

    ["/read"
     {:post {:summary (str "Mark an announcement read for the caller. The first call records the "
                           "time, and sending it again changes nothing. Answers the announcement.")
             :handler (fn [{{{:keys [announcement-id]} :path} :parameters db :db :as request}]
                        (if-let [a (pan/mark-read! db announcement-id (pra/->user-id request))]
                          {:status 200 :body a}
                          (not-found announcement-id)))}}]]])
