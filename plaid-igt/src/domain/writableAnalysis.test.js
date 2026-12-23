import { describe, it, expect } from 'vitest';
import { writableAnalysis } from './analysisSuggest.js';

// What a suggested analysis may write: each gloss judged as its own cell
// reads it.
describe('writableAnalysis under a mixed tagset', () => {
  const tagset = { mode: 'mixed', delimiters: '.:>', values: [{ value: '3' }, { value: 'PST' }] };
  const doc = {
    layerInfo: {
      spanLayers: {
        word: [],
        morpheme: [{ name: 'Gloss', config: { igt: { tagset: 'Glosses' } } }],
      },
    },
    project: { config: { igt: { tagsets: { Glosses: tagset } } } },
    vocabularies: {},
  };
  const analysis = (gloss, morphType) => ({
    word: { vocabItemId: null, fields: {} },
    morphemes: [
      { form: 'go', morphType: 'stem', vocabItemId: null, fields: { Gloss: 'go' } },
      { form: 'x', morphType, vocabItemId: null, fields: { Gloss: gloss } },
    ],
  });
  const second = (a) => writableAnalysis(a, 'gox', doc).morphemes[1].fields;

  it('leaves out an affix gloss its cell refuses, and keeps the stem’s', () => {
    expect(second(analysis('sbj:3', 'suffix'))).toEqual({});
    expect(second(analysis('PST', 'suffix'))).toEqual({ Gloss: 'PST' });
    // On a word's only stem the same gloss may name the word.
    const alone = { word: {}, morphemes: analysis('sbj:3', 'stem').morphemes.slice(1) };
    expect(writableAnalysis(alone, 'x', doc).morphemes[0].fields).toEqual({ Gloss: 'sbj:3' });
    expect(writableAnalysis(analysis('sbj:3', 'suffix'), 'gox', doc).morphemes[0].fields).toEqual({
      Gloss: 'go',
    });
  });
});
