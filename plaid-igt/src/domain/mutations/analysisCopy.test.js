import { describe, it, expect, beforeEach } from 'vitest';
import { buildRawDoc, makeFakeClient, resetIds, makeIgtDoc } from '../test-helpers.js';
import { takesAnalysis } from '../analysisMemory.js';

// One word's suggested analysis accepted, stamped as an adopted guess of
// `source`. True when written.
const accept = (doc, wordTokenId, analysis, source = 'rule:test') =>
  doc.adoptWordAnalysis(wordTokenId, analysis, doc.adoptStamp(source));

// A document where "kat" (w-2) is analyzed as ka-t / cat-PL with a link on
// the first morpheme, and "the" (w-1) is an untouched default word.
const analyzedRaw = () => {
  const raw = buildRawDoc({
    body: 'the kat',
    morphemes: [
      { id: 'm-1', text: 'text-1', begin: 0, end: 3, precedence: 1, metadata: {} },
      { id: 'm-2', text: 'text-1', begin: 4, end: 7, precedence: 1, metadata: { form: 'ka' } },
      { id: 'm-3', text: 'text-1', begin: 4, end: 7, precedence: 2, metadata: { form: 't' } },
    ],
    morphVocabs: [
      {
        id: 'v1',
        name: 'Lex',
        vocabLinks: [{ id: 'l-1', tokens: ['m-2'], vocabItem: { id: 'i-ka', form: 'ka' } }],
      },
    ],
  });
  raw.textLayers[0].tokenLayers[2].spanLayers[0].spans = [
    { id: 'g-2', tokens: ['m-2'], value: 'cat' },
    { id: 'g-3', tokens: ['m-3'], value: 'PL' },
  ];
  raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
    { id: 'p-2', tokens: ['w-2'], value: 'N' },
  ];
  return raw;
};

// The same document after the strip phase: one bare morpheme, nothing attached.
const strippedRaw = () =>
  buildRawDoc({
    body: 'the kat',
    morphemes: [
      { id: 'm-1', text: 'text-1', begin: 0, end: 3, precedence: 1, metadata: {} },
      { id: 'm-2', text: 'text-1', begin: 4, end: 7, precedence: 1, metadata: {} },
    ],
  });

// Fresh tables per call: IgtDocument folds document links INTO the vocab table
// it is handed (foldDocumentLinks), so a shared fixture would leak links
// between tests. The client mirrors the real one, whose vocabLayers.get
// returns a new object per request (with items, without links).
const project = { id: 'proj-1', vocabs: [{ id: 'v1' }] };
const vocabsOf = () => ({ v1: { id: 'v1', name: 'Lex', items: [{ id: 'i-kat', form: 'kat' }] } });
const clientFor = (opts) => {
  const client = makeFakeClient({ ...opts, project });
  client.vocabLayers.get = async (id) => vocabsOf()[id];
  return client;
};
const docFor = (raw, client) =>
  makeIgtDoc({ raw, client, project, projectId: project.id, vocabularies: vocabsOf() });

const targetAnalysis = {
  word: { vocabItemId: null, fields: { POS: 'N' } },
  morphemes: [{ form: 'kat', morphType: null, vocabItemId: 'i-kat', fields: { Gloss: 'cat' } }],
};

