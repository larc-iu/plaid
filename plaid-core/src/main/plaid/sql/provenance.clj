(ns plaid.sql.provenance
  "The provenance convention as core reads it, the one metadata family Plaid
  itself owns: what a token or a span joined from several holds.")

(def provenance-keys
  "The provenance convention's keys."
  ["prov" "provSource" "provConfirmed" "provProb" "provDetail"])

(defn needs-review?
  "Whether metadata map `m` marks work a verifier has still to look at:
  `prov` present (machine or contributed) and no `provConfirmed: true`."
  [m]
  (and (some? (get m "prov")) (not (true? (get m "provConfirmed")))))

(defn surviving
  "Of the things in `xs`, in order, joined into one, the one whose provenance
  it takes, `metadata-of` giving each one's metadata: the first that still
  needs review, else the first that carries any, else nil. So unreviewed
  work is seen and not absorbed (plaid-client `survivingProvenance`)."
  [metadata-of xs]
  (let [carrying (filter #(some? (get (metadata-of %) "prov")) xs)]
    (or (first (filter (comp needs-review? metadata-of) carrying))
        (first carrying))))
