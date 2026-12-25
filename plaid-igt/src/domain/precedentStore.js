// The project precedent a tab counted (precedentCache.js), kept in the
// browser's IndexedDB so a reload or a second tab starts from it instead of
// counting the whole project again. What is kept is only ever used after
// asking the server whether anything changed since it was counted.
//
// Two records per server and cache key (the counts, and the documents beside
// them: precedentCache.js). Each record names the login that counted it by a
// hash of its token, and a record counted under another login is never handed
// back: the rows are what that login may read. Where nothing can be kept
// (keptStore.js), the tab counts as if nothing had been.

import { keptStore } from '../lib/keptStore.js';

// Raised whenever what is kept stops being what the app would count, and the
// store is then emptied on the first open. 2: the counts cover the open
// project only, where 1 counted the links of every project sharing its
// vocabulary. 3: the morpheme counts took in a morpheme with no form of its
// own under its word's text (H2-1, since taken out). 4: a link over several
// tokens is no longer one word's precedent (H2-14-2).
const DB_VERSION = 4;

const run = keptStore({ name: 'plaid-igt-precedent', version: DB_VERSION, stores: ['projects'] });

// Set on sign-out: nothing more is written until the page loads again, so a
// read landing between the sign-out and the reload keeps nothing.
let closed = false;

// FNV-1a over the token: enough to tell two logins apart without keeping the
// token itself in a second place.
export function loginHash(token) {
  let h = 0x811c9dc5;
  const s = String(token ?? '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

/** The record kept under `key` for `login`, or null. */
export async function readStored(key, login) {
  const rec = await run('readonly', (store) => {
    const req = store.get(key);
    return () => req.result ?? null;
  });
  return rec && rec.login === login ? rec : null;
}

/** Keep `record` under `key`, replacing what was there. */
export function writeStored(key, record) {
  if (closed) return Promise.resolve(null);
  return run('readwrite', (store) => {
    store.put(record, key);
    return null;
  });
}

/** Forget every record. */
export function clearStored() {
  return run('readwrite', (store) => {
    store.clear();
    return null;
  });
}

/** Forget every record and keep nothing more (signing out). */
export function closeStore() {
  closed = true;
  return clearStored();
}
