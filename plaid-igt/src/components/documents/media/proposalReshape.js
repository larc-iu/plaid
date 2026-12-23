import { formatTime } from '@/domain/media/formatTime.js';
import { t } from '@ui/lib/i18n.js';
import { MIN_SEGMENT, mayOverlap, overlapProblem, toMs } from '../../../domain/alignmentTimes.js';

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

/**
 * The proposal a split in time leaves over `times`, for a segment of
 * `speaker`: that speaker, and in a per-speaker recording that speaker's
 * channel (`channelSpeakers`, the speaker on each channel), as detection's
 * proposals carry them.
 */
export const halfProposal = (times, speaker, channelSpeakers) => {
  const who = (speaker || '').trim();
  const channel = who && channelSpeakers ? channelSpeakers.indexOf(who) : -1;
  return { ...times, ...(who ? { speaker: who } : {}), ...(channel >= 0 ? { channel } : {}) };
};

/** `regions` with the one `id` names given new `times`, as it was otherwise. */
export const retimeRegion = (regions, id, times) =>
  regions.map((r) => (proposalId(r) === id ? { ...r, ...times } : r));

// The whole milliseconds a time lies between.
const msAtOrAfter = (time) => (toMs(time) < time ? toMs(toMs(time) + 0.001) : toMs(time));
const msAtOrBefore = (time) => (toMs(time) > time ? toMs(toMs(time) - 0.001) : toMs(time));

/**
 * Where an edge of proposal `id` dragged to `time` stops: at the recording's
 * ends, MIN_SEGMENT short of its other edge, at the next proposal on the same
 * channel either side, and at the next segment it could not stand beside
 * (REV M3), so a proposal never comes to overlap another or to hide under a
 * segment. That is the rule useVadProposals hides a proposal by. A proposal's
 * times are whole milliseconds and a segment's may not be, so the edge stops
 * at the millisecond outside the segment's.
 */
export const clampProposalEdge = (proposals, id, handle, time, { duration, segments = [] }) => {
  const p = proposals.find((q) => q.id === id);
  if (!p) return time;
  const same = (q) => q.id !== id && (q.channel ?? null) === (p.channel ?? null);
  const asToken = { metadata: { speaker: p.speaker ?? '' } };
  const walls = [
    ...proposals.filter(same),
    ...segments
      .filter((s) => !mayOverlap(asToken, s))
      .map((s) => ({ timeBegin: timeBeginOf(s), timeEnd: timeEndOf(s) })),
  ];
  if (handle === 'left') {
    const floor = Math.max(
      0,
      ...walls.filter((q) => q.timeEnd <= p.timeBegin).map((q) => msAtOrAfter(q.timeEnd)),
    );
    return Math.min(p.timeEnd - MIN_SEGMENT, Math.max(floor, time));
  }
  const ceiling = Math.min(
    duration || Infinity,
    ...walls.filter((q) => q.timeBegin >= p.timeEnd).map((q) => msAtOrBefore(q.timeBegin)),
  );
  return Math.max(p.timeBegin + MIN_SEGMENT, Math.min(ceiling, time));
};

/**
 * `regions` with `region` added, in time order. One with the same id (the
 * same times and channel) already there is not added again: a split's
 * wordless half and a merge, repeated, stored a copy each time.
 */
export const withRegion = (regions, region) =>
  regions.some((r) => proposalId(r) === proposalId(region))
    ? regions
    : [...regions, region].sort((a, b) => a.timeBegin - b.timeBegin);

/** `regions` without the one `id` names. */
export const withoutRegion = (regions, id) => regions.filter((r) => proposalId(r) !== id);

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

const speakerOf = (row) =>
  ((row.kind === 'segment' ? row.item.metadata?.speaker : row.item.speaker) || '').trim();
const overlaps = (a, b) => a.timeBegin < b.timeEnd && a.timeEnd > b.timeBegin;

