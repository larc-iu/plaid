import { describe, expect, it } from 'vitest';
import { columnUnits } from './columnUnits.js';

const word = (id) => ({ isToken: true, id });
const gap = (content) => ({ isToken: false, content });

describe('columnUnits', () => {
  it('keeps punctuation with the word before it, and what opens a sentence with its first', () => {
    const [a, b] = [word('a'), word('b')];
    const [open, comma, stop] = [gap('“'), gap(', '), gap('.')];
    expect(columnUnits([open, a, comma, b, gap(' '), stop])).toEqual([
      { token: a, before: [open], after: [comma] },
      { token: b, before: [], after: [stop] },
    ]);
  });

  it('is one unit for a sentence with no words', () => {
    expect(columnUnits([gap('...')])).toEqual([{ token: null, before: [gap('...')], after: [] }]);
    expect(columnUnits([])).toEqual([]);
  });
});
