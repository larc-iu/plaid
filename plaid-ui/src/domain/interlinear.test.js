import { describe, expect, it } from 'vitest';
import {
  igtGlossLayers,
  igtLines,
  linkedEntries,
  readProjectVocabularies,
  vocabEntryTypes,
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

describe('declaredOnly', () => {
  it('keeps only the layers that declare a scope, and leaves the default reading alone', () => {
    const script = { id: 'notes', config: { script: { x: true } }, spans: [] };
    const layers = (opts) =>
      igtGlossLayers(
        null,
        { spanLayers: [wordGloss, script] },
        { spanLayers: [glossFr] },
        'ud',
        opts,
      ).map((g) => g.layer.id);
    expect(layers()).toEqual(['wg', 'notes', 'g-fr']);
    expect(layers({ declaredOnly: true })).toEqual(['wg']);
  });
});

describe('keepEmpty', () => {
  it('keeps the empty lines, marked, so a reader can decide over several sentences', () => {
    const { lines } = igtLines(words, [], igtGlossLayers(null, null, { spanLayers: [empty] }), {
      keepEmpty: true,
    });
    expect(lines.map((l) => [l.key, l.empty])).toEqual([
      ['forms', true],
      ['pos', true],
    ]);
  });
});

describe('the morph types of linked morphemes', () => {
  it('gives each entry its own type, else its headword’s', () => {
    const types = vocabEntryTypes([
      {
        items: [
          { id: 'ni', metadata: { morphType: 'enclitic' } },
          { id: 'ni.1', metadata: { parent: 'ni' } },
          { id: 'dog', metadata: {} },
        ],
      },
    ]);
    expect([...types]).toEqual([
      ['ni', 'enclitic'],
      ['ni.1', 'enclitic'],
    ]);
  });

  it('reads the entry only from a link over one token', () => {
    const entryOf = linkedEntries([
      {
        vocabLinks: [
          { tokens: ['m1'], vocabItem: { id: 'ni' } },
          { tokens: ['m2', 'm3'], vocabItem: { id: 'mwe' } },
        ],
      },
    ]);
    expect([...entryOf]).toEqual([['m1', 'ni']]);
  });

  it('reads every vocabulary the project lists, with its items, and leaves out one it cannot', async () => {
    const asked = [];
    const client = {
      vocabLayers: {
        get: async (id, items) => {
          asked.push([id, items]);
          if (id === 'bad') throw new Error('gone');
          return { id, items: [] };
        },
      },
    };
    const warn = console.warn;
    console.warn = () => {};
    const read = await readProjectVocabularies(client, { vocabs: [{ id: 'v1' }, { id: 'bad' }] });
    console.warn = warn;
    expect(read.map((v) => v.id)).toEqual(['v1']);
    expect(asked).toEqual([
      ['v1', true],
      ['bad', true],
    ]);
    expect(await readProjectVocabularies(client, {})).toBeNull();
  });
});

// A morpheme in several pieces (pieces.js) stands in the line once for each,
// its values under every piece, as Plaid IGT draws it.
describe('a morpheme in several pieces', () => {
  it('is laid out as it is said, in the forms, the values and the joints', () => {
    const slice = () => 'gesagt';
    const words = [{ id: 'w', begin: 0, end: 6, text: 'gesagt' }];
    const token = (id, precedence, metadata) => ({ id, begin: 0, end: 6, precedence, metadata });
    const morphemes = [
      token('m1', 1, { form: 'ge_t', pieceGaps: [1], morphType: 'proclitic' }),
      token('m2', 2, { form: 'sag' }),
    ].map((m) => readMorpheme(m, slice));
    const layer = {
      id: 'g',
      spans: [
        { id: 's1', tokens: ['m1'], value: 'PTCP' },
        { id: 's2', tokens: ['m2'], value: 'say' },
      ],
    };
    const { lines, joiners } = igtLines(words, morphemes, [{ scope: 'morpheme', layer }]);
    expect(lines.map((l) => l.perWord)).toEqual([[['ge', 'sag', 't']], [['PTCP', 'say', 'PTCP']]]);
    // Inside the morpheme its type says nothing.
    expect(joiners).toEqual([['', '-', '-']]);
  });
});
