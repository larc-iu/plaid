// Text stored composed (NFC), as core composes it: every string of a request
// body (map keys included, a text's body excepted), and a text's body with
// the token edges the client names, so that a character a token edge falls
// inside stays decomposed. A port of `compose` and `compose-data` in
// plaid-core's `plaid.util.canonical`. JavaScript's own normalizer and
// Unicode tables stand in for Java's, which can differ for characters newer
// than either.

const nfc = (s) => s.normalize('NFC');

/** Whether code point `cp` is a mark (Mn, Mc or Me). */
const MARK = /^\p{M}$/u;
const isMark = (cp) => MARK.test(String.fromCodePoint(cp));

const str = (cps, from, to) => String.fromCodePoint(...cps.slice(from, to));
const cpLength = (s) => {
  let n = 0;
  for (const _ of s) n += 1;
  return n;
};

// Ranges cutting `cps` where composing changes nothing across the cut: before
// each code point that is not a mark, a piece joined to the one before it when
// the two compose together differently from each alone.
function pieces(cps) {
  const n = cps.length;
  const out = [];
  let start = 0;
  for (let i = 0; i <= n; i++) {
    if (i === n || (i > start && !isMark(cps[i]))) {
      if (start < i) {
        const last = out.at(-1);
        if (
          last &&
          cps[start] >= 0x300 &&
          nfc(str(cps, last[0], last[1]) + str(cps, start, i)) !==
            nfc(str(cps, last[0], last[1])) + nfc(str(cps, start, i))
        ) {
          last[1] = i;
        } else {
          out.push([start, i]);
        }
      }
      start = i;
    }
  }
  return out;
}

const REFINE_LIMIT = 32;

function refineInside(at, cps, start, end, out, c, cLen) {
  const whole = end - start > REFINE_LIMIT;
  let next = out + cLen;
  for (let i = end - 1; i > start; i--) {
    if (!whole) {
      const pre = nfc(str(cps, start, i));
      if (c === pre + nfc(str(cps, i, end))) next = Math.min(next, out + cpLength(pre));
    }
    at[i] = next;
  }
}

/**
 * `s` composed, keeping decomposed any character a position of `cuts` (code
 * points) falls inside. Returns `{text, at}`, `at(p)` the place of position
 * `p` of `s` in the text.
 */
export function composeBody(s, cuts = null) {
  if (s === nfc(s)) return { text: s, at: (p) => p };
  const cps = [...s].map((c) => c.codePointAt(0));
  const n = cps.length;
  const cutAt = new Set((cuts || []).filter((c) => Number.isInteger(c) && c > 0 && c < n));
  const at = new Array(n + 1);
  let text = '';
  let out = 0;
  for (const [pStart, pEnd] of pieces(cps)) {
    // The cuts inside the piece, in order: a look at each of its positions,
    // since the pieces cover the text once.
    const bounds = [pStart];
    for (let i = pStart + 1; i < pEnd; i++) if (cutAt.has(i)) bounds.push(i);
    bounds.push(pEnd);
    for (let k = 0; k + 1 < bounds.length; k++) {
      const start = bounds[k];
      const end = bounds[k + 1];
      const src = str(cps, start, end);
      const c = nfc(src);
      const cLen = cpLength(c);
      text += c;
      if (c === src) {
        for (let i = start; i < end; i++) at[i] = out + (i - start);
      } else {
        at[start] = out;
        refineInside(at, cps, start, end, out, c, cLen);
      }
      out += cLen;
    }
  }
  at[n] = out;
  if (cutAt.size ? nfc(text) !== nfc(s) : text !== nfc(s)) {
    throw new Error('The text could not be composed.');
  }
  return { text, at: (p) => at[p] };
}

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
