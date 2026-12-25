import { useSyncExternalStore } from 'react';
import { timeBeginOf, timeEndOf } from '../../../domain/alignmentTimes.js';

// Sticky speaker for fast diarization: a new segment defaults to the speaker of
// the segment saved last in the same document, so labeling a run of
// same-speaker turns is one keystroke (just save). One value per document, for
// the session: a speaker typed in one document is no default for the next, and
// a document nothing was saved in yet starts with none. The persisted truth is
// the token metadata plus the project speaker cache. Shared by the rows of the
// transcript (a proposal typed into, the new-segment row) so the default
// follows the user between them.
const lastSpeaker = new Map(); // document id -> speaker
const listeners = new Set();

const getStickySpeaker = (documentId) => lastSpeaker.get(documentId) ?? '';

export const setStickySpeaker = (documentId, speaker) => {
  lastSpeaker.set(documentId, (speaker || '').trim());
  for (const listener of listeners) listener();
};

const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The document's sticky speaker, drawn again whenever a save changes it. */
export const useStickySpeaker = (documentId) =>
  useSyncExternalStore(subscribe, () => getStickySpeaker(documentId));

/**
 * The sticky speaker as offered over `stretch` (`{start, end}` or null): none
 * where the stretch overlaps a segment of that speaker, since one voice never
 * overlaps itself and the save would be refused. A stretch dragged from inside
 * a segment is an overlap meant, and the save then gives it a placeholder
 * (placeholderSpeakers.js).
 */
export const offeredSpeaker = (sticky, segments, stretch) => {
  if (!sticky || !stretch) return sticky;
  const clash = (segments || []).some(
    (tok) =>
      (tok.metadata?.speaker || '').trim() === sticky &&
      timeBeginOf(tok) < stretch.end &&
      timeEndOf(tok) > stretch.start,
  );
  return clash ? '' : sticky;
};
