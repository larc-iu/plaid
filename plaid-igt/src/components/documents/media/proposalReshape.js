import { t } from '@ui/lib/i18n.js';
import { MIN_SEGMENT, overlapProblem } from '../../../domain/alignmentTimes.js';

// Splitting and merging speech detection's proposals, and a proposal with a
// segment. A proposal is a stretch of time and nothing else (useVadProposals),
// so its split and its merge change times only. These are the fixed rules,
// on the region lists the hook keeps, with no React in them.

const timeBeginOf = (tok) => tok.metadata?.timeBegin ?? 0;
const timeEndOf = (tok) => tok.metadata?.timeEnd ?? timeBeginOf(tok);

/** A proposal's id, from its channel and its times to the millisecond. */
export const proposalId = (r) =>
  `vad-${Number.isInteger(r.channel) ? `${r.channel}-` : ''}${r.timeBegin.toFixed(3)}-${r.timeEnd.toFixed(3)}`;

/**
 * A time to the millisecond, as a kept proposal stores it, so a cut shared by
 * a segment and a proposal is the same number on both.
 */
export const toMs = (seconds) => Math.round(seconds * 1000) / 1000;

/**
 * Why `proposal` may not be split at `time`, or null: the refusals a
 * segment's split gives.
 */
export const proposalSplitProblem = (proposal, time) => {
  if (!Number.isFinite(time) || time < proposal.timeBegin || time > proposal.timeEnd) {
    return t('Playback must be inside the segment.');
  }
  if (time < proposal.timeBegin + MIN_SEGMENT || time > proposal.timeEnd - MIN_SEGMENT) {
    return t('Playback is too close to the edge of the segment.');
  }
  return null;
};

/** `regions` with the one `id` names cut in two at `time`, each half as it was otherwise. */
export const splitRegion = (regions, id, time) =>
  regions.flatMap((r) =>
    proposalId(r) === id
      ? [
          { ...r, timeEnd: time },
          { ...r, timeBegin: time },
        ]
      : [r],
  );

/** `regions` without the one `id` names. */
export const withoutRegion = (regions, id) => regions.filter((r) => proposalId(r) !== id);

/** `regions` with `region` added, in time order. */
export const withRegion = (regions, region) =>
  [...regions, region].sort((a, b) => a.timeBegin - b.timeBegin);

/**
 * `regions` with the two proposals `firstId` and `nextId` made one, `merged`.
 */
export const mergeRegions = (regions, firstId, nextId, merged) =>
  regions.flatMap((r) => {
    const id = proposalId(r);
    if (id === firstId) return [merged];
    return id === nextId ? [] : [r];
  });

/**
 * The transcript's rows in its order: segments by start, then each proposal
 * after the segments that start where it does (TranscriptList sorts the same
 * list the same way). `{ kind, id, timeBegin, timeEnd, item }`.
 */
export const transcriptOrder = (tokens, proposals) =>
  [
    ...[...(tokens || [])]
      .sort((a, b) => timeBeginOf(a) - timeBeginOf(b))
      .map((tok) => ({
        kind: 'segment',
        id: tok.id,
        timeBegin: timeBeginOf(tok),
        timeEnd: timeEndOf(tok),
        item: tok,
      })),
    ...(proposals || []).map((p) => ({
      kind: 'proposal',
      id: p.id,
      timeBegin: p.timeBegin,
      timeEnd: p.timeEnd,
      item: p,
    })),
  ].sort((a, b) => a.timeBegin - b.timeBegin);

/**
 * How merging row `id` (a segment or a proposal) with the next row would go:
 * - `{ kind: 'segments' }`, two segments, the document's own merge;
 * - `{ kind: 'proposals', first, next, merged }`, one proposal over both
 *   spans, with the first one's speaker and channel, or the next one's
 *   speaker when the first has none;
 * - `{ kind: 'stretch', segment, proposal, times }`, the segment's time
 *   stretched over the proposal, which goes;
 * - `{ error }`.
 * The next row is the next in the transcript's order. Two rows that overlap
 * in time are not merged, as two segments are not, and a merged proposal
 * keeps the overlap rule with the segments.
 */
export const mergePlan = (tokens, proposals, id) => {
  const rows = transcriptOrder(tokens, proposals);
  const i = rows.findIndex((r) => r.id === id);
  if (i < 0) return { error: t('Segment not found') };
  const row = rows[i];
  const next = rows[i + 1];
  if (!next) return { error: t('This is the last segment.') };
  if (row.kind === 'segment' && next.kind === 'segment') return { kind: 'segments' };
  if (next.timeBegin < row.timeEnd && next.timeEnd > row.timeBegin) {
    return { error: t('The next segment overlaps this one.') };
  }
  const times = {
    timeBegin: Math.min(row.timeBegin, next.timeBegin),
    timeEnd: Math.max(row.timeEnd, next.timeEnd),
  };
  if (row.kind === 'proposal' && next.kind === 'proposal') {
    const first = row.item;
    const merged = {
      ...first,
      ...times,
      ...(first.speaker || !next.item.speaker ? {} : { speaker: next.item.speaker }),
    };
    delete merged.id;
    const problem = overlapProblem(
      tokens,
      { id: null, metadata: { ...times, speaker: merged.speaker ?? '' } },
      { format: (s) => `${s.toFixed(3)} s` },
    );
    if (problem) return { error: problem };
    return { kind: 'proposals', first, next: next.item, merged };
  }
  const segment = row.kind === 'segment' ? row.item : next.item;
  const proposal = row.kind === 'proposal' ? row.item : next.item;
  return { kind: 'stretch', segment, proposal, times };
};
