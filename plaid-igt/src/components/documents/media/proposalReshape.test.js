import { describe, it, expect } from 'vitest';
import {
  clampProposalEdge,
  halfProposal,
  mergePlan,
  mergeRegions,
  previousRowId,
  proposalSplitProblem,
  splitRegion,
  transcriptOrder,
  withRegion,
  withoutRegion,
} from './proposalReshape.js';
import { toMs } from '../../../domain/alignmentTimes.js';
import { proposalId } from '../../../domain/media/keptProposals.js';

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

  // A one-word segment's other half, in a per-speaker recording.
  it("proposes a split's other half with the segment's speaker and channel", () => {
    const times = { timeBegin: 2, timeEnd: 3 };
    expect(halfProposal(times, 'Ben', ['Ana', 'Ben'])).toEqual({
      ...times,
      speaker: 'Ben',
      channel: 1,
    });
    expect(halfProposal(times, 'Cy', ['Ana', 'Ben'])).toEqual({ ...times, speaker: 'Cy' });
    expect(halfProposal(times, '', ['Ana', 'Ben'])).toEqual(times);
    expect(halfProposal(times, 'Ana', null)).toEqual({ ...times, speaker: 'Ana' });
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
    const labelled = prop(1, 2, { speaker: 'Ben' });
    expect(mergePlan(tokens, [labelled, prop(2.5, 3)], labelled.id).merged.speaker).toBe('Ben');
  });

  // One would take the other's speech.
  it('refuses two proposals of different speakers or from different channels', () => {
    const ana = prop(1, 2, { speaker: 'Ana' });
    expect(mergePlan([], [ana, prop(2.5, 3, { speaker: 'Ben' })], ana.id)).toEqual({
      error: 'The two segments have different speakers.',
    });
    const left = prop(1, 2, { channel: 0 });
    expect(mergePlan([], [left, prop(2.5, 3, { channel: 1 })], left.id)).toEqual({
      error: 'The two segments are from different channels.',
    });
  });

  it("refuses to stretch a segment over another speaker's proposal", () => {
    const ben = prop(8, 9, { speaker: 'Ben' });
    expect(mergePlan(tokens, [ben], 's1')).toEqual({
      error: 'The two segments have different speakers.',
    });
    // A segment with no speaker does not take Ben's either.
    expect(mergePlan([seg('s0', 5.5, 7)], [ben], 's0')).toEqual({
      error: 'The two segments have different speakers.',
    });
    // Its own speaker's, or one of no speaker, it does.
    expect(mergePlan(tokens, [prop(8, 9, { speaker: 'Ana' })], 's1').kind).toBe('stretch');
  });

  // A segment's next row is the next segment, unless a proposal that does
  // not overlap it comes first: another speaker's proposal talking over it
  // is passed by.
  it('passes by a proposal that overlaps a segment, to the next segment', () => {
    const ana = [seg('a1', 0, 5, 'Ana'), seg('a2', 5.5, 8, 'Ana')];
    const ben = prop(3, 6, { speaker: 'Ben' });
    expect(mergePlan(ana, [ben], 'a1')).toEqual({ kind: 'segments', nextId: 'a2' });
    // One that does not overlap it, before the next segment, is next.
    const gap = prop(5.1, 5.4, { speaker: 'Ana' });
    expect(mergePlan(ana, [ben, gap], 'a1')).toMatchObject({ kind: 'stretch', proposal: gap });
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
  });

  it('leaves two segments to the document', () => {
    expect(mergePlan([seg('s0', 1, 2), ...tokens], [], 's0')).toEqual({
      kind: 'segments',
      nextId: 's1',
    });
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
        'Overlaps the segment from 0:00.500 to 0:02.500. Only segments with different speakers may overlap.',
    });
  });

  it('adds a proposal in time order', () => {
    expect(withRegion([{ timeBegin: 5, timeEnd: 6 }], { timeBegin: 1, timeEnd: 2 })).toEqual([
      { timeBegin: 1, timeEnd: 2 },
      { timeBegin: 5, timeEnd: 6 },
    ]);
  });
});

describe('merging with the previous row', () => {
  it("is the previous row's merge with its next", () => {
    const tokens = [seg('s1', 0, 2, 'Ana'), seg('s2', 2, 4, 'Ana')];
    const p = prop(5, 6);
    expect(previousRowId(tokens, [p], 's2')).toBe('s1');
    expect(previousRowId(tokens, [p], p.id)).toBe('s2');
    expect(previousRowId(tokens, [p], 's1')).toBeNull();
  });

  it('passes by a proposal under the segment, as the merge with the next does', () => {
    const tokens = [seg('s1', 0, 4, 'Ana'), seg('s2', 5, 6, 'Ana')];
    const under = prop(1, 3, { speaker: 'Ben' });
    expect(previousRowId(tokens, [under], 's2')).toBe('s1');
  });
});

describe('adding and taking away a kept proposal', () => {
  it('adds a region once, whatever the number of times it is given', () => {
    const regions = [{ timeBegin: 1, timeEnd: 2 }];
    const once = withRegion(regions, { timeBegin: 3, timeEnd: 4 });
    expect(withRegion(once, { timeBegin: 3, timeEnd: 4 })).toEqual(once);
    expect(once).toHaveLength(2);
  });

  it('takes away the one region an id names', () => {
    const regions = [
      { timeBegin: 1, timeEnd: 2 },
      { timeBegin: 3, timeEnd: 4 },
    ];
    expect(withoutRegion(regions, 'vad-3.000-4.000')).toEqual([{ timeBegin: 1, timeEnd: 2 }]);
  });
});

describe('an edge of a proposal dragged against a segment', () => {
  it('stops at the whole millisecond outside a segment stored between two', () => {
    const p = prop(4.2, 6);
    const drag = (handle, time, segments) =>
      clampProposalEdge([p], p.id, handle, time, { duration: 10, segments });
    expect(drag('left', 1, [seg('a', 0, 3.84537)])).toBe(3.846);
    expect(drag('left', 1, [seg('a', 0, 3.845)])).toBe(3.845);
    expect(drag('right', 9, [seg('a', 7.0006, 8)])).toBe(7);
    expect(drag('right', 9, [seg('a', 7.001, 8)])).toBe(7.001);
  });
});
