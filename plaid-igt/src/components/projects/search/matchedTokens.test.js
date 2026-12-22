import { describe, expect, it } from 'vitest';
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
