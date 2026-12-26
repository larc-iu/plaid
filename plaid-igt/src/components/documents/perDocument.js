// What this browser keeps about each document a person has opened: where the
// timeline was left, where playback was, the sentence last worked on.

// Documents remembered in each store, the most recently used kept.
export const DOCUMENTS_KEPT = 200;

// A list of `[documentId, value]`, the most recent first, under `key`. A store
// that cannot be read or written (full, blocked, private) keeps nothing.
export const perDocument = (key, valid) => {
  const readAll = () => {
    try {
      const parsed = JSON.parse(localStorage.getItem(key) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };
  const read = (documentId) => {
    if (!documentId) return null;
    const hit = readAll().find((entry) => Array.isArray(entry) && entry[0] === documentId);
    return hit && valid(hit[1]) ? hit[1] : null;
  };
  const write = (documentId, value) => {
    if (!documentId || !valid(value)) return;
    const rest = readAll().filter((entry) => !(Array.isArray(entry) && entry[0] === documentId));
    try {
      localStorage.setItem(
        key,
        JSON.stringify([[documentId, value], ...rest].slice(0, DOCUMENTS_KEPT)),
      );
    } catch {
      // A full or blocked store only loses this for next time.
    }
  };
  return { read, write };
};
