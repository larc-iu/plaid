import { describe, it, expect } from 'vitest';
import { elanCounts, previewSentence, vocabularyPreview } from './preview.js';
import { groupAnalysis, planEntries } from '@/import/analysisVocabulary';

const DOC = {
  body: 'again fesan\nyai',
  sentences: [
    { begin: 0, end: 12, fields: { Translation: 'he takes it', Note: '' } },
    { begin: 12, end: 15, fields: {} },
  ],
  words: [
    {
      begin: 0,
      end: 5,
      sentenceIndex: 0,
      fields: { POS: 'v', 'orthog:IPA': 'aɡain' },
      morphemes: [
        { form: 'a', morphType: null, fields: { Gloss: '3' }, annotation: 'm1' },
        { form: 'gain', morphType: null, fields: { Gloss: 'take' }, annotation: 'm2' },
      ],
    },
    { begin: 6, end: 11, sentenceIndex: 0, fields: {}, morphemes: [] },
    { begin: 12, end: 15, sentenceIndex: 1, fields: {}, morphemes: [] },
  ],
};

describe('previewSentence', () => {
  it('lays a sentence out as the rows the Analyze tab will show', () => {
    expect(previewSentence(DOC, 0)).toEqual({
      text: 'again fesan',
      ann: null,
      words: ['again', 'fesan'],
      wordAnns: [null, null],
      rows: [
        { kind: 'orthography', name: 'orthog:IPA', label: 'IPA', cells: ['aɡain', ''] },
        { kind: 'word', name: 'POS', label: 'POS', cells: ['v', ''] },
        // The word nobody segmented reads as itself, as it will in the grid.
        {
          kind: 'morphemes',
          label: 'Morphemes',
          cells: ['a-gain', 'fesan'],
          pieces: [
            [
              { text: 'a', ann: 'm1', blank: false },
              { text: '-gain', ann: 'm2', blank: false },
            ],
            [],
          ],
        },
        {
          kind: 'morpheme',
          name: 'Gloss',
          label: 'Gloss',
          cells: ['3-take', ''],
          pieces: [
            [
              { text: '3', ann: 'm1', blank: false },
              { text: '-take', ann: 'm2', blank: false },
            ],
            [],
          ],
        },
      ],
      unanalyzed: [false, true],
      fields: [['Translation', 'he takes it']],
    });
  });

  it('draws no morpheme rows for a sentence nobody has segmented', () => {
    expect(previewSentence(DOC, 1)).toEqual({
      text: 'yai',
      ann: null,
      words: ['yai'],
      wordAnns: [null],
      rows: [],
      unanalyzed: [false],
      fields: [],
    });
  });

  it('joins a clitic with its own joint, and a formless sole morpheme reads as the word', () => {
    const doc = {
      body: 'perros los',
      sentences: [{ begin: 0, end: 10, fields: {} }],
      words: [
        {
          begin: 0,
          end: 6,
          sentenceIndex: 0,
          fields: {},
          morphemes: [
            { form: 'perro', morphType: null, fields: {} },
            { form: 's', morphType: 'enclitic', fields: {} },
          ],
        },
        {
          begin: 7,
          end: 10,
          sentenceIndex: 0,
          fields: {},
          morphemes: [{ form: null, morphType: null, fields: { Gloss: 'DET' } }],
        },
      ],
    };
    const rows = previewSentence(doc, 0).rows;
    expect(rows[0].cells).toEqual(['perro=s', 'los']);
    expect(rows[1].cells).toEqual(['', 'DET']);
  });

  it('is null past the last sentence', () => {
    expect(previewSentence(DOC, 2)).toBeNull();
    expect(previewSentence(null)).toBeNull();
  });
});

