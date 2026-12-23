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

describe('what the word already holds', () => {
  const DOG = {
    word: { vocabItemId: null, fields: { POS: 'N' } },
    morphemes: [{ form: 'dogs', morphType: null, vocabItemId: null, fields: { Gloss: 'DOG' } }],
  };
  const held = ({ metadata = {}, gloss = [], pos = [], vocabularies = VOCABS() } = {}) => {
    const raw = buildRawDoc({
      body: 'dogs cat',
      words: [
        { id: 'w-1', begin: 0, end: 4 },
        { id: 'w-2', begin: 5, end: 8 },
      ],
      morphemes: [{ id: 'm-1', text: 'text-1', begin: 0, end: 4, precedence: 1, metadata }],
    });
    raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = pos;
    raw.textLayers[0].tokenLayers[2].spanLayers[0].spans = gloss;
    const client = makeFakeClient();
    const project = { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } };
    return { client, doc: makeIgtDoc({ raw, project, vocabularies, client }) };
  };
  const accept = (doc, analysis = DOG) =>
    doc.adoptWordAnalysis('w-1', analysis, doc.adoptStamp(ANALYSIS_COPY_SOURCE, {}));
  const machine = { prov: 'inferred', provSource: 'service:x' };

  it('fills a form that was emptied', async () => {
    const { doc } = held({ metadata: { form: '' } });
    expect(await accept(doc)).toBe(true);
    const [m] = doc.sentences[0].tokens[0].morphemes;
    expect([m.metadata.form, m.annotations.Gloss.value]).toEqual(['dogs', 'DOG']);
  });

  it('takes an empty value out in the same batch as the one it writes', async () => {
    const { doc, client } = held({
      gloss: [{ id: 'g-0', tokens: ['m-1'], value: '' }],
      pos: [{ id: 'p-0', tokens: ['w-1'], value: '' }],
    });
    expect(await accept(doc)).toBe(true);
    expect(callsOf(client, 'batch.submit')).toHaveLength(1);
    expect(callsOf(client, 'spans.bulkDelete').flatMap((c) => c.args[0])).toEqual(['g-0', 'p-0']);
    const w = doc.sentences[0].tokens[0];
    expect([w.annotations.POS.value, w.morphemes[0].annotations.Gloss.value]).toEqual(['N', 'DOG']);
  });

  it('confirms a machine morpheme it leaves as it is, and the expressions of the word', async () => {
    const vocabularies = VOCABS();
    vocabularies.v1.items.push({ id: 'i-mwe', form: 'dogs cat' });
    vocabularies.v1.vocabLinks.push({
      id: 'l-mwe',
      tokens: ['w-1', 'w-2'],
      vocabItem: { id: 'i-mwe', form: 'dogs cat' },
      metadata: machine,
    });
    const { doc, client } = held({ metadata: machine, vocabularies });
    expect(await accept(doc)).toBe(true);
    expect(callsOf(client, 'tokens.patchMetadata').map((c) => c.args[0])).toContain('m-1');
    expect(callsOf(client, 'vocabLinks.patchMetadata').map((c) => c.args[0])).toEqual(['l-mwe']);
    const w = doc.sentences[0].tokens[0];
    expect(w.morphemes[0].metadata.provConfirmed).toBe(true);
    expect(doc._reviewableMweLinkIdsOf(w)).toEqual([]);
  });

  it('leaves a word alone whose own form the analysis would split', async () => {
    const { doc, client } = held({ metadata: { form: 'dogs' } });
    expect(await accept(doc, DOGS)).toBe(true);
    expect(callsOf(client, 'batch.submit')).toHaveLength(0);
  });
});

