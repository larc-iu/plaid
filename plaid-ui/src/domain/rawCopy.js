// The copies an optimistic patch makes of a document read from the server
// (DocumentModel `_patched`). Imports nothing: plaid-ud's node suite reaches
// DocumentModel by relative path.

// A copy of a document read from the server, which is plain JSON. A walk
// rather than a JSON round trip, which took five times as long on a document
// of 40k words, on every edit (H2-IGT-ANALYZE-3). An undefined field is left
// out, as JSON leaves it out.
export const cloneRaw = (value) => {
  if (Array.isArray(value)) {
    const out = new Array(value.length);
    for (let i = 0; i < value.length; i += 1) out[i] = cloneRaw(value[i]);
    return out;
  }
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) {
      const v = value[key];
      if (v === undefined) continue;
      // An own `__proto__` key (JSON.parse makes one) would set the copy's
      // prototype by assignment.
      if (key === '__proto__') {
        Object.defineProperty(out, key, {
          value: cloneRaw(v),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else out[key] = cloneRaw(v);
    }
    return out;
  }
  return value;
};

const PLAIN = Object.prototype;

const setOwn = (target, key, value) => {
  if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } else target[key] = value;
};

// The members of `list` that have an id, by id: where a row of a patched
// list is looked for in the list it was copied from once the two no longer
// line up (a row added, removed or sorted elsewhere).
const indexById = (list) => {
  const byId = new Map();
  for (const item of list) {
    if (item !== null && typeof item === 'object' && typeof item.id === 'string') {
      byId.set(item.id, item);
    }
  }
  return byId;
};

/**
 * `next`, a patched copy of `prev`, with every part of it that reads exactly
 * as the matching part of `prev` replaced by `prev`'s own object: the same
 * keys in the same order, the same values (`Object.is`), the same prototype.
 * `prev` itself when the whole of it reads the same. A part of an array is
 * matched by its place, or by its `id` once the places no longer agree.
 *
 * So a patch leaves every row it did not change the very object it was, and
 * whatever is worked out from the document can keep its result for an
 * unchanged row by asking whether it is the same object, where it would
 * otherwise have to compare or rebuild every row of the document. What the
 * result reads is `next` exactly: only objects that read the same are
 * swapped in.
 *
 * Nothing is changed in place, neither `next` nor `prev`: where a part of
 * `next` that changed holds parts swapped for `prev`'s, the answer holds a
 * new object in its place, reading as it does. So an object a producer put
 * in its copy from anywhere (one it built, or one it took from a document)
 * is never written into.
 */
export function keepUnchanged(next, prev) {
  return share(next, prev);
}

// `n` with its parts that read as `p`'s replaced by them, or `p` itself
// when all of `n` reads as `p` (see `keepUnchanged`). `n` when none of its
// parts was replaced, else a new object.
function share(n, p) {
  if (Object.is(n, p)) return p;
  if (n === null || p === null || typeof n !== 'object' || typeof p !== 'object') return n;
  const proto = Object.getPrototypeOf(n);
  if (proto !== Object.getPrototypeOf(p)) return n;
  if (Array.isArray(n)) return Array.isArray(p) ? shareList(n, p) : n;
  if (Array.isArray(p) || (proto !== PLAIN && proto !== null)) return n;
  // A plain object inherits no enumerable key, so `in` walks its own, in
  // the order Object.keys gives them, without making the list.
  const was = Object.keys(p);
  let same = true;
  let i = 0;
  let swaps = null;
  for (const key in n) {
    const item = n[key];
    if (was[i++] !== key) {
      same = false;
      if (!Object.prototype.hasOwnProperty.call(p, key)) continue;
    }
    const match = p[key];
    if (item === null || typeof item !== 'object') {
      if (same && !Object.is(item, match)) same = false;
      continue;
    }
    const kept = share(item, match);
    if (kept !== item) (swaps ??= new Map()).set(key, kept);
    if (kept !== match) same = false;
  }
  if (same && i === was.length) return p;
  if (!swaps) return n;
  const out = proto === null ? Object.create(null) : {};
  for (const key of Object.keys(n)) setOwn(out, key, swaps.has(key) ? swaps.get(key) : n[key]);
  return out;
}

function shareList(n, p) {
  let same = n.length === p.length;
  let byId = null;
  let swaps = null;
  for (let i = 0; i < n.length; i += 1) {
    const item = n[i];
    let match = p[i];
    if (item === null || typeof item !== 'object') {
      if (same && (!Object.is(item, match) || (item === undefined && !(i in n && i in p)))) {
        same = false;
      }
      continue;
    }
    if (
      typeof item.id === 'string' &&
      (match === null || typeof match !== 'object' || match.id !== item.id)
    ) {
      same = false;
      byId ??= indexById(p);
      match = byId.get(item.id);
    }
    if (match === undefined) {
      same = false;
      continue;
    }
    const kept = share(item, match);
    if (kept !== item) (swaps ??= new Map()).set(i, kept);
    if (kept !== p[i]) same = false;
  }
  if (same) return p;
  if (!swaps) return n;
  if (Object.getPrototypeOf(n) !== Array.prototype) return n;
  const out = new Array(n.length);
  for (let i = 0; i < n.length; i += 1) {
    if (i in n) out[i] = swaps.has(i) ? swaps.get(i) : n[i];
  }
  return out;
}