describe('elanCounts', () => {
  it('says the batch in one line, and leaves out what there is none of', () => {
    const stats = { sentences: 1, words: 4, morphemes: 2, alignments: 0, speakers: [] };
    expect(elanCounts({ documents: [{}], stats })).toBe(
      '1 document · 1 sentence · 4 words · 2 morphemes',
    );
    expect(
      elanCounts({ documents: [{}, {}], stats: { ...stats, alignments: 3, speakers: ['AH'] } }),
    ).toBe(
      '2 documents · 1 sentence · 4 words · 2 morphemes · 3 time-aligned segments · speakers: AH',
    );
    expect(elanCounts(null)).toBe('');
  });

  it('counts the words made from the sentences’ text with those of the tiers', () => {
    const stats = {
      sentences: 2,
      words: 1,
      wordsFromText: 3,
      morphemes: 0,
      alignments: 0,
      speakers: [],
    };
    expect(elanCounts({ documents: [{}], stats })).toBe('1 document · 2 sentences · 4 words');
  });
});

describe('vocabularyPreview', () => {
  // One document of words, each `[form, gloss, morphType?, ps?]` a morpheme.
  const docOf = (morphemes) => ({
    body: morphemes.map(([f]) => f).join(' '),
    words: morphemes.map(([form, gloss, morphType = null, ps]) => ({
      begin: 0,
      end: 0,
      morphemes: [{ form, morphType, fields: { Gloss: gloss, ...(ps ? { ps } : {}) } }],
    })),
  });
  const opts = {
    glossFields: ['Gloss'],
    glossKey: 'gloss',
    entryFields: [{ name: 'ps', key: 'ps' }],
  };

  it('lists the entries the plan makes, in its order, with uses, values and the vocabulary page’s numbers', () => {
    const existing = [
      { id: 'e-ka', form: 'ka', metadata: { gloss: 'and' } },
      { id: 'e-dog', form: 'perro', metadata: { gloss: 'dog' } },
    ];
    const groups = groupAnalysis(
      [
        docOf([
          ['perro', 'dog'],
          ['ka', 'see', null, 'v'],
          ['-s', 'PL', 'suffix'],
          ['perro', 'dog'],
          ['-s', 'PL', 'suffix'],
          ['ka', 'see', null, 'v'],
        ]),
      ],
      { ...opts, existing },
    );
    const p = vocabularyPreview(groups, { glossKey: 'gloss', existing });
    // The plan's own entries, in the order it makes them.
    const { items } = planEntries(groups, { glossKey: 'gloss', mint: () => 'x' });
    expect(p.made.map((e) => e.form)).toEqual(items.map((it) => it.form));
    expect(p.made).toEqual([
      {
        id: 'new:1',
        form: '-s',
        number: '',
        gloss: 'PL',
        values: [['morphType', 'suffix']],
        uses: 2,
      },
      // A second ka beside the one there: told apart as the page tells them.
      { id: 'new:2', form: 'ka', number: '2', gloss: 'see', values: [['ps', 'v']], uses: 2 },
    ]);
    expect(p.linked).toEqual([{ id: 'e-dog', form: 'perro', number: '', gloss: 'dog', uses: 2 }]);
    expect(p).toMatchObject({ moreMade: 0, moreLinked: 0 });
  });

  it('holds the first 50 and counts the rest, in time for a large import', () => {
    const many = Array.from({ length: 20_000 }, (_, i) => [`w${i % 5000}`, `g${i % 5000}`]);
    const existing = Array.from({ length: 30 }, (_, i) => ({
      id: `e${i}`,
      form: `w${i}`,
      metadata: { gloss: `g${i}` },
    }));
    const started = performance.now();
    const groups = groupAnalysis([docOf(many)], { ...opts, existing });
    const p = vocabularyPreview(groups, { glossKey: 'gloss', existing });
    expect(performance.now() - started).toBeLessThan(2000);
    expect(p.made).toHaveLength(50);
    expect(p.moreMade).toBe(4920);
    expect(p.linked).toHaveLength(10);
    expect(p.moreLinked).toBe(20);
    expect(p.linked[0]).toMatchObject({ id: 'e0', uses: 4 });
  });

  it('is empty with no groups', () => {
    expect(vocabularyPreview([], { glossKey: 'gloss' })).toEqual({
      made: [],
      moreMade: 0,
      linked: [],
      moreLinked: 0,
    });
  });
});
