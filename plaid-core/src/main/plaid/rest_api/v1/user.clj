(ns plaid.rest-api.v1.user
  (:require [buddy.hashers :as hashers]
            [clojure.string :as str]
            [plaid.rest-api.v1.schema :as schema]
            [plaid.media.avatar :as avatar]
            [plaid.rest-api.v1.api-token :as api-token]
            [plaid.rest-api.v1.auth :as pra]
            [plaid.rest-api.v1.middleware :as prm]
            [plaid.rest-api.v1.pagination :as pagination]
            [plaid.rest-api.v1.rate-limit :as rl]
            [reitit.coercion.malli]
            [plaid.sql.common :as psc]
            [plaid.sql.user :as user]
            [ring.util.response :as response])
  (:import [java.io ByteArrayInputStream]
           [java.time Instant]))

(defn- self-or-admin?
  "Profile pictures follow the same rule as PATCH /users/:id: you may change
  your own, and an admin may change anyone's. The admin half is the only
  moderation lever in a shared deployment: without it, a picture nobody else can
  remove is visible to every user."
  [db request id]
  (let [current-user-id (pra/->user-id request)]
    (or (= id current-user-id)
        (user/admin? (user/get db current-user-id)))))

(defn- avatar-cache-headers
  "A picture is addressed by its own content hash (`?v=`), so a URL carrying one
  can never go stale and is cached for a year. A bare URL has no such guarantee
  and gets a minute, enough to collapse the burst of requests a roster of users
  produces without pinning a replaced picture in the cache."
  [versioned?]
  {"Cache-Control" (if versioned?
                     "private, max-age=31536000, immutable"
                     "private, max-age=60")})

(defn- current-password-refusal
  "Nil when `current-password` is the account's password, else the response
  that refuses the change. A change of your own password must name the one it
  replaces, so a session left open on a shared computer cannot take the
  account over. Wrong guesses count against the account's sign-in rate limit,
  so this is not a way around it."
  [db request id current-password]
  (cond
    (rl/over-limit? request id)
    {:status 429 :body {:error "Too many wrong passwords, retry later"}}

    (str/blank? current-password)
    {:status 403 :body {:error "Enter your current password"}}

    (hashers/check current-password (:user/password-hash (user/get-internal db id)))
    (do (rl/clear! request id) nil)

    :else
    (do (rl/record-failure! request id)
        {:status 403 :body {:error "Current password is incorrect"}})))

(def avatar-link-routes
  ["/avatar-link"
   {:openapi {:security [{:auth []}]}
    :middleware [pra/wrap-login-required]
    :post {:plaid/idempotency false
           :summary (str "Get a token that shows profile pictures without an Authorization header, for "
                         "an image element, which cannot send one. Add it to "
                         "<body>GET /users/:id/avatar</body> as <body>avatar-token</body>. It opens any "
                         "user's picture, for the caller, and is refused on every other route. It "
                         "expires at <body>expires-at</body>, and sooner when the caller signs out or "
                         "changes password. Refused to a token scoped to projects. Writes nothing.")
           :handler (fn [{db :db user-id :user/id secret-key :secret-key jwt-data :jwt-data}]
                      (if-let [{:keys [token exp]} (pra/issue-avatar-token! db secret-key user-id jwt-data)]
                        {:status 200
                         :body {:token token
                                :expires-at (psc/instant->iso (Instant/ofEpochSecond exp))}}
                        {:status 401 :body {:error "Token invalid because user does not exist."}}))}}])

