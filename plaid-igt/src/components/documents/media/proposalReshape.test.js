import { describe, it, expect } from 'vitest';
import {
  mergePlan,
  mergeRegions,
  proposalId,
  proposalSplitProblem,
  splitRegion,
  toMs,
  transcriptOrder,
  withRegion,
  withoutRegion,
} from './proposalReshape.js';

// The fixed rules of a proposal's split and merge, on the lists the
// proposals hook keeps.

const seg = (id, timeBegin, timeEnd, speaker) => ({
  id,
  metadata: { timeBegin, timeEnd, ...(speaker ? { speaker } : {}) },
});
const prop = (timeBegin, timeEnd, more = {}) => {
  const r = { timeBegin, timeEnd, ...more };
  return { id: proposalId(r), ...r };
};

describe('splitting a proposal', () => {
  it('refuses playback outside it or at its edge, as a segment does', () => {
    const p = prop(1, 3);
    expect(proposalSplitProblem(p, 0.5)).toBe('Playback must be inside the segment.');
    expect(proposalSplitProblem(p, 2.995)).toBe(
      'Playback is too close to the edge of the segment.',
    );
    expect(proposalSplitProblem(p, 2)).toBeNull();
  });

  it('makes two of it at the time, each keeping its speaker and channel', () => {
    const regions = [
      { timeBegin: 1, timeEnd: 3, speaker: 'Ana', channel: 0 },
      { timeBegin: 4, timeEnd: 5 },
    ];
    expect(splitRegion(regions, 'vad-0-1.000-3.000', 2)).toEqual([
      { timeBegin: 1, timeEnd: 2, speaker: 'Ana', channel: 0 },
      { timeBegin: 2, timeEnd: 3, speaker: 'Ana', channel: 0 },
      { timeBegin: 4, timeEnd: 5 },
    ]);
  });

  it('takes times to the millisecond, as a kept proposal is stored', () => {
    expect(toMs(2.0004999)).toBe(2);
    expect(toMs(2.0005)).toBe(2.001);
  });
});

describe('merging with the next row', () => {
  const tokens = [seg('s1', 5.5, 7, 'Ana')];

  it('orders rows by start, a segment before a proposal starting with it', () => {
    const order = transcriptOrder([seg('s2', 3, 4), ...tokens], [prop(1, 2), prop(3, 3.5)]);
    expect(order.map((r) => r.id)).toEqual(['vad-1.000-2.000', 's2', 'vad-3.000-3.500', 's1']);
  });

  it('two proposals give one over both, with the first speaker, else the next one', () => {
    const a = prop(1, 2);
    const b = prop(2.5, 3, { speaker: 'Ben', channel: 1 });
    const plan = mergePlan(tokens, [a, b], a.id);
    expect(plan).toEqual({
      kind: 'proposals',
      first: a,
      next: b,
      merged: { timeBegin: 1, timeEnd: 3, speaker: 'Ben' },
    });
    const regions = [
      { timeBegin: 1, timeEnd: 2 },
      { timeBegin: 2.5, timeEnd: 3, speaker: 'Ben', channel: 1 },
    ];
    expect(mergeRegions(regions, a.id, b.id, plan.merged)).toEqual([plan.merged]);
    const labelled = prop(1, 2, { speaker: 'Ana' });
    expect(mergePlan(tokens, [labelled, b], labelled.id).merged.speaker).toBe('Ana');
  });

  it('a proposal and a segment, either way round, stretch the segment', () => {
    const before = prop(3, 5);
    const after = prop(8, 9);
    expect(mergePlan(tokens, [before, after], before.id)).toEqual({
      kind: 'stretch',
      segment: tokens[0],
      proposal: before,
      times: { timeBegin: 3, timeEnd: 7 },
    });
    expect(mergePlan(tokens, [before, after], 's1')).toEqual({
      kind: 'stretch',
      segment: tokens[0],
      proposal: after,
      times: { timeBegin: 5.5, timeEnd: 9 },
    });
    expect(withoutRegion([{ timeBegin: 3, timeEnd: 5 }], before.id)).toEqual([]);
  });

  it('leaves two segments to the document', () => {
    expect(mergePlan([seg('s0', 1, 2), ...tokens], [], 's0')).toEqual({ kind: 'segments' });
  });

  it('refuses the last row and a next row that overlaps', () => {
    expect(mergePlan(tokens, [], 's1')).toEqual({ error: 'This is the last segment.' });
    const a = prop(1, 3, { speaker: 'Ana', channel: 0 });
    const b = prop(2, 4, { speaker: 'Ben', channel: 1 });
    expect(mergePlan([], [a, b], a.id)).toEqual({
      error: 'The next segment overlaps this one.',
    });
  });

  it('refuses two proposals whose merged span would overlap a segment it may not', () => {
    // Ana's segment starts before both and runs into the merged span, which
    // takes Ana from the second proposal.
    const a = prop(1, 2);
    const b = prop(3, 4, { speaker: 'Ana' });
    expect(mergePlan([seg('s7', 0.5, 2.5, 'Ana')], [a, b], a.id)).toEqual({
      error:
        'Overlaps the segment from 0.500 s to 2.500 s. Only segments with different speakers may overlap.',
    });
  });

  it('adds a proposal in time order', () => {
    expect(withRegion([{ timeBegin: 5, timeEnd: 6 }], { timeBegin: 1, timeEnd: 2 })).toEqual([
      { timeBegin: 1, timeEnd: 2 },
      { timeBegin: 5, timeEnd: 6 },
    ]);
  });
});
