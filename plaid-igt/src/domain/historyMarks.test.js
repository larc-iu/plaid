import { describe, it, expect } from 'vitest';
import { buildRawDoc } from './test-helpers.js';
import { sentenceChanges } from './historyChanges.js';
import { historyMarks } from './historyMarks.js';

// Where a History entry's changes are marked in the grid: the names the grid
// gives its cells, and the sentences in order. The document after the entry is
// "the cat", two words with a morpheme each, unless a case says otherwise.

const docAfter = ({ spans = {}, ...opts } = {}) => {
  const raw = buildRawDoc(opts);
  for (const tkl of raw.textLayers[0].tokenLayers) {
    for (const sl of tkl.spanLayers) sl.spans = spans[sl.id] || [];
  }
  return raw;
};
const marksOf = (raw, rows, vocabularies = {}) =>
  historyMarks(sentenceChanges({ raw, vocabularies }, rows).sentences);
const token = (id, layer, begin, end, more = {}) => ({
  kind: 'token',
  id,
  layer,
  text: 'text-1',
  before: { id, begin, end, ...more },
});

describe('historyMarks', () => {
  it('names the cell of a changed gloss, and of one the entry took away', () => {
    const made = { id: 'sp1', value: 'DEF', tokens: ['m-1'], metadata: {} };
    const gone = { id: 'sp2', value: 'cat', tokens: ['m-2'], metadata: {} };
    const marks = marksOf(docAfter({ spans: { 'msl-0': [made] } }), [
      { kind: 'span', id: 'sp1', layer: 'msl-0', after: made },
      { kind: 'span', id: 'sp2', layer: 'msl-0', before: gone },
    ]);
    expect([...marks.keys]).toEqual(['ma:m-1:Gloss', 'ma:m-2:Gloss']);
    expect(marks.steps).toEqual([{ id: 's-1', at: 0 }]);
    expect(marks.ids.has('s-1')).toBe(true);
  });

  it('names a morpheme’s form, a link by its token and an expression by its link', () => {
    const m1 = { id: 'm-1', begin: 0, end: 3, precedence: 1, metadata: { form: 'th' } };
    const link = (id, tokens) => ({
      id,
      vocabItem: { id: 'i1', layer: 'v1', form: 'the' },
      tokens,
      metadata: {},
    });
    const links = [link('l1', ['m-2']), link('l2', ['w-1']), link('l3', ['w-1', 'w-2'])];
    const marks = marksOf(
      docAfter({
        morphemes: [
          { text: 'text-1', ...m1 },
          { id: 'm-2', text: 'text-1', begin: 4, end: 7, precedence: 1, metadata: {} },
        ],
      }),
      [
        {
          kind: 'token',
          layer: 'morphL',
          text: 'text-1',
          id: 'm-1',
          before: { ...m1, metadata: {} },
          after: m1,
        },
        ...links.map((after) => ({ kind: 'vocab-link', id: after.id, document: 'doc-1', after })),
      ],
      {
        v1: {
          id: 'v1',
          name: 'L',
          items: [{ id: 'i1', form: 'the', metadata: {} }],
          vocabLinks: links,
        },
      },
    );
    expect([...marks.keys].sort()).toEqual(['link:m-2', 'link:w-1', 'mf:m-1', 'mwe:l3']);
  });

  it('marks a sentence that lost a word by its number alone', () => {
    const marks = marksOf(
      docAfter({
        words: [{ id: 'w-1', begin: 0, end: 3 }],
        morphemes: [],
      }),
      [token('w-2', 'wordL', 4, 7)],
    );
    expect(marks.steps).toEqual([{ id: 's-1', at: 0 }]);
  });

  it('marks the sentence before one the entry deleted, or the first', () => {
    const left = (begin, end) =>
      docAfter({
        body: 'ab cd',
        words: [{ id: 'w-1', begin, end }],
        sentences: [{ id: 's-1', begin, end }],
        morphemes: [],
      });
    const second = [token('s-2', 'sentL', 3, 5), token('w-2', 'wordL', 3, 5)];
    expect(marksOf(left(0, 2), second)).toEqual({
      keys: new Set(),
      ids: new Set(['s-1']),
      steps: [{ id: 's-1', at: 0 }],
    });
    const first = [token('s-0', 'sentL', 0, 2), token('w-0', 'wordL', 0, 2)];
    expect(marksOf(left(3, 5), first).steps).toEqual([{ id: 's-1', at: 0 }]);
  });
});
