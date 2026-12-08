// Text stored composed (NFC), as core composes it: every string of a request
// body, map keys included. An import's body is composed whole, a text's body
// with it, so its token edges keep no character decomposed. A port of
// `compose-data` in plaid-core's `plaid.util.canonical`. JavaScript's own
// normalizer and Unicode tables stand in for Java's, which can differ for
// characters newer than either.

const nfc = (s) => s.normalize('NFC');

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * `v` with every string composed, keys too. A key that composes to a key the
 * map already has gives way to it.
 */
export function composeData(v) {
  if (typeof v === 'string') return nfc(v);
  if (Array.isArray(v)) return v.map(composeData);
  if (!isMap(v)) return v;
  const out = {};
  for (const [k, value] of Object.entries(v)) {
    const k2 = nfc(k);
    if (k2 !== k && Object.hasOwn(v, k2)) continue;
    out[k2] = composeData(value);
  }
  return out;
}
