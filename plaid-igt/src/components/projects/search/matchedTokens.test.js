import { describe, expect, it } from 'vitest';
import { ENTRY } from '@/domain/linkedEntries.js';
import { compileSearch } from '@/search/index.js';
import { askedOf, matchedIn } from './matchedTokens.js';

const named = (unit, name) => ({ [unit]: { fields: [{ id: name, name }] } });
const sentence = {
  id: 's',
  tokens: [
    { id: 'w1', morphemes: [{ id: 'm1' }] },
    { id: 'w2', morphemes: [] },
    { id: 'w3', morphemes: [] },
  ],
};
const found = (plan, results) =>
  [...matchedIn(sentence, askedOf(plan, results))].map(([id, fields]) => [id, [...fields]]);

describe('the tokens a search found in a sentence', () => {
  it('are those of its results, in reading order, with the fields asked of each', () => {
    const plan = { shows: [named('w', 'POS'), named('m', 'Gloss')] };
    expect(found(plan, [['w3', 'm1']])).toEqual([
      ['m1', ['Gloss']],
      ['w3', ['POS']],
    ]);
  });

  it('have the fields of every place they matched in', () => {
    const plan = { shows: [named('w', 'POS'), named('w', 'Tone')] };
    const results = [
      ['w1', 'w2'],
      ['w2', 'w3'],
    ];
    expect(found(plan, results)).toEqual([
      ['w1', ['POS']],
      ['w2', ['Tone', 'POS']],
      ['w3', ['Tone']],
    ]);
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
  const marks = (pattern, ids) => {
    const plan = compileSearch(pattern, target);
    return Object.fromEntries(
      [...matchedIn(linked, askedOf(plan, [ids]))].map(([id, set]) => [id, [...set]]),
    );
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
    expect(marks('w[POS]', ['w1'])).toEqual({ w1: ['POS'] });
    expect(marks('w[]', ['w1'])).toEqual({ w1: [] });
  });
});
