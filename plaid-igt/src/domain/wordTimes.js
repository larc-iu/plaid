// The times of words (plaid-convert/src/igt/domain/wordTimes.js has the rules)
// over a document's layers: what each edit here writes to keep them right, in
// the same batch as the edit. A change is a Map of word id to `{ metadata }`,
// the fragment for mergeMetadata and metadataOps, shown with `showWordTimes`
// and sent with `sendWordTimes`. What no edit here keeps (text typed in
// Baseline, in Edit text or in a transcript row, and every other app and
// script) leaves a time whose `of` is not the word's text: out of date, and
// trusted by nobody.

import { mergeMetadata, metadataOps } from '@larc-iu/plaid-client';
import { settledId } from '@ui/domain/pendingIds.js';
import { chunk } from './bulk.js';
import { hasValidTimes } from '../../../plaid-convert/src/igt/domain/alignmentTimes.js';
import {
  mergedTiming,
  readTiming,
  respelledTiming,
  timingPatch,
  trimmedTiming,
  wordsBySegment,
} from '../../../plaid-convert/src/igt/domain/wordTimes.js';

export * from '../../../plaid-convert/src/igt/domain/wordTimes.js';

// The fragment as a write's, or null when it changes nothing.
const written = (patch) => (Object.keys(patch).length ? patch : null);

/** What takes the time of a word holding `metadata` away, or null. */
export const clearedTime = (metadata) => written(timingPatch(metadata, null));

/** What keeps the time of a word respelled from `was` to `text` current, or null. */
export const respelledTime = (metadata, was, text) => {
  const timing = readTiming(metadata);
  return timing && written(timingPatch(metadata, respelledTiming(timing, was, text)));
};

/**
 * What gives the survivor of a merge its time, or null. `words` are the word
 * tokens merged, in the order of the text, `texts` the text of each and `text`
 * the merged word's. It has none when no segment covers the whole of it.
 */
export const mergedTime = (info, words, texts, text) => {
  const whole = { begin: words[0].begin, end: Math.max(...words.map((w) => w.end)) };
  const covered = (info.alignmentTokenLayer?.tokens || []).some(
    (s) => s.begin <= whole.begin && whole.end <= s.end,
  );
  const parts = words.map((w, i) => ({ text: texts[i], timing: readTiming(w.metadata) }));
  return written(timingPatch(words[0].metadata, covered ? mergedTiming(parts, text) : null));
};

/**
 * The changes to the words of `info` when its `segments` take other times:
 * each is a segment token as it is to be, its extent and its `metadata` with
 * the times. Words it covers are trimmed to them, and lose a time of which too
 * little is left, or all of them when the segment has no times. For a segment
 * deleted with its text kept, see `deletedSegmentTimes`.
 */
export const segmentTimeChanges = (info, segments) => {
  const changes = new Map();
  for (const { segment, words } of wordsBySegment(info.primaryTokenLayer?.tokens || [], segments)) {
    if (!segment) continue;
    const times = hasValidTimes(segment) ? segment.metadata : null;
    for (const word of words) {
      const timing = readTiming(word.metadata);
      if (!timing) continue;
      const patch = written(
        timingPatch(word.metadata, times ? trimmedTiming(timing, times) : null),
      );
      if (patch) changes.set(word.id, patch);
    }
  }
  return changes;
};

/** The changes to the words of `info` when its `segments` go and their text stays. */
export const deletedSegmentTimes = (info, segments) =>
  segmentTimeChanges(
    info,
    segments.map(({ id, begin, end }) => ({ id, begin, end, metadata: {} })),
  );

/** `changes` on the layers of a patch. */
export const showWordTimes = (infoNext, changes) => {
  if (!changes.size) return;
  for (const word of infoNext.primaryTokenLayer?.tokens || []) {
    const patch = changes.get(word.id);
    if (patch) word.metadata = mergeMetadata(word.metadata, patch);
  }
};

/** `changes` as writes on the batch `b`. */
export const sendWordTimes = (b, changes) => {
  const rows = [...changes].map(([id, patch]) => ({
    id: settledId(id),
    metadata: metadataOps(patch),
  }));
  for (const part of chunk(rows)) b.tokens.bulkUpdate(part);
};
