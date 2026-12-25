(ns plaid.server.middleware
  (:require [mount.core :as mount]
            [plaid.rest-api.v1.imports :as imports]
            [ring.middleware.defaults :refer [wrap-defaults]]
            [ring.middleware.cors :refer [wrap-cors]]
            [ring.util.response :as response]
            [ring.util.mime-type :as mime]
            [plaid.server.config :refer [config]]
            [plaid.server.sql :refer [datasource]]
            [plaid.sql.common :as psc]
            [plaid.server.version :as version]
            [plaid.rest-api.v1.core :refer [rest-handler]]
            [clojure.data.json :as json]
            [clojure.java.io :as io]
            [clojure.string :as str]
            [taoensso.timbre :as log])
  (:import (java.io File)
           (java.net Inet6Address InetAddress)
           (java.nio.file Files)
           (java.nio.file.attribute PosixFilePermission)
           (java.util EnumSet)))

;; Secret key handling
(defn generate-secret-key []
  (let [random-bytes (byte-array 32)]
    (.nextBytes (java.security.SecureRandom.) random-bytes)
    (str/join (map #(format "%02x" %) random-bytes))))

(defn- set-owner-only-perms!
  "Restrict a file to 0600 on POSIX systems. Silently no-ops on Windows
   or any filesystem that doesn't support POSIX permissions."
  [^File f]
  (try
    (Files/setPosixFilePermissions
     (.toPath f)
     (EnumSet/of PosixFilePermission/OWNER_READ
                 PosixFilePermission/OWNER_WRITE))
    (catch UnsupportedOperationException _
      ;; Windows / non-POSIX filesystem — best effort only.
      nil)
    (catch Exception e
      (log/warn e "Could not restrict permissions on" (.getPath f)))))

;; NOTE: Rotating the JWT secret (changing PLAID_JWT_SECRET or deleting
;; data/jwt-secret.txt and restarting) invalidates all currently-issued
;; JWTs — every signed-in user will need to log in again.
(defn load-or-generate-secret
  "Resolve a JWT secret, preferring the env var when set, falling back to
  a generated file under `db-dir`. `env-secret` is the value of the
  PLAID_JWT_SECRET env var (or nil). Pulled out of `ensure-secret-key-exists`
  so tests can drive it without needing to redefine System/getenv."
  [env-secret db-dir]
  (if (and env-secret (not (str/blank? env-secret)))
    (do (log/info "Using JWT secret from PLAID_JWT_SECRET env var")
        env-secret)
    (let [_ (.mkdirs (io/file db-dir))
          secret-path (str db-dir File/separator "jwt-secret.txt")
          secret-file (io/file secret-path)
          ;; Resolve to an absolute path so the log line is unambiguous when the
          ;; server is launched from a directory other than the deploy root.
          resolved-path (.getAbsolutePath secret-file)]
      (if (.exists secret-file)
        (do (log/info "Loaded JWT secret from" resolved-path)
            (slurp secret-file))
        (let [new-secret (generate-secret-key)]
          (spit secret-file new-secret)
          (set-owner-only-perms! secret-file)
          (log/info "Generated new JWT secret at" resolved-path)
          new-secret)))))

(defn ensure-secret-key-exists []
  (let [db-path (-> config :plaid.server.sql/config :main-db-path (or "data/plaid.db"))
        db-dir (or (some-> ^String db-path (File.) (.getParentFile) (.getPath)) "data")]
    (load-or-generate-secret (System/getenv "PLAID_JWT_SECRET") db-dir)))

(mount/defstate secret-key
  :start (ensure-secret-key-exists))

;; Process start instant; used by the /health endpoint to report uptime.
;; A defstate (not a defonce) so mount/start advances it on test restart,
;; matching production semantics where boot = first /health uptime = 0.
(mount/defstate start-time-ms
  :start (System/currentTimeMillis))

(def ^:private health-version
  "Version string surfaced by /health. Lives in `plaid.server.version` so
  the admin endpoints can report the same value without requiring this
  namespace, which already requires the REST router."
  version/version)

(def ^:private bytes-per-mb
  "Binary MB (1024*1024). Reported as `store_size_mb` in /health."
  (* 1024 1024))

(defn- audit-block
  "Build the /health :audit block — disk visibility for the audit log,
   which effectively IS the database (98% of file size in practice) and
   is also the as-of read source. Cheap: one pragma pair + one count(*)
   (an index-only scan). Degrades to {:error ...} rather than tanking
   /health."
  [ds]
  (try
    (let [size-bytes (:bytes (psc/q1 ds ["SELECT page_count*page_size AS bytes
                                          FROM pragma_page_count(), pragma_page_size()"]))
          audit-rows (:n (psc/q1 ds ["SELECT count(*) AS n FROM audit_writes"]))]
      ;; kebab-case like every other key on the wire, so both clients case it
      ;; the way they case everything else. This block is hand-serialized
      ;; rather than going through the REST response path, which is how it
      ;; came to be the one place spelling keys with underscores.
      {:db-size-mb (long (Math/round (double (/ size-bytes bytes-per-mb))))
       :audit-rows audit-rows})
    (catch Throwable t
      (log/warn t "audit /health probe failed")
      {:error (or (.getMessage t) (.. t getClass getSimpleName))})))

(defn- health-body [ds]
  (let [base (cond-> {:ok true
                      :version health-version
                      :uptime-ms (- (System/currentTimeMillis) start-time-ms)}
               ;; The commit the jar was built from, which `bb build` bakes
               ;; into each app too (VITE_PLAID_BUILD). A page left open over
               ;; a deploy reads it here when its tab is shown again and says
               ;; a new version is out when the two differ. Absent from source.
               version/commit (assoc :commit version/commit))]
    (assoc base :audit (audit-block ds))))

(defn- health-response
  ([] (health-response datasource))
  ([ds]
   {:status 200
    :headers {"Content-Type" "application/json"}
    :body (json/write-str (health-body ds))}))

(defn wrap-health
  "Serve GET /health (unauthenticated, unlogged) without going through the
  REST router. Anything else passes through."
  [handler]
  (fn [{:keys [uri request-method] :as req}]
    (if (and (= request-method :get) (= uri "/health"))
      (health-response)
      (handler req))))

;; Route handling
(defn wrap-rest-routes
  [handler db]
  (let [rest-handler (rest-handler db secret-key)]
    (fn [{:keys [uri] :as req}]
      (if (str/starts-with? uri "/api/v1/")
        (rest-handler req)
        (handler req)))))

(defn wrap-static-resources
  "Serves static files from a filesystem directory — ONLY when the
  operator explicitly configured [server] static_resources_path. This
  endpoint is unauthenticated by design (it fronts SPAs/assets), so the
  old cwd-relative \"resources\" default silently published whatever
  sat in ./resources — in a source checkout that's the config templates
  and the full schema migrations. The bundled-SPA classpath serving
  (/ud, /igt, /dict — see bundled-spa-roots) is separate and unaffected."
  [handler]
  (let [resources-path (-> config :plaid.server.middleware/static-resources-path)]
    (if resources-path
      (log/info (format "Serving static files from `%s/`" resources-path))
      (log/debug "No static_resources_path configured; filesystem static serving disabled"))
    (fn [{:keys [uri request-method] :as request}]
      (if (and resources-path
               (= :get request-method)
               (not (str/starts-with? uri "/api/"))
               (not (str/starts-with? uri "/_")))
        (let [file-path (subs uri 1)
              ;; If URI ends with /, try to serve index.html from that directory
              actual-path (if (or (= file-path "")
                                  (nil? file-path)
                                  (str/ends-with? file-path "/"))
                            (str file-path "index.html")
                            file-path)
              file (io/file resources-path actual-path)
              root-path (.toPath (.getCanonicalFile (io/file resources-path)))
              file-path (.toPath (.getCanonicalFile file))]
          (if (and (.exists file)
                   (.isFile file)
                   ;; Path-aware containment is required here: a string prefix
                   ;; would incorrectly treat a sibling such as `www-secret`
                   ;; as a child of `www`. Canonicalization also resolves `..`
                   ;; and existing symlinks before the segment comparison.
                   (.startsWith file-path root-path))
            (-> (response/file-response (.getPath file))
                (response/content-type (mime/ext-mime-type (.getName file))))
            (handler request)))
        (handler request)))))

(def app-content-security-policy
  "The Content-Security-Policy of the apps' own pages: each bundled app's
  index.html and the landing page at /. The apps keep the session token in
  localStorage, so a script that runs on this origin can take it. Under this
  policy a page runs only the scripts the server sends as files: an injected
  inline script, an event-handler attribute, a javascript: URL, eval and a
  script from another host are all refused.

  What the built apps need, and why each source is here:
  - worker-src blob: for fflate's zip workers (igt's export), which it builds
    from a Blob. The other workers (speech detection, MP3 conversion, PDF
    reading) are files under /<app>/assets/.
  - style-src 'unsafe-inline' for style attributes in markup and style
    elements that libraries add (lit-html templates in igt's Analyze editor,
    Radix and TipTap). A style cannot run script.
  - img-src and media-src data: and blob: for pictures and recordings the
    apps make in the page (a project's tab icon, a recording chosen for
    upload, a mix, a converted file).
  Everything else comes from this origin. No page is framed by another."
  (str/join "; " ["default-src 'self'"
                  "script-src 'self'"
                  "worker-src 'self' blob:"
                  "style-src 'self' 'unsafe-inline'"
                  "img-src 'self' data: blob:"
                  "media-src 'self' blob:"
                  "font-src 'self'"
                  "connect-src 'self'"
                  "object-src 'none'"
                  "base-uri 'self'"
                  "form-action 'self'"
                  "frame-ancestors 'none'"]))

(defn- with-app-csp
  "`response` with the apps' policy under the header `mode` names ([server]
  content_security_policy): :enforce, :report-only, or :off for none."
  [response mode]
  (case mode
    :enforce (assoc-in response [:headers "Content-Security-Policy"] app-content-security-policy)
    :report-only (assoc-in response [:headers "Content-Security-Policy-Report-Only"]
                           app-content-security-policy)
    response))

(def ^:private bundled-spa-roots
  "URL prefix -> classpath resource root for each SPA bundled into the uberjar.
  The release workflow copies each app's Vite build (built with base `/ud/`,
  `/igt/`, `/dict/`, `/umr/`) into `resources/{ud,igt,dict,umr}/`, landing
  them on the classpath as `ud/**` / `igt/**` / `dict/**` / `umr/**`."
  {"/ud" "ud"
   "/igt" "igt"
   "/dict" "dict"
   "/umr" "umr"})

(defn- bundled-spa-resource-path
  "If `uri` targets a bundled SPA, return the classpath resource path to serve;
  else nil. A bare prefix or trailing slash maps to that app's index.html.
  Every app uses HashRouter, so client routes live in the URL fragment and never
  reach the server — no index.html fallback for unknown paths is needed."
  [uri]
  (when-not (str/includes? uri "..")
    (some (fn [[prefix root]]
            (cond
              (or (= uri prefix) (= uri (str prefix "/")))
              (str root "/index.html")

              (str/starts-with? uri (str prefix "/"))
              (str root (subs uri (count prefix)))))
          bundled-spa-roots)))

(defn- fetched-every-time
  "`response`, an app's index.html, to be fetched whole on every load. It names
  the build's scripts, so a copy kept from another jar loads that jar's build:
  after an upgrade the page would run the old code, and after going back to an
  older jar the newer. No Last-Modified, so no request is answered 304 by date:
  an older jar's page carries an older date than the copy a browser keeps."
  [response]
  (-> response
      (update :headers dissoc "Last-Modified")
      (assoc-in [:headers "Cache-Control"] "no-cache")))

(defn wrap-bundled-spa
  "Serve the bundled SPAs (plaid-ud at /ud, plaid-igt at /igt, plaid-dict at
  /dict) from the CLASSPATH so they work inside the distributed uberjar (where
  there is no filesystem `resources/` directory). Only serves real files; misses
  fall through to the next handler. An app's index.html carries the apps'
  policy as `csp-mode` says (see `with-app-csp`), and is never answered from a
  browser's cache (`fetched-every-time`). Its scripts, styles and workers carry
  neither: a worker started from a file takes the policy of that file's
  response, and speech detection's worker compiles WebAssembly."
  [handler csp-mode]
  (fn [{:keys [uri request-method] :as request}]
    (if-let [resource-path (and (= :get request-method)
                                (bundled-spa-resource-path uri))]
      (or (some-> (response/resource-response resource-path)
                  (response/content-type (mime/ext-mime-type resource-path))
                  (cond-> (str/ends-with? resource-path ".html")
                    (-> (with-app-csp csp-mode) fetched-every-time)))
          (handler request))
      (handler request))))

;; The JavaScript client, for pages served from static_resources_path (or from
;; anywhere else) to import instead of bundling their own copy. `bb build`
;; stages plaid-client-js (its stage.mjs: src/, with the helpers that live in
;; plaid-convert/src/client copied over their re-exports) into
;; resources/client/, with the type declarations it generates from the JSDoc
;; beside each module, so the jar holds the files the npm tarball holds, in
;; the package's own layout.
;; They are served as they are, unbundled: every module imports its siblings
;; by relative path, so the entry at /client/plaid-client.js pulls the rest
;; from /client/<module>.js with no build step in between.
(def ^:private client-js-resource-root "client/")

(def client-js-dir-property
  "JVM system property naming a plaid-client-js checkout to serve the client
  from instead of the classpath. The :dev alias sets it to the working tree's
  `../plaid-client-js`, so the dev core serves the client as it is edited. A
  release jar never sets it."
  "plaid.client-js-dir")

(defn- client-js-file
  "The client file `uri` names, relative to the package root, or nil.
  /client/plaid-client.js is the entry (src/index.js), /client/plaid-client.d.ts
  its types (src/index.d.ts), and /client/<module>.js and /client/<module>.d.ts
  any other module and its types, for the entry's relative imports. A name is
  letters, digits, `-` and `_` only, so no path segment or `..` can reach past
  the package's src/."
  [uri]
  (cond
    (= uri "/client/plaid-client.js") "src/index.js"
    (= uri "/client/plaid-client.d.ts") "src/index.d.ts"
    :else (when-let [[_ module ext] (re-matches #"/client/([A-Za-z0-9_-]+)(\.js|\.d\.ts)" uri)]
            (when-not (= module "index")
              (str "src/" module ext)))))

(defn- client-js-dev-file
  "The working tree's file for the client file `rel` (`src/<name>`). Ten of
  the client's helpers live in plaid-convert/src/client, and plaid-client-js's
  src/ holds re-exports of them that reach outside it, so a name that exists
  there is served from there, as `bb build` stages the jar's copy. `rel` is
  one of client-js-file's answers, so `<name>` is letters, digits, `-` and `_`
  and an extension, with no path segment or `..`."
  [dev-dir rel]
  (let [moved (io/file dev-dir ".." "plaid-convert" "src" "client" (subs rel (count "src/")))]
    (if (.isFile moved) moved (io/file dev-dir rel))))

(defn- client-js-entry
  "The bytes of the client file `rel` and an ETag that is their SHA-256, read
  from `dev-dir` when it is set and from the classpath otherwise, or nil."
  [dev-dir rel]
  (when-let [^bytes body (if dev-dir
                           (let [f (client-js-dev-file dev-dir rel)]
                             (when (.isFile f) (Files/readAllBytes (.toPath f))))
                           (when-let [url (io/resource (str client-js-resource-root rel))]
                             (with-open [in (io/input-stream url)] (.readAllBytes in))))]
    {:body body
     :etag (str "\""
                (.formatHex (java.util.HexFormat/of)
                            (.digest (java.security.MessageDigest/getInstance "SHA-256") body))
                "\"")}))

(defn- unchanged-for?
  "Does the request's If-None-Match name `etag`? Its value is `*` (any
  current copy) or a comma-separated list of tags, compared weakly as the
  header asks (RFC 9110 13.1.2), so a `W/` tag a proxy weakened still
  matches its strong original."
  [request etag]
  (when-let [header (get-in request [:headers "if-none-match"])]
    (let [strip (fn [tag] (let [tag (str/trim tag)]
                            (if (str/starts-with? tag "W/") (subs tag 2) tag)))]
      (or (= "*" (str/trim header))
          (boolean (some #(= (strip etag) (strip %)) (str/split header #",")))))))

(defn wrap-client-js
  "Serve the JavaScript client that matches this core's version at
  /client/plaid-client.js, with its types at /client/plaid-client.d.ts.
  Unauthenticated, like the bundled SPAs. `Cache-Control: no-cache` makes a
  browser revalidate on each load, since the files change with every release
  at the same path. The validator is an ETag of the content, not a
  Last-Modified date: a jar's resources carry the jar file's date, so a
  rollback to an older jar would answer 304 to a browser holding the newer
  client. A request whose If-None-Match names the content (`*`, the tag, or
  the tag marked weak) is answered 304. HEAD answers the same headers.
  Misses fall through."
  [handler]
  (let [dev-dir (not-empty (System/getProperty client-js-dir-property))
        ;; A jar's files never change while it runs. The working tree's do.
        entry (if dev-dir
                (fn [rel] (client-js-entry dev-dir rel))
                (let [cache (atom {})]
                  (fn [rel]
                    (or (get @cache rel)
                        (when-let [e (client-js-entry nil rel)]
                          (swap! cache assoc rel e)
                          e)))))]
    (when dev-dir
      (log/info (format "Serving the JavaScript client at /client/ from `%s`" dev-dir)))
    (fn [{:keys [uri request-method] :as request}]
      (if-let [rel (and (#{:get :head} request-method)
                        (str/starts-with? uri "/client/")
                        (client-js-file uri))]
        (if-let [{:keys [body etag]} (entry rel)]
          (if (unchanged-for? request etag)
            {:status 304
             :headers {"Cache-Control" "no-cache" "ETag" etag}
             :body nil}
            {:status 200
             :headers {"Content-Type" (if (str/ends-with? rel ".js")
                                        "text/javascript; charset=utf-8"
                                        "text/plain; charset=utf-8")
                       "Cache-Control" "no-cache"
                       "ETag" etag}
             :body (when (= :get request-method) body)})
          (handler request))
        (handler request)))))

(def ^:private root-landing-html
  "The page at /: the bundled apps, then links to the documentation site and
  the repository, and the version. `{{version}}` is filled in once, here."
  (str/replace "<!DOCTYPE html>
<html lang=\"en\">
<head>
  <meta charset=\"UTF-8\">
  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">
  <link rel=\"icon\" type=\"image/svg+xml\" href=\"/plaid.svg\">
  <title>Plaid</title>
  <style>
    :root {
      --page: hsl(40 23% 98%);
      --card: #fff;
      --ink: hsl(222 47% 11%);
      --muted: hsl(25 6% 40%);
      --rule: hsl(30 8% 88%);
      --primary: hsl(174 37% 26%);
      --hover: hsl(40 14% 96%);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--page);
      color: var(--ink);
      font-family: 'Source Sans 3', 'Source Sans Pro', system-ui, -apple-system, 'Segoe UI', sans-serif;
      line-height: 1.4;
      -webkit-font-smoothing: antialiased;
    }
    main { max-width: 32rem; margin: 0 auto; padding: 4.5rem 1rem 2rem; }
    h1 {
      display: flex; align-items: center; gap: 0.7rem;
      margin: 0 0 2rem; font-size: 1.75rem; font-weight: 600; letter-spacing: -0.01em;
    }
    h1 img { width: 32px; height: 32px; border-radius: 4px; }
    ul {
      list-style: none; margin: 0; padding: 0;
      background: var(--card); border: 1px solid var(--rule); border-radius: 8px; overflow: hidden;
    }
    li + li { border-top: 1px solid var(--rule); }
    li a {
      display: flex; align-items: center; gap: 1rem;
      padding: 0.9rem 1.1rem; color: inherit; text-decoration: none;
    }
    li a:hover { background: var(--hover); }
    li a:focus-visible { outline: 2px solid var(--primary); outline-offset: -2px; }
    .name { display: block; font-size: 1.05rem; font-weight: 600; }
    .what { display: block; font-size: 0.9rem; color: var(--muted); }
    .go { margin-left: auto; color: var(--muted); transition: transform 120ms, color 120ms; }
    li a:hover .go { color: var(--primary); transform: translateX(2px); }
    footer {
      display: flex; flex-wrap: wrap; gap: 0.4rem 1.25rem; align-items: baseline;
      margin-top: 1.25rem; padding: 0 0.25rem; font-size: 0.9rem; color: var(--muted);
    }
    footer a { color: var(--primary); text-decoration: none; }
    footer a:hover { text-decoration: underline; }
    .version { margin-left: auto; font-variant-numeric: tabular-nums; }
  </style>
</head>
<body>
  <main>
    <h1><img src=\"/plaid.svg\" alt=\"\">Plaid</h1>
    <ul>
      <li><a href=\"/igt/\"><span><span class=\"name\">IGT</span><span class=\"what\">Interlinear glossed text</span></span><span class=\"go\" aria-hidden=\"true\">&rarr;</span></a></li>
      <li><a href=\"/ud/\"><span><span class=\"name\">UD</span><span class=\"what\">Universal Dependencies</span></span><span class=\"go\" aria-hidden=\"true\">&rarr;</span></a></li>
      <li><a href=\"/umr/\"><span><span class=\"name\">UMR</span><span class=\"what\">Uniform Meaning Representation</span></span><span class=\"go\" aria-hidden=\"true\">&rarr;</span></a></li>
      <li><a href=\"/dict/\"><span><span class=\"name\">Dictionary</span><span class=\"what\">Lexicons</span></span><span class=\"go\" aria-hidden=\"true\">&rarr;</span></a></li>
    </ul>
    <footer>
      <a href=\"https://larc-iu.github.io/plaid/\">Documentation</a>
      <a href=\"https://github.com/larc-iu/plaid\">GitHub</a>
      <span class=\"version\">{{version}}</span>
    </footer>
  </main>
</body>
</html>"
               "{{version}}" (str (when (not= "dev" version/version) "v") version/version)))

(defn wrap-root-landing
  "Intercepts GET / and returns a minimal HTML page linking to the bundled
  apps, plus GET /plaid.svg, which is the mark that page and
  its browser tab show. `bb build` copies the mark out of plaid-ui/public, the
  same file the three SPAs serve, so there is no second copy of the artwork to
  keep in step. In a source checkout that has not been built it is simply
  absent and the page falls back to the browser's default icon.
  The page carries the apps' policy as `csp-mode` says (see `with-app-csp`).
  All other requests fall through."
  [handler csp-mode]
  (fn [{:keys [uri request-method] :as request}]
    (cond
      (and (= :get request-method) (= "/" uri))
      (with-app-csp {:status 200
                     :headers {"Content-Type" "text/html; charset=utf-8"}
                     :body root-landing-html}
        csp-mode)

      (and (= :get request-method) (= "/plaid.svg" uri))
      (or (some-> (response/resource-response "plaid.svg")
                  (response/content-type "image/svg+xml"))
          (handler request))

      :else (handler request))))

(defn- ^java.util.regex.Pattern origin-string->exact-pattern
  "Build an anchored, regex-escaped pattern that matches `origin` EXACTLY
  (no metacharacter interpretation). Operators configure CORS allowlists
  with origin strings (e.g. \"https://app.example.com\"), not regexes;
  the older `re-pattern` path silently treated `.` as wildcard and was
  trivially over-permissive."
  [^String origin]
  (re-pattern (str "^" (java.util.regex.Pattern/quote origin) "$")))

;; ---------------------------------------------------------------------------
;; Per-content-type body cap
;;
;; http-kit's `:max-body` is a single per-connection number — every
;; inbound request is held to the same ceiling. We size that ceiling for
;; multipart media uploads (200MB default) so legitimate large binaries
;; can come through, then layer this middleware on top to enforce a
;; tighter limit for non-multipart (JSON) bodies. Without the split a
;; client could submit a 200MB JSON document that the body parser fully
;; materializes in memory.
;; ---------------------------------------------------------------------------

(defn- parse-long-header [s]
  (try (when s (Long/parseLong (str/trim s)))
       (catch NumberFormatException _ nil)))

(defn- json-content-type?
  "True iff the request's Content-Type is a non-multipart JSON-ish media
  type. Heuristic: anything that ISN'T multipart/form-data falls under
  the JSON cap. The routes take small JSON bodies (any other type is refused
  with 415, `plaid.rest-api.v1.middleware/json-body-only`); the only
  legitimate large-body path is multipart media uploads, and those are
  explicitly excluded here."
  [content-type]
  (let [ct (or content-type "")]
    (and (not (str/blank? ct))
         (not (str/starts-with? (str/lower-case ct) "multipart/")))))

(defn- chunked-transfer? [headers]
  (let [encoding (or (get headers "transfer-encoding")
                     (get headers "Transfer-Encoding")
                     "")]
    (some #(= "chunked" (str/lower-case (str/trim %)))
          (str/split encoding #","))))

(defn wrap-json-body-cap
  "Reject non-multipart requests whose declared body size exceeds the
  configured JSON cap with a 413. The cap is the SMALLER of the two
  limits. See the note in http_server.clj for why http-kit's
  connection-level cap is sized for multipart instead.

  Chunked non-multipart bodies are rejected with 411 because their size cannot
  be checked without consuming the stream. Multipart uploads remain governed
  by http-kit's larger connection-level media cap. `caps-by-path` gives a
  route its own cap by its path (`POST /imports`, which carries a whole
  document), which must stay under http-kit's connection cap."
  [handler max-json-body-bytes & [caps-by-path]]
  (fn [{:keys [headers] :as req}]
    (let [ct (or (get headers "content-type") (get headers "Content-Type"))
          cl (parse-long-header (or (get headers "content-length")
                                    (get headers "Content-Length")))
          ;; A route with a cap of its own (`POST /imports`, which carries a
          ;; whole document) is held to that one instead.
          max-json-body-bytes (get caps-by-path (:uri req) max-json-body-bytes)]
      (cond
        (and (json-content-type? ct)
             (nil? cl)
             (chunked-transfer? headers))
        {:status 411
         :headers {"Content-Type" "application/json"}
         :body "{\"error\":\"Content-Length is required for non-multipart request bodies\"}"}

        (and cl
             (json-content-type? ct)
             (> cl max-json-body-bytes))
        {:status 413
         :headers {"Content-Type" "application/json"}
         :body (str "{\"error\":\"Request body exceeds JSON cap of "
                    max-json-body-bytes " bytes\"}")}

        :else
        (handler req)))))

(def ^:private gzip-content-types
  #{"application/json" "text/javascript" "application/javascript" "text/css"
    "text/html" "image/svg+xml" "application/xml" "text/plain"})

(defn- header-value
  "A response header by name, whatever case the producer used."
  [headers name]
  (some (fn [[k v]] (when (= (str/lower-case (str k)) name) v)) headers))

(defn- gzip-eligible? [req resp]
  (let [ct (some-> (header-value (:headers resp) "content-type")
                   str/lower-case (str/split #";") first str/trim)
        body (:body resp)
        accept (or (get-in req [:headers "accept-encoding"]) "")]
    (and (re-find #"\bgzip\b" accept)
         (contains? gzip-content-types ct)
         (nil? (header-value (:headers resp) "content-encoding"))
         (nil? (header-value (:headers resp) "content-range"))
         (not (#{204 304} (:status resp)))
         (or (string? body) (bytes? body)
             (instance? java.io.InputStream body) (instance? java.io.File body))
         (not (and (string? body) (< (count body) 1024))))))

(defn- gzip-bytes ^bytes [body]
  (let [bos (java.io.ByteArrayOutputStream.)]
    (with-open [gz (java.util.zip.GZIPOutputStream. bos)]
      (cond
        (string? body) (.write gz (.getBytes ^String body "UTF-8"))
        (bytes? body) (.write gz ^bytes body)
        :else (io/copy body gz)))
    (.toByteArray bos)))

(defn wrap-gzip-response
  "Gzip text-like responses (JSON, scripts, styles, markup) for clients that
   accept it: a document body is megabytes of JSON that shrinks tenfold on
   the wire. Media, event streams, ranged and already-encoded responses,
   and anything under a kilobyte pass through untouched."
  [handler]
  (fn [req]
    (let [resp (handler req)]
      (if (and (map? resp) (gzip-eligible? req resp))
        (-> resp
            (assoc :body (gzip-bytes (:body resp)))
            (update :headers
                    (fn [headers]
                      (-> (into {} (remove (fn [[k _]] (= (str/lower-case (str k)) "content-length")))
                                headers)
                          (assoc "Content-Encoding" "gzip" "Vary" "Accept-Encoding")))))
        resp))))

(defn- cors-origin-has-regex-meta?
  "True when an operator-supplied CORS origin string contains characters
  that ring-cors's `Pattern/quote` will treat literally — typically a
  sign the operator meant to write a regex (e.g. `https://.*\\.example\\.com`)
  but the quoting treats those bytes as themselves. Used
  by the boot-time warn so misconfigured origins surface in logs instead
  of silently never matching anything."
  [^String origin]
  (boolean (re-find #"[.*+?\[\]\\(){|]" origin)))

(defn not-found
  "What a path nothing serves answers. It says it is plain text, so the
  content-type middleware does not guess one from the path's extension (a
  miss at /client/x.js was text/javascript)."
  [_]
  {:status 404 :headers {"Content-Type" "text/plain; charset=utf-8"} :body "Not Found"})

(defn wrap-cross-origin
  "Let a page of another origin use the server, as `cors-config` allows, and
  read the response headers the clients read, which a browser otherwise hides
  from it. Those are one string: ring-cors joins no list for that key."
  [handler cors-config]
  (wrap-cors handler
             :access-control-allow-origin (map origin-string->exact-pattern (:access-control-allow-origin cors-config))
             :access-control-allow-methods (:access-control-allow-methods cors-config)
             :access-control-allow-headers (:access-control-allow-headers cors-config)
             :access-control-expose-headers (str "X-Document-Versions, X-Document-Versions-Omitted, "
                                                 "Idempotent-Replayed, Content-Encoding, Content-Range")))

(defn- proxy-address?
  "Whether `address` (an IP literal) is this machine or a private network,
  where a reverse proxy sits. Java's site-local test does not know IPv6's
  private range, fc00::/7, which Docker's IPv6 networks use."
  [address]
  (try
    (let [a (InetAddress/getByName address)]
      (or (.isLoopbackAddress a)
          (.isSiteLocalAddress a)
          (and (instance? Inet6Address a)
               (= 0xfc (bit-and (first (.getAddress a)) 0xfe)))))
    (catch Exception _ false)))

(defn wrap-client-address
  "Set `:remote-addr` to the caller's address when a reverse proxy passed the
  request on. The last X-Forwarded-For entry is the one the proxy added, and
  the entries before it are whatever the caller sent. The header is read only
  from a proxy's connection (`proxy-address?`), so a caller that reaches the
  server directly cannot name an address."
  [handler]
  (fn [{:keys [remote-addr headers] :as request}]
    (let [forwarded (some-> (get headers "x-forwarded-for") (str/split #",") last str/trim not-empty)]
      (handler (if (and forwarded remote-addr (proxy-address? remote-addr))
                 (assoc request :remote-addr forwarded)
                 request)))))

(mount/defstate middleware
  :start
  (let [defaults-config (:ring.middleware/defaults-config config)
        cors-config (or (:plaid.server.middleware/cors-config config)
                        {:access-control-allow-origin []
                         :access-control-allow-methods [:get :put :post :patch :delete :options]
                         :access-control-allow-headers ["Authorization" "Content-Type" "Idempotency-Key"]})
        ;; Every write the clients send carries an Idempotency-Key, so a
        ;; configured list that lacks it would refuse every cross-origin
        ;; write at the preflight.
        cors-config (update cors-config :access-control-allow-headers
                            (fn [headers]
                              (if (some #(= "idempotency-key" (str/lower-case (str %))) headers)
                                headers
                                (conj (vec headers) "Idempotency-Key"))))
        allow-origins (vec (:access-control-allow-origin cors-config))
        ;; Pull the JSON-body cap from config; default 10MB.
        ;; Multiplied to bytes once at boot so the per-request middleware
        ;; just does an integer compare. The outer http-kit per-connection
        ;; cap stays sized for multipart media uploads.
        max-json-body-mb (or (get-in config [:plaid.server.http-server :max-json-body-mb]) 10)
        max-json-body-bytes (* max-json-body-mb 1024 1024)
        csp-mode (:plaid.server.middleware/content-security-policy config :enforce)]
    (when (some #{".*" "*"} allow-origins)
      (log/warn "CORS :access-control-allow-origin includes a wildcard ('.*' or '*'). "
                "This allows cross-origin requests from ANY origin and is unsafe with "
                "credentialed endpoints. Replace with the exact origin string(s) of your "
                "frontend deployments."))
    ;; Origin strings are
    ;; `Pattern/quote`-d by `origin-string->exact-pattern`, so any
    ;; regex metacharacter in an operator-supplied origin will be
    ;; matched LITERALLY — typically a typo'd "I meant a regex"
    ;; subdomain wildcard that now matches nothing. Surface it in
    ;; logs at boot so the operator notices before deploy.
    (doseq [origin allow-origins
            :when (and (not (#{".*" "*"} origin))
                       (cors-origin-has-regex-meta? origin))]
      (log/warn (str "CORS allow-origin '" origin "' contains regex metacharacters "
                     "(., +, *, ?, [, ], \\, (, ), {, |). The middleware uses "
                     "Pattern/quote on each origin, so those characters are "
                     "matched LITERALLY, not as regex. If you meant an exact "
                     "origin string this is fine; if you meant a wildcard "
                     "subdomain pattern, list each exact origin instead.")))
    (-> not-found
        (wrap-rest-routes datasource)
        (wrap-root-landing csp-mode)
        (wrap-bundled-spa csp-mode)
        wrap-client-js
        wrap-static-resources
        wrap-health
        (wrap-defaults defaults-config)
        ;; Outside wrap-defaults so static files already carry the
        ;; Content-Type the eligibility check reads.
        wrap-gzip-response
        ;; One import parsed at a time, answered busy before anything parses
        ;; the body. Inside the cap, so a body over it is refused first.
        imports/wrap-one-at-a-time
        ;; JSON body cap sits AFTER wrap-defaults so the upstream
        ;; handlers see Content-Length on raw bytes (not on what a
        ;; downstream parser might inflate). Placed inside wrap-cors
        ;; because OPTIONS pre-flight requests can't carry a body and
        ;; should never trip this cap.
        (wrap-json-body-cap max-json-body-bytes
                            {imports/path (max imports/max-import-body-bytes max-json-body-bytes)})
        (wrap-cross-origin cors-config)
        wrap-client-address)))
