(ns plaid.rest-api.v1.data-route-roles-test
  "Every route that reads or writes a project's data, with the lowest role it
  asks for (`rows`). Each is sent by everyone below that role (no sign-in, a
  maintainer of another project, and each lower role) and refused, then by
  the lowest role that may, and not refused. A route of the router that is
  neither in `rows` nor in `judged-elsewhere` fails the first test, so a new
  route cannot come without a line here."
  (:require [clojure.set :as set]
            [clojure.string :as str]
            [clojure.test :refer [deftest is testing use-fixtures]]
            [plaid.fixtures :as fix :refer [with-db with-mount-states with-rest-handler with-admin
                                            with-test-users with-clean-db admin-request user1-request
                                            user2-request api-call assert-status]]
            [plaid.rest-api.v1.core :as rest]
            [plaid.sql.common :as psc]
            [plaid.test-helpers :as h :refer [create-test-project create-test-document]]
            [reitit.core :as rc]
            [ring.mock.request :as mock]))

(use-fixtures :once with-db with-mount-states with-rest-handler with-admin with-test-users)
(use-fixtures :each with-clean-db)

(defn- id [resp] (-> resp :body :id))

(defn- world
  "A project of `req`'s user with one of everything in it."
  [req label]
  (let [project (create-test-project req label)
        document (create-test-document req project "Doc")
        text-layer (id (h/create-text-layer req project "TL"))
        token-layer (id (h/create-token-layer req text-layer "Words"))
        span-layer (id (h/create-span-layer req token-layer "Spans"))
        relation-layer (id (h/create-relation-layer req span-layer "Rels"))
        text (id (h/create-text req text-layer document "alpha beta"))
        t1 (id (h/create-token req token-layer text 0 5))
        t2 (id (h/create-token req token-layer text 6 10))
        s1 (id (h/create-span req span-layer [t1] "a"))
        s2 (id (h/create-span req span-layer [t2] "b"))
        relation (id (h/create-relation req relation-layer s1 s2 "r"))
        vocab (id (h/create-vocab-layer req project (str label " vocab")))
        item (id (h/create-vocab-item req vocab "alpha"))
        item2 (id (h/create-vocab-item req vocab "beta"))
        link (id (h/create-vocab-link req item [t1]))
        comment (:comment/id (:body (api-call req {:method :post :path "/api/v1/comments"
                                                   :body {:entity-type "document" :entity-id document :body "hi"}})))
        guideline (id (api-call req {:method :post :path (str "/api/v1/projects/" project "/guidelines")
                                     :body {:title "Guide"}}))
        file (h/put-file! project {:name "notes.txt" :bytes nil})
        w {:project project :document document :text-layer text-layer :token-layer token-layer
           :span-layer span-layer :relation-layer relation-layer :text text :t1 t1 :t2 t2 :s1 s1 :s2 s2
           :relation relation :vocab vocab :item item :item2 item2 :link link :comment comment
           :guideline guideline :file file}]
    (is (every? some? (vals w)) "the world was built")
    (assoc w :now (str (java.time.Instant/now)))))

(def ^:private layer-kinds ["text" "token" "span" "relation"])

