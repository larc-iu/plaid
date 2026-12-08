// A built document as planned rows (planBuiltDocument, projectPlan.js), the
// behaviours the CLDF engine's tests pinned before it was a plan.
import { describe, expect, it } from 'vitest';
import { planBuiltDocument } from './projectPlan.js';

const counter = () => {
  let n = 0;
  return () => `id-${(n += 1)}`;
};

const TARGETS = {
  textLayerId: 'text',
  sentenceLayerId: 'sent',
  wordLayerId: 'word',
  morphemeLayerId: 'morph',
  alignmentLayerId: null,
  spanLayerByScopeName: new Map([
    ['Sentence:Translation', 'sl-translation'],
    ['Word:POS', 'sl-pos'],
    ['Morpheme:Gloss', 'sl-gloss'],
  ]),
};

const DOC = {
  body: 'perros corren',
  sentences: [{ begin: 0, end: 13, fields: { Translation: 'The dogs run' } }],
  words: [
    {
      begin: 0,
      end: 6,
      fields: { POS: 'NOUN', 'orthog:Translit': 'perros-t' },
      morphemes: [
        { form: 'perro', fields: { Gloss: 'dog' } },
        { form: 's', morphType: 'suffix', fields: { Gloss: 'PL' } },
      ],
    },
    // Never analysed: no morpheme row.
    { begin: 7, end: 13, fields: { POS: 'VERB' }, morphemes: [] },
  ],
};

const plan = () =>
  planBuiltDocument(DOC, TARGETS, { name: 'Story', metadata: {}, mint: counter() }).document;
const layer = (document, id) => document.textLayers[0].tokenLayers.find((l) => l.id === id);

describe('planBuiltDocument', () => {
  it('writes no morpheme for a word the source never analysed', () => {
    const morphemes = layer(plan(), 'morph').tokens;
    expect(morphemes).toHaveLength(2);
    // Each morpheme spans its word, in order.
    expect(morphemes.map((m) => [m.begin, m.end, m.precedence, m.metadata.form])).toEqual([
      [0, 6, 1, 'perro'],
      [0, 6, 2, 's'],
    ]);
    expect(morphemes[1].metadata.morphType).toBe('suffix');
  });

  it('writes each annotation into the span layer of its scope', () => {
    const document = plan();
    const spans = (tokenLayer, spanLayer) =>
      layer(document, tokenLayer)
        .spanLayers.find((sl) => sl.id === spanLayer)
        .spans.map((sp) => sp.value);
    expect(spans('sent', 'sl-translation')).toEqual(['The dogs run']);
    expect(spans('word', 'sl-pos')).toEqual(['NOUN', 'VERB']);
    expect(spans('morph', 'sl-gloss')).toEqual(['dog', 'PL']);
  });

  it('keeps an orthography in the word token, not as an annotation', () => {
    const words = layer(plan(), 'word');
    expect(words.tokens[0].metadata).toEqual({ 'orthog:Translit': 'perros-t' });
    expect(words.tokens[1].metadata).toBeUndefined();
    expect(words.spanLayers.map((sl) => sl.id)).toEqual(['sl-pos']);
  });
});