/**
 * The row a merge of `rows[i]` takes with it. A proposal's is the next row.
 * A segment's is the next segment, unless a proposal that does not overlap
 * it comes before that segment, so a proposal of another speaker talking
 * over it is passed by.
 */
const nextRow = (rows, i) => {
  const row = rows[i];
  if (row.kind === 'proposal') return rows[i + 1] ?? null;
  for (const later of rows.slice(i + 1)) {
    if (later.kind === 'segment' || !overlaps(later, row)) return later;
  }
  return null;
};

/**
 * The row whose merge with its next row takes row `id` (see `nextRow`), so a
 * merge with the previous row is that row's merge. Of several, the one that
 * ends last, which passes by a proposal of another speaker under a segment.
 * Null for the first row, or for one no merge takes.
 */
export const previousRowId = (tokens, proposals, id) => {
  const rows = transcriptOrder(tokens, proposals);
  const i = rows.findIndex((r) => r.id === id);
  let best = null;
  for (let j = 0; j < i; j++) {
    if (nextRow(rows, j)?.id !== id) continue;
    if (!best || rows[j].timeEnd >= best.timeEnd) best = rows[j];
  }
  return best?.id ?? null;
};

/**
 * How merging row `id` (a segment or a proposal) with the next row would go:
 * - `{ kind: 'segments', nextId }`, two segments, the document's own merge;
 * - `{ kind: 'proposals', first, next, merged }`, one proposal over both
 *   spans, with the first one's speaker, else the next one's, and the first
 *   one's channel;
 * - `{ kind: 'stretch', segment, proposal, times }`, the segment's time
 *   stretched over the proposal's, which the segment then hides;
 * - `{ error }`.
 * The next row is as `nextRow` has it. Two rows that overlap in time are not
 * merged, as two segments are not. Nor are two with different speakers, or
 * two proposals from different channels, since one would take the other's
 * speech. A merged proposal keeps the overlap rule with the segments.
 */
export const mergePlan = (tokens, proposals, id) => {
  const rows = transcriptOrder(tokens, proposals);
  const i = rows.findIndex((r) => r.id === id);
  if (i < 0) return { error: t('Segment not found') };
  const row = rows[i];
  const next = nextRow(rows, i);
  if (!next) return { error: t('This is the last segment.') };
  if (row.kind === 'segment' && next.kind === 'segment') {
    return { kind: 'segments', nextId: next.id };
  }
  if (overlaps(next, row)) return { error: t('The next segment overlaps this one.') };
  const [mine, theirs] = [speakerOf(row), speakerOf(next)];
  const proposal = row.kind === 'proposal' ? row : next;
  const segment = row.kind === 'segment' ? row : next.kind === 'segment' ? next : null;
  // A segment hides only a proposal of its own speaker or of none.
  const differ = segment
    ? speakerOf(proposal) !== '' && speakerOf(proposal) !== speakerOf(segment)
    : mine !== '' && theirs !== '' && mine !== theirs;
  if (differ) return { error: t('The two segments have different speakers.') };
  const times = {
    timeBegin: Math.min(row.timeBegin, next.timeBegin),
    timeEnd: Math.max(row.timeEnd, next.timeEnd),
  };
  if (!segment) {
    const first = row.item;
    const [a, b] = [first.channel, next.item.channel];
    if (Number.isInteger(a) && Number.isInteger(b) && a !== b) {
      return { error: t('The two segments are from different channels.') };
    }
    const merged = { ...first, ...times, ...(mine || !theirs ? {} : { speaker: theirs }) };
    delete merged.id;
    const problem = overlapProblem(
      tokens,
      { id: null, metadata: { ...times, speaker: merged.speaker ?? '' } },
      { format: formatTime },
    );
    if (problem) return { error: problem };
    return { kind: 'proposals', first, next: next.item, merged };
  }
  return { kind: 'stretch', segment: segment.item, proposal: proposal.item, times };
};
