import { describe, expect, it } from 'vitest';
import cases from '../../../plaid-client-js/test/fixtures/word-joins.json';
import { joinedWords, joinsOnSave, surplusLinks } from './wordJoins.js';

// Words marked |so|, sentences parted by /, as [begin, end) of the text.
const read = (marked) => {
  const words = [];
  const cuts = [0];
  let body = '';
  let open = null;
  for (const c of marked) {
    if (c === '|') {
      if (open === null) open = [...body].length;
      else {
        words.push({ id: `w${words.length}`, begin: open, end: [...body].length });
        open = null;
      }
    } else if (c === '/') cuts.push([...body].length);
    else body += c;
  }
  const sentences = cuts.map((begin, i) => ({ begin, end: cuts[i + 1] ?? [...body].length }));
  return { body, words, sentences };
};
const joined = (marked, gaps, ignored = null) => {
  const { body, words, sentences } = read(marked);
  return joinedWords(body, gaps, { words, sentences, ignored }).map((g) => g.map((w) => w.id));
};
const gap = (start, end, value = '') => ({ start, end, value });

describe('the words a save joins', () => {
  // The cases and what the core does with them, checked there by
  // plaid-core's word-joins-fixture-test.
  it('is what the core joins, on every shared case', () => {
    for (const c of cases) {
      const words = c.words.map(([begin, end], i) => ({ i, begin, end }));
      const sentences = c.sentences.map(([begin, end]) => ({ begin, end }));
      const got = joinedWords(c.body, c.gaps, { words, sentences, ignored: c.ignored });
      expect(
        got.map((g) => g.map((w) => w.i)),
        JSON.stringify(c),
      ).toEqual(c.joins);
    }
  });

  it('is the two words a space was deleted between', () => {
    expect(joined('|im| |er| |da|', [gap(2, 3)])).toEqual([['w0', 'w1']]);
    expect(joined('|piatl| |ak|', [gap(0, 8, 'piatlak')])).toEqual([['w0', 'w1']]);
    expect(joined('|a| |b| |c|', [gap(1, 2), gap(3, 4)])).toEqual([['w0', 'w1', 'w2']]);
  });

  it('is none for a space moved, whose letters go to the word they now touch', () => {
    expect(joined('|itr| |aem|', [gap(1, 1, ' '), gap(3, 4)])).toEqual([]);
    expect(joined('|ab| |cd|', [gap(2, 3), gap(4, 4, ' ')])).toEqual([]);
    // Both parts of the middle word have a neighbour.
    expect(joined('|x| |abc| |y|', [gap(1, 2), gap(3, 3, ' '), gap(5, 6)])).toEqual([['w1', 'w2']]);
  });

  it('counts code points, not UTF-16 units', () => {
    expect(joined('😀 |im| |er|', [gap(4, 5)])).toEqual([['w0', 'w1']]);
  });

  it('is none over a sentence boundary, at punctuation, or where the words touched', () => {
    expect(joined('|im| /|er|', [gap(2, 3)])).toEqual([]);
    expect(joined('|im| |,|', [gap(2, 3)])).toEqual([]);
    expect(joined('|im||er| |da|', [gap(4, 4, 'x')])).toEqual([]);
  });

  it('is none on a text whose layers do not set splitOnSpace', () => {
    const { body, words, sentences } = read('|im| |er|');
    const on = (config) =>
      joinsOnSave(body, [gap(2, 3)], {
        tokenLayers: [{ config }],
        wordLayer: { tokens: words },
        sentenceLayer: { tokens: sentences },
      }).length;
    expect(on({ plaid: { splitOnSpace: true } })).toBe(1);
    expect(on({})).toBe(0);
  });
});

it('one word keeps one of the links on its words alone', () => {
  const link = (...tokens) => ({ tokens });
  const words = [{ id: 'a' }, { id: 'b' }];
  expect(surplusLinks([link('a'), link('b'), link('b', 'c')], words)).toBe(1);
  expect(surplusLinks([link('a')], words)).toBe(0);
});
