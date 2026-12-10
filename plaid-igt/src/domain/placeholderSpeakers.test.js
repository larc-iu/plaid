import { describe, it, expect } from 'vitest';
import { allAsLabelled, placeholderSpeakers } from './placeholderSpeakers.js';
import { overlapProblem, rangeProblem } from './alignmentTimes.js';

// The placeholder speakers a Media action gives where an unlabelled segment
// would overlap another, and the overlap rule as such an action sees it.

const seg = (id, timeBegin, timeEnd, speaker) => ({
  id,
  metadata: { timeBegin, timeEnd, ...(speaker ? { speaker } : {}) },
});

describe('placeholderSpeakers', () => {
  it('labels two unlabelled segments that overlap, the earlier first', () => {
    expect(placeholderSpeakers([seg('b', 2, 4), seg('a', 1, 3)])).toEqual(
      new Map([
        ['a', 'Speaker 1'],
        ['b', 'Speaker 2'],
      ]),
    );
  });

  it('takes the lowest number no segment it overlaps carries', () => {
    const tokens = [seg('a', 0, 5, 'Speaker 1'), seg('b', 1, 2, 'Speaker 3'), seg('c', 1, 4)];
    expect(placeholderSpeakers(tokens)).toEqual(new Map([['c', 'Speaker 2']]));
    // A number carried by a segment it does not overlap is free.
    expect(
      placeholderSpeakers([seg('a', 0, 1, 'Speaker 1'), seg('b', 2, 4), seg('c', 3, 5)]),
    ).toEqual(
      new Map([
        ['b', 'Speaker 1'],
        ['c', 'Speaker 2'],
      ]),
    );
  });

  it('labels nothing that overlaps nothing, and nothing labelled', () => {
    expect(placeholderSpeakers([seg('a', 0, 1), seg('b', 1, 2), seg('c', 3, 4, 'Ana')])).toEqual(
      new Map(),
    );
    expect(placeholderSpeakers([seg('a', 0, 2, 'Ana'), seg('b', 1, 3, 'Ben')])).toEqual(new Map());
  });
});

describe('the overlap rule with placeholders to come', () => {
  it('refuses only the same speaker', () => {
    const tokens = [seg('a', 0, 2, 'Ana'), seg('b', 3, 4)];
    const labelled = allAsLabelled(tokens);
    expect(rangeProblem(labelled, 'b', 1, 4)).toBeNull();
    expect(overlapProblem(labelled, allAsLabelled([seg(null, 1, 3)])[0])).toBeNull();
    expect(overlapProblem(labelled, seg(null, 1, 3, 'Ana'))).toMatch(/^Overlaps the segment/);
    expect(
      rangeProblem(allAsLabelled([seg('a', 0, 2, 'Ana'), seg('b', 3, 4, 'Ana')]), 'b', 1, 4),
    ).toMatch(/^The previous segment ends at/);
  });
});
