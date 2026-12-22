import { describe, it, expect } from 'vitest';
import { lostValues, placeIn, stepFrom } from './lostValues.js';

const o = (file, ann, why, to = null) => ({ file, ann, why, to });
const st = (...names) => ({ files: names.map((fileName) => ({ fileName })) });

describe('lostValues', () => {
  it('lists the values of assigned tiers not imported, pattern by pattern', () => {
    const outcomes = [
      o('a', '1', null, 'word'),
      o('a', '2', 'noUnit'),
      o('a', '3', 'leftOut'),
      o('a', '4', 'empty'),
      o('a', '5', 'sameAsWord'),
      o('a', '6', 'notChosen'),
      o('b', '7', 'over'),
      o('c', '8', 'tooLong'),
      o('c', '9', 'otherSpeaker'),
      o('c', '10', 'notAType'),
    ];
    const lost = lostValues([st('a', 'c'), st('b')], outcomes);
    expect(lost.map((x) => x.ann)).toEqual(['2', '8', '9', '10', '7']);
  });
});

describe('stepFrom', () => {
  const lost = [o('a', '1'), o('a', '2'), o('b', '1')];
  const at = (i) => ({ ...lost[i], i });

  it('starts at either end and goes round', () => {
    expect(stepFrom(lost, null, 1)).toBe(0);
    expect(stepFrom(lost, null, -1)).toBe(2);
    expect(stepFrom(lost, at(2), 1)).toBe(0);
    expect(stepFrom(lost, at(0), -1)).toBe(2);
    expect(stepFrom([lost[0]], at(0), 1)).toBe(0);
    expect(placeIn(lost, { file: 'b', ann: '1' })).toBe(2);
    expect(placeIn(lost, null)).toBe(-1);
  });

  it('goes on from the place of a value a setting has taken out', () => {
    const gone = { file: 'a', ann: 'x', i: 1 };
    expect(stepFrom(lost, gone, 1)).toBe(1);
    expect(stepFrom(lost, gone, -1)).toBe(0);
    expect(stepFrom(lost, { ...gone, i: 7 }, 1)).toBe(1);
  });
});
