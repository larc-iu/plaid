(ns plaid.rest-api.v1.token-layer
  (:require [taoensso.timbre :as log]
            [plaid.rest-api.v1.auth :as pra]
            [plaid.rest-api.v1.layer :refer [layer-routes]]
            [plaid.rest-api.v1.middleware :as prm]
            [reitit.coercion.malli]
            [plaid.sql.text-layer :as txtl]
            [plaid.sql.token-layer :as tokl]
            [plaid.sql.token-profiles :as profiles]))

(defn get-project-id
  "The project of the token layer the path names, or on the create (no layer
  in the path) of the body's text layer. Path only when the path names the
  layer, as `plaid.rest-api.v1.text-layer/get-project-id` (C1-2)."
  [{db :db params :parameters}]
  (if-let [tokl-id (-> params :path :token-layer-id)]
    (tokl/project-id db tokl-id)
    (some->> (-> params :body :text-layer-id) (txtl/project-id db))))

(def ^:private profiles-route
  ["/profiles"
   {:post {:summary (str "Count how the tokens of this layer are annotated, for the tokens whose surface is one of <body>values</body> "
                         "(canonically equivalent spellings compare equal, as in a query). A token's profile is its spans on "
                         "<body>span-layers</body> (of this layer or of a child layer), its vocabulary links over that token alone "
                         "when <body>vocab-links</body> is true (of the vocabularies the project uses), and the tokens of "
                         "<body>child-layers</body> (token layers of the same text layer) whose extent lies inside it, each "
                         "with its own spans and links and its begin and end counted in code points from the token's begin, "
                         "in token order. Every entity carries only the <body>metadata-keys</body> named. "
                         "<body>exclude-documents</body> leaves documents out. Answers {profiles, truncated}: one {value, count, profile} "
                         "per distinct surface and profile, ordered by value and then profile, at most "
                         profiles/row-cap " of them (truncated is then true). Spans come in the order of span-layers and then "
                         "by id, links by id. It runs within a query's time limit and waits for a turn among the large queries, "
                         "as a counting query does. It writes nothing, and a reader may ask.")
           :plaid/idempotency :read
           :middleware [[pra/wrap-reader-required get-project-id]]
           :parameters {:body [:map
                               [:values [:vector :string]]
                               [:span-layers {:optional true} [:vector :uuid]]
                               [:child-layers {:optional true} [:vector :uuid]]
                               [:metadata-keys {:optional true} [:vector :string]]
                               [:vocab-links {:optional true} :boolean]
                               [:exclude-documents {:optional true} [:vector :uuid]]]}
           :handler (fn [{{{:keys [token-layer-id]} :path body :body} :parameters db :db}]
                      (try
                        {:status 200 :body (profiles/profiles db token-layer-id body)}
                        (catch clojure.lang.ExceptionInfo e
                          (let [{:keys [code error-code]} (ex-data e)]
                            (if (#{400 404 422 503} code)
                              {:status code :body (cond-> {:error (ex-message e)} error-code (assoc :code error-code))}
                              (do (log/error e "Token profiles failed")
                                  {:status 500 :body {:error "Internal error"}}))))))}}])

(def token-layer-routes
  (layer-routes
   {:path "/token-layers"
    :id-key :token-layer-id
    :table :token_layers
    :noun "token layer"
    :project-fn get-project-id
    :get-fn tokl/get
    :merge-fn tokl/merge
    :name-key :token-layer/name
    :delete-fn tokl/delete
    :shift-fn tokl/shift
    :shift-summary "Shift a token layer's order."
    :extra profiles-route
    :post {:summary (str "Create a new token layer. The optional <body>overlap-mode</body> sets a per-layer "
                         "invariant on the layer's tokens and is immutable after creation:"
                         "\n<body>any</body> (default): tokens may overlap each other and leave gaps."
                         "\n<body>non-overlapping</body>: tokens in the same document may not overlap."
                         "\n<body>partitioning</body>: tokens must form a gap-free, non-overlapping, zero-width-free "
                         "cover of the entire text. A partitioning layer is always either empty (un-tokenized) or a "
                         "complete cover — never partial. On partitioning layers, single token create/update/delete "
                         "are rejected — use bulk-create to establish the partition and the token split/merge/shift "
                         "endpoints to modify it."
                         "\n"
                         "\nThe optional <body>parent-token-layer-id</body> makes this a nested layer (also "
                         "immutable): every token in this layer must be contained within a token of the parent "
                         "layer (which must belong to the same text layer). The parent layer must be "
                         "<body>non-overlapping</body> or <body>partitioning</body> (its tokens must be disjoint "
                         "so each child has exactly one containing parent — an <body>any</body> parent is rejected, "
                         "400), and tokens on a nested layer may not be zero-width. A nested layer may itself be "
                         "<body>any</body> or <body>non-overlapping</body> but not <body>partitioning</body> "
                         "(partitioning is reserved for root layers that tile the whole text) — e.g. words "
                         "(non-overlapping, parent=sentences) within sentences (partitioning). Structural "
                         "operations on a parent token cascade to the tokens nested in it: see the token "
                         "delete/split/merge/shift endpoints."
                         "\n"
                         "\n<body>id</body>, optional, is the new token layer's id, a UUIDv7 the client minted (else the server mints one). An id used before is refused with 409 and <body>id-taken</body>.")
           :parameters {:body [:map
                               [:id {:optional true} :uuid]
                               [:text-layer-id :uuid]
                               [:name :string]
                               [:overlap-mode {:optional true} [:enum "any" "non-overlapping" "partitioning"]]
                               [:parent-token-layer-id {:optional true} :uuid]]}
           :handler (fn [{{{:keys [id name text-layer-id overlap-mode parent-token-layer-id]} :body} :parameters db :db user-id :user/id}]
                      (let [attrs (cond-> {:token-layer/name name}
                                    (some? id) (assoc :token-layer/id id)
                                    overlap-mode (assoc :token-layer/overlap-mode (keyword overlap-mode))
                                    parent-token-layer-id (assoc :token-layer/parent-token-layer parent-token-layer-id))
                            result (tokl/create db attrs text-layer-id user-id)]
                        (if (:success result)
                          {:status 201
                           :body   {:id (:extra result)}}
                          {:status (or (:code result) 500)
                           :body   (prm/error-body result)})))}}))