(defn- rows
  "`[role method route query body]` for each route, against world `w`. Within
  a role, what a row deletes no later row needs. `:author` is a route only
  the comment's author may use, whatever their role."
  [w]
  (let [{:keys [project document text-layer token-layer span-layer relation-layer text t1 t2 s1 s2
                relation vocab item item2 link comment now]} w
        meta-rows (fn [role route]
                    [[role :put route nil {:a 1}]
                     [role :patch route nil [{:op "set" :path ["b"] :value 2}]]
                     [role :delete route nil nil]])]
    (concat
     ;; ---- reader
     [[:reader :get "/projects/:id"]
      [:reader :get "/projects/:id/documents"]
      [:reader :get "/projects/:id/comments"]
      [:reader :get "/projects/:id/comments/counts"]
      [:reader :get "/projects/:id/guidelines"]
      [:reader :get "/projects/:project-id/audit"]
      [:reader :get "/projects/:project-id/audit/last-edits"]
      [:reader :get "/documents/:document-id"]
      [:reader :get "/documents/:document-id" "include-body=true"]
      [:reader :get "/documents/:document-id" (str "include-body=true&as-of=" now)]
      [:reader :get "/documents/:document-id/audit"]
      [:reader :get "/documents/:document-id/lock"]
      [:reader :get "/texts/:text-id"]
      [:reader :get "/tokens/:token-id"]
      [:reader :get "/spans/:span-id"]
      [:reader :get "/relations/:relation-id"]
      [:reader :get "/vocab-links/:id"]
      [:reader :get "/vocab-items/:id"]
      [:reader :get "/vocab-layers/:id"]
      [:reader :get "/vocab-layers/:id" "include-items=true"]
      [:reader :get "/vocab-layers/:id" (str "include-items=true&as-of=" now)]
      [:reader :get "/vocab-layers/:id/audit"]
      [:reader :get "/vocab-layers/:id/comments"]
      [:reader :get "/vocab-layers/:id/comments/counts"]
      [:reader :get "/vocab-layers/:id/items/:item-id" (str "as-of=" now)]
      [:reader :get "/comments/:comment-id"]
      [:reader :get "/guidelines/:guideline-id"]
      [:reader :get "/projects/:id/files"]
      [:reader :get "/files/:file-id"]
      [:reader :get "/files/:file-id/content"]
      [:reader :post "/token-layers/:token-layer-id/profiles" nil {:values ["alpha"]}]
      [:reader :post "/span-layers/:span-layer-id/constraints/refused-values" nil {:values ["a"]}]
      [:reader :post "/relation-layers/:relation-layer-id/constraints/refused-values" nil {:values ["a"]}]]
     (for [k layer-kinds] [:reader :get (str "/" k "-layers/:" k "-layer-id")])
     ;; ---- writer
     (mapcat #(meta-rows :writer %)
             ["/texts/:text-id/metadata" "/tokens/:token-id/metadata" "/spans/:span-id/metadata"
              "/relations/:relation-id/metadata" "/vocab-links/:id/metadata" "/vocab-items/:id/metadata"
              "/documents/:document-id/metadata"])
     (for [k ["token" "span" "relation"]]
       [:writer :post (str "/" k "-layers/:" k "-layer-id/constraints/repair") nil
        {:constraints [] :document document}])
     [[:writer :post "/projects/:id/guidelines" nil {:title "New"}]
      [:writer :patch "/guidelines/:guideline-id" nil {:title "Renamed"}]
      [:writer :delete "/guidelines/:guideline-id"]
      [:writer :post "/projects/:id/files"]
      [:writer :patch "/files/:file-id" nil {:name "Renamed"}]
      [:writer :delete "/files/:file-id"]
      [:writer :post "/comments" nil {:entity-type "document" :entity-id document :body "x"}]
      [:writer :post "/documents" nil {:project-id project :name "New"}]
      [:writer :patch "/documents/:document-id" nil {:name "Renamed"}]
      [:writer :post "/documents/:document-id/copy" nil {:name "Copy"}]
      [:writer :post "/documents/:document-id/lock"]
      [:writer :post "/vocab-items" nil {:vocab-layer-id vocab :form "gamma"}]
      [:writer :post "/vocab-items/bulk" nil [{:vocab-layer-id vocab :form "delta"}]]
      [:writer :patch "/vocab-items/bulk" nil [{:id item :metadata [{:op "set" :path ["a"] :value 1}]}]]
      [:writer :post "/vocab-links" nil {:vocab-item item :tokens [t2]}]
      [:writer :post "/vocab-links/bulk" nil [{:vocab-item item2 :tokens [t2]}]]
      [:writer :post "/tokens" nil {:token-layer-id token-layer :text text :begin 0 :end 1}]
      [:writer :post "/tokens/bulk" nil [{:token-layer-id token-layer :text text :begin 0 :end 2}]]
      [:writer :patch "/tokens/bulk" nil [{:id t1 :metadata [{:op "set" :path ["a"] :value 1}]}]]
      [:writer :patch "/tokens/:token-id" nil {:begin 0 :end 4}]
      [:writer :post "/tokens/:token-id/shift" nil {:end 5}]
      [:writer :post "/tokens/:token-id/split" nil {:position 2}]
      [:writer :post "/spans" nil {:span-layer-id span-layer :tokens [t1] :value "v"}]
      [:writer :post "/spans/bulk" nil [{:span-layer-id span-layer :tokens [t1] :value "v"}]]
      [:writer :patch "/spans/bulk" nil [{:id s1 :value "w"}]]
      [:writer :patch "/spans/:span-id" nil {:value "x"}]
      [:writer :put "/spans/:span-id/tokens" nil {:tokens [t2]}]
      [:writer :post "/relations" nil {:relation-layer-id relation-layer :source s1 :target s2 :value "v"}]
      [:writer :post "/relations/bulk" nil [{:relation-layer-id relation-layer :source s1 :target s2 :value "v"}]]
      [:writer :patch "/relations/bulk" nil [{:id relation :value "w"}]]
      [:writer :patch "/relations/:relation-id" nil {:value "x"}]
      [:writer :put "/relations/:relation-id/source" nil {:span-id s2}]
      [:writer :put "/relations/:relation-id/target" nil {:span-id s1}]
      [:writer :patch "/texts/:text-id" nil {:body "alpha beta gamma"}]
      [:writer :post "/tokens/:token-id/merge" nil {:other-token-id t2}]
      [:writer :delete "/vocab-links/:id"]
      [:writer :delete "/vocab-links/bulk" nil [link]]
      [:writer :delete "/relations/:relation-id"]
      [:writer :delete "/relations/bulk" nil [relation]]
      [:writer :delete "/spans/:span-id"]
      [:writer :delete "/spans/bulk" nil [s2]]
      [:writer :delete "/tokens/:token-id"]
      [:writer :delete "/tokens/bulk" nil [t2]]
      [:writer :delete "/texts/:text-id"]
      [:writer :post "/texts" nil {:text-layer-id text-layer :document-id document :body "again"}]
      [:writer :delete "/documents/:document-id/lock" "lock-id=none"]
      [:writer :delete "/documents/:document-id"]]
     ;; ---- maintainer
     (mapcat (fn [k]
               (let [base (str "/" k "-layers/:" k "-layer-id")]
                 (concat
                  [[:maintainer :patch base nil {:name (str "New " k)}]
                   [:maintainer :post (str base "/shift") nil {:direction "up"}]
                   [:maintainer :put (str base "/config/:namespace/:config-key") nil {:a 1}]
                   [:maintainer :delete (str base "/config/:namespace/:config-key")]]
                  (when (not= k "text")
                    [[:maintainer :post (str base "/constraints/check") nil {:constraints []}]
                     [:maintainer :post (str base "/constraints/repair") nil {:constraints []}]
                     [:maintainer :put (str base "/constraints/:namespace") nil {:constraints []}]
                     [:maintainer :delete (str base "/constraints/:namespace")]]))))
             layer-kinds)
     [[:author :patch "/comments/:comment-id" nil {:body "mine now"}]
      [:maintainer :delete "/comments/:comment-id"]
      [:maintainer :post "/text-layers" nil {:project-id project :name "T"}]
      [:maintainer :post "/token-layers" nil {:text-layer-id text-layer :name "K"}]
      [:maintainer :post "/span-layers" nil {:token-layer-id token-layer :name "S"}]
      [:maintainer :post "/relation-layers" nil {:span-layer-id span-layer :name "R"}]
      [:maintainer :get "/projects/:project-id/audit/tally"]
      [:maintainer :get "/projects/:id/deletion"]
      [:maintainer :patch "/projects/:id" nil {:name "Renamed"}]
      [:maintainer :put "/projects/:id/config/:namespace/:config-key" nil {:a 1}]
      [:maintainer :delete "/projects/:id/config/:namespace/:config-key"]
      [:maintainer :post "/projects/:id/readers/:user-id"]
      [:maintainer :delete "/projects/:id/readers/:user-id"]
      [:maintainer :post "/projects/:id/writers/:user-id"]
      [:maintainer :delete "/projects/:id/writers/:user-id"]
      [:maintainer :post "/projects/:id/maintainers/:user-id"]
      [:maintainer :delete "/projects/:id/maintainers/:user-id"]
      [:maintainer :post "/projects/:id/vocabs/:vocab-id"]
      [:maintainer :get "/projects/:id/vocabs/:vocab-id/unlinking"]
      [:maintainer :post "/documents/:document-id/restore" (str "as-of=" now)]
      [:maintainer :post "/vocab-layers" nil {:name "V" :project-id project}]
      [:maintainer :patch "/vocab-layers/:id" nil {:name "V2"}]
      [:maintainer :put "/vocab-layers/:id/config/:namespace/:config-key" nil {:a 1}]
      [:maintainer :delete "/vocab-layers/:id/config/:namespace/:config-key"]
      [:maintainer :get "/vocab-layers/:id/deletion"]
      [:maintainer :get "/vocab-layers/:id/borrowers"]
      [:maintainer :post "/vocab-layers/:id/items/:item-id/restore" (str "as-of=" now)]
      [:maintainer :patch "/vocab-items/:id" nil {:form "renamed"}]
      [:maintainer :post "/vocab-items/:id/merge" nil {:losers [item2]}]
      [:maintainer :delete "/vocab-items/:id"]
      [:maintainer :delete "/vocab-items/bulk" nil [item2]]
      [:maintainer :post "/vocab-layers/:id/move" nil {:project-id project}]
      [:maintainer :delete "/projects/:id/vocabs/:vocab-id"]
      [:maintainer :delete "/vocab-layers/:id"]
      [:maintainer :delete "/relation-layers/:relation-layer-id"]
      [:maintainer :delete "/span-layers/:span-layer-id"]
      [:maintainer :delete "/token-layers/:token-layer-id"]
      [:maintainer :delete "/text-layers/:text-layer-id"]
      [:maintainer :delete "/projects/:id"]])))

