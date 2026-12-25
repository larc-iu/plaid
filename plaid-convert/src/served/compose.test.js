import { describe, expect, it } from 'vitest';
import { composeText } from '../client/codepoint.js';
import { composeData } from './compose.js';

// Cases from plaid-core's `plaid.util.canonical` tests and its docstrings.
describe('composeText', () => {
  it('returns a composed text as it is', () => {
    const { text, at } = composeText('caf\u00e9');
    expect(text).toBe('caf\u00e9');
    expect(at(2)).toBe(2);
  });

  it('composes a letter and its mark, an edge between them moving past both', () => {
    const { text, at } = composeText('cafe\u0301 x');
    expect(text).toBe('caf\u00e9 x');
    expect([at(3), at(4), at(5), at(7)]).toEqual([3, 4, 4, 6]);
  });

  it('keeps a character a token edge falls inside decomposed', () => {
    expect(composeText('e\u0301 x', [1]).text).toBe('e\u0301 x');
    expect(composeText('e\u0301 xe\u0301', [1]).text).toBe('e\u0301 x\u00e9');
  });

  it('leaves out of a letter a mark that does not compose with it', () => {
    // e with a dot below and an acute: the dot composes (U+1EB9), the acute
    // stays a mark of its own, as no letter holds both.
    const { text } = composeText('e\u0323\u0301');
    expect(text).toBe('\u1eb9\u0301');
  });

  it('counts code points, not UTF-16 units, astral letters included', () => {
    const { text, at } = composeText('\u{1D538}e\u0301');
    expect(text).toBe('\u{1D538}\u00e9');
    expect(at(1)).toBe(1);
    expect(at(3)).toBe(2);
  });
});

describe('composeText on a long text', () => {
  it('composes 40,000 words cut at every edge, one character kept decomposed', () => {
    // "the\u0301quick" with a word ending before the mark, then "ab" words.
    const words = ['the\u0301quick', ...Array.from({ length: 40000 }, () => 'ab')];
    const s = words.join(' ');
    const cuts = [3];
    let at = 0;
    for (const w of words) {
      cuts.push(at, at + [...w].length);
      at += [...w].length + 1;
    }
    const { text, at: placed } = composeText(s, cuts);
    expect(text).toBe(s);
    expect(placed(at - 1)).toBe(at - 1);
  });
});

describe('composeData', () => {
  it('composes keys and values at every depth, but the raw keys at the top', () => {
    expect(composeData({ 'cafe\u0301': ['e\u0301'], body: 'e\u0301' }, new Set(['body']))).toEqual({
      'caf\u00e9': ['\u00e9'],
      body: 'e\u0301',
    });
  });

  it('drops a key that composes to one the map already has', () => {
    expect(composeData({ 'caf\u00e9': 1, 'cafe\u0301': 2 })).toEqual({ 'caf\u00e9': 1 });
  });
});
