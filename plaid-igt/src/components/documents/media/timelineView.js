// Where each document's timeline was left: its zoom and the time at its left
// edge, so the Media tab opens on the stretch somebody was working on rather
// than on the start of the recording. And where its playback was, so the
// recording goes on from there. Per document, since a zoom is pixels per
// second and the right one depends on the recording. Per browser, like the
// playback speed: it is how one person looks at the recording, not something
// about it.

// Documents remembered in each store, the most recently used kept.
export const TIMELINE_VIEWS_KEPT = 200;

// A list of `[documentId, value]`, the most recent first, under `key`. A store
// that cannot be read or written (full, blocked, private) keeps nothing.
const perDocument = (key, valid) => {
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
        JSON.stringify([[documentId, value], ...rest].slice(0, TIMELINE_VIEWS_KEPT)),
      );
    } catch {
      // A full or blocked store only loses this for next time.
    }
  };
  return { read, write };
};

const views = perDocument(
  'plaid_igt_timeline_view',
  (view) => view?.pixelsPerSecond > 0 && view.left >= 0,
);

/**
 * The view last left on `documentId`'s timeline, or null.
 * @returns {{pixelsPerSecond: number, left: number}|null}
 */
export const readTimelineView = (documentId) => {
  const view = views.read(documentId);
  return view && { pixelsPerSecond: view.pixelsPerSecond, left: view.left };
};

/** Keep `view` as `documentId`'s, first in line, dropping the oldest past the cap. */
export const writeTimelineView = (documentId, view) =>
  views.write(documentId, view && { pixelsPerSecond: view.pixelsPerSecond, left: view.left });

const positions = perDocument(
  'plaid_igt_playback_position',
  (kept) => Number.isFinite(kept?.seconds) && kept.seconds >= 0,
);

/**
 * Where playback of `documentId`'s recording was last left, in seconds, or
 * null. `version` is the recording's (mediaVersionOf): a place in another
 * recording the document had is none in this one.
 */
export const readPlaybackPosition = (documentId, version) => {
  const kept = positions.read(documentId);
  return kept && kept.version === (version ?? null) ? kept.seconds : null;
};

/** Keep `seconds` as where playback of `documentId`'s recording `version` was left. */
export const writePlaybackPosition = (documentId, version, seconds) =>
  positions.write(documentId, { seconds, version: version ?? null });
