// Where each document's timeline was left: its zoom and the time at its left
// edge, so the Media tab opens on the stretch somebody was working on rather
// than on the start of the recording. And where its playback was, so the
// recording goes on from there. Per document, since a zoom is pixels per
// second and the right one depends on the recording. Per browser, like the
// playback speed: it is how one person looks at the recording, not something
// about it.

import { perDocument } from '../perDocument.js';
import { isPitchRange } from '../../../domain/sound/pitchRange.js';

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

const pitchRanges = perDocument(
  'plaid_igt_pitch_ranges',
  (kept) => !!kept && typeof kept === 'object' && !Array.isArray(kept),
);

/**
 * The pitch range of each speaker of `documentId` that has one set, by name,
 * '' being no speaker: `{ [speaker]: { floor, ceiling } }` in Hz.
 */
export const readPitchRanges = (documentId) =>
  Object.fromEntries(
    Object.entries(pitchRanges.read(documentId) ?? {}).filter(([, range]) => isPitchRange(range)),
  );

/** Keep `ranges` as `documentId`'s. */
export const writePitchRanges = (documentId, ranges) => pitchRanges.write(documentId, ranges);

const alignSegments = perDocument(
  'plaid_igt_align_segment',
  (kept) => typeof kept?.segmentId === 'string',
);

/** The segment last shown in the Align view of `documentId`, by id, or null. */
export const readAlignSegment = (documentId) => alignSegments.read(documentId)?.segmentId ?? null;

/** Keep `segmentId` as `documentId`'s. */
export const writeAlignSegment = (documentId, segmentId) =>
  alignSegments.write(documentId, { segmentId });
