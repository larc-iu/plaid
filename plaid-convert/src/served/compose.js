// Every string of a request body stored composed (NFC), as core composes it:
// map keys included, a text's body excepted. A port of `compose-data` in
// plaid-core's `plaid.util.canonical`. JavaScript's own normalizer and
// Unicode tables stand in for Java's, which can differ for characters newer
// than either. A text's body is composed by `composeText`
// (client/codepoint.js), the port of `compose`.

const nfc = (s) => s.normalize('NFC');

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * `v` with every string composed, keys too, except the values of the keys
 * `raw` names at the top level. A key that composes to a key the map already
 * has gives way to it.
 */
export function composeData(v, raw = new Set()) {
  const walk = (x, top) => {
    if (typeof x === 'string') return nfc(x);
    if (Array.isArray(x)) return x.map((y) => walk(y, false));
    if (!isMap(x)) return x;
    const out = {};
    for (const [k, value] of Object.entries(x)) {
      const k2 = nfc(k);
      if (k2 !== k && Object.hasOwn(x, k2)) continue;
      out[k2] = top && raw.has(k) ? value : walk(value, false);
    }
    return out;
  };
  return walk(v, true);
}