// ----- the copy a patch is made on -----
//
// A patch producer is handed a copy of the document to change as it likes
// (DocumentModel `_patched`). A whole copy (`cloneRaw`) costs as much as the
// document is long, on every edit, for an edit that changes one row. So the
// copy is made as it is read: the document and its layers (every object in a
// list under a key ending in `Layers`, at any depth) are copied at once, and
// every other value they hold (a layer's rows, its config, the text, the
// metadata) is copied the first time the producer reads or sets it. What the
// producer never reads is the document's own value, as it was.
//
// The producer cannot tell: a value it reads is a copy as `cloneRaw` makes
// it, and a layer reads as an ordinary object (its not yet copied values are
// getters until the patch is done, then plain values again). Nothing of the
// document it was copied from is ever handed out to be changed.

// Each copied object with values not yet copied: the values by key.
const pendingOf = new WeakMap();

const isPlainObject = (value) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === PLAIN || proto === null;
};

const dataProperty = (target, key, value) =>
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });

// Whether `cloneRaw(value)` reads exactly as `value`: only plain objects and
// arrays, no field set to undefined (a copy leaves it out), no gap in an
// array (a copy fills it with undefined). A document read from the server is
// JSON and always does. A value a producer set may not, and is then copied
// when it is next left unread, as a whole copy would have. Kept per object,
// so a value an edit did not touch is looked through once.
const copiesExactly = new WeakMap();
function readsAsItsCopy(value) {
  if (value === null || typeof value !== 'object') return true;
  let known = copiesExactly.get(value);
  if (known === undefined) {
    known = walkReadsAsItsCopy(value);
    copiesExactly.set(value, known);
  }
  return known;
}
function walkReadsAsItsCopy(value) {
  if (value === null || typeof value !== 'object') return true;
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype) return false;
    // A row is looked through once in its life, so a list an edit changed
    // costs what is new in it.
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      if (item === undefined ? !(i in value) : !readsAsItsCopy(item)) return false;
    }
    return true;
  }
  if (!isPlainObject(value) || Object.getPrototypeOf(value) === null) return false;
  for (const key in value) {
    const item = value[key];
    if (item === undefined || !walkReadsAsItsCopy(item)) return false;
  }
  return true;
}

// A copy of `src`, a plain object of the document's frame (the document or a
// layer), with its values copied as they are read. Every copy made is added
// to `made`.
function frameCopy(src, made) {
  const out = {};
  const pending = new Map();
  for (const key of Object.keys(src)) {
    const value = src[key];
    if (value === undefined) continue;
    if (value === null || typeof value !== 'object') {
      setOwn(out, key, value);
    } else if (Array.isArray(value) && key.endsWith('Layers')) {
      const list = new Array(value.length);
      for (let i = 0; i < value.length; i += 1) {
        const item = value[i];
        list[i] =
          isPlainObject(item) && Object.getPrototypeOf(item) !== null
            ? frameCopy(item, made)
            : cloneRaw(item);
      }
      setOwn(out, key, list);
    } else {
      pending.set(key, value);
      Object.defineProperty(out, key, {
        enumerable: true,
        configurable: true,
        get() {
          const copy = cloneRaw(value);
          dataProperty(out, key, copy);
          pending.delete(key);
          return copy;
        },
        set(next) {
          dataProperty(out, key, next);
          pending.delete(key);
        },
      });
    }
  }
  pendingOf.set(out, pending);
  made.push(out);
  return out;
}

/**
 * A copy of `raw` for a patch to change, made as it is read (above).
 * `draft` is the copy. `finish()`, once the patch is done, puts the
 * document's own value in place of every value nobody read, and answers the
 * patched copy with every part that reads as it did in `raw` being `raw`'s
 * own object (`keepUnchanged`). The answer reads exactly as `cloneRaw(raw)`
 * changed by the same patch would.
 */
export function draftOf(raw) {
  if (!isPlainObject(raw) || Object.getPrototypeOf(raw) === null) {
    const draft = cloneRaw(raw);
    return { draft, finish: () => keepUnchanged(draft, raw) };
  }
  const made = [];
  const draft = frameCopy(raw, made);
  const finish = () => {
    for (const out of made) {
      const pending = pendingOf.get(out);
      pendingOf.delete(out);
      for (const [key, value] of pending) {
        // Still the getter: never read, set or deleted.
        if (!Object.getOwnPropertyDescriptor(out, key)?.get) continue;
        dataProperty(out, key, readsAsItsCopy(value) ? value : cloneRaw(value));
      }
    }
    return keepUnchanged(draft, raw);
  };
  return { draft, finish };
}

/**
 * `obj[key]` for reading only: when `obj` is a draft's object (`draftOf`)
 * whose `key` nobody has read yet, the document's own value, without copying
 * it. For a walk that looks for a few rows among many (DocumentModel
 * `_rowsById`), which then reads the list it found one in through `obj` to
 * change it.
 */
export function peek(obj, key) {
  const pending = pendingOf.get(obj);
  if (pending?.has(key) && Object.getOwnPropertyDescriptor(obj, key)?.get) return pending.get(key);
  return obj?.[key];
}
