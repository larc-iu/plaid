import { describe, expect, it } from 'vitest';
import { ENTRY } from '@/domain/linkedEntries.js';
import { compileSearch } from '@/search/index.js';
import { matchesOf } from './matchedTokens.js';

const element = (...names) => ({ fields: names.map((name) => ({ id: name, name })) });
const sentence = {
  id: 's',
  tokens: [
    { id: 'w1', morphemes: [{ id: 'm1' }] },
    { id: 'w2', morphemes: [] },
    { id: 'w3', morphemes: [] },
  ],
};
const elements = [element('POS'), element('Gloss'), element('POS', 'Tone')];
// `matched` is what the pattern matched, by token id.
const matchesWith = (matched, results) => {
  const plan = { elements, matcher: () => () => new Map(Object.entries(matched)) };
  return matchesOf(plan, { raw: {} }, results)(sentence);
};

describe('what a search matched in a sentence', () => {
  it('is in reading order, with the elements and the fields they name', () => {
    const { hits, matched } = matchesWith({ w3: new Set([2, 0]), m1: new Set([1]) }, [['w3']]);
    expect(hits).toBe(1);
    expect([...matched].map(([id, m]) => [id, m.elements, Object.fromEntries(m.fields)])).toEqual([
      ['m1', [1], { Gloss: [1] }],
      ['w3', [0, 2], { POS: [0, 2], Tone: [2] }],
    ]);
  });

  it('counts the tokens the results name, each once, whether marked or not', () => {
    const { hits, matched } = matchesWith({}, [
      ['w1', 'w2'],
      ['w2', 'w3'],
    ]);
    expect(hits).toBe(3);
    expect(matched.size).toBe(0);
  });

  it('is nothing in a sentence with no result in it', () => {
    expect(matchesWith({ w1: new Set([0]) }, [['elsewhere']])).toBe(null);
  });
});

describe('the entries a search asked for', () => {
  // w1 has an entry of its own and is in an expression with w2, m1 has ka.
  const linked = {
    id: 's',
    tokens: [
      {
        id: 'w1',
        vocabItem: { id: 'E1', form: 'ka' },
        morphemes: [{ id: 'm1', vocabItem: { id: 'E1', form: 'ka' } }],
      },
      { id: 'w2', morphemes: [{ id: 'm2' }] },
    ],
    mwes: [{ item: { id: 'E9', form: 'ka ba' }, vocabId: 'A', memberTokenIds: ['w1', 'w2'] }],
  };
  const target = {
    projectId: 'p',
    layers: { s: 'S', w: 'W', m: 'M' },
    lexicon: true,
    fields: { s: [], w: [{ id: 'pos', name: 'POS' }], m: [] },
    entries: [{ id: 'E1' }, { id: 'E9' }],
  };
  // The first element of the pattern matched the tokens.
  const marks = (pattern, ids) => {
    const { elements } = compileSearch(pattern, target);
    const plan = { elements, matcher: () => () => new Map(ids.map((id) => [id, new Set([0])])) };
    const { matched } = matchesOf(plan, { raw: {} }, [ids])(linked);
    return Object.fromEntries([...matched].map(([id, m]) => [id, [...m.entries.keys()]]));
  };

  it('are the ones its test holds of, by id, spelling or regex', () => {
    expect(marks('w[entry.id="E9"]', ['w1'])).toEqual({ w1: ['E9'] });
    // The spelling before an id is no test.
    expect(marks('w[entry="ka" & entry.id="E9"]', ['w1'])).toEqual({ w1: ['E9'] });
    expect(marks('w[entry="ka"]', ['w1'])).toEqual({ w1: ['E1'] });
    expect(marks('w[entry=/ba$/]', ['w1'])).toEqual({ w1: ['E9'] });
    expect(marks('w[entry="ka" | entry="ka ba"]', ['w1'])).toEqual({ w1: ['E1', 'E9'] });
    expect(marks('m[entry="ka"]', ['m1'])).toEqual({ m1: ['E1'] });
  });

  it('are all of them where no test tells which', () => {
    expect(marks('w[entry]', ['w1'])).toEqual({ w1: ['E1', 'E9', ENTRY] });
    expect(marks('w[entry!="x"]', ['w2'])).toEqual({ w2: ['E9', ENTRY] });
    expect(marks('m[!entry]', ['m2'])).toEqual({ m2: [ENTRY] });
  });

  it('are none when it asked for something else', () => {
    expect(marks('w[POS]', ['w1'])).toEqual({ w1: [] });
    expect(marks('w[]', ['w1'])).toEqual({ w1: [] });
  });
});
