// What a tab keeps in the browser's IndexedDB between visits, in a database
// of its own per kind of thing (the project precedent, the waveforms). Quiet
// on failure (a private window, blocked site data, a browser without
// IndexedDB): a run then answers null, as if nothing had been kept.

/**
 * The runner of database `name` at `version`, holding the object stores named
 * in `stores`. Raising the version empties them all on the next open. The
 * database is opened by the first run.
 *
 * `run(mode, fn)` makes one transaction over every store. `fn` is given the
 * stores in order, makes its requests, and returns a function giving the
 * result once the transaction has completed, or null for none.
 */
export function keptStore({ name, version, stores }) {
  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      let req;
      try {
        if (typeof indexedDB === 'undefined') return resolve(null);
        req = indexedDB.open(name, version);
      } catch {
        return resolve(null);
      }
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const store of stores) {
          if (db.objectStoreNames.contains(store)) db.deleteObjectStore(store);
          db.createObjectStore(store);
        }
      };
      req.onsuccess = () => {
        // A tab loaded after the next bump needs this one to let go, or its
        // upgrade waits until every older tab is closed.
        req.result.onversionchange = () => req.result.close();
        resolve(req.result);
      };
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    });
    return dbPromise;
  }

  return function run(mode, fn) {
    return openDb().then(
      (db) =>
        new Promise((resolve) => {
          if (!db) return resolve(null);
          try {
            const tx = db.transaction(stores.length === 1 ? stores[0] : stores, mode);
            const result = fn(...stores.map((store) => tx.objectStore(store)));
            tx.oncomplete = () => resolve(result ? result() : null);
            tx.onerror = () => resolve(null);
            tx.onabort = () => resolve(null);
          } catch {
            resolve(null);
          }
        }),
    );
  };
}
