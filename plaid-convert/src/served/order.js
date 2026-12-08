// The order core gives the keys of a map it stores and serves, reproduced so
// that a configuration or metadata map read from the stand-in has its keys in
// the order the same read from core has them. Exporters walk these maps in
// key order (a vocabulary's fields, a document's metadata), so the order is
// output, not presentation.
//
// What core does, checked against a running core (probes in the CONV1
// report) and its source:
//
// - A request body is decoded by jsonista into maps keyed by keywords whose
//   keys sit in Clojure hash-map order, whatever their number.
// - A config value is stored with its keys sorted at every level
//   (`plaid.sql.common/serialize-config`), then read back by data.json.
// - Metadata is stored as one row per top-level key, read back in key order
//   (`ORDER BY key`), each value stored as the JSON of the decoded request.
// - data.json and `into {}` build an array map, which keeps the order it
//   was filled in, up to eight keys. A ninth key makes it a hash map, whose
//   order is that of the string keys' hashes.
//
// A JavaScript object puts keys that read as array indexes first whatever
// order it is filled in, and the client's JSON.parse does the same to core's
// answer, so both sides agree on those too.

const imul = Math.imul;
const rotl = (x, r) => (x << r) | (x >>> (32 - r));

/** Java's String.hashCode, over UTF-16 code units. */
const javaHash = (s) => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (imul(31, h) + s.charCodeAt(i)) | 0;
  return h;
};

// clojure.lang.Murmur3
const mixK1 = (k) => imul(rotl(imul(k, 0xcc9e2d51), 15), 0x1b873593);
const mixH1 = (h, k) => (imul(rotl(h ^ k, 13), 5) + 0xe6546b64) | 0;
const fmix = (h, length) => {
  h ^= length;
  h ^= h >>> 16;
  h = imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h;
};
const hashInt = (i) => (i === 0 ? 0 : fmix(mixH1(0, mixK1(i)), 4));
const hashUnencodedChars = (s) => {
  let h = 0;
  for (let i = 1; i < s.length; i += 2) {
    h = mixH1(h, mixK1(s.charCodeAt(i - 1) | (s.charCodeAt(i) << 16)));
  }
  if (s.length & 1) h ^= mixK1(s.charCodeAt(s.length - 1));
  return fmix(h, 2 * s.length);
};
const hashCombine = (seed, hash) =>
  (seed ^ ((hash + 0x9e3779b9 + (seed << 6) + (seed >> 2)) | 0)) | 0;

/** Clojure's hasheq of a string key. */
const stringHash = (s) => hashInt(javaHash(s));

/** Clojure's hasheq of a keyword with no namespace and name `s`. */
const keywordHash = (s) => (hashCombine(hashUnencodedChars(s), 0) + 0x9e3779b9) | 0;

// A hash map iterates its trie five bits of the hash at a time, low bits
// first, and keys whose whole hashes collide in the order they came.
const byTrie = (a, b) => {
  for (let shift = 0; shift < 32; shift += 5) {
    const d = ((a >>> shift) & 31) - ((b >>> shift) & 31);
    if (d) return d;
  }
  return 0;
};

const hashOrder = (keys, hash) =>
  keys
    .map((k, i) => [k, hash(k), i])
    .sort((x, y) => byTrie(x[1], y[1]) || x[2] - y[2])
    .map(([k]) => k);

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const rebuild = (v, keys, inner) => {
  const out = {};
  for (const k of keys) out[k] = inner(v[k]);
  return out;
};

/** Up to eight keys keep `filled`, more go in string-hash order. */
const asRead = (filled) => (filled.length > 8 ? hashOrder(filled, stringHash) : filled);

const utf8 = new TextEncoder();
/** SQLite's BINARY collation: the UTF-8 bytes compared. */
// UTF-16 order is UTF-8 byte order but where a surrogate meets a character
// from U+E000 up, so the bytes are compared only for such strings.
const WIDE = /[\uD800-\uFFFF]/;
const byUtf8 = (a, b) => {
  if (!WIDE.test(a) && !WIDE.test(b)) return a < b ? -1 : a > b ? 1 : 0;
  const x = utf8.encode(a);
  const y = utf8.encode(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
  return x.length - y.length;
};

/** `m`'s own keys in string-hash order, the order a Clojure hash map of them writes. */
export const inHashOrder = (m) => {
  const out = {};
  for (const k of hashOrder(Object.keys(m), stringHash)) out[k] = m[k];
  return out;
};

/** A value as jsonista decodes it from a request: every map in keyword-hash order. */
export const decoded = (v) => {
  if (Array.isArray(v)) return v.map(decoded);
  if (!isMap(v)) return v;
  return rebuild(v, hashOrder(Object.keys(v), keywordHash), decoded);
};

/** A stored JSON value read back by data.json: up to eight keys as stored. */
const readBack = (v) => {
  if (Array.isArray(v)) return v.map(readBack);
  if (!isMap(v)) return v;
  return rebuild(v, asRead(Object.keys(v)), readBack);
};

/**
 * A config value as core serves it after storing `value` (already decoded):
 * sorted at every level, then read back.
 */
export const configAsServed = (value) => {
  const sorted = (v) => {
    if (Array.isArray(v)) return v.map(sorted);
    if (!isMap(v)) return v;
    return rebuild(v, Object.keys(v).sort(), sorted);
  };
  return readBack(sorted(value));
};

/**
 * A whole metadata map as core serves it, its values as stored (each the
 * decoded request value): the top level read row by row in key order, each
 * value read back from its JSON.
 */
export const metadataAsServed = (metadata) => {
  const keys = Object.keys(metadata).sort(byUtf8);
  const out = {};
  for (const k of asRead(keys)) out[k] = readBack(metadata[k]);
  return out;
};
