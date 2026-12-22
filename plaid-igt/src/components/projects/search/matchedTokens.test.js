import { describe, expect, it } from 'vitest';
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
