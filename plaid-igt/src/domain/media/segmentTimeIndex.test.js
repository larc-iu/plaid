import { describe, it, expect } from 'vitest';
import { segmentTimeIndex } from './segmentTimeIndex.js';

const seg = (id, timeBegin, timeEnd, speaker) => ({
  id,
  metadata: { timeBegin, timeEnd, ...(speaker ? { speaker } : {}) },
});

// The plain answer, every segment checked: what the index must agree with.
const plain = (tokens, begin, end, pred) =>
  tokens.some(
    (t) =>
      (t.metadata.timeBegin ?? 0) < end &&
      (t.metadata.timeEnd ?? t.metadata.timeBegin ?? 0) > begin &&
      (!pred || pred(t)),
  );

describe('segmentTimeIndex', () => {
  const tokens = [seg('c', 5, 6), seg('a', 0, 1), seg('long', 2, 20), seg('b', 1, 2)];
  const index = segmentTimeIndex(tokens);

  it('finds a segment that overlaps a stretch, ends excluded', () => {
    expect(index.some(0.5, 0.7)).toBe(true);
    expect(index.some(1, 1.5)).toBe(true);
    // Touching ends is no overlap.
    expect(segmentTimeIndex([seg('a', 0, 1)]).some(1, 2)).toBe(false);
    expect(segmentTimeIndex([seg('a', 1, 2)]).some(0, 1)).toBe(false);
  });

  it('finds a long segment that started well before the stretch', () => {
    expect(index.some(15, 16)).toBe(true);
    expect(index.some(20, 21)).toBe(false);
  });

  it('asks the predicate of each overlapping segment', () => {
    expect(index.some(5.2, 5.4, (t) => t.id === 'long')).toBe(true);
    expect(index.some(5.2, 5.4, (t) => t.id === 'a')).toBe(false);
  });

  it('agrees with checking every segment, on many random documents', () => {
    let seed = 7;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let round = 0; round < 200; round++) {
      const many = Array.from({ length: 1 + Math.floor(rand() * 30) }, (_, i) => {
        const b = rand() * 100;
        return seg(`s${i}`, b, b + rand() * (rand() < 0.1 ? 40 : 3), rand() < 0.5 ? 'A' : null);
      });
      const idx = segmentTimeIndex(many);
      for (let q = 0; q < 30; q++) {
        const b = rand() * 110 - 5;
        const e = b + rand() * 5;
        const pred = q % 2 ? (t) => !t.metadata.speaker : null;
        expect(idx.some(b, e, pred)).toBe(plain(many, b, e, pred));
      }
    }
  });

  it('has nothing for no segments', () => {
    expect(segmentTimeIndex([]).some(0, 10)).toBe(false);
    expect(segmentTimeIndex(null).some(0, 10)).toBe(false);
  });
});
