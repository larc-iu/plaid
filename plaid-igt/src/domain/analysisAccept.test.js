import { describe, it, expect } from 'vitest';
import { buildRawDoc, makeFakeClient, makeIgtDoc } from './test-helpers.js';
import { ANALYSIS_COPY_SOURCE } from './analysisMemory.js';

// Writing an accepted analysis suggestion: one word (adoptWordAnalysis) and
// the toolbar's "Accept suggestions" (acceptSuggestions).

const VOCABS = () => ({
  v1: {
    id: 'v1',
    name: 'Lex',
    items: [
      { id: 'i-dog', form: 'dog' },
      { id: 'i-cat', form: 'cat' },
    ],
    vocabLinks: [],
  },
});
// "dogs cat": both unanalyzed, no morpheme stored.
const mount = (client = makeFakeClient()) => {
  const doc = makeIgtDoc({
    raw: buildRawDoc({ body: 'dogs cat', morphemes: [] }),
    project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
    vocabularies: VOCABS(),
    client,
  });
  return { doc, client };
};
const DOGS = {
  word: { vocabItemId: null, fields: {} },
  morphemes: [
    { form: 'dog', morphType: null, vocabItemId: 'i-dog', fields: { Gloss: 'DOG' } },
    { form: 's', morphType: 'suffix', vocabItemId: null, fields: { Gloss: 'PL' } },
  ],
};
const callsOf = (client, kind) => client.calls.filter((c) => c.kind === kind);
const ops = (client) => client.calls.filter((c) => c.kind === 'beginOperation').map((c) => c.args);

describe('adoptWordAnalysis', () => {
  it('writes the whole analysis at once, stamped as an adopted guess, in one batch', async () => {
    const { doc, client } = mount();
    const stamp = doc.adoptStamp(ANALYSIS_COPY_SOURCE, { value: 'dog-s' });
    const pending = doc.adoptWordAnalysis('w-1', DOGS, stamp);
    // Shown before the server answers.
    const w = doc.sentences[0].tokens[0];
    expect(w.morphemes.map((m) => m.metadata?.form ?? m.content)).toEqual(['dog', 's']);
    expect(await pending).toBe(true);
    expect(callsOf(client, 'batch.submit')).toHaveLength(1);
    const spans = callsOf(client, 'spans.bulkCreate').flatMap((c) => c.args[0]);
    expect(spans.map((s) => s.value).sort()).toEqual(['DOG', 'PL']);
    expect(spans[0].metadata).toMatchObject({
      prov: 'inferred',
      provSource: ANALYSIS_COPY_SOURCE,
      provConfirmed: true,
    });
    const links = callsOf(client, 'vocabLinks.bulkCreate').flatMap((c) => c.args[0]);
    expect(links[0].metadata).toMatchObject({ provConfirmed: true });
    expect(ops(client)).toEqual([['Accept word analysis', { kind: 'guess-adoption' }]]);
  });

  it('leaves a word analyzed since alone', async () => {
    const { doc, client } = mount();
    await doc.updateMorphemeSpan('virtual:w-1', 'Gloss', 'x');
    client.calls.length = 0;
    expect(await doc.adoptWordAnalysis('w-1', DOGS, {})).toBe(true);
    expect(callsOf(client, 'batch.submit')).toHaveLength(0);
  });
});

describe('acceptSuggestions', () => {
  const rules = {
    analysisRule: {
      source: ANALYSIS_COPY_SOURCE,
      detail: { model: 'builtin:analysis-copy', version: 'v' },
      ref: 'builtin:analysis-copy',
    },
    linkRule: {
      source: 'rule:precedent-or-unique',
      detail: { model: 'builtin:precedent', version: 'v' },
      ref: 'builtin:precedent',
    },
  };

  it('writes analyses then links as unconfirmed machine work, in one operation', async () => {
    const { doc, client } = mount();
    const res = await doc.acceptSuggestions({
      analyses: [{ wordTokenId: 'w-1', analysis: DOGS }],
      links: [{ tokenId: 'virtual:w-2', vocabItemId: 'i-cat' }],
      ...rules,
    });
    expect(res).toEqual({ analyses: 1, links: 1 });
    expect(ops(client)).toEqual([
      ['Accept suggestions', { kind: 'service-run', ref: 'builtin:analysis-copy' }],
    ]);
    const links = callsOf(client, 'vocabLinks.bulkCreate').flatMap((c) => c.args[0]);
    const bySource = Object.fromEntries(links.map((l) => [l.metadata.provSource, l.metadata]));
    expect(bySource[ANALYSIS_COPY_SOURCE]).toMatchObject({ prov: 'inferred' });
    expect(bySource[ANALYSIS_COPY_SOURCE].provConfirmed).toBeUndefined();
    expect(bySource['rule:precedent-or-unique'].provDetail).toMatchObject({
      model: 'builtin:precedent',
    });
    const w = doc.sentences[0].tokens;
    expect(w[0].morphemes).toHaveLength(2);
    expect(w[1].morphemes[0].vocabItem?.id).toBe('i-cat');
  });

  it('names the link rule when it writes only links, and says nothing was left', async () => {
    const { doc, client } = mount();
    expect(
      await doc.acceptSuggestions({
        links: [{ tokenId: 'virtual:w-2', vocabItemId: 'i-cat' }],
        ...rules,
      }),
    ).toEqual({ analyses: 0, links: 1 });
    expect(ops(client)[0][1]).toEqual({ kind: 'service-run', ref: 'builtin:precedent' });
    expect(await doc.acceptSuggestions({ ...rules })).toEqual({ analyses: 0, links: 0 });
  });
});
