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
    expect(placeholderSpeakers([seg('b', 2, 4), seg('a', 1, 3)], ['b'])).toEqual(
      new Map([
        ['a', 'Speaker 1'],
        ['b', 'Speaker 2'],
      ]),
    );
  });

  it('takes the lowest number no segment it overlaps carries', () => {
    const tokens = [seg('a', 0, 5, 'Speaker 1'), seg('b', 1, 2, 'Speaker 3'), seg('c', 1, 4)];
    expect(placeholderSpeakers(tokens, ['c'])).toEqual(new Map([['c', 'Speaker 2']]));
    // A number carried by a segment it does not overlap is free.
    const apart = [seg('a', 0, 1, 'Speaker 1'), seg('b', 2, 4), seg('c', 3, 5)];
    expect(placeholderSpeakers(apart, ['c'])).toEqual(
      new Map([
        ['b', 'Speaker 1'],
        ['c', 'Speaker 2'],
      ]),
    );
  });

  it('labels nothing that overlaps nothing, and nothing labelled', () => {
    const touching = [seg('a', 0, 1), seg('b', 1, 2), seg('c', 3, 4, 'Ana')];
    expect(placeholderSpeakers(touching, ['b'])).toEqual(new Map());
    const crossTalk = [seg('a', 0, 2, 'Ana'), seg('b', 1, 3, 'Ben')];
    expect(placeholderSpeakers(crossTalk, ['a'])).toEqual(new Map());
  });

  it('is in English whatever the language, as stored data', () => {
    expect(placeholderSpeakers([seg('a', 0, 2), seg('b', 1, 3)], ['b']).get('a')).toBe('Speaker 1');
  });

  it('leaves an overlap the action does not make or touch', () => {
    // a and b overlap already (data from elsewhere). c is moved over d.
    const tokens = [seg('a', 0, 2), seg('b', 1, 3), seg('c', 5, 7), seg('d', 6, 8)];
    expect(placeholderSpeakers(tokens, ['c'])).toEqual(
      new Map([
        ['c', 'Speaker 1'],
        ['d', 'Speaker 2'],
      ]),
    );
    // A neighbour is labelled for its overlap with the changed one, and x,
    // which overlaps only y, is left alone.
    const chain = [seg('x', 0, 2), seg('y', 1, 4), seg('z', 3, 5)];
    expect([...placeholderSpeakers(chain, ['z']).keys()].sort()).toEqual(['y', 'z']);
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