describe('bulkReplaceAnalyses', () => {
  beforeEach(() => resetIds());

  it('strips the current analysis and applies the target as human work, in one batch', async () => {
    const client = clientFor({ reloadDoc: strippedRaw() });
    const doc = docFor(analyzedRaw(), client);

    const n = await doc.bulkReplaceAnalyses([{ wordTokenId: 'w-2', analysis: targetAnalysis }]);
    expect(n).toBe(1);

    const kinds = client.calls.map((c) => c.kind);
    // One labeled operation for the whole thing.
    expect(client.calls[0]).toEqual({ kind: 'beginOperation', args: ['Re-analyze words'] });
    expect(kinds.filter((k) => k === 'beginOperation')).toHaveLength(1);

    // One batch, so the word is never left stripped and not re-analyzed.
    expect(kinds.filter((k) => k === 'batch.submit')).toHaveLength(1);
    // Strip: the word's span, the first morpheme's link + span, the second
    // morpheme deleted outright (its span cascades), first reset, all through
    // the bulk endpoints, one op per kind however many words.
    const strip = client.calls.slice(0, 5);
    expect(strip.map((c) => c.kind)).toEqual([
      'beginOperation',
      'vocabLinks.bulkDelete',
      'spans.bulkDelete',
      'tokens.bulkDelete',
      'tokens.bulkUpdate',
    ]);
    expect(strip[1].args[0]).toEqual(['l-1']); // on m-2
    expect(strip[2].args[0]).toEqual(['p-2', 'g-2']); // the word's, then m-2's
    expect(strip[3].args[0]).toEqual(['m-3']);
    expect(strip[4].args[0]).toHaveLength(1);
    expect(strip[4].args[0][0].id).toBe('m-2'); // reset m-2
    expect(strip[4].args[0][0].metadata).toEqual(
      expect.arrayContaining([
        { op: 'delete', path: ['form'] },
        { op: 'delete', path: ['morphType'] },
        { op: 'delete', path: ['morphTypeFromEquals'] },
        { op: 'delete', path: ['equalsBefore'] },
        { op: 'delete', path: ['prov'] },
      ]),
    );
    // g-3 (on the deleted morpheme) is NOT sent: a double delete fails the batch.
    expect(strip[2].args[0]).not.toContain('g-3');

    // Then, in the same batch, the link, the gloss and the POS, with NO
    // provenance stamp. Spans go one bulk create per LAYER.
    const apply = client.calls.slice(5, kinds.indexOf('batch.submit'));
    const applyKinds = apply.map((c) => c.kind);
    expect(applyKinds).toEqual(['vocabLinks.bulkCreate', 'spans.bulkCreate', 'spans.bulkCreate']);
    expect(apply.find((c) => c.kind === 'vocabLinks.bulkCreate').args[0]).toEqual([
      { id: expect.any(String), vocabItem: 'i-kat', tokens: ['m-2'], metadata: {} },
    ]);
    const spanSpecs = apply.filter((c) => c.kind === 'spans.bulkCreate').flatMap((c) => c.args[0]);
    expect(spanSpecs).toEqual([
      { id: expect.any(String), spanLayerId: 'msl-0', tokens: ['m-2'], value: 'cat', metadata: {} },
      { id: expect.any(String), spanLayerId: 'wsl-0', tokens: ['w-2'], value: 'N', metadata: {} },
    ]);
    // The first morpheme's form equals the word surface, so no metadata patch,
    // and the analysis has one slot, so no morpheme is created.
    expect(applyKinds).not.toContain('tokens.bulkUpdate');
    expect(applyKinds).not.toContain('tokens.bulkCreate');
  });

  it('never leaves a word stripped and not re-analyzed: a refusal takes neither', async () => {
    // The server takes the first `accept` batches and refuses the rest as a
    // conflict. What it took must hold a word's strip and its new analysis
    // together.
    for (const accept of [0, 1]) {
      resetIds();
      const client = clientFor({ reloadDoc: analyzedRaw() });
      const batched = client.batched.bind(client);
      const taken = [];
      let n = 0;
      client.batched = async (fn) => {
        const start = client.calls.length;
        const results = await batched(fn);
        if (n++ >= accept) throw Object.assign(new Error('HTTP 409 changed'), { status: 409 });
        taken.push(...client.calls.slice(start).map((c) => c.kind));
        return results;
      };
      const doc = docFor(analyzedRaw(), client);
      const out = await doc.bulkReplaceAnalyses([{ wordTokenId: 'w-2', analysis: targetAnalysis }]);
      const stripped = taken.includes('tokens.bulkDelete');
      const reanalyzed = taken.includes('spans.bulkCreate');
      expect(stripped).toBe(reanalyzed);
      expect(out).toBe(accept ? 1 : false);
    }
  });

  it('sends the same request again when the answer was lost', async () => {
    const client = clientFor({ reloadDoc: strippedRaw() });
    const doc = docFor(analyzedRaw(), client);
    const real = doc._sendAnalysesChunk;
    const sent = [];
    doc._sendAnalysesChunk = function (words, ...rest) {
      sent.push(words);
      return real.call(this, words, ...rest);
    };
    // The queue's own resend: the send runs again on the document it changed.
    doc._queueWrite = async (label, send) => {
      await send();
      await send();
      return true;
    };
    expect(await doc.bulkReplaceAnalyses([{ wordTokenId: 'w-2', analysis: targetAnalysis }])).toBe(
      1,
    );
    expect(sent).toHaveLength(2);
    expect(sent[1]).toBe(sent[0]);
    const kindsOf = (n) => client.calls.filter((c) => c.kind === n).map((c) => c.args);
    const [a, b] = kindsOf('spans.bulkDelete');
    expect(b).toEqual(a);
  });

  it('confirms the words that carry it already, also when that answer was lost', async () => {
    const MACHINE = { prov: 'inferred', provSource: 'service:test' };
    const raw = buildRawDoc({
      body: 'kat kat',
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 4, end: 7 },
      ],
      morphemes: [
        { id: 'm-1', text: 'text-1', begin: 0, end: 3, precedence: 1, metadata: {} },
        { id: 'm-2', text: 'text-1', begin: 4, end: 7, precedence: 1, metadata: {} },
      ],
    });
    raw.textLayers[0].tokenLayers[2].spanLayers[0].spans = [
      { id: 'g-1', tokens: ['m-1'], value: 'cat', metadata: MACHINE },
      { id: 'g-2', tokens: ['m-2'], value: 'dog' },
    ];
    // A person's value beside the machine's: the analysis counts as decided.
    raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
      { id: 'p-1', tokens: ['w-1'], value: 'N' },
    ];
    const client = clientFor({ reloadDoc: raw });
    const batched = client.batched.bind(client);
    let n = 0;
    client.batched = async (fn) => {
      const results = await batched(fn);
      if (n++ === 1) throw new Error('no answer');
      return results;
    };
    const doc = docFor(raw, client);
    // The queue's own resend: the send runs again on the document it changed.
    doc._queueWrite = async (label, send) => {
      await expect(send()).rejects.toThrow('no answer');
      await send();
      return true;
    };
    const cat = {
      word: { vocabItemId: null, fields: { POS: 'N' } },
      morphemes: [{ form: 'kat', morphType: null, vocabItemId: null, fields: { Gloss: 'cat' } }],
    };
    await doc.bulkReplaceAnalyses(['w-1', 'w-2'].map((id) => ({ wordTokenId: id, analysis: cat })));
    const confirms = client.calls.filter((c) => c.kind === 'spans.patchMetadata');
    expect(confirms.map((c) => c.args[0])).toEqual(['g-1', 'g-1']);
    expect(confirms[1].args).toEqual(confirms[0].args);
  });

  it('names the words of each batch stored before one is refused', async () => {
    const client = clientFor({ reloadDoc: strippedRaw() });
    const batched = client.batched.bind(client);
    let n = 0;
    client.batched = async (fn) => {
      if (n++ === 1) throw Object.assign(new Error('changed'), { status: 409 });
      return batched(fn);
    };
    // Long enough that each word is a batch of its own.
    const long = {
      word: { vocabItemId: null, fields: {} },
      morphemes: Array.from({ length: 500 }, (_, i) => ({
        form: `k${i}`,
        morphType: null,
        vocabItemId: null,
        fields: { Gloss: 'x' },
      })),
    };
    const landed = [];
    const out = await docFor(analyzedRaw(), client).bulkReplaceAnalyses(
      ['w-1', 'w-2'].map((id) => ({ wordTokenId: id, analysis: long })),
      { onLanded: (ids) => landed.push(...ids) },
    );
    expect(out).toBe(false);
    expect(landed).toEqual(['w-1']);
  });

  it('skips words that already carry exactly the target analysis', async () => {
    const client = clientFor();
    const doc = docFor(analyzedRaw(), client);
    const current = {
      word: { vocabItemId: null, fields: { POS: 'N' } },
      morphemes: [
        { form: 'ka', morphType: null, vocabItemId: 'i-ka', fields: { Gloss: 'cat' } },
        { form: 't', morphType: null, vocabItemId: null, fields: { Gloss: 'PL' } },
      ],
    };
    const n = await doc.bulkReplaceAnalyses([{ wordTokenId: 'w-2', analysis: current }]);
    expect(n).toBe(0);
    expect(client.calls).toEqual([]);
  });

  // "Analyze every ‹kat› in this text like this": a person asked for it, so
  // it is their work, and a word somebody has since analyzed is left alone.
  it('applyAnalysisToWords writes human work, and only onto unanalyzed words', async () => {
    const client = clientFor({ reloadDoc: strippedRaw() });
    const doc = docFor(strippedRaw(), client);
    expect(await doc.applyAnalysisToWords(['w-2'], targetAnalysis)).toBe(1);
    expect(client.calls[0]).toEqual({ kind: 'beginOperation', args: ['Analyze words'] });
    expect(client.calls.find((c) => c.kind === 'vocabLinks.bulkCreate').args[0]).toEqual([
      { id: expect.any(String), vocabItem: 'i-kat', tokens: ['m-2'], metadata: {} },
    ]);

    const busy = clientFor();
    const analyzed = docFor(analyzedRaw(), busy);
    expect(await analyzed.applyAnalysisToWords(['w-2'], targetAnalysis)).toBe(0);
    expect(busy.calls).toEqual([]);
  });

  // Spreading an analysis is endorsing it, so the word it came from stops
  // reading as somebody else's guess while its copies read as this person's
  // work (Luke's ruling, 2026-09-19).
  it('applyAnalysisToWords confirms the word the analysis came from', async () => {
    // The source word's gloss and part of speech are a machine's, unconfirmed.
    const machineRaw = () => {
      const raw = analyzedRaw();
      const machine = { prov: 'inferred', provSource: 'service:test' };
      raw.textLayers[0].tokenLayers[2].spanLayers[0].spans[0].metadata = { ...machine };
      raw.textLayers[0].tokenLayers[1].spanLayers[0].spans[0].metadata = { ...machine };
      return raw;
    };
    const client = clientFor({ reloadDoc: machineRaw() });
    const doc = docFor(machineRaw(), client);
    await doc.applyAnalysisToWords(['w-1'], targetAnalysis, { confirm: ['w-2'] });
    const confirmed = client.calls
      .filter((c) => c.kind === 'spans.patchMetadata')
      .map((c) => c.args[0]);
    expect(confirmed).toEqual(expect.arrayContaining(['g-2', 'p-2']));
  });
});

