import { settledId } from '@ui/domain/pendingIds.js';

// What the Media tab has selected. A box or a row picked (a click on the
// timeline, Tab there, a row entered, the result of a split or a merge) is
// selected by the row's kind and id, `{ start, end, kind, id }`, so two
// speakers' segments over the same times are two selections, and every
// command acts on the one picked. A stretch dragged out on the timeline is
// times alone, `{ start, end, free: true }`.

const timeBeginOf = (tok) => tok.metadata?.timeBegin ?? 0;
const timeEndOf = (tok) => tok.metadata?.timeEnd ?? timeBeginOf(tok);

/** The selection of a transcript row (`transcriptOrder`'s `{ kind, id, timeBegin, timeEnd }`). */
export const rowSelection = (row) => ({
  start: row.timeBegin,
  end: row.timeEnd,
  kind: row.kind,
  id: row.id,
});

/** The selection of a segment (an alignment token). */
export const segmentSelection = (tok) => ({
  start: timeBeginOf(tok),
  end: timeEndOf(tok),
  kind: 'segment',
  id: tok.id,
});

/** The selection of a speech-detection proposal. */
export const proposalSelection = (p) => ({
  start: p.timeBegin,
  end: p.timeEnd,
  kind: 'proposal',
  id: p.id,
});

/**
 * `sel` as it stands now: a row's selection takes the row's current times,
 * and is null once the row is gone (deleted, discarded, or hidden under a
 * segment). A stretch is as it was.
 */
export const resolveSelection = (sel, tokens, proposals) => {
  if (!sel || sel.free || sel.id == null) return sel;
  if (sel.kind === 'segment') {
    const id = settledId(sel.id);
    const tok = (tokens || []).find((t) => settledId(t.id) === id);
    return tok ? segmentSelection(tok) : null;
  }
  const p = (proposals || []).find((q) => q.id === sel.id);
  return p ? proposalSelection(p) : null;
};

/** Whether two selections are the same one, at the same times. */
export const sameSelection = (a, b) =>
  a === b ||
  (!!a &&
    !!b &&
    a.start === b.start &&
    a.end === b.end &&
    (a.kind ?? null) === (b.kind ?? null) &&
    (a.id ?? null) === (b.id ?? null) &&
    !!a.free === !!b.free);

/**
 * Whether `playing`, the stretch being played, is `range`'s: the same row
 * when both name one (two speakers at the same times are two rows), else the
 * same times.
 */
export const playsRange = (playing, range) => {
  if (!playing || !range) return false;
  if (playing.id != null && range.id != null) return settledId(playing.id) === settledId(range.id);
  return playing.start === range.start && playing.end === range.end;
};
