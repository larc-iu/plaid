import { describe, expect, it } from 'vitest';
import {
  igtGlossLayers,
  igtLines,
  morphemeJoiners,
  morphemesPerWord,
  readMorpheme,
  valueByToken,
} from './interlinear.js';

// "dogs bark": dogs = dog -s, bark unsegmented. Morpheme tokens cover their
// whole word and carry their form in metadata.
const body = 'dogs bark';
const slice = (b, e) => body.slice(b, e);
const words = [
  { id: 'w1', begin: 0, end: 4, text: 'dogs' },
  { id: 'w2', begin: 5, end: 9, text: 'bark' },
];
const tokens = [
  { id: 'm2', begin: 0, end: 4, precedence: 2, metadata: { form: 's', morphType: 'suffix' } },
  { id: 'm1', begin: 0, end: 4, precedence: 1, metadata: { form: 'dog', morphType: 'stem' } },
];
const morphemes = tokens.map((t) => readMorpheme(t, slice));

const glossLayer = {
  id: 'g-en',
  name: 'Gloss',
  config: { igt: { scope: 'Morpheme', lang: 'eng' } },
  spans: [
    { tokens: ['m1'], value: 'dog' },
    { tokens: ['m2'], value: 'PL' },
  ],
};
const glossFr = {
  id: 'g-fr',
  name: 'Glose',
  config: { igt: { lang: 'fra' } },
  spans: [{ tokens: ['m1'], value: 'chien' }],
};
const wordGloss = {
  id: 'wg',
  name: 'Word gloss',
  config: { igt: { scope: 'Word' } },
  spans: [{ tokens: ['w2'], value: 'bark' }],
};
const empty = { id: 'pos', name: 'POS', config: { igt: { scope: 'Morpheme' } }, spans: [] };

describe('igtGlossLayers', () => {
  it('takes every layer on the three substrate layers but the reader’s own', () => {
    const own = { id: 'own', config: { ud: { lemma: true } }, spans: [] };
    const found = igtGlossLayers(
      { spanLayers: [{ id: 'tr', config: { igt: { sentenceRole: 'translation' } } }] },
      { spanLayers: [wordGloss, own] },
      { spanLayers: [glossLayer, glossFr] },
      'ud',
    );
    expect(found.map((g) => [g.layer.id, g.scope, g.lang, g.sentenceRole])).toEqual([
      ['tr', 'sentence', null, 'translation'],
      ['wg', 'word', null, null],
      ['g-en', 'morpheme', 'eng', null],
      ['g-fr', 'morpheme', 'fra', null],
    ]);
  });

  it('reads a declared scope over the layer it hangs off', () => {
    const declared = { id: 'x', config: { igt: { scope: 'Morpheme' } } };
    expect(igtGlossLayers(null, { spanLayers: [declared] }, null, 'umr')[0].scope).toBe('morpheme');
  });
});

describe('the morphemes of a word', () => {
  it('reads the form from metadata and orders by precedence', () => {
    const byWord = morphemesPerWord(words, morphemes);
    expect(byWord.map((ms) => ms.map((m) => m.text))).toEqual([['dog', 's'], []]);
  });

  it('reads the text under a morpheme with no stored form, and keeps an emptied one empty', () => {
    expect(readMorpheme({ id: 'a', begin: 5, end: 9 }, slice).text).toBe('bark');
    expect(readMorpheme({ id: 'a', begin: 5, end: 9, metadata: { form: '' } }, slice).text).toBe(
      '',
    );
  });

  it('joins a suffix with a hyphen', () => {
    expect(morphemeJoiners(morphemesPerWord(words, morphemes))).toEqual([['', '-'], []]);
  });

  it('takes the entry’s morph type when the morpheme names none', () => {
    const m = readMorpheme(
      { id: 'a', begin: 0, end: 4, metadata: { form: 'x' } },
      slice,
      'enclitic',
    );
    expect(m.morphType).toBe('enclitic');
  });
});

describe('igtLines', () => {
  it('lays word lines, then the forms, then the morpheme lines, under each word', () => {
    const { lines, joiners } = igtLines(
      words,
      morphemes,
      igtGlossLayers(null, { spanLayers: [wordGloss] }, { spanLayers: [glossLayer, glossFr] }),
    );
    expect(lines.map((l) => [l.kind, l.layer?.id ?? null, l.perWord])).toEqual([
      ['word', 'wg', [['_'], ['bark']]],
      ['forms', null, [['dog', 's'], ['bark']]],
      ['morpheme', 'g-en', [['dog', 'PL'], ['_']]],
      ['morpheme', 'g-fr', [['chien', '_'], ['_']]],
    ]);
    expect(lines[3].lang).toBe('fra');
    expect(joiners).toEqual([['', '-'], []]);
  });

  it('leaves out a line with nothing on it, and the forms when no morpheme has one', () => {
    const { lines } = igtLines(words, [], igtGlossLayers(null, null, { spanLayers: [empty] }));
    expect(lines).toEqual([]);
  });

  it('gives no line for no words', () => {
    expect(igtLines([], morphemes, []).lines).toEqual([]);
  });
});

describe('valueByToken', () => {
  it('joins two values on one token and keeps the read for the same spans', () => {
    const layer = {
      spans: [
        { tokens: ['t'], value: 'a' },
        { tokens: ['t'], value: 'b' },
        { tokens: ['t'], value: 'a' },
      ],
    };
    expect(valueByToken(layer)('t')).toBe('a | b');
    expect(valueByToken(layer)).toBe(valueByToken({ spans: layer.spans }));
    expect(valueByToken(layer)('none')).toBeNull();
  });
});
