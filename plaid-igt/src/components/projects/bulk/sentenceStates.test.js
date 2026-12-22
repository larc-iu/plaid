import { describe, it, expect } from 'vitest';
import { IgtDocument } from '../../../domain/IgtDocument.js';
import { buildRawDoc, makeFakeClient } from '../../../domain/test-helpers.js';
import { sentenceStates } from './sentenceStates.js';

// Which sentences of a document read as they did at a preview: the matches in
// those are still the pattern's, and no other is written.

const build = (edit = () => {}) => {
  const raw = buildRawDoc({
    body: 'the cat sat on',
    sentences: [
      { id: 's-1', begin: 0, end: 8 },
      { id: 's-2', begin: 8, end: 14 },
    ],
    words: [
      { id: 'w-1', begin: 0, end: 3 },
      { id: 'w-2', begin: 4, end: 7 },
      { id: 'w-3', begin: 8, end: 11 },
      { id: 'w-4', begin: 12, end: 14 },
    ],
  });
  const [sentences, words, morphemes] = raw.textLayers[0].tokenLayers;
  words.spanLayers[0].spans = [
    { id: 'p-1', tokens: ['w-1'], value: 'DET' },
    { id: 'p-3', tokens: ['w-3'], value: 'V' },
  ];
  morphemes.spanLayers[0].spans = [{ id: 'g-3', tokens: ['m-3'], value: 'sit' }];
  morphemes.vocabs = [
    { id: 'v', name: 'Lexicon', vocabLinks: [{ id: 'l-3', tokens: ['m-3'], vocabItem: 'i1' }] },
  ];
  edit({ raw, text: raw.textLayers[0].text, sentences, words, morphemes });
  return new IgtDocument({ raw, client: makeFakeClient() });
};
const READS = { layers: new Set(['wsl-0']), document: false };
const changed = (edit, reads = READS) => {
  const was = sentenceStates(build(), reads);
  const is = sentenceStates(build(edit), reads);
  return ['s-1', 's-2'].filter((id) => was.get(id) !== is.get(id));
};

describe('sentenceStates', () => {
  it('is the same for a document read twice, in whatever order its rows come', () => {
    expect(changed(() => {})).toEqual([]);
    expect(
      changed(({ words, morphemes }) => {
        words.tokens.reverse();
        morphemes.tokens.reverse();
        words.spanLayers[0].spans.reverse();
      }),
    ).toEqual([]);
  });

  it.each([
    [
      'a value of a field the pattern reads',
      ({ words }) => (words.spanLayers[0].spans[1].value = 'N'),
    ],
    ['a value removed', ({ words }) => words.spanLayers[0].spans.pop()],
    [
      'the origin of a value',
      ({ words }) => (words.spanLayers[0].spans[1].metadata = { prov: 'x' }),
    ],
    ['a morpheme form', ({ morphemes }) => (morphemes.tokens[2].metadata = { form: 'sa' })],
    ['a morpheme deleted', ({ morphemes }) => morphemes.tokens.splice(3, 1)],
    ['a link', ({ morphemes }) => (morphemes.vocabs[0].vocabLinks[0].vocabItem = 'i2')],
    ['a word’s spelling', ({ text }) => (text.body = 'the cat zat on')],
  ])('differs in the one sentence for %s', (_, edit) => {
    expect(changed(edit)).toEqual(['s-2']);
  });

  it('leaves out a field the pattern does not read', () => {
    expect(changed(({ morphemes }) => (morphemes.spanLayers[0].spans[0].value = 'sat'))).toEqual(
      [],
    );
  });

  it('keeps a sentence that only moved', () => {
    const later = ({ text, sentences, words, morphemes }) => {
      text.body = 'thee cat sat on';
      for (const x of [...sentences.tokens, ...words.tokens, ...morphemes.tokens]) {
        if (x.begin > 0) x.begin += 1;
        x.end += 1;
      }
    };
    expect(changed(later)).toEqual(['s-1']);
  });

  it('counts the document’s name only for a pattern that reads the document', () => {
    const rename = ({ raw }) => (raw.name = 'Other');
    expect(changed(rename)).toEqual([]);
    expect(changed(rename, { ...READS, document: true })).toEqual(['s-1', 's-2']);
  });
});
