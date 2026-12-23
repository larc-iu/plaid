// Speech detection's proposals as the document keeps them (`speechDetection`,
// speechDetectionKey.js), read back: for the Media tab, which shows them
// (useVadProposals.js), and for History, which says them (documentDetails.js).
// No React here.

import { mayOverlap } from '../alignmentTimes.js';
import { segmentTimeIndex } from './segmentTimeIndex.js';

/** A proposal's id, from its channel and its times to the millisecond. */
export const proposalId = (r) =>
  `vad-${Number.isInteger(r.channel) ? `${r.channel}-` : ''}${r.timeBegin.toFixed(3)}-${r.timeEnd.toFixed(3)}`;

/**
 * The regions of `regions` that are proposed beside `alignmentTokens`. One that
 * meets a segment is not, unless the two could stand together as segments
 * (both labelled, different speakers), so one speaker's proposals survive over
 * the other's segments. The segments are indexed by time, so each region looks
 * only at the ones near it.
 */
export const besideSegments = (regions, alignmentTokens) => {
  const segments = segmentTimeIndex(alignmentTokens);
  return regions.filter((r) => {
    const asToken = { metadata: { speaker: r.speaker ?? '' } };
    return !segments.some(r.timeBegin, r.timeEnd, (tok) => !mayOverlap(asToken, tok));
  });
};

/** The regions kept, `[{ timeBegin, timeEnd, speaker?, channel? }]`, or null when there are none. */
export const unpackRegions = (kept) => {
  const times = Array.isArray(kept?.regions) ? kept.regions : [];
  const out = [];
  for (let i = 0; i + 1 < times.length; i += 2) {
    const speaker = kept.speakers?.[i / 2] ?? undefined;
    const channel = kept.channels?.[i / 2];
    out.push({
      timeBegin: times[i],
      timeEnd: times[i + 1],
      ...(speaker ? { speaker } : {}),
      ...(Number.isInteger(channel) ? { channel } : {}),
    });
  }
  return out.length ? out : null;
};
