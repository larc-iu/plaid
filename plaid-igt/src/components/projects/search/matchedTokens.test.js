import { describe, expect, it } from 'vitest';
import { askedOf, matchedIn } from './matchedTokens.js';

const element = (unit, name) => ({ unit, fields: [{ id: name, name }] });
// A plan for a pattern of these elements side by side.
const planOf = (...elements) => ({
  elements,
  shows: elements.map((e) => ({ [e.unit]: e })),
  placed: elements.map((e, i) => ({ [e.unit]: i })),
});
const sentence = {
  id: 's',
  tokens: [
    { id: 'w1', morphemes: [{ id: 'm1' }] },
    { id: 'w2', morphemes: [] },
    { id: 'w3', morphemes: [] },
  ],
};
const found = (plan, results, marks) =>
  [...matchedIn(sentence, askedOf(plan, results, marks), plan)].map(([id, m]) => [
    id,
    m.elements,
    Object.fromEntries(m.fields),
  ]);

describe('the tokens a search matched in a sentence', () => {
  it('are in reading order, with the elements and the fields asked of each', () => {
    const plan = planOf(element('w', 'POS'), element('m', 'Gloss'));
    expect(found(plan, [['w3', 'm1']])).toEqual([
      ['m1', [1], { Gloss: [1] }],
      ['w3', [0], { POS: [0] }],
    ]);
  });

  it('have the elements of every place they matched in', () => {
    const plan = planOf(element('w', 'POS'), element('w', 'Tone'));
    const results = [
      ['w1', 'w2'],
      ['w2', 'w3'],
    ];
    expect(found(plan, results)).toEqual([
      ['w1', [0], { POS: [0] }],
      ['w2', [0, 1], { POS: [0], Tone: [1] }],
      ['w3', [1], { Tone: [1] }],
    ]);
  });

  it('are those marked too, in a sentence with a result', () => {
    const plan = {
      ...planOf(element('s', 'Translation')),
      elements: [element('s', 'Translation'), element('w', 'POS'), element('w', 'POS')],
    };
    const marks = new Map([['w2', new Set([2, 1])]]);
    expect(found(plan, [['s']], marks)).toEqual([
      ['s', [0], { Translation: [0] }],
      ['w2', [1, 2], { POS: [1, 2] }],
    ]);
    expect(found(plan, [], marks)).toEqual([]);
  });
});