(def ^:private judged-elsewhere
  "Routes that carry no one role: the caller's own accessible list, a gate on
  what the body or the entry names (batch, import, query, undo and groups have
  their own ACL tests), administrators' routes, and the routes of accounts,
  services, jobs, telemetry and recordings. A project's file limit is an
  administrator's too (file-limit-test)."
  (re-pattern
   (str "^/(health|info|login|logout|invites|users|avatar-link|admin|jobs|announcements|notifications"
        "|openapi\\.json|docs|batch|imports|query|operation-groups|audit)(/.*)?$"
        "|^/(projects|vocab-layers)$"
        "|^/projects/:id/(listen|heartbeat|message|services|service-requests|jobs|events|notifications|files-limit)(/.*)?$"
        "|^/documents/:document-id/media(/.*)?$")))

(def ^:private open-to-anyone-signed-in
  "The lists of the caller's own projects and vocabularies, and the creation of
  a project, on routes whose other methods are in `rows`."
  #{[:get "/projects"] [:post "/projects"] [:get "/vocab-layers"]})

(deftest every-route-of-project-data-has-a-role
  (let [routed (set (for [[path data] (rc/routes (rc/router [(rest/routes)] {:conflicts nil}))
                          :let [route (str/replace-first path "/api/v1" "")]
                          method [:get :post :put :patch :delete]
                          :when (contains? data method)
                          :when (if (#{"/projects" "/vocab-layers"} route)
                                  (not (open-to-anyone-signed-in [method route]))
                                  (not (re-find judged-elsewhere route)))]
                      [method route]))
        w (zipmap [:project :document :now] (repeat "x"))
        listed (set (map (fn [[_ method route]] [method route]) (rows w)))]
    (is (< 100 (count routed)))
    (is (= #{} (set/difference routed listed)) "routes with no line in `rows`")
    (is (= #{} (set/difference listed routed)) "lines naming no route")))

(defn- path-of [w route query]
  (let [kind (second (re-find #"^/([a-z-]+)" route))
        by-kind {"projects" :project "vocab-layers" :vocab "vocab-items" :item "vocab-links" :link}
        fill {":id" (w (by-kind kind)) ":project-id" (:project w) ":document-id" (:document w)
              ":text-id" (:text w) ":token-id" (:t1 w) ":span-id" (:s1 w) ":relation-id" (:relation w)
              ":text-layer-id" (:text-layer w) ":token-layer-id" (:token-layer w)
              ":span-layer-id" (:span-layer w) ":relation-layer-id" (:relation-layer w)
              ":vocab-id" (:vocab w) ":item-id" (:item w) ":comment-id" (:comment w)
              ":guideline-id" (:guideline w) ":file-id" (:file w) ":user-id" "admin@example.com"
              ":namespace" "app" ":config-key" "k"}]
    (str "/api/v1" (str/replace route #":[a-z-]+" (fn [p] (str (or (fill p) (throw (ex-info p {}))))))
         (when query (str "?" query)))))

(defn- send! [who w [_ method route query body]]
  (api-call who (cond-> {:method method :path (path-of w route query)}
                  (some? body) (assoc :body body))))

(defn- nobody [method path]
  (-> (mock/request method path) (mock/header "accept" "application/edn")))

(def ^:private rank {:none 0 :reader 1 :writer 2 :maintainer 3 :author 4})

(defn- join! [w role]
  (assert-status 204 (api-call admin-request {:method :post :path (str "/api/v1/projects/" (:project w) "/"
                                                                       (name role) "s/user2@example.com")})))

(defn- writes-by [user]
  (:n (psc/q1 fix/db {:select [[[:count :*] :n]] :from [:operations] :where [:= :user_id user]})))

(deftest everyone-below-a-routes-role-is-refused
  (let [w (world admin-request "P")
        _ (world user1-request "B")
        before (writes-by "user1@example.com")
        before2 (writes-by "user2@example.com")]
    (doseq [[_ method route query :as row] (rows w)]
      (testing (str method " " route " " query)
        (testing "with no sign-in"
          (is (= 401 (:status (send! nobody w row)))))
        (testing "by the maintainer of another project"
          (is (= 403 (:status (send! user1-request w row)))))))
    (doseq [role [:reader :writer :maintainer]]
      (join! w role)
      (doseq [[needs method route query :as row] (rows w)
              :when (< (rank role) (rank needs))]
        (testing (str method " " route " " query " by a " (name role))
          (is (= 403 (:status (send! user2-request w row)))))))
    (is (= before (writes-by "user1@example.com")) "the other project's maintainer wrote nothing")
    (is (= before2 (writes-by "user2@example.com")) "no lower role wrote anything")))

(deftest a-batch-does-not-carry-a-write-past-its-gate
  (let [w (world admin-request "P")
        b (world user1-request "B")
        _ (join! w :reader)
        rename {:path (str "/api/v1/documents/" (:document b)) :method "patch" :body {:name "Mine"}}
        batch (fn [who ops] (api-call who {:method :post :path "/api/v1/batch" :body ops}))
        _ (assert-status 200 (batch user1-request [rename]))
        before (writes-by "user1@example.com")
        before2 (writes-by "user2@example.com")]
    (doseq [[needs method route query body :as row] (rows w)
            :when (not= :reader needs)
            [label who ops] [["another project's maintainer, after a write of their own" user1-request [rename]]
                             ["a reader" user2-request []]]]
      (testing (str method " " route " by " label)
        (let [op (cond-> {:path (path-of w route query) :method (name method)}
                   (some? body) (assoc :body body))
              r (batch who (conj ops op))]
          (is (<= 400 (:status r) 499) (pr-str (first row) (:status r))))))
    (is (= before (writes-by "user1@example.com")) "their own write in the batch was undone too")
    (is (= before2 (writes-by "user2@example.com")))))

(deftest the-lowest-role-a-route-asks-for-is-let-in
  (doseq [role [:reader :writer :maintainer]]
    (let [w (world admin-request (str "P " (name role)))]
      (join! w role)
      (doseq [[needs method route query :as row] (rows w)
              :when (= role needs)]
        (testing (str method " " route " " query " by a " (name role))
          (let [r (send! user2-request w row)]
            (is (not (#{401 403 500} (:status r))) (pr-str (:status r) (:body r)))))))))