// Prediction extras: an accepted suggestion records what it wrote
// (provDetail.value on spans, provDetail.form on morphemes) so a later consumer
// can tell a value kept from a corrected one; a human replace records nothing.
describe('analysis prediction extras', () => {
  const twoMorphs = {
    word: { vocabItemId: null, fields: { POS: 'N' } },
    morphemes: [
      { form: 'ka', morphType: null, vocabItemId: null, fields: { Gloss: 'cat' } },
      { form: 't', morphType: 'suffix', vocabItemId: null, fields: { Gloss: 'PL' } },
    ],
  };

  it('an accepted analysis stamps provDetail.value on spans and provDetail.form on morphemes', async () => {
    const client = clientFor({ reloadDoc: strippedRaw() });
    const doc = docFor(strippedRaw(), client);
    expect(await accept(doc, 'w-2', twoMorphs)).toBe(true);
    const spans = client.calls
      .filter((c) => c.kind === 'spans.bulkCreate')
      .flatMap((c) => c.args[0]);
    // In whatever order the batches carry them.
    const byValue = (a, b) => a[0].localeCompare(b[0]);
    expect(spans.map((s) => [s.value, s.metadata.provDetail]).sort(byValue)).toEqual(
      [
        ['cat', { value: 'cat' }],
        ['N', { value: 'N' }],
        ['PL', { value: 'PL' }],
      ].sort(byValue),
    );
    for (const s of spans)
      expect(s.metadata).toMatchObject({
        prov: 'inferred',
        provSource: 'rule:test',
        provConfirmed: true,
      });
    const m0 = client.calls.find((c) => c.kind === 'tokens.bulkUpdate').args[0][0];
    expect(m0.metadata).toEqual(
      expect.arrayContaining([
        { op: 'set', path: ['form'], value: 'ka' },
        { op: 'set', path: ['prov'], value: 'inferred' },
        { op: 'set', path: ['provDetail'], value: { form: 'ka' } },
      ]),
    );
    const m1 = client.calls.find((c) => c.kind === 'tokens.bulkCreate').args[0][0];
    expect(m1.metadata).toMatchObject({
      form: 't',
      morphType: 'suffix',
      provDetail: { form: 't' },
    });
  });

  it('bulkReplaceAnalyses (a human choice) records no provenance at all', async () => {
    const client = clientFor({ reloadDoc: strippedRaw() });
    const doc = docFor(strippedRaw(), client);
    expect(await doc.bulkReplaceAnalyses([{ wordTokenId: 'w-2', analysis: twoMorphs }])).toBe(1);
    // (the strip phase resets prov keys to null, which is not a stamp)
    // Walks INTO the bulk bodies: every write here hands the client an array of
    // entries, so a check that only looked at top-level args would pass by
    // seeing nothing at all.
    const stamped = (v) => {
      if (Array.isArray(v)) return v.some(stamped);
      if (!v || typeof v !== 'object') return false;
      if (v.prov || v.provDetail) return true;
      return Object.values(v).some(stamped);
    };
    expect(client.calls.filter((c) => stamped(c.args))).toEqual([]);
  });
});

