import { describe, it, expect } from 'vitest';
import { elanCounts, openingSentence, previewSentence } from './preview.js';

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
        { form: 'a', morphType: null, fields: { Gloss: '3' } },
        { form: 'gain', morphType: null, fields: { Gloss: 'take' } },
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
      words: ['again', 'fesan'],
      rows: [
        { kind: 'orthography', label: 'IPA', cells: ['aɡain', ''] },
        { kind: 'word', label: 'POS', cells: ['v', ''] },
        // The word nobody segmented reads as itself, as it will in the grid.
        { kind: 'morphemes', label: 'Morphemes', cells: ['a-gain', 'fesan'] },
        { kind: 'morpheme', label: 'Gloss', cells: ['3-take', ''] },
      ],
      unanalyzed: [false, true],
      fields: [['Translation', 'he takes it']],
    });
  });

  it('draws no morpheme rows for a sentence nobody has segmented', () => {
    expect(previewSentence(DOC, 1)).toEqual({
      text: 'yai',
      words: ['yai'],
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

  it('counts only the documents written, an earlier import’s kept file left out', () => {
    const doc = (id, words) => ({
      id,
      sentences: [{}],
      words: Array.from({ length: words }, () => ({ morphemes: [{}, {}] })),
      alignments: [{}],
    });
    const build = {
      documents: [doc('a.eaf', 3), doc('b.eaf', 4)],
      stats: { sentences: 2, words: 7, morphemes: 14, alignments: 2, speakers: [] },
    };
    expect(elanCounts(build, new Set(['a.eaf']))).toBe(
      '1 document · 1 sentence · 4 words · 8 morphemes · 1 time-aligned segment',
    );
  });
});

describe('openingSentence', () => {
  const doc = (counts) => ({
    sentences: counts.map(() => ({})),
    words: counts.flatMap((n, i) => Array.from({ length: n }, () => ({ sentenceIndex: i }))),
  });
  it('is the first sentence of three words or more, a pause alone passed over', () => {
    expect(openingSentence(doc([1, 1, 4, 5]))).toBe(2);
    expect(openingSentence(doc([3, 1]))).toBe(0);
  });
  it('is the one with the most words when none has three, the first of equals', () => {
    expect(openingSentence(doc([1, 2, 0, 2]))).toBe(1);
    expect(openingSentence(doc([]))).toBe(0);
    expect(openingSentence(null)).toBe(0);
  });
});