describe('a whole form a person typed', () => {
  const analysis = {
    word: { vocabItemId: null, fields: {} },
    morphemes: [{ form: 'dogs', morphType: 'stem', vocabItemId: null, fields: { Gloss: 'DOG' } }],
  };
  const typed = async () => {
    const client = makeFakeClient();
    const doc = makeIgtDoc({
      raw: buildRawDoc({
        body: 'Dogs cat',
        words: [{ id: 'w-1', begin: 0, end: 4 }],
        morphemes: [],
      }),
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
      vocabularies: VOCABS(),
      client,
    });
    await doc.updateMorphemeForm('virtual:w-1', 'Dogs');
    return { doc, client };
  };
  const morphemes = (doc) => doc.sentences[0].tokens[0].morphemes;

  it('stays as typed and a person’s when a suggestion is accepted over it', async () => {
    const { doc } = await typed();
    await doc.adoptWordAnalysis('w-1', analysis, doc.adoptStamp(ANALYSIS_COPY_SOURCE, {}));
    const [m] = morphemes(doc);
    expect(m.metadata).toEqual({ form: 'Dogs', morphType: 'stem' });
    expect(m.annotations.Gloss.value).toBe('DOG');
  });

  it('carries the edit of whoever accepts a type onto it', async () => {
    const mountWith = (metadata, user) =>
      makeIgtDoc({
        raw: buildRawDoc({
          body: 'Dogs cat',
          words: [{ id: 'w-1', begin: 0, end: 4 }],
          morphemes: [{ id: 'm-1', begin: 0, end: 4, precedence: 1, metadata }],
        }),
        project: {
          id: 'proj-1',
          vocabs: [{ id: 'v1' }],
          writers: ['b@x'],
          config: { plaid: { review: { users: ['b@x'] } } },
        },
        vocabularies: VOCABS(),
        client: makeFakeClient(),
        user,
      });
    const accept = (doc) =>
      doc.adoptWordAnalysis('w-1', analysis, doc.adoptStamp(ANALYSIS_COPY_SOURCE, {}));

    const contributor = mountWith({ form: 'Dogs' }, { id: 'b@x', isAdmin: false });
    await accept(contributor);
    expect(morphemes(contributor)[0].metadata).toEqual({
      form: 'Dogs',
      morphType: 'stem',
      prov: 'contributed',
      provSource: 'user:b@x',
    });

    const theirs = { form: 'Dogs', prov: 'contributed', provSource: 'user:b@x' };
    const verifier = mountWith(theirs);
    await accept(verifier);
    expect(morphemes(verifier)[0].metadata).toEqual({
      ...theirs,
      morphType: 'stem',
      provConfirmed: true,
    });
  });

  it('gets only its empty gloss from Accept suggestions, and no split', async () => {
    const { doc } = await typed();
    const rule = { source: ANALYSIS_COPY_SOURCE, detail: {}, ref: 'builtin:analysis-copy' };
    const accept = (a) =>
      doc.acceptSuggestions({
        analyses: [{ wordTokenId: 'w-1', analysis: a }],
        analysisRule: rule,
        linkRule: rule,
      });
    await accept(DOGS);
    expect(morphemes(doc).map((m) => m.metadata)).toEqual([{ form: 'Dogs' }]);
    await accept(analysis);
    const [m] = morphemes(doc);
    expect(m.metadata).toEqual({ form: 'Dogs' });
    expect(m.annotations.Gloss).toMatchObject({ value: 'DOG', metadata: { prov: 'inferred' } });
  });
});

describe('a pick from a cell the person emptied', () => {
  it('takes the stored value out in the batch that links the entry', async () => {
    const raw = buildRawDoc({
      body: 'dogs cat',
      words: [{ id: 'w-1', begin: 0, end: 4 }],
      morphemes: [{ id: 'm-1', text: 'text-1', begin: 0, end: 4, precedence: 1, metadata: {} }],
    });
    raw.textLayers[0].tokenLayers[2].spanLayers[0].spans = [
      { id: 'g-0', tokens: ['m-1'], value: 'DOG' },
    ];
    const client = makeFakeClient();
    const project = { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } };
    const doc = makeIgtDoc({ raw, project, vocabularies: VOCABS(), client });
    const pick = { field: 'Gloss', value: '', itemId: 'i-dog' };
    expect(await doc.setMorphemePair('m-1', pick)).toBe(true);
    expect(callsOf(client, 'spans.delete')).toHaveLength(0);
    expect(await doc.setMorphemePair('m-1', { ...pick, itemId: 'i-cat', clear: true })).toBe(true);
    expect(callsOf(client, 'spans.delete').map((c) => c.args[0])).toEqual(['g-0']);
    const [m] = doc.sentences[0].tokens[0].morphemes;
    expect([m.annotations.Gloss, m.vocabItem.id]).toEqual([null, 'i-cat']);
  });
});
