(ns plaid.rest-api.v1.imports
  "`POST /imports`: a project, or an addition to one, written in one
  transaction from a description of what it holds.

  The body is shaped like core's own reads. A project is its layer tree
  (text layers, their token layers, span layers under those, relation layers
  under those) with each layer's config and constraints. A document is the
  deep document read: under each text layer it writes to, its text, and
  under each token layer its tokens, under each span layer its spans, under
  each relation layer its relations. Every id is minted by the client.

  The project part also holds its vocabularies (each made here with its
  config and its entries in order, borrowed from another project with
  `link`, or one of this project's taking entries and cells) and its
  guidelines. A document also holds its vocabulary links, as one list, and
  its comments, and a vocabulary the comments on its entries. A comment is
  the caller's, as the comment route makes it.

  NOTHING HERE DECIDES A RULE. The body is turned into the same requests the
  small routes take (`compile-import`), each is run through the router as a
  `/batch` runs its operations (`plaid.rest-api.v1.batch`), and the layer
  constraints are checked once after the last of them. So every gate, every
  check and every answer is the small route's own: who may create a project
  or write to one, scoped tokens, 403 and 404, id claims, NFC and code point
  offsets, overlap modes, nesting, constraints with the import exemption,
  names and metadata. A refusal answers the failing request's status and
  body, with `at` added to say which part of the body it came from, and
  nothing is written. One request is one transaction, so a client splits
  what does not fit the JSON body cap into several requests.

  A layer, project or vocabulary with a `name` is made, and one without is
  an existing one named by its id, which may take new layers under it and
  config cells. A config cell on something that exists is written only if it
  still holds what the client read (`set-config`, each with its `expected`
  value), so an import planned from a snapshot of the project is refused
  with a 409 when the project changed under it, rather than merged."
  (:require [clojure.string :as str]
            [malli.core :as m]
            [malli.transform :as mt]
            [plaid.rest-api.v1.auth :as pra]
            [plaid.rest-api.v1.batch :as batch]
            [plaid.server.log-buffer :as log-buffer]
            [plaid.sql.common :as psc]
            [plaid.sql.datasource :as psd]
            [plaid.sql.constraints.layer :as lc]
            [plaid.sql.user :as user]))

(def max-import-body-bytes
  "The largest body one import takes, in bytes: this route's own bound,
  larger than the server's JSON cap for every other route, since one
  request carries a whole document and a document is never cut. Sized for
  a server with a 1 GB heap: the request's live heap is many times the
  body (one 24 MB import left up to 740 MB in use at -Xmx1g), and 16 MB
  still holds a document of several thousand glossed sentences (the
  largest real FLEx text is about 5.4 MB). The server takes the larger of
  this and its own JSON cap. Published in `/api/v1/info` as
  `import-body-bytes`."
  (* 16 1024 1024))

(def path
  "This route's path, for the body cap that applies to it alone."
  "/api/v1/imports")

(defonce ^:private reading
  ;; One import's body is read at a time (`wrap-one-at-a-time`).
  (java.util.concurrent.Semaphore. 1))

(defn wrap-one-at-a-time
  "Answer an import that arrives while another is in flight busy at once,
  before its body is parsed, as a write that cannot take the write lock is
  answered (`psd/busy-body`), so its client waits and sends it again later
  and the server never holds two import bodies. The parsed body of a large
  import takes some twenty times its size in heap, and a waiting client
  resends its whole body on every try. Server middleware, inside the body
  cap and outside the router, so nothing has parsed the body yet. The slot
  is given back however the request ends."
  [handler]
  (fn [req]
    (if-not (and (= path (:uri req)) (= :post (:request-method req)))
      (handler req)
      (if (.tryAcquire ^java.util.concurrent.Semaphore reading)
        (try
          (handler req)
          (finally (.release ^java.util.concurrent.Semaphore reading)))
        {:status 503
         :headers {"Content-Type" "application/json"}
         :body (str "{\"error\":\"" (:error psd/busy-body) "\",\"code\":\"" (:code psd/busy-body) "\"}")}))))

(def bulk-chunk
  "Rows per bulk create, as the app's importers send them. A partitioning
  layer's tokens go in one request, since each bulk call must tile the
  text."
  500)

;; ============================================================
;; The body
;; ============================================================

(def ^:private config-map
  "A config: `{namespace {key value}}`, opaque below the keys."
  [:map-of :keyword [:map-of :keyword any?]])

(def ^:private constraint-map
  "Constraints by declaring namespace: `{namespace [rule ...]}`."
  [:map-of :keyword [:sequential any?]])

(def ^:private set-config
  "Config cells to write on something that exists, each written only if it
  still holds `expected` (null for a key that is absent)."
  [:sequential
   [:map {:closed true}
    [:namespace string?]
    [:key string?]
    [:value any?]
    [:expected {:optional true} any?]]])

(def ^:private layer-envelope
  [[:id :uuid]
   [:name {:optional true} string?]
   [:config {:optional true} config-map]
   [:set-config {:optional true} set-config]])

(def ^:private relation-layer
  (into [:map {:closed true}] (conj layer-envelope [:constraints {:optional true} constraint-map])))

(def ^:private span-layer
  (into [:map {:closed true}]
        (conj layer-envelope
              [:constraints {:optional true} constraint-map]
              [:relation-layers {:optional true} [:sequential relation-layer]])))

(def ^:private token-layer
  (into [:map {:closed true}]
        (conj layer-envelope
              [:overlap-mode {:optional true} [:enum "any" "non-overlapping" "partitioning"]]
              [:parent-token-layer {:optional true} [:maybe :uuid]]
              [:constraints {:optional true} constraint-map]
              [:span-layers {:optional true} [:sequential span-layer]])))

(def ^:private text-layer
  (into [:map {:closed true}]
        (conj layer-envelope
              [:token-layers {:optional true} [:sequential token-layer]]
              [:token-layer-order {:optional true} [:sequential :uuid]])))

(def ^:private metadata [:map-of :keyword any?])

(def ^:private comment-entry
  "A comment, authored by the caller, on a row of this body or of the
  project."
  [:map {:closed true}
   [:id :uuid]
   [:entity-type [:enum "document" "text" "token" "span" "relation" "vocab-item"]]
   [:entity-id :uuid]
   [:body string?]
   [:anchor-label {:optional true} [:maybe string?]]])

(def ^:private vocab
  "A vocabulary: made in this project (with `name`), borrowed from another
  (`link`), or one of this project's that takes entries and cells."
  [:map {:closed true}
   [:id :uuid]
   [:name {:optional true} string?]
   [:link {:optional true} [:= true]]
   [:config {:optional true} config-map]
   [:set-config {:optional true} set-config]
   [:items {:optional true}
    [:sequential
     [:map {:closed true}
      [:id :uuid]
      [:form string?]
      [:metadata {:optional true} metadata]]]]
   [:set-item-metadata {:optional true}
    [:sequential [:map {:closed true} [:id :uuid] [:metadata metadata]]]]
   [:expected {:optional true} [:map {:closed true} [:time-modified [:maybe string?]]]]
   [:comments {:optional true} [:sequential comment-entry]]])

(def ^:private guideline
  [:map {:closed true}
   [:id :uuid]
   [:title string?]
   [:body {:optional true} string?]
   [:pinned {:optional true} boolean?]])

(def ^:private project
  [:map {:closed true}
   [:id :uuid]
   [:name {:optional true} string?]
   [:config {:optional true} config-map]
   [:set-config {:optional true} set-config]
   [:text-layers {:optional true} [:sequential text-layer]]
   [:vocabs {:optional true} [:sequential vocab]]
   [:guidelines {:optional true} [:sequential guideline]]])

(def ^:private document
  [:map {:closed true}
   [:id :uuid]
   [:name string?]
   [:metadata {:optional true} metadata]
   [:free-name {:optional true} boolean?]
   [:text-layers {:optional true}
    [:sequential
     [:map {:closed true}
      [:id :uuid]
      [:text {:optional true}
       [:map {:closed true}
        [:id :uuid]
        [:body string?]
        [:token-edges {:optional true} [:sequential :int]]
        [:metadata {:optional true} metadata]]]
      [:token-layers {:optional true}
       [:sequential
        [:map {:closed true}
         [:id :uuid]
         [:tokens {:optional true}
          [:sequential
           [:map {:closed true}
            [:id :uuid]
            [:begin :int]
            [:end :int]
            [:precedence {:optional true} [:maybe :int]]
            [:metadata {:optional true} metadata]]]]
         [:span-layers {:optional true}
          [:sequential
           [:map {:closed true}
            [:id :uuid]
            [:spans {:optional true}
             [:sequential
              [:map {:closed true}
               [:id :uuid]
               [:tokens [:sequential :uuid]]
               [:value {:optional true} any?]
               [:metadata {:optional true} metadata]]]]
            [:relation-layers {:optional true}
             [:sequential
              [:map {:closed true}
               [:id :uuid]
               [:relations {:optional true}
                [:sequential
                 [:map {:closed true}
                  [:id :uuid]
                  [:source :uuid]
                  [:target :uuid]
                  [:value {:optional true} any?]
                  [:metadata {:optional true} metadata]]]]]]]]]]]]]]]]
   [:vocab-links {:optional true}
    [:sequential
     [:map {:closed true}
      [:id :uuid]
      [:vocab-item :uuid]
      [:tokens [:sequential :uuid]]
      [:metadata {:optional true} metadata]]]]
   [:comments {:optional true} [:sequential comment-entry]]])

(def body-schema
  [:map {:closed true}
   [:project project]
   [:deleted-documents {:optional true} [:sequential :uuid]]
   [:documents {:optional true} [:sequential document]]])

;; ============================================================
;; From the body to the small routes' requests
;; ============================================================

(defn- seg
  "One path segment, percent-encoded as the clients encode it."
  [x]
  ;; A keyword's whole text: a JSON key `ns/x` decodes to the keyword :ns/x,
  ;; whose `name` alone is `x`.
  (-> (java.net.URLEncoder/encode (if (keyword? x) (subs (str x) 1) (str x)) "UTF-8")
      (str/replace "+" "%20")))

(defn- op
  "One request, with `at` saying which part of the body it writes."
  [at method path body]
  (cond-> {:at at :method method :path path}
    (some? body) (assoc :body body)))

(defn- config-ops
  "A new entity's config, one cell per request as the clients write it."
  [at kind id config]
  (for [[ns cells] config
        [k v] cells
        :when (some? v)]
    ;; A cell whose value is JSON null is an absent key: nothing to write.
    (op at "put" (str "/api/v1/" kind "/" (seg id) "/config/" (seg ns) "/" (seg k)) v)))

(defn- set-config-ops
  "Cells on an existing entity, each compared and set."
  [at kind id cells]
  (for [{:keys [namespace key value expected]} cells]
    (op at "put"
        (str "/api/v1/" kind "/" (seg id) "/config/" (seg namespace) "/" (seg key) "?if-unchanged=true")
        {:expected expected :value value})))

(defn- constraint-ops [at kind id constraints]
  (for [[ns rules] constraints]
    (op at "put" (str "/api/v1/" kind "/" (seg id) "/constraints/" (seg ns))
        {:constraints rules :expected nil})))

(defn- layer-ops
  "A layer and what it holds: when it has a name it is made (`create-body`
  is its create request's body), then its config, its constraints, and the
  layers under it (`children`)."
  [at kind {:keys [id name config set-config constraints]} create-body children]
  (concat
   (when name [(op at "post" (str "/api/v1/" kind) (merge {:id (str id) :name name} create-body))])
   (config-ops at kind id config)
   (set-config-ops at kind id set-config)
   (constraint-ops at kind id constraints)
   children))

(defn- shift-ops
  "The shifts that put the token layers `ids` (in the order they are made)
  in the order `wanted` (the same ids): each layer in turn moved up past
  those `wanted` puts after it, one step a request, as the layer route
  moves a layer."
  [at ids wanted]
  (loop [i 0 current (vec ids) out []]
    (if (>= i (count wanted))
      out
      (let [id (nth wanted i)
            from (.indexOf ^java.util.List current id)
            moves (for [_ (range (- from i))]
                    (op at "post" (str "/api/v1/token-layers/" (seg id) "/shift") {:direction "up"}))]
        (recur (inc i)
               (vec (concat (subvec current 0 i) [id] (remove #{id} (subvec current i))))
               (into out moves))))))

(defn- project-ops [{:keys [id name config set-config text-layers]}]
  (let [at "project"]
    (concat
     (when name [(op at "post" "/api/v1/projects" {:id (str id) :name name})])
     (config-ops at "projects" id config)
     (set-config-ops at "projects" id set-config)
     (for [[ti tl] (map-indexed vector text-layers)
           :let [at (str "project.text-layers[" ti "]")]
           o (layer-ops
              at "text-layers" tl {:project-id (str id)}
              (concat
               (for [[ki kl] (map-indexed vector (:token-layers tl))
                     :let [at (str at ".token-layers[" ki "]")]
                     o (layer-ops
                        at "token-layers" kl
                        (cond-> {:text-layer-id (str (:id tl))}
                          (:overlap-mode kl) (assoc :overlap-mode (:overlap-mode kl))
                          (:parent-token-layer kl) (assoc :parent-token-layer-id (str (:parent-token-layer kl))))
                        (for [[si sl] (map-indexed vector (:span-layers kl))
                              :let [at (str at ".span-layers[" si "]")]
                              o (layer-ops
                                 at "span-layers" sl {:token-layer-id (str (:id kl))}
                                 (for [[ri rl] (map-indexed vector (:relation-layers sl))
                                       o (layer-ops (str at ".relation-layers[" ri "]")
                                                    "relation-layers" rl
                                                    {:span-layer-id (str (:id sl))} nil)]
                                   o))]
                          o))]
                 o)
               ;; Made in the order listed (parents first), then moved into
               ;; the order the body asks for.
               (when (seq (:token-layer-order tl))
                 (shift-ops (str at ".token-layer-order")
                            (map (comp str :id) (:token-layers tl))
                            (map str (:token-layer-order tl))))))]
       o))))

(defn- with-metadata [m metadata]
  (cond-> m (seq metadata) (assoc :metadata metadata)))

(defn- bulk-ops
  "Bulk creates of `rows` on `path`, `bulk-chunk` to a request unless
  `whole?`."
  [at path rows whole?]
  (for [part (if whole? [rows] (partition-all bulk-chunk rows))
        :when (seq part)]
    (op at "post" path (vec part))))

(defn- comment-ops
  "Comments, one request each, as the comment route takes them."
  [at comments]
  (for [[i {:keys [id entity-type entity-id body anchor-label] :as c}] (map-indexed vector comments)]
    (op (str at "[" i "]") "post" "/api/v1/comments"
        (cond-> {:id (str id) :entity-type entity-type :entity-id (str entity-id) :body body}
          (contains? c :anchor-label) (assoc :anchor-label anchor-label)))))

(defn- document-ops
  "A document and every row under it. `partitioning?` says whether a token
  layer id names a partitioning layer, whose tokens go in one request."
  [di {:keys [id name metadata free-name text-layers vocab-links comments]} partitioning?]
  (let [at (str "documents[" di "]")
        doc (str id)]
    (concat
     [(op at "post" "/api/v1/documents"
          (cond-> (with-metadata {:id doc :project-id nil :name name} metadata)
            free-name (assoc :free-name true)))]
     (for [[ti tl] (map-indexed vector text-layers)
           :let [at (str at ".text-layers[" ti "]")
                 {text-id :id :keys [body token-edges] :as text} (:text tl)]
           o (concat
              (when text
                [(op (str at ".text") "post" "/api/v1/texts"
                     (cond-> (with-metadata {:id (str text-id) :text-layer-id (str (:id tl))
                                             :document-id doc :body body}
                               (:metadata text))
                       (seq token-edges) (assoc :token-edges token-edges)))])
              (for [[ki kl] (map-indexed vector (:token-layers tl))
                    :let [at (str at ".token-layers[" ki "]")
                          layer (str (:id kl))]
                    o (concat
                       (bulk-ops (str at ".tokens") "/api/v1/tokens/bulk"
                                 (for [{:keys [id begin end precedence metadata]} (:tokens kl)]
                                   (cond-> (with-metadata {:id (str id) :token-layer-id layer
                                                           :text (str text-id) :begin begin :end end}
                                             metadata)
                                     (some? precedence) (assoc :precedence precedence)))
                                 (partitioning? (:id kl)))
                       (for [[si sl] (map-indexed vector (:span-layers kl))
                             :let [at (str at ".span-layers[" si "]")]
                             o (concat
                                (bulk-ops (str at ".spans") "/api/v1/spans/bulk"
                                          ;; :value always goes, nil when the plan leaves it
                                          ;; out, since the bulk route requires the key.
                                          (for [{:keys [id tokens value metadata]} (:spans sl)]
                                            (with-metadata {:id (str id) :span-layer-id (str (:id sl))
                                                            :tokens (mapv str tokens) :value value}
                                              metadata))
                                          false)
                                (for [[ri rl] (map-indexed vector (:relation-layers sl))
                                      o (bulk-ops (str at ".relation-layers[" ri "].relations")
                                                  "/api/v1/relations/bulk"
                                                  (for [{:keys [id source target value metadata]} (:relations rl)]
                                                    (with-metadata {:id (str id) :relation-layer-id (str (:id rl))
                                                                    :source (str source) :target (str target)
                                                                    :value value}
                                                      metadata))
                                                  false)]
                                  o))]
                         o))]
                o))]
       o)
     (bulk-ops (str at ".vocab-links") "/api/v1/vocab-links/bulk"
               (for [{:keys [id vocab-item tokens metadata]} vocab-links]
                 (with-metadata {:id (str id) :vocab-item (str vocab-item) :tokens (mapv str tokens)} metadata))
               false)
     (comment-ops (str at ".comments") comments))))

(defn- vocab-ops
  "The vocabularies: each made (with its config) or linked, its cells, its
  entries in the order listed, the values set on its entries, then the
  comments on them."
  [pid vocabs]
  (for [[vi {:keys [id name link config set-config items set-item-metadata comments]}] (map-indexed vector vocabs)
        :let [at (str "project.vocabs[" vi "]")]
        o (concat
           (when name [(op at "post" "/api/v1/vocab-layers" {:id (str id) :name name :project-id pid})])
           (when link [(op at "post" (str "/api/v1/projects/" (seg pid) "/vocabs/" (seg id)) nil)])
           (config-ops at "vocab-layers" id config)
           (set-config-ops at "vocab-layers" id set-config)
           (bulk-ops (str at ".items") "/api/v1/vocab-items/bulk"
                     (for [{item :id :keys [form metadata]} items]
                       (with-metadata {:id (str item) :vocab-layer-id (str id) :form form} metadata))
                     false)
           (for [part (partition-all bulk-chunk set-item-metadata)]
             (op (str at ".set-item-metadata") "patch" "/api/v1/vocab-items/bulk"
                 (vec (for [{item :id :keys [metadata]} part]
                        {:id (str item)
                         :metadata (vec (for [[k v] metadata]
                                          {:op "set" :path [(if (keyword? k) (subs (str k) 1) (str k))] :value v}))}))))
           (comment-ops (str at ".comments") comments))]
    o))

(defn- guideline-ops [pid guidelines]
  (for [[i {:keys [id title body pinned] :as g}] (map-indexed vector guidelines)]
    (op (str "project.guidelines[" i "]") "post" (str "/api/v1/projects/" (seg pid) "/guidelines")
        (cond-> {:id (str id) :title title}
          (contains? g :body) (assoc :body body)
          (contains? g :pinned) (assoc :pinned pinned)))))

(defn compile-import
  "The requests that write `body`, in order: the project and its layers,
  its vocabularies (each with its entries and their comments), its
  guidelines, the documents it replaces, then each document (with its
  vocabulary links and comments last). `partitioning?` says
  whether a token layer id names a partitioning layer (one in the body, or
  one already stored)."
  [{:keys [project deleted-documents documents]} partitioning?]
  (let [pid (str (:id project))]
    (concat
     (project-ops project)
     (vocab-ops pid (:vocabs project))
     (guideline-ops pid (:guidelines project))
     (for [[i id] (map-indexed vector deleted-documents)]
       (op (str "deleted-documents[" i "]") "delete" (str "/api/v1/documents/" (seg id)) nil))
     (for [[di d] (map-indexed vector documents)
           o (document-ops di d partitioning?)]
       (cond-> o
         (= "/api/v1/documents" (:path o)) (assoc-in [:body :project-id] pid))))))

(defn- partitioning-layers
  "The partitioning token layers the body makes, and a reader of the mode of
  one already stored, read in `tx`."
  [tx {:keys [project]}]
  (let [made (into {}
                   (for [tl (:text-layers project)
                         kl (:token-layers tl)
                         :when (:name kl)]
                     [(str (:id kl)) (= "partitioning" (:overlap-mode kl))]))]
    (fn [id]
      (let [k (str id)]
        (if (contains? made k)
          (made k)
          (= "partitioning"
             (some-> (psc/q1 tx {:select [:overlap_mode] :from [:token_layers] :where [:= :id k]})
                     :overlap_mode)))))))

;; ============================================================
;; What is refused before anything is written
;; ============================================================

(defn- refusal [status at error]
  {:status status :body {:error error :at at}})

(defn- config-on-existing
  "The refusal of `config` on a project or layer the body names but does not
  make: such a cell is written only through `set-config`, compared with what
  was read."
  [{:keys [project]}]
  (let [check (fn [at {:keys [name config]}]
                (when (and (seq config) (nil? name))
                  (refusal 400 at (str "config is written only on a project or layer this import makes. "
                                       "On one that exists, use set-config with the value read."))))]
    (or (check "project" project)
        (first (for [[vi v] (map-indexed vector (:vocabs project))
                     :let [r (check (str "project.vocabs[" vi "]") v)]
                     :when r]
                 r))
        (first (for [[ti tl] (map-indexed vector (:text-layers project))
                     :let [at (str "project.text-layers[" ti "]")]
                     r (cons (check at tl)
                             (for [[ki kl] (map-indexed vector (:token-layers tl))
                                   :let [at (str at ".token-layers[" ki "]")]
                                   r (cons (check at kl)
                                           (for [[si sl] (map-indexed vector (:span-layers kl))
                                                 :let [at (str at ".span-layers[" si "]")]
                                                 r (cons (check at sl)
                                                         (for [[ri rl] (map-indexed vector (:relation-layers sl))]
                                                           (check (str at ".relation-layers[" ri "]") rl)))]
                                             r))]
                               r))
                     :when r]
                 r)))))

(defn- parent-listed-after
  "The refusal of a token layer the body makes listed before the parent the
  body makes for it: a layer is made in the order it is listed."
  [{:keys [project]}]
  (first (for [[ti tl] (map-indexed vector (:text-layers project))
               :let [layers (vec (:token-layers tl))
                     place (into {} (map-indexed (fn [i kl] [(str (:id kl)) i]) layers))]
               [ki kl] (map-indexed vector layers)
               :let [parent (some-> (:parent-token-layer kl) str)]
               :when (and (:name kl) parent (> (get place parent -1) ki))]
           (refusal 400 (str "project.text-layers[" ti "].token-layers[" ki "]")
                    (str "Token layer " (:id kl) " is listed before its parent " parent
                         ". List a parent layer before its children.")))))

(defn- order-misshapen
  "The refusal of a token layer order on a text layer the body does not
  make, or one that is not an order of exactly the token layers listed
  under it."
  [{:keys [project]}]
  (first (for [[ti tl] (map-indexed vector (:text-layers project))
               :let [order (:token-layer-order tl)]
               :when (some? order)
               :let [listed (map (comp str :id) (:token-layers tl))
                     error (cond
                             (nil? (:name tl))
                             "token-layer-order is for a text layer this import makes."
                             (or (not= (count order) (count listed))
                                 (not= (set (map str order)) (set listed)))
                             "token-layer-order lists each token layer of this text layer once.")]
               :when error]
           (refusal 400 (str "project.text-layers[" ti "]") error))))

(defn- vocab-misshapen
  "The refusal of a vocabulary both made and borrowed, or borrowed with its
  own config or comments: a borrowed vocabulary is another project's, and an
  import may add entries to it and compare and set its cells (as a lexicon
  its maintainer adds to), each through the route that checks the home
  project's rights, and nothing else."
  [{:keys [project]}]
  (first (for [[vi {:keys [name link] :as v}] (map-indexed vector (:vocabs project))
               :let [at (str "project.vocabs[" vi "]")]
               :when link
               :let [error (cond
                             name "A vocabulary is made here (name) or borrowed (link), not both."
                             (seq (dissoc v :id :link :items :set-config :expected))
                             (str "A borrowed vocabulary is another project's: link takes the vocabulary's "
                                  "id, the entries to add to it and cells compared and set, nothing else."))]
               :when error]
           (refusal 400 at error))))

(defn- expected-on-new
  "The refusal of `expected` on a vocabulary the body makes: there is
  nothing read to compare."
  [{:keys [project]}]
  (first (for [[vi v] (map-indexed vector (:vocabs project))
               :when (and (:name v) (contains? v :expected))]
           (refusal 400 (str "project.vocabs[" vi "]")
                    "expected compares a vocabulary that exists with the state read of it."))))

(defn- document-row-ids
  "Every id document `d` makes: itself, its texts, tokens, spans and
  relations, by kind."
  [d]
  (let [tls (:text-layers d)
        kls (mapcat :token-layers tls)
        sls (mapcat :span-layers kls)]
    {"document" #{(str (:id d))}
     "text" (set (keep #(some-> % :text :id str) tls))
     "token" (set (map (comp str :id) (mapcat :tokens kls)))
     "span" (set (map (comp str :id) (mapcat :spans sls)))
     "relation" (set (map (comp str :id) (mapcat :relations (mapcat :relation-layers sls))))}))

(defn- comment-astray
  "The refusal of a comment a document carries about anything but that
  document and its rows, or one a vocabulary carries about anything but an
  entry: a comment goes with what it is about."
  [{:keys [project documents]}]
  (or (first (for [[di d] (map-indexed vector documents)
                   :let [own (delay (document-row-ids d))]
                   [ci {:keys [entity-type entity-id]}] (map-indexed vector (:comments d))
                   :when (not (contains? (get @own entity-type #{}) (str entity-id)))]
               (refusal 400 (str "documents[" di "].comments[" ci "]")
                        (str "A document's comments are about that document or a row of it, and "
                             entity-type " " entity-id " is not."))))
      (first (for [[vi v] (map-indexed vector (:vocabs project))
                   [ci {:keys [entity-type]}] (map-indexed vector (:comments v))
                   :when (not= "vocab-item" entity-type)]
               (refusal 400 (str "project.vocabs[" vi "].comments[" ci "]")
                        "A vocabulary's comments are about its entries (vocab-item).")))))

(defn refusal-before-writing
  "Why `body` is refused before anything is written, or nil: `config` on
  what exists, a token layer before its parent, a vocabulary both made and
  borrowed, or a comment away from what it goes with."
  [body]
  (or (config-on-existing body)
      (parent-listed-after body)
      (order-misshapen body)
      (vocab-misshapen body)
      (expected-on-new body)
      (comment-astray body)))

(defn- layer-project
  "The project of the layer or document `id` names, read in `tx`, or nil
  when none is stored."
  [tx id]
  (let [k (str id)]
    (some (fn [table]
            (some-> (psc/q1 tx {:select [:project_id] :from [table] :where [:= :id k]}) :project_id str))
          [:text_layers :token_layers :span_layers :relation_layers :documents :vocab_layers])))

(defn- refusal-in-store
  "Why `body` is refused given what is stored (read in `tx`), or nil: a
  layer or document it names that is in another project, since an import
  writes into one project, or a document listing a token layer's tokens
  before those of its parent layer, since tokens are made in the order they
  are listed and nest in what is made before them."
  [tx admin? user-id {:keys [project deleted-documents documents]}]
  (let [pid (str (:id project))
        made (set (for [tl (:text-layers project)
                        x (cons tl (for [kl (:token-layers tl)
                                         y (cons kl (for [sl (:span-layers kl)
                                                          z (cons sl (:relation-layers sl))]
                                                      z))]
                                     y))
                        :when (:name x)]
                    (str (:id x))))
        parent-made (into {} (for [tl (:text-layers project)
                                   kl (:token-layers tl)
                                   :when (:name kl)]
                               [(str (:id kl)) (some-> (:parent-token-layer kl) str)]))
        named (concat
               (for [[ti tl] (map-indexed vector (:text-layers project))
                     [at x] (cons [(str "project.text-layers[" ti "]") tl]
                                  (for [[ki kl] (map-indexed vector (:token-layers tl))
                                        :let [at (str "project.text-layers[" ti "].token-layers[" ki "]")]
                                        y (cons [at kl]
                                                (for [[si sl] (map-indexed vector (:span-layers kl))
                                                      :let [at (str at ".span-layers[" si "]")]
                                                      z (cons [at sl]
                                                              (for [[ri rl] (map-indexed vector (:relation-layers sl))]
                                                                [(str at ".relation-layers[" ri "]") rl]))]
                                                  z))]
                                    y))
                     :when (nil? (:name x))]
                 [at (:id x)])
               (for [[i id] (map-indexed vector deleted-documents)]
                 [(str "deleted-documents[" i "]") id])
               (for [[di d] (map-indexed vector documents)
                     [ti tl] (map-indexed vector (:text-layers d))
                     :let [at (str "documents[" di "].text-layers[" ti "]")]
                     [at' id] (cons [at (:id tl)]
                                    (for [[ki kl] (map-indexed vector (:token-layers tl))
                                          :let [at (str at ".token-layers[" ki "]")]
                                          y (cons [at (:id kl)]
                                                  (for [[si sl] (map-indexed vector (:span-layers kl))
                                                        :let [at (str at ".span-layers[" si "]")]
                                                        z (cons [at (:id sl)]
                                                                (for [[ri rl] (map-indexed vector (:relation-layers sl))]
                                                                  [(str at ".relation-layers[" ri "]") (:id rl)]))]
                                                    z))]
                                      y))
                     :when (not (made (str id)))]
                 [at' id]))
        cache (atom {})
        project-of (fn [id] (let [k (str id)]
                              (if (contains? @cache k)
                                (@cache k)
                                (let [v (layer-project tx k)] (swap! cache assoc k v) v))))
        parent-of (fn [id]
                    (let [k (str id)]
                      (if (contains? parent-made k)
                        (parent-made k)
                        (some-> (psc/q1 tx {:select [:parent_token_layer_id] :from [:token_layers] :where [:= :id k]})
                                :parent_token_layer_id str))))]
    (or (first (for [[at id] (concat named
                                     (for [[vi v] (map-indexed vector (:vocabs project))
                                           :when (and (nil? (:name v)) (not (:link v)))]
                                       [(str "project.vocabs[" vi "]") (:id v)]))
                     :let [p (project-of id)]
                     :when (and p (not= p pid))]
                 ;; An admin is told. Anyone else gets the gate's own answer
                 ;; to an id it cannot resolve, word for word, so an id in
                 ;; another project reads as one that does not exist.
                 (if admin?
                   (refusal 400 at (str "An import writes into one project, and " id
                                        " is not in project " pid "."))
                   {:status 403
                    :body {:error (str "User " user-id " lacks sufficient privileges to write for "
                                       "the project this entity belongs to")
                           :unresolved true
                           :at at}})))
        (first (for [[vi v] (map-indexed vector (:vocabs project))
                     ;; Compared only for a vocabulary the caller may read:
                     ;; anyone else meets its route's gate, whose answer is
                     ;; the same for a known id and an unknown one.
                     :when (and (contains? v :expected) (pra/vocab-reader? tx (:id v) user-id))
                     :let [stored (:modified_at (psc/q1 tx {:select [:modified_at] :from [:vocab_layers]
                                                            :where [:= :id (str (:id v))]}))
                           wanted (get-in v [:expected :time-modified])]
                     ;; A vocabulary that is gone is left to the writes,
                     ;; which answer as their routes answer an unknown id.
                     :when (and (some? (psc/q1 tx {:select [:id] :from [:vocab_layers] :where [:= :id (str (:id v))]}))
                                (not= (some-> stored str) wanted))]
                 (refusal 409 (str "project.vocabs[" vi "]")
                          "This vocabulary was changed by someone else since it was read.")))
        (first (for [[vi v] (map-indexed vector (:vocabs project))
                     :let [made-items (set (map (comp str :id) (:items v)))]
                     [ci {:keys [entity-id]}] (map-indexed vector (:comments v))
                     :let [k (str entity-id)]
                     :when (and (not (made-items k))
                                (not= (str (:id v))
                                      (some-> (psc/q1 tx {:select [:vocab_layer_id] :from [:vocab_items]
                                                          :where [:= :id k]})
                                              :vocab_layer_id str)))]
                 (refusal 400 (str "project.vocabs[" vi "].comments[" ci "]")
                          (str "A vocabulary's comments are about its own entries, and " k " is not one."))))
        (first (for [[di d] (map-indexed vector documents)
                     [ti tl] (map-indexed vector (:text-layers d))
                     :let [layers (vec (:token-layers tl))
                           place (into {} (map-indexed (fn [i kl] [(str (:id kl)) i]) layers))]
                     [ki kl] (map-indexed vector layers)
                     :let [parent (parent-of (:id kl))]
                     :when (and parent (> (get place parent -1) ki))]
                 (refusal 400 (str "documents[" di "].text-layers[" ti "].token-layers[" ki "]")
                          (str "The tokens of layer " (:id kl) " are listed before those of its parent layer "
                               parent ". List a parent layer's tokens before its children's.")))))))

;; ============================================================
;; The handler
;; ============================================================

(defn- unknown-keys
  "The paths of keys in the body as sent (`raw`, before coercion drops what
  the schema does not name) that the schema does not name. Every other route
  drops such a key; an import refuses it, since a misspelled key there would
  leave out a part of the project without a word."
  [raw]
  (let [decoded (m/decode body-schema raw (mt/json-transformer))]
    (seq (for [e (:errors (m/explain body-schema decoded))
               :when (= ::m/extra-key (:type e))]
           (str/join "." (map #(if (keyword? %) (name %) (str %)) (:in e)))))))

(defn- refused
  "Throw out of the transaction with the failing request's answer, `at`
  added to a map body."
  [response at]
  (throw (ex-info "batch-failed"
                  {:plaid.batch/failure
                   {:status (:status response)
                    :body (let [b (:body response)]
                            (if (map? b) (assoc b :at at) {:error (str b) :at at}))}})))

(defn- run-import
  "Run the requests in order on `tx`. Answers 201 with the project's id and
  each document's id and stored name, or throws the first refusal."
  [request body tx]
  (when-let [r (refusal-in-store tx (user/admin? (:user/record request)) (pra/->user-id request) body)]
    (throw (ex-info "batch-failed" {:plaid.batch/failure r})))
  (let [ops (compile-import body (partitioning-layers tx body))
        doc-ids (set (map (comp str :id) (:documents body)))]
    (loop [ops ops names {}]
      (if-let [{:keys [at] :as o} (first ops)]
        (let [response (batch/process-batch-operation (:rest-handler request) request (dissoc o :at) tx)]
          (when (>= (:status response) 300) (refused response at))
          (recur (rest ops)
                 (if (and (= "/api/v1/documents" (:path o)) (= "post" (:method o)))
                   (let [id (get-in o [:body :id])]
                     (cond-> names
                       (doc-ids id) (assoc id (or (get-in response [:body :name]) (get-in o [:body :name])))))
                   names)))
        {:status 201
         :body {:project-id (str (get-in body [:project :id]))
                :documents (vec (for [d (:documents body)]
                                  {:id (str (:id d)) :name (names (str (:id d)))}))}}))))

(defn import-handler
  "See the namespace docstring. The transaction shell is `/batch`'s
  (`batch/with-atomic-tx`, an Idempotency-Key looked up and stored inside
  it), and the layer constraints are checked once at its end."
  [{:keys [parameters db] :as request}]
  (let [body (:body parameters)
        early (refusal-before-writing body)
        pending batch/*pending-key*]
    (cond
      ;; An import is a transaction of its own, which a batch cannot hold.
      (get request log-buffer/sub-request-key)
      {:status 400 :body {:error "An import cannot be part of a batch. Send it on its own."}}

      (unknown-keys (:body-params request))
      {:status 400 :body {:error (str "This import names what core does not read: "
                                      (str/join ", " (take 10 (unknown-keys (:body-params request)))))}}

      (and (nil? (get-in body [:project :name]))
           (empty? (:documents body))
           (empty? (:deleted-documents body))
           (empty? (get-in body [:project :text-layers]))
           (empty? (get-in body [:project :config]))
           (empty? (get-in body [:project :set-config]))
           (empty? (get-in body [:project :vocabs]))
           (empty? (get-in body [:project :guidelines])))
      {:status 400 :body {:error "This import writes nothing."}}

      (some? early)
      early

      :else
      (batch/with-atomic-tx
        db
        (fn [tx]
          (or (when pending ((:check pending) tx))
              (let [response (binding [batch/*pending-key* nil]
                               (lc/check-batch! tx (:user/id request) #(run-import request body tx)))]
                (when pending ((:store! pending) tx response))
                response)))))))

(def import-routes
  ["/imports"
   {:plaid/idempotency :batch
    :post {:summary (str "Write a project, or an addition to one, in one transaction. "
                         "<body>project</body> is the project's layer tree as core reads it (text layers, token layers "
                         "with <body>overlap-mode</body> and <body>parent-token-layer</body>, span layers, relation layers), "
                         "each with <body>config</body> and <body>constraints</body>. A project or layer with a "
                         "<body>name</body> is made, one without is an existing one named by its id, which may take new "
                         "layers and <body>set-config</body> cells, each written only if it still holds its "
                         "<body>expected</body> value (else 409). <body>deleted-documents</body> are deleted first. "
                         "Each of <body>documents</body> is a deep document read: under each text layer its text, under "
                         "each token layer its tokens, under each span layer its spans, under each relation layer its "
                         "relations, plus <body>vocab-links</body> and <body>comments</body>. "
                         "<body>project.vocabs</body> are made (with <body>name</body>) or borrowed (<body>link</body>), "
                         "each with <body>items</body> in order and <body>comments</body> on them, and "
                         "<body>project.guidelines</body> are made. "
                         "Every id is the client's. Each part is written by the request the small routes "
                         "take, with their gates and checks, and the layer constraints are checked once at the end. "
                         "A refusal answers that request's status and body with <body>at</body>, the part of the body "
                         "it came from, and nothing is written. Answers 201 with <body>project-id</body> and each "
                         "document's <body>id</body> and stored <body>name</body>.")
           :parameters {:body body-schema}
           :handler import-handler}}])

