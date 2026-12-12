import { describe, it, expect } from 'vitest';
import { tabTarget } from './timelineTab.js';

// A segment from 1 to 3 s, a proposal from 4 to 5 s, a segment from 6 to 8 s.
const rows = [
  { id: 'a', timeBegin: 1, timeEnd: 3 },
  { id: 'p', timeBegin: 4, timeEnd: 5 },
  { id: 'b', timeBegin: 6, timeEnd: 8 },
];
const ids = (r) => r?.id ?? null;

describe('tabTarget', () => {
  it('steps to the next box and the previous one, segments and proposals alike', () => {
    expect(ids(tabTarget(rows, 'a', 0, 1))).toBe('p');
    expect(ids(tabTarget(rows, 'p', 0, 1))).toBe('b');
    expect(ids(tabTarget(rows, 'b', 0, -1))).toBe('p');
    expect(ids(tabTarget(rows, 'p', 0, -1))).toBe('a');
  });

  it('leaves past the last box forward and past the first backward', () => {
    expect(tabTarget(rows, 'b', 0, 1)).toBeNull();
    expect(tabTarget(rows, 'a', 0, -1)).toBeNull();
  });

  it('with none selected, takes the box playback is in or the next after it', () => {
    expect(ids(tabTarget(rows, null, 0, 1))).toBe('a');
    expect(ids(tabTarget(rows, null, 2, 1))).toBe('a');
    expect(ids(tabTarget(rows, null, 3, 1))).toBe('p');
    expect(ids(tabTarget(rows, null, 5.5, 1))).toBe('b');
  });

  it('with none selected, Shift+Tab takes the box playback is in or the last before it', () => {
    expect(ids(tabTarget(rows, null, 9, -1))).toBe('b');
    expect(ids(tabTarget(rows, null, 7, -1))).toBe('b');
    expect(ids(tabTarget(rows, null, 6, -1))).toBe('p');
    expect(ids(tabTarget(rows, null, 3.5, -1))).toBe('a');
  });

  it('with nothing that way, takes the first or the last box', () => {
    expect(ids(tabTarget(rows, null, 9, 1))).toBe('a');
    expect(ids(tabTarget(rows, null, 0.5, -1))).toBe('b');
  });

  it('takes a selection that is no box as none', () => {
    expect(ids(tabTarget(rows, 'gone', 3, 1))).toBe('p');
  });

  it('has nothing with no boxes', () => {
    expect(tabTarget([], null, 0, 1)).toBeNull();
    expect(tabTarget([], 'a', 0, -1)).toBeNull();
  });
});
