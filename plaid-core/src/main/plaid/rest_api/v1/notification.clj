(ns plaid.rest-api.v1.notification
  "REST surface for notifications, the notices to one person that every
  app's bell shows. See `plaid.sql.notification` for the model.

  ## Permissions

  Sending is a project maintainer's act (or an admin's), behind the project
  maintainer gate, so a non-member is refused with 403 whether or not the
  project exists, and a delegated (scoped) token is refused as on every
  route behind that gate. A named API token acts as its owner.

  Every signed-in user lists, marks and deletes their own notices and nobody
  else's. Another person's notice is 404, as an id that names nothing is:
  the collection a person may see is their own, so the status tells them
  nothing. A delegated token is refused on these routes, as on every route
  with no project behind it (`pra/token-scope-gate`).

  Writes are not audited (see the SQL namespace)."
  (:require [plaid.rest-api.v1.auth :as pra]
            [plaid.rest-api.v1.pagination :as pagination]
            [plaid.rest-api.v1.schema :as schema]
            [plaid.sql.notification :as pn]
            [reitit.coercion.malli]))

(defn- not-found [id]
  {:status 404 :body {:error (str "Notification not found with id `" id "`")}})

(defn- refusal [e]
  {:status (or (:code (ex-data e)) 500)
   :body {:error (ex-message e)}})

(defn- get-project-id [{params :parameters}]
  (-> params :path :id))

(def project-notification-routes
  ["/projects/:id/notifications"
   {:openapi {:security [{:auth []}]}
    :parameters {:path [:map [:id :uuid]]}}
   [""
    {:post {:summary (str "Send a notice to members of a project, shown in the bell of every app. "
                          "Maintainer or admin. <body>to</body> is \"maintainers\" (every active "
                          "maintainer of the project) or a list of user ids, each of which must be "
                          "a member of the project (reader or above), else 400. "
                          "<body>kind</body> (at most 100 characters) is a short name the sender "
                          "chooses, such as models.training-failed, which an app may render itself "
                          "from <body>data</body>, an object of at most 4096 bytes of JSON. "
                          "<body>title</body> (at most 200 characters, required) and "
                          "<body>body</body> (at most 2000) are plain text, shown as sent by an app "
                          "that does not know the kind. <body>link</body> is a path inside the apps "
                          "that starts with one /, such as /igt/projects/ID?tab=models. "
                          "Each recipient keeps their 100 newest notices, and older ones are "
                          "deleted. Answers <code>count</code>, the number of notices written. "
                          "Not audited.")
            :middleware [[pra/wrap-maintainer-required get-project-id]]
            :parameters {:body [:map
                                [:kind string?]
                                [:title string?]
                                [:body {:optional true} [:maybe string?]]
                                [:link {:optional true} [:maybe string?]]
                                [:data {:optional true} [:maybe [:map-of :keyword any?]]]
                                [:to [:or
                                      [:= "maintainers"]
                                      [:vector {:max 1000} schema/user-id]]]]}
            :handler (fn [{{{:keys [id]} :path body :body} :parameters db :db :as request}]
                       (try
                         {:status 201
                          :body {:count (pn/send! db (str id) body (pra/->user-id request))}}
                         (catch clojure.lang.ExceptionInfo e (refusal e))))}}]])

(def notification-routes
  ["/notifications"
   {:openapi {:security [{:auth []}]}}

   [""
    {:get {:summary (str "List the caller's notices, newest first; keyset-paginated. The envelope "
                         "also carries <code>unread-count</code>, how many of all the caller's "
                         "notices are unread. Each notice carries <code>project-name</code>, the "
                         "name of its project, and <code>read</code> and <code>read-at</code>.")
           :parameters {:query (into [:map] pagination/query-params)}
           :handler (fn [{{query :query} :parameters db :db :as request}]
                      (let [user-id (pra/->user-id request)
                            resp (pagination/list-response
                                  query
                                  (fn [opts] (pn/list-page db user-id opts)))]
                        (cond-> resp
                          (= 200 (:status resp))
                          (assoc-in [:body :unread-count] (pn/unread-count db user-id)))))}}]

   ["/read-all"
    {:conflicting true
     :post {:summary (str "Mark every notice of the caller read. Answers <code>count</code>, how "
                          "many were unread.")
            :handler (fn [{db :db :as request}]
                       {:status 200 :body {:count (pn/mark-all-read! db (pra/->user-id request))}})}}]

   ["/:notification-id"
    {:conflicting true
     :parameters {:path [:map [:notification-id :uuid]]}}

    [""
     {:delete {:summary "Delete one of the caller's notices."
               :handler (fn [{{{:keys [notification-id]} :path} :parameters db :db :as request}]
                          (if (pn/delete! db (str notification-id) (pra/->user-id request))
                            {:status 204}
                            (not-found notification-id)))}}]

    ["/read"
     {:post {:summary (str "Mark one of the caller's notices read. The first call records the "
                           "time, and sending it again changes nothing. Answers the notice.")
             :handler (fn [{{{:keys [notification-id]} :path} :parameters db :db :as request}]
                        (if-let [n (pn/mark-read! db (str notification-id) (pra/->user-id request))]
                          {:status 200 :body n}
                          (not-found notification-id)))}}]]])
