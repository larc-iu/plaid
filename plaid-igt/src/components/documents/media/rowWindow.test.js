import { describe, it, expect } from 'vitest';
import { offsetsOf, indexAt, windowOf, planOf, gapHeight } from './rowWindow.js';

describe('rowWindow', () => {
  const offsets = offsetsOf([10, 20, 30, 40]);

  it('places each row after the ones before it', () => {
    expect([...offsets]).toEqual([0, 10, 30, 60, 100]);
    expect([...offsetsOf([])]).toEqual([0]);
  });

  it('finds the row at a height, clamped to the rows there are', () => {
    expect(indexAt(offsets, -5)).toBe(0);
    expect(indexAt(offsets, 0)).toBe(0);
    expect(indexAt(offsets, 9.9)).toBe(0);
    expect(indexAt(offsets, 10)).toBe(1);
    expect(indexAt(offsets, 59)).toBe(2);
    expect(indexAt(offsets, 60)).toBe(3);
    expect(indexAt(offsets, 1000)).toBe(3);
    expect(indexAt(offsetsOf([]), 0)).toBe(-1);
  });

  it('takes the rows in view and the overscan either side', () => {
    expect(windowOf(offsets, 0, 15, 0)).toEqual({ start: 0, end: 2 });
    expect(windowOf(offsets, 30, 10, 0)).toEqual({ start: 2, end: 3 });
    expect(windowOf(offsets, 30, 10, 15)).toEqual({ start: 1, end: 3 });
    expect(windowOf(offsets, 30, 10, 31)).toEqual({ start: 0, end: 4 });
    expect(windowOf(offsets, 500, 10, 0)).toEqual({ start: 3, end: 4 });
    expect(windowOf(offsetsOf([]), 0, 100, 0)).toEqual({ start: 0, end: 0 });
  });

  it('keeps a window bounded however many rows there are', () => {
    const many = offsetsOf(new Array(5000).fill(48));
    const w = windowOf(many, 48 * 2500, 700, 480);
    expect(w.end - w.start).toBeLessThan(40);
    expect(w.start).toBeLessThanOrEqual(2500);
    expect(w.end).toBeGreaterThan(2500 + 700 / 48);
  });

  it('draws the window and the pinned rows in order, with gaps for the rest', () => {
    expect(planOf(10, 4, 6)).toEqual([
      { gap: [0, 4] },
      { index: 4 },
      { index: 5 },
      { gap: [6, 10] },
    ]);
    expect(planOf(10, 4, 6, [1, 5, 9, 42, -1])).toEqual([
      { gap: [0, 1] },
      { index: 1 },
      { gap: [2, 4] },
      { index: 4 },
      { index: 5 },
      { gap: [6, 9] },
      { index: 9 },
    ]);
    expect(planOf(3, 0, 3)).toEqual([{ index: 0 }, { index: 1 }, { index: 2 }]);
    expect(planOf(0, 0, 0)).toEqual([]);
  });

  it('makes a gap as tall as its rows, less the gap the list adds after it', () => {
    expect(gapHeight(offsets, 1, 3, 4)).toBe(46);
    expect(gapHeight(offsets, 2, 2, 4)).toBe(0);
  });
});