// A precedent whose first morpheme carries nothing (its analysis is all on the
// word) puts nothing on the copy's first morpheme either, and an unanalyzed
// word's morpheme is not stored until something is (H2-IGT-ANALYZE-5).
describe('a copy onto a word with no stored morpheme', () => {
  beforeEach(() => resetIds());
  const bareRaw = () =>
    buildRawDoc({
      body: 'the kat',
      morphemes: [{ id: 'm-1', text: 'text-1', begin: 0, end: 3, precedence: 1, metadata: {} }],
    });
  // As { begin, end, precedence }, whichever call made them.
  const morphemeCreates = (client) =>
    client.calls.flatMap((c) => {
      if (c.kind === 'tokens.bulkCreate') return c.args[0];
      if (c.kind !== 'tokens.create') return [];
      const [, , begin, end, precedence] = c.args;
      return [{ begin, end, precedence }];
    });

  it('makes no morpheme when the first slot carries nothing', async () => {
    const client = clientFor({ reloadDoc: bareRaw() });
    const doc = docFor(bareRaw(), client);
    const wordOnly = {
      word: { vocabItemId: null, fields: { POS: 'N' } },
      morphemes: [{ form: 'kat', morphType: null, vocabItemId: null, fields: {} }],
    };
    expect(await accept(doc, 'w-2', wordOnly)).toBe(true);
    expect(morphemeCreates(client)).toEqual([]);
    expect(client.calls.find((c) => c.kind === 'tokens.bulkUpdate')).toBeUndefined();
    const spans = client.calls
      .filter((c) => c.kind === 'spans.bulkCreate')
      .flatMap((c) => c.args[0]);
    expect(spans.map((s) => [s.value, s.tokens])).toEqual([['N', ['w-2']]]);
  });

  it('makes it with what the first slot carries', async () => {
    const client = clientFor({ reloadDoc: bareRaw() });
    const doc = docFor(bareRaw(), client);
    expect(await accept(doc, 'w-2', targetAnalysis)).toBe(true);
    const created = morphemeCreates(client);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ begin: 4, end: 7, precedence: 1 });
  });
});

