// Which unit a value belongs to, decided in one place (schema.js
// placeAmong): the owner's rules A, M and N of 2026-12-20, in order.
import { describe, expect, it } from 'vitest';
import { OUTSIDE, OVER, placeAmong, unitsOf } from './schema.js';

const tier = (id, participant, spans) => ({
  id,
  participant,
  annotations: spans.map(([beginMs, endMs, value = 'x']) => ({ beginMs, endMs, value })),
});
const at = (beginMs, endMs) => ({ beginMs, endMs });
const where = (p) => (p.span ? [p.id, p.span.beginMs, p.span.endMs] : p);

describe('placeAmong', () => {
  it('puts a value on a unit’s very times on that unit, its own speaker’s first, else any speaker’s', () => {
    const place = placeAmong([
      tier('ref@A', 'A', [[0, 4000]]),
      tier('ref@B', 'B', [
        [0, 4000],
        [1000, 1200, '<p:>'],
      ]),
    ]);
    expect(where(place(at(0, 4000), 'A'))).toEqual(['ref@A', 0, 4000]);
    expect(where(place(at(0, 4000), 'B'))).toEqual(['ref@B', 0, 4000]);
    // R9-H2: a speaker with no tier at the level (svan's "NG-LBK-"): its
    // translation on a sentence's very times is that sentence's, though it
    // holds the midpoint of another speaker's pause too.
    expect(where(place(at(0, 4000), 'C'))).toEqual(['ref@A', 0, 4000]);
  });

  it('puts in none a value over two or more units, its own speaker’s where it has a tier, else all (rule A)', () => {
    const place = placeAmong([
      tier('ref@A', 'A', [
        [0, 2000],
        [2000, 4000],
      ]),
      tier('ref@B', 'B', [[0, 6000]]),
    ]);
    expect(place(at(500, 3500), 'A')).toBe(OVER);
    // B's units alone: one midpoint, so B's sentence.
    expect(where(place(at(500, 3500), 'B'))).toEqual(['ref@B', 0, 6000]);
    // No tier of C: every unit counted.
    expect(place(at(500, 3500), 'C')).toBe(OVER);
    expect(place(at(7000, 8000), 'A')).toBe(OUTSIDE);
  });

  it('puts a value in its own speaker’s unit holding its midpoint, else the shortest, the earliest on a tie (rule M)', () => {
    const place = placeAmong([
      tier('ref@A', 'A', [[0, 4000]]),
      tier('ref@B', 'B', [[1000, 2000]]),
      tier('ref@C', 'C', [[1000, 2000]]),
    ]);
    expect(where(place(at(1400, 1600), 'A'))).toEqual(['ref@A', 0, 4000]);
    expect(where(place(at(1400, 1600), 'D'))).toEqual(['ref@B', 1000, 2000]);
    // A point by where it falls: on a boundary, in the interval ending there.
    expect(where(place(at(2000, 2000), 'A'))).toEqual(['ref@A', 0, 4000]);
  });

  it('takes its units as given, and unitsOf drops the empty ones but of a tier with no text or text from the words', () => {
    const A = tier('ref@A', 'A', [[0, 4000]]);
    const B = tier('ref@B', 'B', [
      [1500, 1600, ' '],
      [5000, 6000],
    ]);
    const blank = tier('blank', '', [[7000, 8000, '']]);
    expect(where(placeAmong([A, B])(at(1500, 1600), 'A'))).toEqual(['ref@B', 1500, 1600]);
    const place = placeAmong([A, B, blank].map((x) => unitsOf(x)));
    expect(where(place(at(1500, 1600), 'A'))).toEqual(['ref@A', 0, 4000]);
    expect(where(place(at(7100, 7200), 'A'))).toEqual(['blank', 7000, 8000]);
    // Text from the words: the empty one is a sentence too.
    expect(where(placeAmong([A, unitsOf(B, true)])(at(1500, 1600), 'A'))).toEqual([
      'ref@B',
      1500,
      1600,
    ]);
  });
});