(def user-routes
  ["/users"
   {:openapi {:security [{:auth []}]}
    :middleware [pra/wrap-login-required]}

   [""
    {:get {:summary (str "List/search users, keyset-paginated by display name. For an admin, each "
                         "entry also has <body>last-seen-at</body>, when that user last made a "
                         "request with their own sign-in or named API token, or null.")
           ;; The roster is locked down to admins (it was an account-
           ;; enumeration surface for any authenticated caller). It's now also
           ;; open to project MAINTAINERS, who need to find users to grant
           ;; project access — see `wrap-user-directory-access`. Anyone may
           ;; make a project and so become a maintainer (ruling 2,
           ;; 2026-10-16). Optional `?q=` filters to users
           ;; whose display name contains that text or whose email starts with
           ;; it (contains it, when the text has an @). Returns the
           ;; uniform {:entries :next-cursor} envelope (default page 100, max
           ;; 1000).
           :middleware [pra/wrap-user-directory-access]
           :parameters {:query (into [:map [:q {:optional true} string?]] pagination/query-params)}
           ;; An admin's read also gives each account's `last-seen-at`. A
           ;; maintainer's does not: when someone was last online is not
           ;; theirs to know. A scoped token's record is never an admin's.
           :handler (fn [{db :db {query :query} :parameters :as request}]
                      (let [admin? (user/admin? (:user/record request))]
                        (pagination/list-response query (fn [opts] (user/get-all db (assoc opts
                                                                                           :q (:q query)
                                                                                           :last-seen? admin?))))))}
     :post {:summary (str "Create a new user. The <body>email</body> becomes the account's ID and is "
                          "what they log in with; it can never be changed afterwards. "
                          "<body>display-name</body> is optional and defaults to the local part of "
                          "the email. Needs a signed-in session: a request signed with a named API "
                          "token is refused (403).")
            :middleware [pra/wrap-admin-required api-token/wrap-session-required]
            :parameters {:body [:map
                                [:email schema/user-id]
                                [:password string?]
                                [:is-admin boolean?]
                                [:display-name {:optional true} string?]]}
            :handler (fn [{{{:keys [email password is-admin display-name]} :body} :parameters db :db user-id :user/id}]
                       (let [result (user/create db email is-admin password user-id display-name)]
                         (if (:success result)
                           {:status 201
                            :body {:id (:extra result)}}
                           (prm/op-error result {:message nil}))))}}]

   ["/:id"
    {:parameters {:path [:map [:id schema/user-id]]}}
    [""
     {;; A delegated token reads its own user here and nothing else
      ;; (`pra/own-user-token-scope`).
      :plaid/token-scope pra/own-user-token-scope
      :get {:summary "Get a user by ID"
            :handler (fn [{{{:keys [id]} :path} :parameters db :db}]
                       (let [user (user/get db id)]
                         (if (some? user)
                           {:status 200
                            :body user}
                           {:status 404
                            :body {:error "User not found"}})))}
      :patch {:summary (str "Modify a user. Admins may change the display name, password, and admin "
                            "status of any user. All other users may only modify their own display "
                            "name or password. A user's ID is their email address and is fixed for "
                            "the life of the account: it is what they log in with, so no endpoint "
                            "changes it. A password or admin status change needs a signed-in session: "
                            "one signed with a named API token is refused (403). A change of your own "
                            "password, an admin's too, needs <body>current-password</body>: missing or "
                            "wrong is a 403. An admin setting someone else's password does not.")
              :parameters {:body [:map
                                  [:password {:optional true} string?]
                                  [:current-password {:optional true} string?]
                                  [:display-name {:optional true} string?]
                                  [:is-admin {:optional true} boolean?]]}
              :handler (fn [{{{:keys [id]} :path {:keys [display-name password current-password is-admin]} :body} :parameters
                             db :db
                             :as request}]
                         (let [current-user-id (pra/->user-id request)
                               current-user (user/get db current-user-id)
                               is-self? (= id current-user-id)
                               is-admin? (user/admin? current-user)
                               ;; A delay so the check, which counts a wrong
                               ;; guess, runs at most once.
                               refusal (delay (current-password-refusal db request id current-password))]
                           (cond
                             (and (or (some? password) (some? is-admin)) (api-token/named-token? request))
                             api-token/session-only-refusal

                             (and is-self? (some? password) @refusal)
                             @refusal

                             is-admin?
                             (let [{:keys [success] :as result} (user/merge db
                                                                            id
                                                                            {:password password
                                                                             :user/display-name display-name
                                                                             :user/is-admin is-admin}
                                                                            current-user-id)]
                               (if success
                                 (do (when (some? password) (rl/clear-user! id))
                                     {:status 200
                                      :body (user/get db id)})
                                 (prm/op-error result {:message nil})))

                             (and is-self? (not is-admin))
                             (let [{:keys [success] :as result} (user/merge db
                                                                            id
                                                                            {:password password
                                                                             :user/display-name display-name}
                                                                            current-user-id)]
                               (if success
                                 {:status 200
                                  :body (user/get db id)}
                                 (prm/op-error result {:message nil})))

                             :else
                             {:status 403
                              :body {:error "You can only modify your own display name and password"}})))}

      :delete {:summary (str "Deactivate a user. Users are never hard-deleted (audit attribution must "
                             "survive); deactivation rejects their logins and tokens, strips their project "
                             "memberships, and revokes their API tokens. The "
                             "email address stays reserved and the user remains visible in listings with a "
                             "<body>deactivated-at</body> timestamp. Reversible via the activate endpoint, "
                             "which restores login only (not memberships or tokens). Needs a signed-in session: a "
                             "request signed with a named API token is refused (403).")
               :middleware [pra/wrap-admin-required api-token/wrap-session-required]
               :handler (fn [{{{:keys [id]} :path} :parameters db :db user-id :user/id}]
                          (let [{:keys [success] :as result} (user/deactivate db id user-id)]
                            (if success
                              {:status 204}
                              (prm/op-error result))))}}]
    ["/avatar"
     {:get {:summary (str "Get a user's profile picture. Readable by any logged-in user, matching "
                          "<body>GET /users/:id</body>. Pass the user record's <body>avatar-hash</body> "
                          "as <body>?v=</body> to get an immutable, year-long cache entry that still "
                          "updates the moment the picture changes. A request with no Authorization "
                          "header may carry <body>avatar-token</body> from <body>POST /avatar-link</body> "
                          "instead, since an HTML image element cannot send one.")
            ;; `wrap-read-jwt` reads `?avatar-token=` here and on no other route.
            :plaid/link-token pra/avatar-audience
            :parameters {:query [:map [:avatar-token {:optional true} string?]]}
            :handler (fn [{{{:keys [id]} :path} :parameters db :db
                           headers :headers query-params :query-params}]
                       (if-let [{:keys [content-type bytes hash]} (user/get-avatar db id)]
                         (let [etag (str "\"" hash "\"")
                               ;; Blank counts as absent: `?v=` with nothing after
                               ;; it names no particular picture, so it must not
                               ;; earn the immutable cache entry.
                               cache (avatar-cache-headers
                                      (not (str/blank? (get query-params "v"))))]
                           (if (= (get headers "if-none-match") etag)
                             {:status 304 :headers (assoc cache "ETag" etag) :body ""}
                             (-> (response/response (ByteArrayInputStream. bytes))
                                 (response/header "Content-Type" content-type)
                                 (response/header "Content-Length" (str (alength ^bytes bytes)))
                                 (response/header "ETag" etag)
                                 (update :headers merge cache))))
                         (if (user/get db id)
                           {:status 404 :body {:error "User has no profile picture"}}
                           {:status 404 :body {:error "User not found"}})))}

      :put {:plaid/idempotency false
            :summary (str "Upload a profile picture for a user. Your own, or anyone's if you are an "
                          "admin. The image is decoded, center-cropped to a square, scaled to the "
                          "configured edge length, and re-encoded server-side, so camera metadata is "
                          "dropped and EXIF orientation is applied rather than carried. Accepts PNG, "
                          "JPEG, WebP, and GIF. Stores PNG when the source has transparency and JPEG "
                          "otherwise. Replaces any existing picture.")
            :parameters {:path [:map [:id schema/user-id]]}
            :openapi {:requestBody {:content {"multipart/form-data"
                                              {:schema {:type "object"
                                                        :properties {:file {:type "string"
                                                                            :format "binary"
                                                                            :description "Image file (PNG, JPEG, WebP, or GIF)"}}
                                                        :required ["file"]}}}}}
            :handler (fn [{{{:keys [id]} :path} :parameters db :db :as request}]
                       (let [file (get (:multipart-params request) "file")
                             temp-file (:tempfile file)]
                         (cond
                           (not (self-or-admin? db request id))
                           {:status 403 :body {:error "You can only change your own profile picture"}}

                           ;; Before the file: the path names the resource, so
                           ;; an admin naming nobody gets a 404 with or without one.
                           (nil? (user/get db id))
                           {:status 404 :body {:error "User not found"}}

                           (nil? temp-file)
                           {:status 400 :body {:error "No file provided in multipart upload"}}

                           :else
                           (let [result (avatar/normalize temp-file)]
                             (if-not (:success result)
                               {:status (:code result) :body {:error (:error result)}}
                               (let [{:keys [success] :as outcome}
                                     (user/set-avatar! db id result (pra/->user-id request))]
                                 (if success
                                   {:status 200 :body (user/get db id)}
                                   (prm/op-error outcome {:message nil}))))))))}

      :delete {:summary "Remove a user's profile picture. Your own, or anyone's if you are an admin."
               :handler (fn [{{{:keys [id]} :path} :parameters db :db :as request}]
                          (if-not (self-or-admin? db request id)
                            {:status 403 :body {:error "You can only change your own profile picture"}}
                            (let [{:keys [success] :as result}
                                  (user/delete-avatar! db id (pra/->user-id request))]
                              (if success
                                {:status 204}
                                (prm/op-error result {:message nil})))))}}]
    ["/activate"
     {:post {:summary (str "Reactivate a deactivated user, restoring their ability to log in. Project "
                           "memberships and API tokens removed at deactivation "
                           "are NOT restored — re-grant them deliberately. 400 if the user is not "
                           "deactivated. Needs a signed-in session: a request signed with a named API token is "
                           "refused (403).")
             :middleware [pra/wrap-admin-required api-token/wrap-session-required]
             :handler (fn [{{{:keys [id]} :path} :parameters db :db user-id :user/id}]
                        (let [{:keys [success] :as result} (user/reactivate db id user-id)]
                          (if success
                            {:status 200 :body (user/get db id)}
                            (prm/op-error result))))}}]]])