describe('makeOneMorpheme', () => {
  beforeEach(() => resetIds());

  // "the kat", "kat" in the morphemes given as [form, more metadata].
  const splitDoc = (...pieces) => {
    const raw = buildRawDoc({
      body: 'the kat',
      morphemes: pieces.map(([form, more = {}], i) => ({
        id: `m-${i + 2}`,
        text: 'text-1',
        begin: 4,
        end: 7,
        precedence: i + 1,
        metadata: { form, ...more },
      })),
    });
    const client = clientFor({ raw });
    return { doc: docFor(raw, client), client };
  };
  const kat = (doc) => doc.sentences[0].tokens[1];
  const stored = (doc) =>
    kat(doc).morphemes.map(({ id, precedence, metadata }) => ({ id, precedence, metadata }));
  const ONE = [{ id: 'm-2', precedence: 1, metadata: { form: 'kat' } }];

  it('deletes the links and values of the morphemes, in one batch, and keeps the word’s', async () => {
    const client = clientFor({ raw: analyzedRaw() });
    const doc = docFor(analyzedRaw(), client);
    client.calls.length = 0;
    expect(await doc.makeOneMorpheme('w-2')).toBe(true);
    expect(stored(doc)).toEqual(ONE);
    expect(kat(doc).morphemes[0].vocabItem).toBeNull();
    expect(kat(doc).morphemes[0].annotations.Gloss ?? null).toBeNull();
    expect(kat(doc).annotations.POS.value).toBe('N');
    const sent = client.calls.filter((c) => c.kind !== 'documents.get').map((c) => c.kind);
    expect(sent).toEqual([
      'beginOperation',
      'vocabLinks.bulkDelete',
      'spans.bulkDelete',
      'tokens.bulkDelete',
      'tokens.bulkUpdate',
      'batch.submit',
    ]);
  });

  it.each([
    ['three morphemes', [['k'], ['a'], ['t', { morphType: 'suffix' }]]],
    ['a zero morph', [['kat'], ['∅']]],
    ['a morpheme in two pieces', [['k_t', { pieceGaps: [1], morphType: 'circumfix' }], ['a']]],
    ['forms that do not spell the word', [['ke'], ['de']]],
  ])('makes one spelled as the word from %s', async (_, pieces) => {
    const { doc } = splitDoc(...pieces);
    await doc.makeOneMorpheme('w-2');
    expect(stored(doc)).toEqual(ONE);
  });

  it('is not split again by what the word was given elsewhere', async () => {
    const { doc } = splitDoc(['ka'], ['t']);
    await doc.makeOneMorpheme('w-2');
    expect(takesAnalysis(kat(doc), { morphemes: [{ form: 'ka' }, { form: 't' }] })).toBe(false);
    expect(takesAnalysis(kat(doc), { morphemes: [{ form: 'kat' }] })).toBe(true);
  });

  it('writes nothing on a word in one morpheme', async () => {
    const { doc, client } = splitDoc(['kat']);
    client.calls.length = 0;
    expect(await doc.makeOneMorpheme('w-2')).toBe(false);
    expect(client.calls).toEqual([]);
  });
});
