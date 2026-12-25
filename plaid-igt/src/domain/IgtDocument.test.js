import { describe, it, expect, beforeEach, vi } from 'vitest';
import { applyMetadataOps, metadataOps } from '@larc-iu/plaid-client';
import { IgtDocument } from './IgtDocument.js';
import { buildRawDoc, makeFakeClient, resetIds } from './test-helpers.js';
import { clearSentencesFits, TOO_MANY_SENTENCES } from './mutations/sentences.js';
import { extractAnalysis, analysisSignature } from './analysisMemory.js';
import discardCases from '../../../plaid-agent/tests/discard_analysis_cases.json';

// Accept suggestions with link suggestions alone (mutations/analysisCopy.js):
// the number of links written, or false.
const acceptLinks = async (doc, links, source = 'rule:test', { detail, ref } = {}) => {
  const res = await doc.acceptSuggestions({
    links,
    linkRule: { source, detail, ref: ref ?? 'builtin:precedent' },
    analysisRule: { source: 'rule:analysis-test', ref: 'builtin:analysis-copy' },
  });
  return res && res.links;
};

// Build a doc wired to a fake client. `raw`/`project`/`vocabularies` overridable.
function makeDoc({ raw, project, vocabularies, client } = {}) {
  raw = raw ?? buildRawDoc();
  client = client ?? makeFakeClient();
  return new IgtDocument({
    raw,
    project: project ?? { id: 'proj-1', vocabs: [], config: { plaid: {} } },
    vocabularies: vocabularies ?? {},
    client,
    projectId: 'proj-1',
  });
}

// Pull the call kinds in order (to assert batch ordering).
const kinds = (client) => client.calls.map((c) => c.kind);

// A document as the server reads it: its text carries the digest of its body,
// which a segment's text write sends as the base it was planned on.
const digested = (raw = buildRawDoc()) => {
  raw.textLayers[0].text.digest = `d:${raw.textLayers[0].text.body}`;
  return raw;
};

beforeEach(() => resetIds());

describe('layerInfo + derive', () => {
  it('resolves the IGT layer hierarchy from config flags', () => {
    const doc = makeDoc();
    const info = doc.layerInfo;
    expect(info.primaryTextLayer?.id).toBe('tl-1');
    expect(info.primaryTokenLayer?.id).toBe('wordL');
    expect(info.sentenceTokenLayer?.id).toBe('sentL');
    expect(info.morphemeTokenLayer?.id).toBe('morphL');
    expect(info.alignmentTokenLayer?.id).toBe('alignL');
    expect(info.spanLayers.word.map((l) => l.name)).toEqual(['POS']);
    expect(info.spanLayers.morpheme.map((l) => l.name)).toEqual(['Gloss']);
    expect(info.spanLayers.sentence.map((l) => l.name)).toEqual(['Translation']);
  });

  it('derives sentences > tokens > morphemes with content + annotations scaffold', () => {
    const doc = makeDoc();
    expect(doc.sentences).toHaveLength(1);
    const s = doc.sentences[0];
    expect(s.tokens.map((t) => t.content)).toEqual(['the', 'cat']);
    expect(s.annotations).toHaveProperty('Translation', null);
    const t0 = s.tokens[0];
    expect(t0.annotations).toHaveProperty('POS', null);
    expect(t0.orthographies).toHaveProperty('IPA', '');
    expect(t0.morphemes).toHaveLength(1);
    expect(t0.morphemes[0].annotations).toHaveProperty('Gloss', null);
  });

  it('groups morphemes under their parent word by shared extent, ordered by precedence', () => {
    const raw = buildRawDoc({
      words: [{ id: 'w-1', begin: 0, end: 3 }],
      morphemes: [
        { id: 'm-2', begin: 0, end: 3, precedence: 2, metadata: { form: 'b' } },
        { id: 'm-1', begin: 0, end: 3, precedence: 1, metadata: { form: 'a' } },
      ],
      body: 'abc',
    });
    const doc = makeDoc({ raw });
    const ms = doc.sentences[0].tokens[0].morphemes;
    expect(ms.map((m) => m.id)).toEqual(['m-1', 'm-2']);
    expect(ms.map((m) => m.metadata.form)).toEqual(['a', 'b']);
  });
});

describe('span (annotation) mutations', () => {
  it('updateTokenSpan creates a span when none exists, reflected in doc.sentences', async () => {
    const doc = makeDoc();
    const ok = await doc.updateTokenSpan('w-1', 'POS', 'DET');
    expect(ok).toBe(true);
    expect(kinds(doc.client)).toContain('spans.create');
    expect(doc.sentences[0].tokens[0].annotations.POS?.value).toBe('DET');
  });

  it('span updaters pass provenance metadata through to create', async () => {
    const doc = makeDoc();
    const prov = { prov: 'inferred', provSource: 'gloss:doc-frequency', provConfirmed: true };
    const ok = await doc.updateTokenSpan('w-1', 'POS', 'DET', prov);
    expect(ok).toBe(true);
    const create = doc.client.calls.find((c) => c.kind === 'spans.create');
    expect(create.args[3]).toEqual(prov);
    // Human edits (no metadata) keep the 4-arg slot empty.
    await doc.updateTokenSpan('w-2', 'POS', 'NOUN');
    const create2 = doc.client.calls.filter((c) => c.kind === 'spans.create')[1];
    expect(create2.args[3]).toBeUndefined();
  });

  // A study reads the audit log: taking a suggested value is an operation of
  // kind guess-adoption, and typing one is not.
  it('a span write that adopts a suggestion is a guess-adoption operation', async () => {
    const doc = makeDoc();
    const prov = { prov: 'inferred', provSource: 'gloss:precedent', provConfirmed: true };
    await doc.updateTokenSpan('w-1', 'POS', 'DET', prov, { adopted: true });
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'DEF');
    const begun = doc.client.calls.filter((c) => c.kind === 'beginOperation').map((c) => c.args);
    expect(begun).toEqual([['Update POS', { kind: 'guess-adoption' }], ['Update Gloss']]);
  });

  it('a whole-word accept that adopts a guess is a guess-adoption operation', async () => {
    const doc = makeDoc({ raw: buildRawDoc({ morphemes: [] }) });
    const target = doc.sentences[0].tokens[0].morphemes[0].id;
    await doc.confirmWordAnalysis('w-1', [
      { targetId: target, field: 'Gloss', value: 'DEF', metadata: null },
    ]);
    const begun = doc.client.calls.filter((c) => c.kind === 'beginOperation').map((c) => c.args);
    expect(begun).toEqual([['Accept word analysis', { kind: 'guess-adoption' }]]);
  });

  it('updateTokenSpan updates an existing span instead of creating', async () => {
    const raw = buildRawDoc();
    raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
      { id: 'sp-1', tokens: ['w-1'], value: 'DET' },
    ];
    const doc = makeDoc({ raw });
    const ok = await doc.updateTokenSpan('w-1', 'POS', 'NOUN');
    expect(ok).toBe(true);
    expect(kinds(doc.client)).toContain('spans.update');
    expect(kinds(doc.client)).not.toContain('spans.create');
    expect(doc.sentences[0].tokens[0].annotations.POS.value).toBe('NOUN');
  });

  // The owner's ruling of 2026-12-07: a verifier's new value is theirs.
  it('a human edit of a machine-made span makes it plain (every provenance key removed)', async () => {
    const raw = buildRawDoc();
    raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
      {
        id: 'sp-1',
        tokens: ['w-1'],
        value: 'DET',
        metadata: { prov: 'inferred', provSource: 'service:stanza-parser', note: 'kept' },
      },
    ];
    const doc = makeDoc({ raw });
    const ok = await doc.updateTokenSpan('w-1', 'POS', 'NOUN'); // no metadata = human
    expect(ok).toBe(true);
    const patch = doc.client.calls.find((c) => c.kind === 'spans.patchMetadata');
    expect(patch).toBeTruthy();
    // Only the stamp's keys are sent, never the whole map.
    expect(patch.args[1].map((o) => o.path[0])).toEqual(['prov', 'provSource']);
    const onServer = { prov: 'inferred', provSource: 'service:stanza-parser', note: 'kept' };
    expect(applyMetadataOps(onServer, patch.args[1])).toEqual({ note: 'kept' });
    // The optimistic patch shows the plain metadata too.
    expect(doc.sentences[0].tokens[0].annotations.POS.metadata).toEqual({ note: 'kept' });
  });

  it('a human edit of a human span stays a plain update (no metadata write)', async () => {
    const raw = buildRawDoc();
    raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
      { id: 'sp-1', tokens: ['w-1'], value: 'DET' },
    ];
    const doc = makeDoc({ raw });
    await doc.updateTokenSpan('w-1', 'POS', 'NOUN');
    expect(kinds(doc.client)).not.toContain('spans.patchMetadata');
  });

  it('re-committing the same value on a machine span writes nothing (retyping never confirms)', async () => {
    const raw = buildRawDoc();
    raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
      {
        id: 'sp-1',
        tokens: ['w-1'],
        value: 'DET',
        metadata: { prov: 'inferred', provSource: 'service:stanza-parser' },
      },
    ];
    const doc = makeDoc({ raw });
    const ok = await doc.updateTokenSpan('w-1', 'POS', 'DET');
    expect(ok).toBe(true);
    expect(kinds(doc.client).filter((k) => k.startsWith('spans.'))).toEqual([]);
    expect(doc.sentences[0].tokens[0].annotations.POS.metadata.provConfirmed).toBeUndefined();
  });

  it('a human edit of an already-verified span makes it plain too', async () => {
    const raw = buildRawDoc();
    raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
      {
        id: 'sp-1',
        tokens: ['w-1'],
        value: 'DET',
        metadata: { prov: 'inferred', provSource: 'x', provConfirmed: true },
      },
    ];
    const doc = makeDoc({ raw });
    await doc.updateTokenSpan('w-1', 'POS', 'NOUN');
    const patch = doc.client.calls.find((c) => c.kind === 'spans.patchMetadata');
    expect(
      applyMetadataOps({ prov: 'inferred', provSource: 'x', provConfirmed: true }, patch.args[1]),
    ).toEqual({});
    expect(doc.sentences[0].tokens[0].annotations.POS.metadata ?? {}).toEqual({});
  });

  it('updateMorphemeSpan upserts on the morpheme', async () => {
    const doc = makeDoc();
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'the');
    expect(doc.sentences[0].tokens[0].morphemes[0].annotations.Gloss?.value).toBe('the');
  });

  it('updateSentenceSpan upserts on the sentence', async () => {
    const doc = makeDoc();
    await doc.updateSentenceSpan('s-1', 'Translation', 'the cat');
    expect(doc.sentences[0].annotations.Translation?.value).toBe('the cat');
  });

  it('updateTokenSpan surfaces a guard error for an unknown field', async () => {
    const doc = makeDoc();
    const ok = await doc.updateTokenSpan('w-1', 'Nonexistent', 'x');
    expect(ok).toBe(false);
    expect(doc.error).toMatch(/not fully set up/i);
  });
});

describe('orthography + morpheme form', () => {
  it('updateOrthography writes orthog:<name> metadata, reflected in token.orthographies', async () => {
    const doc = makeDoc();
    await doc.updateOrthography('w-1', 'IPA', 'ðə');
    const ops = doc.client.calls.find((c) => c.kind === 'tokens.patchMetadata').args[1];
    // The one key, never the whole map from this copy.
    expect(ops).toEqual([{ op: 'set', path: ['orthog:IPA'], value: 'ðə' }]);
    expect(kinds(doc.client)).not.toContain('tokens.setMetadata');
    expect(doc.sentences[0].tokens[0].orthographies.IPA).toBe('ðə');
  });

  it('updateMorphemeForm sets metadata.form', async () => {
    const doc = makeDoc();
    await doc.updateMorphemeForm('m-1', 'THE');
    expect(doc.sentences[0].tokens[0].morphemes[0].metadata.form).toBe('THE');
  });

  it('updateMorphemeForm PATCHES metadata — other keys (morphType) survive', async () => {
    const raw = buildRawDoc({
      words: [{ id: 'w-1', begin: 0, end: 3 }],
      morphemes: [
        { id: 'm-1', begin: 0, end: 3, precedence: 1, metadata: { form: 'ab', morphType: 'stem' } },
      ],
      body: 'abc',
    });
    const doc = makeDoc({ raw });
    await doc.updateMorphemeForm('m-1', 'cd');
    expect(kinds(doc.client)).toContain('tokens.patchMetadata');
    expect(kinds(doc.client)).not.toContain('tokens.setMetadata');
    const m = doc.sentences[0].tokens[0].morphemes[0];
    expect(m.metadata).toEqual({ form: 'cd', morphType: 'stem' });
  });
});

describe('morpheme type', () => {
  const typedDoc = () =>
    makeDoc({
      raw: buildRawDoc({
        words: [{ id: 'w-1', begin: 0, end: 3 }],
        morphemes: [
          {
            id: 'm-1',
            begin: 0,
            end: 3,
            precedence: 1,
            metadata: { form: 'ab', morphType: 'stem' },
          },
        ],
        body: 'abc',
      }),
    });

  it('setMorphemeType patches metadata.morphType from the FLEx inventory', async () => {
    const doc = typedDoc();
    const ok = await doc.setMorphemeType('m-1', 'enclitic');
    expect(ok).toBe(true);
    const call = doc.client.calls.find((c) => c.kind === 'tokens.patchMetadata');
    expect(call.args[1]).toEqual([{ op: 'set', path: ['morphType'], value: 'enclitic' }]);
    expect(doc.sentences[0].tokens[0].morphemes[0].metadata).toEqual({
      form: 'ab',
      morphType: 'enclitic',
    });
  });

  it('setMorphemeType takes away the record that "=" set the type (R47)', async () => {
    const doc = makeDoc({
      raw: buildRawDoc({
        words: [{ id: 'w-1', begin: 0, end: 3 }],
        morphemes: [
          {
            id: 'm-1',
            begin: 0,
            end: 3,
            precedence: 1,
            metadata: { form: 'ab', morphType: 'enclitic', morphTypeFromEquals: 'enclitic' },
          },
        ],
        body: 'abc',
      }),
    });
    await doc.setMorphemeType('m-1', 'enclitic');
    const call = doc.client.calls.find((c) => c.kind === 'tokens.patchMetadata');
    expect(call.args[1]).toEqual([
      { op: 'set', path: ['morphType'], value: 'enclitic' },
      { op: 'delete', path: ['morphTypeFromEquals'] },
    ]);
    expect(doc.sentences[0].tokens[0].morphemes[0].metadata).toEqual({
      form: 'ab',
      morphType: 'enclitic',
    });
  });

  it('setMorphemeType(null) clears the type with a delete op', async () => {
    const doc = typedDoc();
    await doc.setMorphemeType('m-1', null);
    const call = doc.client.calls.find((c) => c.kind === 'tokens.patchMetadata');
    expect(call.args[1]).toEqual([{ op: 'delete', path: ['morphType'] }]);
    expect(doc.sentences[0].tokens[0].morphemes[0].metadata).toEqual({ form: 'ab' });
  });

  it('rejects a type outside the FLEx inventory without a server call', async () => {
    const doc = typedDoc();
    const ok = await doc.setMorphemeType('m-1', 'sufix');
    expect(ok).toBe(false);
    expect(doc.error).toMatch(/unknown morpheme type/i);
    expect(doc.client.calls).toHaveLength(0);
  });
});

describe('morph type from the linked lexicon entry', () => {
  const linkedDoc = (itemType, tokenType = 'suffix') =>
    makeDoc({
      raw: buildRawDoc({
        words: [{ id: 'w-1', begin: 0, end: 3 }],
        morphemes: [
          { id: 'm-1', begin: 0, end: 3, precedence: 1, metadata: { form: 'ab' } },
          {
            id: 'm-2',
            begin: 0,
            end: 3,
            precedence: 2,
            metadata: { form: 'c', morphType: tokenType },
          },
        ],
        body: 'abc',
      }),
      vocabularies: {
        v1: {
          id: 'v1',
          name: 'Lexicon',
          items: [{ id: 'i1', form: 'c', metadata: itemType ? { morphType: itemType } : {} }],
          vocabLinks: [
            {
              id: 'lk-1',
              tokens: ['m-2'],
              vocabItem: { id: 'i1', form: 'c', metadata: itemType ? { morphType: itemType } : {} },
            },
          ],
        },
      },
    });

  it('the entry type overrides the token cache in the derived view', () => {
    const doc = linkedDoc('enclitic');
    const ms = doc.sentences[0].tokens[0].morphemes;
    expect(ms[1].morphType).toBe('enclitic');
    expect(ms[1].metadata.morphType).toBe('suffix'); // the token's own, untouched by derive
    expect(ms[0].morphType).toBeNull();
  });

  it('an entry without a type does not override', () => {
    const doc = linkedDoc(null);
    expect(doc.sentences[0].tokens[0].morphemes[1].morphType).toBe('suffix');
  });

  // R2 (2026-10-24): a linked morpheme stores no copy of its entry's type,
  // so a change to the entry writes the entry and nothing else.
  it('setVocabItemMorphType writes the entry alone, and its morphemes go by it at once', async () => {
    const doc = linkedDoc('enclitic');
    expect(await doc.setVocabItemMorphType('v1', 'i1', 'proclitic')).toBe(true);
    const k = kinds(doc.client);
    expect(k).not.toContain('tokens.bulkUpdate');
    expect(k).not.toContain('tokens.patchMetadata');
    expect(k).not.toContain('query');
    const patch = doc.client.calls.find((c) => c.kind === 'vocabItems.patchMetadata');
    expect(patch.args).toEqual(['i1', [{ op: 'set', path: ['morphType'], value: 'proclitic' }]]);
    const m = doc.sentences[0].tokens[0].morphemes[1];
    expect(m.morphType).toBe('proclitic');
    expect(m.metadata.morphType).toBe('suffix');
    expect(doc.vocabularies.v1.items[0].metadata.morphType).toBe('proclitic');
  });

  it("a headword's type reaches the morphemes of the senses that go by it, with no write on them", async () => {
    const doc = linkedDoc(null, undefined);
    const v = doc.vocabularies.v1;
    v.items = [
      { id: 'h1', form: 'c', metadata: { morphType: 'suffix' } },
      { id: 'i1', form: 'c', metadata: { parent: 'h1' } },
    ];
    expect(await doc.setVocabItemMorphType('v1', 'h1', 'enclitic')).toBe(true);
    expect(kinds(doc.client)).not.toContain('tokens.bulkUpdate');
    expect(doc.sentences[0].tokens[0].morphemes[1].morphType).toBe('enclitic');
  });

  it('clearing the entry type gives the morpheme its own type back and writes no token', async () => {
    const doc = linkedDoc('enclitic');
    await doc.setVocabItemMorphType('v1', 'i1', null);
    expect(kinds(doc.client)).not.toContain('tokens.bulkUpdate');
    const m = doc.sentences[0].tokens[0].morphemes[1];
    expect(m.vocabItem.metadata.morphType).toBeUndefined();
    expect(m.morphType).toBe('suffix');
  });
});

describe('morpheme structural ops', () => {
  it('createMorphemes appends with precedence = count + 1', async () => {
    const doc = makeDoc();
    await doc.createMorphemes('w-1', ['ka']);
    const ms = doc.sentences[0].tokens[0].morphemes;
    expect(ms).toHaveLength(2);
    expect(ms[1].precedence).toBe(2);
    expect(ms[1].metadata.form).toBe('ka');
  });

  it('splitMorpheme batches setMetadata then shifts then create (create last)', async () => {
    const raw = buildRawDoc({
      words: [{ id: 'w-1', begin: 0, end: 3 }],
      morphemes: [
        { id: 'm-1', begin: 0, end: 3, precedence: 1, metadata: { form: 'ab' } },
        { id: 'm-2', begin: 0, end: 3, precedence: 2, metadata: { form: 'c' } },
      ],
      body: 'abc',
    });
    const doc = makeDoc({ raw });
    await doc.splitMorpheme('m-1', 'a', 'b');
    // ordering: patchMetadata (m-1), update (shift m-2), create (new), batch.submit
    const k = kinds(doc.client);
    const iMeta = k.indexOf('tokens.patchMetadata');
    const iShift = k.indexOf('tokens.update');
    const iCreate = k.indexOf('tokens.create');
    expect(iMeta).toBeGreaterThanOrEqual(0);
    expect(iShift).toBeGreaterThan(iMeta);
    expect(iCreate).toBeGreaterThan(iShift);
    const ms = doc.sentences[0].tokens[0].morphemes;
    expect(ms.map((m) => m.metadata.form)).toEqual(['a', 'b', 'c']);
    expect(ms.map((m) => m.precedence)).toEqual([1, 2, 3]);
  });

  it('splitMorphemeMulti replaces one morpheme with an N-segment chain (paste-split)', async () => {
    const raw = buildRawDoc({
      words: [{ id: 'w-1', begin: 0, end: 6 }],
      morphemes: [
        { id: 'm-1', begin: 0, end: 6, precedence: 1, metadata: { form: 'abcd' } },
        { id: 'm-2', begin: 0, end: 6, precedence: 2, metadata: { form: 'ef' } },
      ],
      body: 'abcdef',
    });
    const doc = makeDoc({ raw });
    await doc.splitMorphemeMulti('m-1', ['a', 'bc', 'd']);
    const k = kinds(doc.client);
    // patchMetadata, shift (+2 for m-2), then BOTH creates after the shift.
    expect(k.filter((x) => x === 'tokens.create')).toHaveLength(2);
    expect(k.indexOf('tokens.update')).toBeGreaterThan(k.indexOf('tokens.patchMetadata'));
    expect(k.indexOf('tokens.create')).toBeGreaterThan(k.indexOf('tokens.update'));
    const ms = doc.sentences[0].tokens[0].morphemes;
    expect(ms.map((m) => m.metadata.form)).toEqual(['a', 'bc', 'd', 'ef']);
    expect(ms.map((m) => m.precedence)).toEqual([1, 2, 3, 4]);
    // m-1 survives as the first segment (annotations/links stay attached to it).
    expect(ms[0].id).toBe('m-1');
  });

  it('splitMorpheme with "=" types the clitic side (right edge → enclitic on the new piece)', async () => {
    const raw = buildRawDoc({
      words: [{ id: 'w-1', begin: 0, end: 3 }],
      morphemes: [{ id: 'm-1', begin: 0, end: 3, precedence: 1, metadata: { form: 'abc' } }],
      body: 'abc',
    });
    const doc = makeDoc({ raw });
    await doc.splitMorpheme('m-1', 'ab', 'c', '=');
    const ms = doc.sentences[0].tokens[0].morphemes;
    expect(ms.map((m) => m.metadata.form)).toEqual(['ab', 'c']);
    expect(ms.map((m) => m.metadata.morphType ?? null)).toEqual([null, 'enclitic']);
  });

  it('splitMorphemeMulti joiners: left-edge "=" makes the surviving piece a proclitic', async () => {
    const raw = buildRawDoc({
      words: [{ id: 'w-1', begin: 0, end: 4 }],
      morphemes: [{ id: 'm-1', begin: 0, end: 4, precedence: 1, metadata: { form: 'abcd' } }],
      body: 'abcd',
    });
    const doc = makeDoc({ raw });
    await doc.splitMorphemeMulti('m-1', ['a', 'bc', 'd'], { joiners: ['=', '-'] });
    const ms = doc.sentences[0].tokens[0].morphemes;
    expect(ms.map((m) => m.metadata.form)).toEqual(['a', 'bc', 'd']);
    expect(ms.map((m) => m.metadata.morphType ?? null)).toEqual(['proclitic', null, null]);
    // the stamp rode on the same patch as the form (one op for m-1)
    expect(kinds(doc.client).filter((x) => x === 'tokens.patchMetadata')).toHaveLength(1);
  });

  it('splitMorphemeMulti never overwrites an existing morphType', async () => {
    const raw = buildRawDoc({
      words: [{ id: 'w-1', begin: 0, end: 2 }],
      morphemes: [
        { id: 'm-1', begin: 0, end: 2, precedence: 1, metadata: { form: 'ab', morphType: 'stem' } },
      ],
      body: 'ab',
    });
    const doc = makeDoc({ raw });
    // two-morpheme word → enclitic on the right piece; the stem stays a stem
    await doc.splitMorpheme('m-1', 'a', 'b', '=');
    const ms = doc.sentences[0].tokens[0].morphemes;
    expect(ms.map((m) => m.metadata.morphType ?? null)).toEqual(['stem', 'enclitic']);
  });

  it('splitMorphemeMulti writes no type on a linked morpheme its entry types', async () => {
    // R2: the entry's type hides one the morpheme holds, which would come
    // back on unlink. A morpheme linked to an untyped entry goes by its own,
    // so that one is stamped as an unlinked one is.
    const split = async (itemMeta) => {
      const raw = buildRawDoc({
        words: [{ id: 'w-1', begin: 0, end: 2 }],
        morphemes: [{ id: 'm-1', begin: 0, end: 2, precedence: 1, metadata: { form: 'ab' } }],
        body: 'ab',
      });
      const item = { id: 'i1', form: 'ab', metadata: itemMeta };
      const doc = makeDoc({
        raw,
        vocabularies: {
          v1: {
            id: 'v1',
            name: 'Lexicon',
            items: [item],
            vocabLinks: [{ id: 'lk-1', tokens: ['m-1'], vocabItem: item }],
          },
        },
      });
      // Left edge: the surviving piece is the clitic side.
      await doc.splitMorphemeMulti('m-1', ['a', 'b', 'c'], { joiners: ['=', '-'] });
      return doc.sentences[0].tokens[0].morphemes[0].metadata.morphType ?? null;
    };
    expect(await split({ morphType: 'stem' })).toBe(null);
    expect(await split({})).toBe('proclitic');
  });

  describe('the "=" rule is read over the whole word (R47)', () => {
    const oneWord = (metadata = { form: 'nihousePL' }) =>
      makeDoc({
        raw: buildRawDoc({
          words: [{ id: 'w-1', begin: 0, end: 9 }],
          morphemes: [{ id: 'm-1', begin: 0, end: 9, precedence: 1, metadata }],
          body: 'nihousePL',
        }),
      });
    const chain = (doc) =>
      doc.sentences[0].tokens[0].morphemes.map((m) => [
        m.metadata.form,
        m.metadata.morphType ?? null,
        m.metadata.morphTypeFromEquals ?? null,
      ]);
    // Where a typed "=" stands: the morphemes that carry the key before them.
    const keys = (doc) =>
      doc.sentences[0].tokens[0].morphemes.map((m) => m.metadata.equalsBefore === true);
    const morphemeId = (doc, i) => doc.sentences[0].tokens[0].morphemes[i].id;

    it('ni=house then -PL types ni as typing ni=house-PL at once does', async () => {
      const a = oneWord();
      await a.splitMorpheme('m-1', 'ni', 'housePL', '=');
      expect(chain(a)).toEqual([
        ['ni', null, null],
        ['housePL', 'enclitic', 'enclitic'],
      ]);
      await a.splitMorpheme(morphemeId(a, 1), 'house', 'PL', '-');
      const b = oneWord();
      await b.splitMorphemeMulti('m-1', ['ni', 'house', 'PL'], { joiners: ['=', '-'] });
      const c = oneWord();
      await c.splitMorpheme('m-1', 'nihouse', 'PL', '-');
      await c.splitMorpheme('m-1', 'ni', 'house', '=');
      const want = [
        ['ni', 'proclitic', 'proclitic'],
        ['house', null, null],
        ['PL', null, null],
      ];
      expect(chain(a)).toEqual(want);
      expect(chain(b)).toEqual(want);
      expect(chain(c)).toEqual(want);
    });

    it("the moved type goes in the split's own batch, one patch on the morpheme it leaves", async () => {
      const doc = oneWord();
      await doc.splitMorpheme('m-1', 'ni', 'housePL', '=');
      const houseId = morphemeId(doc, 1);
      doc.client.calls.length = 0;
      await doc.splitMorpheme(houseId, 'house', 'PL', '-');
      const patches = doc.client.calls.filter((c) => c.kind === 'tokens.patchMetadata');
      const onHouse = patches.find((c) => c.args[0] === houseId);
      expect(onHouse.args[1]).toEqual(
        expect.arrayContaining([
          { op: 'delete', path: ['morphType'] },
          { op: 'delete', path: ['morphTypeFromEquals'] },
        ]),
      );
      const onNi = patches.find((c) => c.args[0] === 'm-1');
      expect(onNi.args[1]).toEqual(
        expect.arrayContaining([
          { op: 'set', path: ['morphType'], value: 'proclitic' },
          { op: 'set', path: ['morphTypeFromEquals'], value: 'proclitic' },
        ]),
      );
    });

    it('an interior "=" types nothing', async () => {
      const doc = oneWord({ form: 'abcd' });
      await doc.splitMorphemeMulti('m-1', ['a', 'b', 'c', 'd'], { joiners: ['-', '=', '-'] });
      expect(chain(doc).map((m) => m[1])).toEqual([null, null, null, null]);
    });

    it('a merge and a delete read the rule again', async () => {
      const doc = oneWord();
      await doc.splitMorphemeMulti('m-1', ['ni', 'house', 'PL'], { joiners: ['=', '-'] });
      // PL merged into house: ni=housePL, a two-piece word, so housePL is the enclitic
      await doc.mergeMorphemes(morphemeId(doc, 2));
      expect(chain(doc)).toEqual([
        ['ni', null, null],
        ['housePL', 'enclitic', 'enclitic'],
      ]);
      const d = oneWord();
      await d.splitMorphemeMulti('m-1', ['ni', 'house', 'PL'], { joiners: ['=', '-'] });
      await d.deleteMorpheme(morphemeId(d, 2));
      expect(chain(d)).toEqual([
        ['ni', null, null],
        ['house', 'enclitic', 'enclitic'],
      ]);
    });

    it('never moves or clears a type a person chose', async () => {
      const doc = oneWord();
      await doc.splitMorpheme('m-1', 'ni', 'housePL', '=');
      await doc.setMorphemeType(morphemeId(doc, 1), 'enclitic');
      expect(chain(doc)[1]).toEqual(['housePL', 'enclitic', null]);
      await doc.splitMorpheme(morphemeId(doc, 1), 'house', 'PL', '-');
      // the chosen enclitic stays, and the "=" before it, first in the word
      // now, types ni
      expect(chain(doc)).toEqual([
        ['ni', 'proclitic', 'proclitic'],
        ['house', 'enclitic', null],
        ['PL', null, null],
      ]);
    });

    it('records each typed "=" on the morpheme after it, through a split', async () => {
      const doc = oneWord();
      await doc.splitMorphemeMulti('m-1', ['ni', 'housePL'], { joiners: ['='] });
      expect(keys(doc)).toEqual([false, true]);
      await doc.splitMorpheme(morphemeId(doc, 1), 'house', 'PL', '=');
      expect(keys(doc)).toEqual([false, true, true]);
      expect(chain(doc).map((m) => m[1])).toEqual(['proclitic', null, 'enclitic']);
    });

    it('an interior "=" comes back when the word changes round it (REV-CLITIC CL-1)', async () => {
      const at = (body) =>
        makeDoc({
          raw: buildRawDoc({
            words: [{ id: 'w-1', begin: 0, end: body.length }],
            morphemes: [
              { id: 'm-1', begin: 0, end: body.length, precedence: 1, metadata: { form: body } },
            ],
            body,
          }),
        });
      const types = (doc) => chain(doc).map((m) => m[1]);
      const a = at('tukaani');
      await a.splitMorphemeMulti('m-1', ['tu', 'kaa', 'ni'], { joiners: ['-', '='] });
      expect(types(a)).toEqual([null, null, 'enclitic']);
      // ni split as n-i makes the "=" interior, and merging i back types ni again
      await a.splitMorpheme(morphemeId(a, 2), 'n', 'i', '-');
      expect(types(a)).toEqual([null, null, null, null]);
      await a.mergeMorphemes(morphemeId(a, 3));
      expect(types(a)).toEqual([null, null, 'enclitic']);
      // tu-kaa=ni-PL, PL deleted: tu-kaa=ni
      const b = at('tukaaniPL');
      await b.splitMorphemeMulti('m-1', ['tu', 'kaa', 'ni', 'PL'], { joiners: ['-', '=', '-'] });
      await b.deleteMorpheme(morphemeId(b, 3));
      expect(types(b)).toEqual([null, null, 'enclitic']);
    });

    it('a merge across a typed "=" takes it away, and a delete of the first takes the one after it', async () => {
      const doc = oneWord();
      await doc.splitMorphemeMulti('m-1', ['ni', 'house', 'PL'], { joiners: ['=', '-'] });
      await doc.mergeMorphemes(morphemeId(doc, 1));
      expect(chain(doc)).toEqual([
        ['nihouse', null, null],
        ['PL', null, null],
      ]);
      expect(keys(doc)).toEqual([false, false]);
      const d = oneWord();
      await d.splitMorphemeMulti('m-1', ['ni', 'house', 'PL'], { joiners: ['=', '-'] });
      await d.deleteMorpheme('m-1');
      expect(keys(d)).toEqual([false, false]);
      expect(chain(d).map((m) => m[1])).toEqual([null, null]);
    });

    it('a copied analysis carries the "=" records, so the copy changes as its source does (CL-2)', async () => {
      for (const copy of ['applyAnalysisToWords', 'bulkReplaceAnalyses']) {
        resetIds();
        const doc = makeDoc({
          raw: buildRawDoc({
            words: [
              { id: 'w-1', begin: 0, end: 9 },
              { id: 'w-2', begin: 10, end: 19 },
            ],
            morphemes: [],
            body: 'nihousePL nihousePL',
          }),
        });
        const w = (i) => doc.sentences[0].tokens[i];
        const state = (i) =>
          w(i).morphemes.map((m) => [
            m.metadata.form,
            m.metadata.morphType ?? null,
            m.metadata.morphTypeFromEquals ?? null,
            m.metadata.equalsBefore === true,
          ]);
        await doc.splitMorpheme(w(0).morphemes[0].id, 'ni', 'housePL', '=');
        const analysis = extractAnalysis(w(0));
        if (copy === 'applyAnalysisToWords') await doc.applyAnalysisToWords(['w-2'], analysis);
        else await doc.bulkReplaceAnalyses([{ wordTokenId: 'w-2', analysis }]);
        expect(state(1), copy).toEqual(state(0));
        await doc.splitMorpheme(w(0).morphemes[1].id, 'house', 'PL', '-');
        await doc.splitMorpheme(w(1).morphemes[1].id, 'house', 'PL', '-');
        expect(state(1), copy).toEqual(state(0));
        expect(state(0).map((m) => m[1])).toEqual(['proclitic', null, null]);
      }
    });

    it('an analysis with a "=" is not the same analysis without it (CL-11)', async () => {
      resetIds();
      const doc = makeDoc({
        raw: buildRawDoc({
          words: [
            { id: 'w-1', begin: 0, end: 4 },
            { id: 'w-2', begin: 5, end: 9 },
          ],
          morphemes: [],
          body: 'xabc xabc',
        }),
      });
      const w = (i) => doc.sentences[0].tokens[i];
      await doc.splitMorphemeMulti(w(0).morphemes[0].id, ['x', 'a', 'b', 'c'], {
        joiners: ['-', '=', '-'],
      });
      await doc.splitMorphemeMulti(w(1).morphemes[0].id, ['x', 'a', 'b', 'c'], {
        joiners: ['-', '-', '-'],
      });
      const a = extractAnalysis(w(0));
      expect(analysisSignature(a)).not.toBe(analysisSignature(extractAnalysis(w(1))));
      expect(await doc.bulkReplaceAnalyses([{ wordTokenId: 'w-2', analysis: a }])).toBe(1);
      expect(keys(doc)).toEqual([false, false, true, false]);
      expect(w(1).morphemes.map((m) => m.metadata.equalsBefore === true)).toEqual([
        false,
        false,
        true,
        false,
      ]);
    });

    it('clearing a type that is no clitic keeps the "=" and frees its side at once (CL-9)', async () => {
      const doc = oneWord();
      await doc.setMorphemeType('m-1', 'stem');
      await doc.splitMorphemeMulti('m-1', ['ni', 'house', 'PL'], { joiners: ['=', '-'] });
      // ni keeps its stem, so the "=" before house is recorded but types nothing
      expect(chain(doc).map((m) => m[1])).toEqual(['stem', null, null]);
      doc.client.calls.length = 0;
      await doc.setMorphemeType('m-1', null);
      expect(keys(doc)).toEqual([false, true, false]);
      expect(chain(doc)[0]).toEqual(['ni', 'proclitic', 'proclitic']);
      // one write, the rule's type in the clear's own patch
      const patches = doc.client.calls.filter((c) => c.kind === 'tokens.patchMetadata');
      expect(patches).toHaveLength(1);
      expect(patches[0].args[1]).toEqual(
        expect.arrayContaining([
          { op: 'set', path: ['morphType'], value: 'proclitic' },
          { op: 'set', path: ['morphTypeFromEquals'], value: 'proclitic' },
        ]),
      );
    });

    it('clearing the type of a clitic "=" typed takes the "=" back', async () => {
      const doc = oneWord();
      await doc.splitMorpheme('m-1', 'ni', 'housePL', '=');
      await doc.setMorphemeType(morphemeId(doc, 1), null);
      expect(keys(doc)).toEqual([false, false]);
      await doc.splitMorpheme(morphemeId(doc, 1), 'house', 'PL', '-');
      expect(chain(doc).map((m) => m[1])).toEqual([null, null, null]);
      // a proclitic's "=" is on the morpheme after it
      const p = oneWord();
      await p.splitMorphemeMulti('m-1', ['ni', 'house', 'PL'], { joiners: ['=', '-'] });
      await p.setMorphemeType('m-1', null);
      expect(keys(p)).toEqual([false, false, false]);
      expect(chain(p).map((m) => m[1])).toEqual([null, null, null]);
    });

    it('never writes over a type another writer gave after "="', async () => {
      const doc = oneWord({ form: 'nihouse', morphType: 'stem', morphTypeFromEquals: 'proclitic' });
      await doc.splitMorpheme('m-1', 'nihouse', 'PL', '-');
      expect(chain(doc)[0]).toEqual(['nihouse', 'stem', 'proclitic']);
    });
  });

  it('mergeMorphemes concatenates forms into predecessor and renumbers', async () => {
    const raw = buildRawDoc({
      words: [{ id: 'w-1', begin: 0, end: 3 }],
      morphemes: [
        { id: 'm-1', begin: 0, end: 3, precedence: 1, metadata: { form: 'a' } },
        { id: 'm-2', begin: 0, end: 3, precedence: 2, metadata: { form: 'b' } },
        { id: 'm-3', begin: 0, end: 3, precedence: 3, metadata: { form: 'c' } },
      ],
      body: 'abc',
    });
    const doc = makeDoc({ raw });
    await doc.mergeMorphemes('m-2');
    const ms = doc.sentences[0].tokens[0].morphemes;
    expect(ms.map((m) => m.metadata.form)).toEqual(['ab', 'c']);
    expect(ms.map((m) => m.precedence)).toEqual([1, 2]);
  });

  it('mergeMorphemes drops a zero morph instead of gluing it on', async () => {
    // Backspace at the start of a cell after `dog` + `\u2205` is how a person
    // takes a zero back out. It must leave `dog`, never `dog\u2205`.
    const raw = buildRawDoc({
      words: [{ id: 'w-1', begin: 0, end: 3 }],
      morphemes: [
        { id: 'm-1', begin: 0, end: 3, precedence: 1, metadata: { form: 'dog' } },
        { id: 'm-2', begin: 0, end: 3, precedence: 2, metadata: { form: '\u2205' } },
      ],
      body: 'dog',
    });
    const doc = makeDoc({ raw });
    await doc.mergeMorphemes('m-2');
    expect(doc.sentences[0].tokens[0].morphemes.map((m) => m.metadata.form)).toEqual(['dog']);
  });

  it('mergeMorphemes keeps the real form when the zero comes first', async () => {
    const raw = buildRawDoc({
      words: [{ id: 'w-1', begin: 0, end: 3 }],
      morphemes: [
        { id: 'm-1', begin: 0, end: 3, precedence: 1, metadata: { form: '\u2205' } },
        { id: 'm-2', begin: 0, end: 3, precedence: 2, metadata: { form: 'dog' } },
      ],
      body: 'dog',
    });
    const doc = makeDoc({ raw });
    await doc.mergeMorphemes('m-2');
    expect(doc.sentences[0].tokens[0].morphemes.map((m) => m.metadata.form)).toEqual(['dog']);
  });

  it('mergeMorphemes is a silent no-op on the first morpheme', async () => {
    const doc = makeDoc();
    const ok = await doc.mergeMorphemes('m-1');
    expect(ok).toBe(false);
    expect(doc.error).toBe('');
  });

  it('deleteMorpheme refuses to delete the last morpheme of a word', async () => {
    const doc = makeDoc();
    const ok = await doc.deleteMorpheme('m-1');
    expect(ok).toBe(false);
    expect(doc.error).toMatch(/last morpheme/i);
  });

  it('deleteMorpheme of a morpheme storing no precedence leaves its siblings numbered', async () => {
    // One storing no precedence reads last, so nothing after it moves up.
    const raw = buildRawDoc({
      words: [{ id: 'w-1', begin: 0, end: 3 }],
      morphemes: [
        { id: 'm-1', begin: 0, end: 3, precedence: 1, metadata: { form: 'a' } },
        { id: 'm-2', begin: 0, end: 3, precedence: 2, metadata: { form: 'b' } },
        { id: 'm-3', begin: 0, end: 3, precedence: null, metadata: { form: 'c' } },
      ],
      body: 'abc',
    });
    const doc = makeDoc({ raw });
    expect(await doc.deleteMorpheme('m-3')).toBe(true);
    const stored = doc.layerInfo.morphemeTokenLayer.tokens.map((m) => [m.id, m.precedence]);
    expect(stored).toEqual([
      ['m-1', 1],
      ['m-2', 2],
    ]);
    expect(kinds(doc.client)).not.toContain('tokens.update');
  });

  it('deleteMorpheme removes a non-last morpheme and renumbers', async () => {
    const raw = buildRawDoc({
      words: [{ id: 'w-1', begin: 0, end: 3 }],
      morphemes: [
        { id: 'm-1', begin: 0, end: 3, precedence: 1, metadata: { form: 'a' } },
        { id: 'm-2', begin: 0, end: 3, precedence: 2, metadata: { form: 'b' } },
      ],
      body: 'abc',
    });
    const doc = makeDoc({ raw });
    await doc.deleteMorpheme('m-1');
    const ms = doc.sentences[0].tokens[0].morphemes;
    expect(ms.map((m) => m.id)).toEqual(['m-2']);
    expect(ms[0].precedence).toBe(1);
  });
});

describe('word-token structural ops', () => {
  it('splitToken adjusts the left end and inserts a right token', async () => {
    const raw = buildRawDoc({
      words: [{ id: 'w-1', begin: 0, end: 7 }],
      morphemes: [],
      body: 'the cat',
    });
    const doc = makeDoc({ raw });
    await doc.splitToken('w-1', 1); // split after index 1 -> leftEnd = 0+1+1 = 2
    const toks = doc.sentences[0].tokens;
    expect(toks).toHaveLength(2);
    expect(toks[0].end).toBe(2);
    expect(toks[1].begin).toBe(2);
    expect(toks[1].end).toBe(7);
  });

  // Scissors either side of a space in a word merged over two: the split goes
  // around the space, so neither half begins or ends with it.
  it.each([
    ['before the space', 2, 3, 4],
    ['after the space', 3, 3, 4],
    ['inside a run of spaces', 3, 3, 5],
  ])('splitToken %s leaves the space out of both halves', async (_where, offset, end, begin) => {
    const body = begin === 5 ? 'the  cat' : 'the cat';
    const raw = buildRawDoc({
      words: [{ id: 'w-1', begin: 0, end: body.length }],
      morphemes: [],
      body,
    });
    const doc = makeDoc({ raw });
    await doc.splitToken('w-1', offset);
    const toks = doc.sentences[0].tokens;
    expect(toks.map((t) => [t.begin, t.end])).toEqual([
      [0, end],
      [begin, body.length],
    ]);
    const split = doc._client.calls.find((c) => c.kind === 'tokens.split');
    const update = doc._client.calls.find((c) => c.kind === 'tokens.update');
    expect(split.args[1]).toBe(begin);
    expect(update.args.slice(1, 3)).toEqual([undefined, end]);
  });

  // R2-DEBT-APPS-3: the halves' marks went in a second request, lost when
  // that one was refused. The right half is made under the id this page
  // minted, so one batch names it.
  it("splitToken sends the split and both halves' marks in one batch", async () => {
    const raw = buildRawDoc({
      words: [{ id: 'w-1', begin: 0, end: 7, metadata: { prov: 'machine' } }],
      morphemes: [],
      body: 'the cat',
    });
    const doc = makeDoc({ raw });
    await doc.splitToken('w-1', 2);
    const kinds = doc._client.calls.map((c) => c.kind);
    expect(kinds.filter((k) => k === 'batch.submit')).toHaveLength(1);
    expect(kinds.at(-1)).toBe('batch.submit');
    const split = doc._client.calls.find((c) => c.kind === 'tokens.split');
    const marked = doc._client.calls
      .filter((c) => c.kind === 'tokens.patchMetadata')
      .map((c) => c.args[0]);
    expect(marked).toEqual(['w-1', split.args[3].id]);
    expect(doc.sentences[0].tokens[1].id).toBe(split.args[3].id);
  });

  it('splitToken counts the space in code points after an astral letter', async () => {
    const body = '𐌰𐌱 cat';
    const raw = buildRawDoc({ words: [{ id: 'w-1', begin: 0, end: 6 }], morphemes: [], body });
    const doc = makeDoc({ raw });
    await doc.splitToken('w-1', 1);
    expect(doc.sentences[0].tokens.map((t) => [t.begin, t.end])).toEqual([
      [0, 2],
      [3, 6],
    ]);
  });

  // The server gives the new half no metadata and leaves the old half's alone,
  // which would render one word as two different kinds of thing.
  it("splitToken gives both halves the same mark, leaving the user's own keys alone", async () => {
    const raw = buildRawDoc({
      words: [
        {
          id: 'w-1',
          begin: 0,
          end: 7,
          metadata: { prov: 'inferred', provSource: 'service:tok', 'orthog:IPA': 'ðə kat' },
        },
      ],
      morphemes: [],
      body: 'the cat',
    });
    const doc = makeDoc({ raw });
    await doc.splitToken('w-1', 2);
    const patches = doc._client.calls.filter((c) => c.kind === 'tokens.patchMetadata');
    expect(patches).toHaveLength(2);
    // The surviving half: confirmed by the edit. Its orthography is the user's
    // and is left for them to correct.
    expect(patches[0].args[1]).toEqual([{ op: 'set', path: ['provConfirmed'], value: true }]);
    // The new half: the origin and the confirmation, and nothing else.
    expect(patches[1].args[1]).toEqual([
      { op: 'set', path: ['prov'], value: 'inferred' },
      { op: 'set', path: ['provSource'], value: 'service:tok' },
      { op: 'set', path: ['provConfirmed'], value: true },
    ]);
  });

  it('splitToken writes no metadata at all for a word a person made', async () => {
    const raw = buildRawDoc({
      words: [{ id: 'w-1', begin: 0, end: 7 }],
      morphemes: [],
      body: 'the cat',
    });
    const doc = makeDoc({ raw });
    await doc.splitToken('w-1', 2);
    expect(doc._client.calls.filter((c) => c.kind === 'tokens.patchMetadata')).toHaveLength(0);
  });

  it('mergeTokens carries the machine origin onto a hand-made survivor', async () => {
    const raw = buildRawDoc({
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 4, end: 7, metadata: { prov: 'inferred', provSource: 'service:tok' } },
      ],
      morphemes: [],
      body: 'the cat',
    });
    const doc = makeDoc({ raw });
    await doc.mergeTokens(['w-1', 'w-2']);
    const patches = doc._client.calls.filter((c) => c.kind === 'tokens.patchMetadata');
    expect(patches).toHaveLength(1);
    expect(patches[0].args[0]).toBe('w-1');
    expect(patches[0].args[1]).toEqual([
      { op: 'set', path: ['prov'], value: 'inferred' },
      { op: 'set', path: ['provSource'], value: 'service:tok' },
      { op: 'set', path: ['provConfirmed'], value: true },
    ]);
  });

  it('splitToken deletes a coincident morpheme in the same batch', async () => {
    const raw = buildRawDoc({
      words: [{ id: 'w-1', begin: 0, end: 7 }],
      morphemes: [{ id: 'm-1', begin: 0, end: 7, precedence: 1, metadata: {} }],
      body: 'the cat',
    });
    const doc = makeDoc({ raw });
    await doc.splitToken('w-1', 2);
    expect(kinds(doc.client)).toContain('tokens.bulkDelete');
    // The stored morpheme spanned the whole word and is gone with it. Each half
    // shows a morpheme of its own straight away, synthesized rather than
    // written, so the halves are ready to annotate with nothing saved yet.
    const [left, right] = doc.sentences[0].tokens;
    expect(left.morphemes).toHaveLength(1);
    expect(left.morphemes[0]).toMatchObject({ virtual: true, content: left.content });
    expect(right.morphemes[0]).toMatchObject({ virtual: true, content: right.content });
  });

  it('mergeTokens grows the first token and drops the rest', async () => {
    const raw = buildRawDoc({
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 4, end: 7 },
      ],
      morphemes: [],
      body: 'the cat',
    });
    const doc = makeDoc({ raw });
    await doc.mergeTokens(['w-1', 'w-2']);
    const toks = doc.sentences[0].tokens;
    expect(toks).toHaveLength(1);
    expect(toks[0].id).toBe('w-1');
    expect(toks[0].end).toBe(7);
  });

  it('mergeTokens reparents word-scope spans + vocab links onto the survivor', async () => {
    // Mirrors the server cascade (token.clj merge-tokens reparents spans/links
    // off the merged-away token); the optimistic patch must too, or they'd
    // vanish from the UI until a reload.
    const raw = buildRawDoc({
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 4, end: 7 },
      ],
      morphemes: [],
      body: 'the cat',
      // Annotation + vocab link live on the SECOND (merged-away) word.
      wordVocabs: [
        {
          id: 'v1',
          name: 'Lexicon',
          vocabLinks: [
            { id: 'lk-1', tokens: ['w-2'], vocabItem: { id: 'vi-1', form: 'CAT', metadata: {} } },
          ],
        },
      ],
    });
    raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
      { id: 'sp-1', tokens: ['w-2'], value: 'N' },
    ];
    const doc = makeDoc({
      raw,
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
      vocabularies: { v1: { id: 'v1', name: 'Lexicon', items: [], vocabLinks: [] } },
    });
    await doc.mergeTokens(['w-1', 'w-2']);
    const toks = doc.sentences[0].tokens;
    expect(toks).toHaveLength(1);
    expect(toks[0].id).toBe('w-1');
    // The POS annotation and vocab link followed onto the surviving token.
    expect(toks[0].annotations.POS?.value).toBe('N');
    expect(toks[0].vocabItem?.form).toBe('CAT');
  });

  it("mergeTokens shows the survivor's own vocab link, as the server's rule keeps it", async () => {
    // Both words are linked (word-level). The server reparents w-2's link onto
    // w-1, and its single-link rule on the word layer keeps the survivor's
    // own link and deletes the other in the same transaction.
    const raw = buildRawDoc({
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 4, end: 7 },
      ],
      morphemes: [],
      body: 'the cat',
      wordVocabs: [
        {
          id: 'v1',
          name: 'Lexicon',
          vocabLinks: [
            { id: 'lk-2', tokens: ['w-2'], vocabItem: { id: 'vi-2', form: 'CAT', metadata: {} } },
            { id: 'lk-1', tokens: ['w-1'], vocabItem: { id: 'vi-1', form: 'THE', metadata: {} } },
          ],
        },
      ],
    });
    const doc = makeDoc({
      raw,
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
      vocabularies: { v1: { id: 'v1', name: 'Lexicon', items: [], vocabLinks: [] } },
    });
    await doc.mergeTokens(['w-1', 'w-2']);
    const toks = doc.sentences[0].tokens;
    expect(toks).toHaveLength(1);
    expect(toks[0].vocabItem?.form).toBe('THE');
    // The server's single-link rule deletes the reparented link in the
    // merge's own transaction, so the merge is one batch that deletes nothing.
    expect(doc.client.calls.filter((c) => c.kind === 'vocabLinks.delete')).toEqual([]);
    expect(doc.client.calls.filter((c) => c.kind === 'batch.submit')).toHaveLength(1);
    expect(doc.vocabularies.v1.vocabLinks.map((l) => l.id)).toEqual(['lk-1']);
  });

  it('deleteToken cascades to coincident morphemes and their spans', async () => {
    const raw = buildRawDoc({
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 4, end: 7 },
      ],
      morphemes: [{ id: 'm-1', begin: 0, end: 3, precedence: 1, metadata: {} }],
      body: 'the cat',
    });
    raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
      { id: 'sp-1', tokens: ['w-1'], value: 'DET' },
    ];
    const doc = makeDoc({ raw });
    await doc.deleteToken('w-1');
    const toks = doc.sentences[0].tokens;
    expect(toks.map((t) => t.id)).toEqual(['w-2']);
  });
});

describe('sentence boundary ops', () => {
  it('splitSentence refuses to split at the first character', async () => {
    const doc = makeDoc();
    const ok = await doc.splitSentence(0);
    expect(ok).toBe(false);
    expect(doc.error).toMatch(/first character/i);
  });

  it('splitSentence partitions into two contiguous sentences', async () => {
    const doc = makeDoc({ raw: buildRawDoc({ body: 'the cat' }) });
    await doc.splitSentence(4);
    const ss = doc.sentences;
    expect(ss).toHaveLength(2);
    expect(ss[0].begin).toBe(0);
    expect(ss[0].end).toBe(4);
    expect(ss[1].begin).toBe(4);
  });

  // One sentence per segment asks for several splits at once. They are one
  // operation, and each is made against the sentences the earlier ones left:
  // the second cut here lands in the right half the first one created.
  it('splitSentencesAt splits at every position in order, in one operation', async () => {
    const doc = makeDoc({ raw: buildRawDoc({ body: 'the cat saw the dog' }) });
    const before = doc.sentences[0].id;
    expect(await doc.splitSentencesAt([12, 8, 8, 0])).toBe(true);
    const splits = doc.client.calls.filter((c) => c.kind === 'tokens.split');
    expect(splits.map((c) => c.args[1])).toEqual([8, 12]);
    expect(splits[0].args[0]).toBe(before);
    expect(splits[1].args[0]).not.toBe(before); // the new right half
    // One batch: the second split names the half the first one made by the
    // id this page minted for it.
    expect(splits[1].args[0]).toBe(splits[0].args[3].id);
    expect(doc.client.calls.filter((c) => c.kind === 'batch.submit')).toHaveLength(1);
    expect(doc.sentences.map((s) => [s.begin, s.end])).toEqual([
      [0, 8],
      [8, 12],
      [12, 19],
    ]);
    expect(await doc.splitSentencesAt([])).toBe(false);
  });

  // A cut strictly inside a word would split the word's morphemes and leave
  // both halves with no form or gloss. A word's own edges are fine.
  it('splitSentence refuses a position inside a word', async () => {
    const doc = makeDoc({ raw: buildRawDoc({ body: 'the cat' }) });
    expect(await doc.splitSentence(5)).toBe(false);
    expect(doc.error).toMatch(/inside a word/i);
    expect(doc.client.calls.filter((c) => c.kind === 'tokens.split')).toHaveLength(0);
    expect(doc.sentences).toHaveLength(1);
  });

  it('splitSentencesAt passes over a position inside a word and makes the rest', async () => {
    const doc = makeDoc({ raw: buildRawDoc({ body: 'the cat' }) });
    expect(await doc.splitSentencesAt([1, 3, 5])).toBe(true);
    const splits = doc.client.calls.filter((c) => c.kind === 'tokens.split');
    expect(splits.map((c) => c.args[1])).toEqual([3]);
    expect(doc.sentences.map((s) => [s.begin, s.end])).toEqual([
      [0, 3],
      [3, 7],
    ]);
    expect(await doc.splitSentencesAt([5])).toBe(false);
  });

  // A split deletes the relations a layer rule keeps inside one sentence
  // that the new break cuts, on any app's layer. The count reads every layer
  // the document holds, and a relation two splits cut is counted once.
  it('sentenceSplitLoss counts the relations a rule keeps in one sentence that a split cuts', () => {
    const raw = buildRawDoc({
      body: 'the cat saw the dog',
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 4, end: 7 },
        { id: 'w-3', begin: 8, end: 11 },
        { id: 'w-4', begin: 12, end: 15 },
        { id: 'w-5', begin: 16, end: 19 },
      ],
    });
    const at = [
      [0, 3],
      [4, 7],
      [8, 11],
      [12, 15],
      [16, 19],
    ];
    const rel = (id, source, target) => ({ id, source, target });
    raw.textLayers[0].tokenLayers.push({
      id: 'otherW',
      name: 'Other words',
      parentTokenLayer: 'sentL',
      tokens: at.map(([begin, end], i) => ({ id: `o-${i + 1}`, begin, end })),
      spanLayers: [
        {
          id: 'otherS',
          spans: at.map((_, i) => ({ id: `os-${i + 1}`, tokens: [`o-${i + 1}`] })),
          relationLayers: [
            {
              id: 'ruled',
              constraints: { other: [{ type: 'same-ancestor', tokenLayer: 'sentL' }] },
              relations: [
                rel('r-1', 'os-1', 'os-2'),
                rel('r-2', 'os-2', 'os-4'),
                rel('r-3', 'os-3', 'os-4'),
                rel('r-4', 'os-4', 'os-5'),
              ],
            },
            { id: 'free', relations: [rel('r-5', 'os-1', 'os-5')] },
          ],
        },
      ],
      vocabs: [],
    });
    const doc = makeDoc({ raw });
    expect(doc.sentenceSplitLoss([8])).toEqual({
      annotations: 1,
      links: 0,
      hiddenMwes: 0,
      partialMwes: 0,
    });
    expect(doc.sentenceSplitLoss([12, 8])).toEqual({
      annotations: 2,
      links: 0,
      hiddenMwes: 0,
      partialMwes: 0,
    });
    expect(doc.sentenceSplitLoss([16])).toEqual({
      annotations: 1,
      links: 0,
      hiddenMwes: 0,
      partialMwes: 0,
    });
    // Inside a word, at a sentence's start, or past the text: nothing splits.
    expect(doc.sentenceSplitLoss([5, 0, 40])).toEqual({
      annotations: 0,
      links: 0,
      hiddenMwes: 0,
      partialMwes: 0,
    });
    // The count changes nothing.
    expect(doc.client.calls).toEqual([]);
    expect(doc.sentences).toHaveLength(1);
  });

  // REV-N5-APPS R3: the relations the split's layer rule deletes leave this
  // copy with the split, so splitting there again counts nothing.
  it('a split drops the relations it cuts, and the same split again counts none', async () => {
    const raw = buildRawDoc({
      body: 'the cat saw',
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 4, end: 7 },
        { id: 'w-3', begin: 8, end: 11 },
      ],
    });
    raw.textLayers[0].tokenLayers.push({
      id: 'otherW',
      name: 'Other words',
      parentTokenLayer: 'sentL',
      tokens: [
        { id: 'o-1', begin: 0, end: 3 },
        { id: 'o-3', begin: 8, end: 11 },
      ],
      spanLayers: [
        {
          id: 'otherS',
          spans: [
            { id: 'os-1', tokens: ['o-1'] },
            { id: 'os-3', tokens: ['o-3'] },
          ],
          relationLayers: [
            {
              id: 'ruled',
              constraints: { other: [{ type: 'same-ancestor', tokenLayer: 'sentL' }] },
              relations: [{ id: 'r-1', source: 'os-1', target: 'os-3' }],
            },
          ],
        },
      ],
      vocabs: [],
    });
    const doc = makeDoc({ raw });
    expect(doc.sentenceSplitLoss([8])).toMatchObject({ annotations: 1 });
    await doc.splitSentence(8);
    const ruled = () =>
      doc.layerInfo.primaryTextLayer.tokenLayers
        .find((tl) => tl.id === 'otherW')
        .spanLayers[0].relationLayers[0].relations.map((r) => r.id);
    expect(ruled()).toEqual([]);
    await doc.mergeSentence(doc.sentences[1].id);
    expect(doc.sentences).toHaveLength(1);
    expect(doc.sentenceSplitLoss([8])).toMatchObject({ annotations: 0 });
  });

  it('mergeSentence reparents the merged-away sentence spans onto prev', async () => {
    // Two sentences; a Translation annotation lives on the SECOND one. After
    // merging it into the first, the server reparents that span onto the
    // survivor — the optimistic patch must mirror it.
    const raw = buildRawDoc({
      body: 'the cat',
      sentences: [
        { id: 's-1', begin: 0, end: 4 },
        { id: 's-2', begin: 4, end: 7 },
      ],
    });
    raw.textLayers[0].tokenLayers[0].spanLayers[0].spans = [
      { id: 'tr-2', tokens: ['s-2'], value: 'the cat (gloss)' },
    ];
    const doc = makeDoc({ raw });
    expect(doc.sentences).toHaveLength(2);
    await doc.mergeSentence('s-2');
    const ss = doc.sentences;
    expect(ss).toHaveLength(1);
    expect(ss[0].id).toBe('s-1');
    expect(ss[0].end).toBe(7);
    // The translation followed onto the surviving sentence.
    expect(ss[0].annotations.Translation?.value).toBe('the cat (gloss)');
  });

  it('mergeSentence joins two translations into the survivor’s as the server does', async () => {
    // The server's one-span-per-sentence rule joins the two values into the
    // survivor's own span and deletes the other, in the merge's transaction.
    // The screen kept both and showed the first, so the next edit of the
    // field wrote over the joined value and the second translation was gone
    // (D7-FAKES, on a real core).
    const raw = buildRawDoc({
      body: 'the cat',
      sentences: [
        { id: 's-1', begin: 0, end: 4 },
        { id: 's-2', begin: 4, end: 7 },
      ],
    });
    raw.textLayers[0].tokenLayers[0].spanLayers[0].spans = [
      { id: 'tr-2', tokens: ['s-2'], value: 'cat' },
      { id: 'tr-1', tokens: ['s-1'], value: 'the' },
    ];
    const doc = makeDoc({ raw });
    await doc.mergeSentence('s-2');
    expect(doc.sentences[0].annotations.Translation?.value).toBe('the | cat');
    const spans = doc.layerInfo.spanLayers.sentence[0].spans;
    expect(spans.map((s) => [s.id, s.tokens])).toEqual([['tr-1', ['s-1']]]);
  });
});

describe('vocab links (read path must reflect optimistic write)', () => {
  const vocabularies = () => ({
    v1: {
      id: 'v1',
      name: 'Lexicon',
      items: [{ id: 'vi-1', form: 'CAT', metadata: {} }],
      vocabLinks: [],
    },
  });

  it('linkVocab attaches the vocab item to the token in doc.sentences', async () => {
    const doc = makeDoc({
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
      vocabularies: vocabularies(),
    });
    const ok = await doc.linkVocab('w-2', 'vi-1');
    expect(ok).toBe(true);
    // This is the read/write consistency check: derive must read links from
    // _vocabularies (the loaded project vocab table), not layer.vocabs.
    expect(doc.sentences[0].tokens[1].vocabItem?.form).toBe('CAT');
  });

  // "Link every ‹cat› in this text": one operation, one request per token,
  // and a token that already has a link is left as it is.
  it('linkVocabMany links every given unlinked token in one batch', async () => {
    const vocabs = vocabularies();
    vocabs.v1.vocabLinks = [
      { id: 'lk-1', tokens: ['w-1'], vocabItem: { id: 'vi-1', form: 'CAT', metadata: {} } },
    ];
    const doc = makeDoc({
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
      vocabularies: vocabs,
    });
    expect(await doc.linkVocabMany(['w-1', 'w-2', 'w-2'], 'vi-1')).toBe(true);
    // One bulk create carrying every token that needed a link, deduped.
    const creates = doc.client.calls.filter((c) => c.kind === 'vocabLinks.bulkCreate');
    expect(creates).toHaveLength(1);
    expect(creates[0].args[0].map((e) => e.tokens)).toEqual([['w-2']]);
    expect(doc.sentences[0].tokens.map((t) => t.vocabItem?.form)).toEqual(['CAT', 'CAT']);
    // A bulk create answers ONE `{ids: [...]}` rather than one result per op, so
    // the optimistic patch reads the ids out of that. Read wrong, every link it
    // draws carries `undefined` and the next write to one goes nowhere.
    expect(doc.sentences[0].tokens[1].vocabItem?.linkId).toMatch(/^link-\d+$/);
    // Nothing left to link is not an operation.
    expect(await doc.linkVocabMany(['w-1'], 'vi-1')).toBe(false);
  });

  // "Create and link every ‹cat› in this text": the new entry, its own link and
  // the others in ONE operation, and never a token that already has a link.
  it('createAndLinkVocabItem links the other tokens to the new entry too', async () => {
    const vocabs = vocabularies();
    const doc = makeDoc({
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
      vocabularies: vocabs,
    });
    expect(
      await doc.createAndLinkVocabItem('w-1', 'v1', 'the', {}, { alsoLink: ['w-1', 'w-2'] }),
    ).toBe(true);
    expect(doc.sentences[0].tokens.map((t) => t.vocabItem?.form)).toEqual(['the', 'the']);
    // The anchor token is linked on its own — one gesture, one link — and the
    // rest ride in one bulk create. Both name the entry just made.
    const single = doc.client.calls.filter((c) => c.kind === 'vocabLinks.create');
    const bulk = doc.client.calls
      .filter((c) => c.kind === 'vocabLinks.bulkCreate')
      .flatMap((c) => c.args[0]);
    expect(single.map((c) => c.args[1])).toEqual([['w-1']]);
    expect(bulk.map((e) => e.tokens)).toEqual([['w-2']]);
    expect(new Set([...single.map((c) => c.args[0]), ...bulk.map((e) => e.vocabItem)]).size).toBe(
      1,
    );
  });

  it('createAndLinkVocabItem stores the form without its markers, the type they name with it (R27)', async () => {
    const doc = makeDoc({
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
      vocabularies: vocabularies(),
    });
    expect(await doc.createAndLinkVocabItem('w-1', 'v1', '-s', { gloss: 'PL' })).toBe(true);
    const [create] = doc.client.calls.filter((c) => c.kind === 'vocabItems.create');
    expect(create.args.slice(0, 3)).toEqual(['v1', 's', { gloss: 'PL', morphType: 'suffix' }]);
    expect(doc.sentences[0].tokens[0].vocabItem?.form).toBe('s');
  });

  // A morpheme linked to a typed entry goes by the entry's type, and the
  // link writes nothing on the morpheme (R2, 2026-10-24): no copy of the
  // entry's type is stored on it.
  const typedVocab = () => ({
    v1: {
      id: 'v1',
      name: 'Lexicon',
      items: [{ id: 'vi-1', form: 'CAT', metadata: { morphType: 'stem' } }],
      vocabLinks: [],
    },
  });
  const tokenWrites = (doc) =>
    doc.client.calls.filter(
      (c) => c.kind === 'tokens.patchMetadata' || c.kind === 'tokens.bulkUpdate',
    );

  it('linkVocab writes no type on the morpheme, which goes by its entry', async () => {
    const doc = makeDoc({
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
      vocabularies: typedVocab(),
    });
    expect(await doc.linkVocab('m-1', 'vi-1')).toBe(true);
    expect(tokenWrites(doc)).toHaveLength(0);
    expect(doc.client.calls.filter((c) => c.kind === 'batch.submit')).toHaveLength(1);
    const m = doc.sentences[0].tokens[0].morphemes[0];
    expect(m.morphType).toBe('stem');
    expect(m.metadata.morphType).toBeUndefined();
  });

  // R2 (REV-FX-VOCAB-1): a linked morpheme stores no type, so every link
  // takes off a type the morpheme stores, in the link's batch. Otherwise an
  // Unlink (which stores the entry's type, Q1) then a Link left the old type
  // over an untyped entry.
  const typedMorpheme = () =>
    buildRawDoc({
      morphemes: [
        {
          id: 'm-1',
          text: 'text-1',
          begin: 0,
          end: 3,
          precedence: 1,
          metadata: { morphType: 'suffix' },
        },
      ],
    });
  const untypeWrites = (doc) =>
    tokenWrites(doc).filter((c) =>
      JSON.stringify(c.args).includes('{"op":"delete","path":["morphType"]}'),
    );

  it("linkVocab takes off the morpheme's own type in the link's batch, and the entry's is read", async () => {
    const doc = makeDoc({
      raw: typedMorpheme(),
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
      vocabularies: typedVocab(),
    });
    expect(await doc.linkVocab('m-1', 'vi-1')).toBe(true);
    const [write] = untypeWrites(doc);
    expect(write.args[0]).toEqual([
      { id: 'm-1', metadata: [{ op: 'delete', path: ['morphType'] }] },
    ]);
    expect(doc.client.calls.filter((c) => c.kind === 'batch.submit')).toHaveLength(1);
    const m = doc.sentences[0].tokens[0].morphemes[0];
    expect(m.morphType).toBe('stem');
    expect(m.metadata.morphType).toBeUndefined();
  });

  it('an Unlink then a Link to an untyped entry leaves the morpheme untyped, as a direct relink does', async () => {
    const vocabs = {
      v1: {
        id: 'v1',
        name: 'Lexicon',
        items: [
          { id: 'vi-s', form: 's', metadata: { morphType: 'suffix' } },
          { id: 'vi-dog', form: 'dog', metadata: {} },
        ],
        vocabLinks: [{ id: 'lk-1', tokens: ['m-1'], vocabItem: { id: 'vi-s', form: 's' } }],
      },
    };
    const doc = makeDoc({
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
      vocabularies: vocabs,
    });
    await doc.unlinkVocab('m-1');
    expect(doc.sentences[0].tokens[0].morphemes[0].metadata.morphType).toBe('suffix');
    await doc.linkVocab('m-1', 'vi-dog');
    const m = doc.sentences[0].tokens[0].morphemes[0];
    expect(m.vocabItem?.id).toBe('vi-dog');
    expect(m.morphType ?? null).toBeNull();
    expect(m.metadata.morphType).toBeUndefined();
  });

  it('linkVocabMany, createAndLinkVocabItem and setMorphemePair take a stored type off too', async () => {
    const open = () =>
      makeDoc({
        raw: typedMorpheme(),
        project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
        vocabularies: typedVocab(),
      });
    const many = open();
    expect(await many.linkVocabMany(['m-1'], 'vi-1')).toBe(true);
    const made = open();
    expect(await made.createAndLinkVocabItem('m-1', 'v1', 'kai', {})).toBe(true);
    const pair = open();
    expect(await pair.setMorphemePair('m-1', { itemId: 'vi-1' })).toBe(true);
    for (const doc of [many, made, pair]) {
      expect(untypeWrites(doc)).toHaveLength(1);
      expect(doc.sentences[0].tokens[0].morphemes[0].metadata.morphType).toBeUndefined();
    }
  });

  it('a copied analysis stores no type on a morpheme it links, and keeps one on a morpheme it does not', async () => {
    for (const copy of ['applyAnalysisToWords', 'bulkReplaceAnalyses']) {
      resetIds();
      const doc = makeDoc({
        raw: buildRawDoc({
          words: [
            { id: 'w-1', begin: 0, end: 3 },
            { id: 'w-2', begin: 4, end: 7 },
          ],
          morphemes: [],
          body: 'nix nix',
        }),
        project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
        vocabularies: typedVocab(),
      });
      const analysis = {
        word: { vocabItemId: null, fields: {} },
        morphemes: [
          { form: 'ni', morphType: 'suffix', vocabItemId: 'vi-1', fields: {} },
          { form: 'x', morphType: 'prefix', vocabItemId: null, fields: {} },
        ],
      };
      if (copy === 'applyAnalysisToWords') await doc.applyAnalysisToWords(['w-2'], analysis);
      else await doc.bulkReplaceAnalyses([{ wordTokenId: 'w-2', analysis }]);
      const ms = doc.sentences[0].tokens[1].morphemes;
      expect(
        ms.map((m) => [m.metadata.morphType ?? null, m.morphType]),
        copy,
      ).toEqual([
        [null, 'stem'],
        ['prefix', 'prefix'],
      ]);
    }
  });

  // REV-FX-VOCAB-4: the type the "=" rule gives a clitic (R47) stays when
  // the clitic is linked to an untyped entry, with its record, since nothing
  // else types it. Linked to a typed entry it goes, record and all.
  const cliticDoc = (entryMeta) =>
    makeDoc({
      raw: buildRawDoc({
        words: [{ id: 'w-1', begin: 0, end: 4 }],
        morphemes: [{ id: 'm-1', begin: 0, end: 4, precedence: 1, metadata: { form: 'kari' } }],
        body: 'kari',
      }),
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
      vocabularies: {
        v1: {
          id: 'v1',
          name: 'Lexicon',
          items: [{ id: 'vi-ri', form: 'ri', metadata: entryMeta }],
          vocabLinks: [],
        },
      },
    });
  const riOf = (doc) => doc.sentences[0].tokens[0].morphemes[1];

  it('a "=" clitic linked to an untyped entry keeps the type the rule gave it', async () => {
    const doc = cliticDoc({});
    await doc.splitMorpheme('m-1', 'ka', 'ri', '=');
    expect(riOf(doc).metadata.morphType).toBe('enclitic');
    expect(await doc.linkVocab(riOf(doc).id, 'vi-ri')).toBe(true);
    const ri = riOf(doc);
    expect(ri.vocabItem?.id).toBe('vi-ri');
    expect([ri.morphType, ri.metadata.morphType, ri.metadata.morphTypeFromEquals]).toEqual([
      'enclitic',
      'enclitic',
      'enclitic',
    ]);
  });

  it('a "=" clitic linked to a typed entry goes by the entry, its own type and record gone', async () => {
    const doc = cliticDoc({ morphType: 'suffix' });
    await doc.splitMorpheme('m-1', 'ka', 'ri', '=');
    expect(await doc.linkVocab(riOf(doc).id, 'vi-ri')).toBe(true);
    const ri = riOf(doc);
    expect(ri.morphType).toBe('suffix');
    expect(ri.metadata.morphType).toBeUndefined();
    expect(ri.metadata.morphTypeFromEquals).toBeUndefined();
    const [write] = untypeWrites(doc);
    expect(write.args[0][0].metadata).toEqual([
      { op: 'delete', path: ['morphType'] },
      { op: 'delete', path: ['morphTypeFromEquals'] },
    ]);
  });

  it('an analysis copy keeps the "=" rule\'s type on a clitic it links to an untyped entry', async () => {
    for (const copy of ['applyAnalysisToWords', 'bulkReplaceAnalyses']) {
      resetIds();
      const doc = makeDoc({
        raw: buildRawDoc({
          words: [
            { id: 'w-1', begin: 0, end: 4 },
            { id: 'w-2', begin: 5, end: 9 },
          ],
          morphemes: [],
          body: 'kari kari',
        }),
        project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
        vocabularies: {
          v1: {
            id: 'v1',
            name: 'Lexicon',
            items: [{ id: 'vi-ri', form: 'ri', metadata: {} }],
            vocabLinks: [],
          },
        },
      });
      const w = (i) => doc.sentences[0].tokens[i];
      await doc.splitMorpheme(w(0).morphemes[0].id, 'ka', 'ri', '=');
      await doc.linkVocab(w(0).morphemes[1].id, 'vi-ri');
      const analysis = extractAnalysis(w(0));
      if (copy === 'applyAnalysisToWords') await doc.applyAnalysisToWords(['w-2'], analysis);
      else await doc.bulkReplaceAnalyses([{ wordTokenId: 'w-2', analysis }]);
      const ri = w(1).morphemes[1];
      expect(
        [ri.vocabItem?.id, ri.metadata.morphType, ri.metadata.morphTypeFromEquals],
        copy,
      ).toEqual(['vi-ri', 'enclitic', 'enclitic']);
    }
  });

  it('Accept suggestions takes a stored type off the morphemes it links', async () => {
    const doc = makeDoc({
      raw: typedMorpheme(),
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
      vocabularies: typedVocab(),
    });
    expect(await acceptLinks(doc, [{ tokenId: 'm-1', vocabItemId: 'vi-1' }], 'auto')).toBe(1);
    expect(untypeWrites(doc)).toHaveLength(1);
  });

  it('linkVocabMany writes no type on the morphemes it links', async () => {
    const raw = buildRawDoc({
      morphemes: [
        { id: 'm-1', text: 'text-1', begin: 0, end: 3, precedence: 1, metadata: {} },
        { id: 'm-2', text: 'text-1', begin: 4, end: 7, precedence: 1, metadata: {} },
      ],
    });
    const doc = makeDoc({
      raw,
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
      vocabularies: typedVocab(),
    });
    expect(await doc.linkVocabMany(['m-1', 'm-2'], 'vi-1')).toBe(true);
    expect(tokenWrites(doc)).toHaveLength(0);
    const ms = doc.sentences[0].tokens.flatMap((t) => t.morphemes);
    expect(ms.filter((m) => !m.virtual).map((m) => m.morphType)).toEqual(['stem', 'stem']);
  });

  it('unlinkVocab removes the vocab item from the token', async () => {
    const vocabs = vocabularies();
    vocabs.v1.vocabLinks = [
      { id: 'lk-1', tokens: ['w-2'], vocabItem: { id: 'vi-1', form: 'CAT', metadata: {} } },
    ];
    const doc = makeDoc({
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
      vocabularies: vocabs,
    });
    expect(doc.sentences[0].tokens[1].vocabItem?.form).toBe('CAT');
    await doc.unlinkVocab('w-2');
    expect(doc.sentences[0].tokens[1].vocabItem).toBeNull();
  });

  // Regression: `vocabLayers.get` (the source of `_vocabularies`) does NOT
  // return vocab-links — they're embedded in the document GET under each token
  // layer's `.vocabs[].vocabLinks`. If those aren't folded into `_vocabularies`,
  // links only ever exist as in-session optimistic patches and vanish on the
  // next load (looking deleted even though they're still on the server).
  it('surfaces vocab-links embedded in raw even when _vocabularies has none', () => {
    const raw = buildRawDoc({
      morphVocabs: [
        {
          id: 'v1',
          name: 'Lexicon',
          vocabLinks: [
            { id: 'lk-1', tokens: ['m-2'], vocabItem: { id: 'vi-1', form: 'DOG', metadata: {} } },
          ],
        },
      ],
      wordVocabs: [
        {
          id: 'v1',
          name: 'Lexicon',
          vocabLinks: [
            { id: 'lk-2', tokens: ['w-1'], vocabItem: { id: 'vi-2', form: 'THE', metadata: {} } },
          ],
        },
      ],
    });
    // _vocabularies has the layer + items but NO links (mirrors vocabLayers.get).
    const doc = makeDoc({
      raw,
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
      vocabularies: { v1: { id: 'v1', name: 'Lexicon', items: [], vocabLinks: [] } },
    });
    // Word link (w-1) and morpheme link (m-2, second word's morpheme) both show.
    expect(doc.sentences[0].tokens[0].vocabItem?.form).toBe('THE');
    expect(doc.sentences[0].tokens[1].morphemes[0].vocabItem?.form).toBe('DOG');
  });
});

describe('atAsOf (time-travel)', () => {
  const project = { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } };
  const linkOn = (tokenId, linkId, form) => ({
    id: 'v1',
    name: 'Lexicon',
    vocabLinks: [
      { id: linkId, tokens: [tokenId], vocabItem: { id: 'vi-' + linkId, form, metadata: {} } },
    ],
  });

  // A past state reads the document and every project vocabulary at the same
  // time (audit-past-doc-dictionary, ruled b), so an entry's gloss reads as it
  // did then. The project is carried over: it has no past state.
  it('reads the document and its vocabularies at the same time, and reuses the project', async () => {
    const liveRaw = buildRawDoc({ wordVocabs: [linkOn('w-1', 'lk-live', 'NOW')] });
    const snapRaw = buildRawDoc({ wordVocabs: [linkOn('w-1', 'lk-old', 'THEN')] });

    const client = makeFakeClient();
    const asked = [];
    client.documents = {
      ...client.documents,
      get: async (id, includeBody, at) => {
        asked.push(['documents.get', id, includeBody, at]);
        return snapRaw;
      },
    };
    client.vocabLayers = {
      get: async (id, includeItems, at) => {
        asked.push(['vocabLayers.get', id, includeItems, at]);
        return { id, name: 'Lexicon', items: [{ id: 'vi-1', form: 'THEN' }] };
      },
    };
    const doc = new IgtDocument({
      raw: liveRaw,
      project,
      vocabularies: {
        v1: { id: 'v1', name: 'Lexicon', items: [{ id: 'vi-1', form: 'NOW' }], vocabLinks: [] },
      },
      client,
      projectId: 'proj-1',
    });

    const onError = () => {};
    doc.onError = onError;
    const at = '2026-08-28T13:46:43Z';
    const next = await doc.atAsOf(at);

    // The document and the one vocabulary, both at the same time.
    expect(asked).toEqual([
      ['documents.get', liveRaw.id, true, at],
      ['vocabLayers.get', 'v1', true, at],
    ]);
    expect(next.asOf).toBe(at);
    // The screen's error handler rides along: the snapshot reports to it too.
    expect(next.onError).toBe(onError);
    expect(next.project).toBe(project);
    expect(next.vocabularies.v1.items).toEqual([{ id: 'vi-1', form: 'THEN' }]);
    // The ORIGINAL doc is untouched, so the caller can keep rendering it.
    expect(doc.asOf).toBeNull();
    expect(doc.vocabularies.v1.items).toEqual([{ id: 'vi-1', form: 'NOW' }]);
    expect(doc.sentences[0].tokens[0].vocabItem?.form).toBe('NOW');
  });

  it('leaves out a vocabulary that did not exist yet, and keeps the copy on screen for one that fails', async () => {
    const twoVocabs = { ...project, vocabs: [{ id: 'v1' }, { id: 'v2' }] };
    const client = makeFakeClient();
    client.documents = { ...client.documents, get: async () => buildRawDoc() };
    client.vocabLayers = {
      get: async (id) => {
        if (id === 'v1') throw Object.assign(new Error('HTTP 404'), { status: 404 });
        throw Object.assign(new Error('HTTP 500'), { status: 500 });
      },
    };
    const doc = new IgtDocument({
      raw: buildRawDoc(),
      project: twoVocabs,
      vocabularies: {
        v1: { id: 'v1', name: 'New', items: [{ id: 'n' }], vocabLinks: [] },
        v2: { id: 'v2', name: 'Old', items: [{ id: 'o' }], vocabLinks: [] },
      },
      client,
      projectId: 'proj-1',
    });
    const errors = [];
    doc.onError = (msg) => errors.push(msg);
    const next = await doc.atAsOf('2026-08-28T13:46:43Z');
    expect(next.vocabularies.v1).toBeUndefined();
    expect(next.vocabularies.v2.items).toEqual([{ id: 'o' }]);
    expect(errors).toHaveLength(1);
  });

  it("shows the snapshot's vocab links, not the live document's", async () => {
    const liveRaw = buildRawDoc({ wordVocabs: [linkOn('w-1', 'lk-live', 'NOW')] });
    const snapRaw = buildRawDoc({ wordVocabs: [linkOn('w-1', 'lk-old', 'THEN')] });
    const client = makeFakeClient();
    client.documents = { ...client.documents, get: async () => snapRaw };
    const doc = new IgtDocument({
      raw: liveRaw,
      project,
      vocabularies: { v1: { id: 'v1', name: 'Lexicon', items: [], vocabLinks: [] } },
      client,
      projectId: 'proj-1',
    });
    expect(doc.sentences[0].tokens[0].vocabItem?.form).toBe('NOW');

    const next = await doc.atAsOf('2026-08-28T13:46:43Z');
    // The snapshot's link is present...
    expect(next.sentences[0].tokens[0].vocabItem?.form).toBe('THEN');
    // ...and the live doc's link did NOT leak across (the reason atAsOf strips
    // the folded links before handing the vocab table to the constructor).
    expect(next.vocabularies.v1.vocabLinks.map((l) => l.id)).toEqual(['lk-old']);
  });
});

describe('document-level + alignment mutations (tabs now depend on these)', () => {
  const metaProject = {
    id: 'proj-1',
    vocabs: [],
    config: { igt: { documentMetadata: [{ name: 'Date' }, { name: 'Speakers' }] } },
  };

  it('saveNameAndMetadata updates the name and patches only the fields that changed', async () => {
    const doc = makeDoc({
      raw: buildRawDoc({ metadata: { Date: 'x', Speakers: 'z', other: 1 } }),
      project: metaProject,
    });
    const ok = await doc.saveNameAndMetadata('New Name', { Date: 'y', Speakers: 'z' });
    expect(ok).toBe(true);
    const k = kinds(doc.client);
    expect(k).toContain('documents.update');
    expect(k).not.toContain('documents.setMetadata');
    const patch = doc.client.calls.find((c) => c.kind === 'documents.patchMetadata');
    expect(patch.args[1]).toEqual([{ op: 'set', path: ['Date'], value: 'y' }]);
    expect(doc.name).toBe('New Name');
    expect(doc._raw.metadata).toEqual({ Date: 'y', Speakers: 'z', other: 1 });
  });

  it('saveNameAndMetadata skips documents.update when name is unchanged', async () => {
    const doc = makeDoc({ raw: buildRawDoc({ metadata: {} }), project: metaProject });
    const ok = await doc.saveNameAndMetadata('Test Doc', { Date: 'q', Speakers: '' });
    expect(ok).toBe(true);
    const k = kinds(doc.client);
    expect(k).not.toContain('documents.update');
    const patch = doc.client.calls.find((c) => c.kind === 'documents.patchMetadata');
    expect(patch.args[1]).toEqual([{ op: 'set', path: ['Date'], value: 'q' }]);
  });

  it('saveNameAndMetadata never writes the shared plaid settings as a field', async () => {
    const doc = makeDoc({
      raw: buildRawDoc({ metadata: { plaid: { textDirection: 'rtl' } } }),
      project: metaProject,
    });
    expect(await doc.saveNameAndMetadata('Test Doc', { plaid: '', Date: 'q' })).toBe(true);
    const patch = doc.client.calls.find((c) => c.kind === 'documents.patchMetadata');
    expect(patch.args[1]).toEqual([{ op: 'set', path: ['Date'], value: 'q' }]);
    expect(doc._raw.metadata.plaid).toEqual({ textDirection: 'rtl' });
  });

  it('saveNameAndMetadata never writes a provenance key as a field', async () => {
    const doc = makeDoc({
      raw: buildRawDoc({ metadata: { prov: 'inferred' } }),
      project: metaProject,
    });
    expect(
      await doc.saveNameAndMetadata('Test Doc', { prov: '', provSource: 'x', Date: 'q' }),
    ).toBe(true);
    const patch = doc.client.calls.find((c) => c.kind === 'documents.patchMetadata');
    expect(patch.args[1]).toEqual([{ op: 'set', path: ['Date'], value: 'q' }]);
    expect(doc._raw.metadata.prov).toBe('inferred');
  });

  it('setMetadataKeys patches the keys it names and deletes a null one', async () => {
    const doc = makeDoc({ raw: buildRawDoc({ metadata: { keep: 1, vad: { a: 1 } } }) });
    const operation = vi.spyOn(doc.client, 'withOperation');
    expect(await doc.setMetadataKeys({ vad: null, seen: true }, 'Detect speech')).toBe(true);
    expect(operation.mock.calls.map((c) => c[0])).toEqual(['Detect speech']);
    const patch = doc.client.calls.find((c) => c.kind === 'documents.patchMetadata');
    expect(patch.args[1]).toEqual([
      { op: 'delete', path: ['vad'] },
      { op: 'set', path: ['seen'], value: true },
    ]);
    expect(kinds(doc.client)).not.toContain('documents.setMetadata');
    expect(doc._raw.metadata).toEqual({ keep: 1, seen: true });
  });

  it('clearSentences merges sentences into the first and deletes sentence spans (never bulk-deletes)', async () => {
    // The word layer nests in the sentence layer (and morphemes in words), so a
    // bulkDelete of sentence tokens would cascade-delete every word/morpheme.
    const raw = buildRawDoc({
      body: 'the cat',
      sentences: [
        { id: 's-1', begin: 0, end: 4 },
        { id: 's-2', begin: 4, end: 7 },
      ],
    });
    raw.textLayers[0].tokenLayers[0].spanLayers[0].spans = [
      { id: 'tr-1', tokens: ['s-1'], value: 'le' },
      { id: 'tr-2', tokens: ['s-2'], value: 'chat' },
    ];
    const client = makeFakeClient({ reloadDoc: raw });
    const doc = makeDoc({ raw, client });
    const ok = await doc.clearSentences();
    expect(ok).toBe(true);
    const k = kinds(doc.client);
    expect(k).not.toContain('tokens.bulkDelete');
    expect(k).not.toContain('tokens.bulkCreate');
    const merges = doc.client.calls.filter((c) => c.kind === 'tokens.merge');
    expect(merges.map((c) => c.args)).toEqual([['s-1', 's-2']]);
    const dels = doc.client.calls.filter((c) => c.kind === 'spans.bulkDelete');
    expect(dels.map((c) => [...c.args[0]].sort())).toEqual([['tr-1', 'tr-2']]);
  });

  // Reset to single sentence is one batch (one request: the client splits a
  // batch past the server's 1000 ops, and the parts do not land together), or
  // it is refused before anything is shown or sent.
  const manySentences = (n, fields) => {
    const raw = buildRawDoc({
      body: 'a'.repeat(n),
      words: [],
      morphemes: [],
      sentFields: fields,
      sentences: Array.from({ length: n }, (_, i) => ({ id: `s-${i}`, begin: i, end: i + 1 })),
    });
    raw.textLayers[0].tokenLayers[0].spanLayers.forEach((sl, f) => {
      sl.spans = Array.from({ length: n }, (_, i) => ({
        id: `sp-${f}-${i}`,
        tokens: [`s-${i}`],
        value: 'x',
      }));
    });
    return raw;
  };
  const ops = (client) =>
    client.calls.filter((c) => c.kind === 'tokens.merge' || c.kind.startsWith('spans.')).length;

  it('clearSentences on a long document with two sentence fields is one request', async () => {
    const raw = manySentences(400, ['Translation', 'Note']);
    const client = makeFakeClient({ reloadDoc: raw });
    const doc = makeDoc({ raw, client });
    expect(await doc.clearSentences()).toBe(true);
    expect(kinds(client).filter((k) => k === 'batch.submit')).toHaveLength(1);
    // 800 spans in two bulk deletes, and 399 merges: under the cap.
    expect(ops(client)).toBe(401);
    expect(client.calls.filter((c) => c.kind === 'spans.delete')).toEqual([]);
  });

  it('clearSentences past the cap is refused, with nothing sent and nothing changed', async () => {
    const raw = manySentences(1002, ['Translation']);
    const client = makeFakeClient({ reloadDoc: raw });
    const doc = makeDoc({ raw, client });
    expect(clearSentencesFits(doc.layerInfo)).toBe(false);
    expect(await doc.clearSentences()).toBe(false);
    expect(doc.error).toBe(TOO_MANY_SENTENCES);
    expect(ops(client)).toBe(0);
    expect(doc.sentences).toHaveLength(1002);
    expect(doc.layerInfo.spanLayers.sentence[0].spans).toHaveLength(1002);
  });

  it('createAlignment inserts text + creates the alignment token', async () => {
    const doc = makeDoc({ raw: digested() }); // body 'the cat', no existing alignments
    const ok = await doc.createAlignment({ text: 'hi', timeBegin: 0, timeEnd: 1 });
    expect(ok).toBe(true);
    const k = kinds(doc.client);
    expect(k).toContain('texts.update'); // insert the alignment text
    expect(k).toContain('tokens.create'); // the alignment token
  });

  it('createAlignment rejects empty text without calling the server', async () => {
    const doc = makeDoc();
    const ok = await doc.createAlignment({ text: '   ', timeBegin: 0, timeEnd: 1 });
    expect(ok).toBe(false);
    expect(doc.error).toBeTruthy();
    expect(kinds(doc.client)).not.toContain('texts.update');
  });

  it('updateAlignmentBounds patches metadata optimistically (no reload)', async () => {
    const raw = buildRawDoc({
      alignmentTokens: [
        { id: 'a-1', text: 'text-1', begin: 0, end: 3, metadata: { timeBegin: 0, timeEnd: 1 } },
      ],
    });
    const doc = makeDoc({ raw });
    expect(doc.alignmentTokens[0].metadata.timeBegin).toBe(0);
    const ok = await doc.updateAlignmentBounds('a-1', { timeBegin: 5, timeEnd: 6 });
    expect(ok).toBe(true);
    // PATCH (merge), not setMetadata (replace). A human-made segment stays
    // human: no prov keys appear (verifyOnEdit only stamps machine material).
    expect(kinds(doc.client)).toContain('tokens.patchMetadata');
    expect(doc.alignmentTokens[0].metadata).toEqual({ timeBegin: 5, timeEnd: 6 });
  });

  it('updateAlignmentBounds verifies a machine-made segment (write-contract rule 3)', async () => {
    const machine = { prov: 'inferred', provSource: 'service:asr', provDetail: { model: 'x' } };
    const raw = buildRawDoc({
      alignmentTokens: [
        {
          id: 'a-1',
          text: 'text-1',
          begin: 0,
          end: 3,
          metadata: { timeBegin: 0, timeEnd: 1, ...machine },
        },
      ],
    });
    const doc = makeDoc({ raw });
    const ok = await doc.updateAlignmentBounds('a-1', { timeBegin: 5, timeEnd: 6 });
    expect(ok).toBe(true);
    // prov/provSource/provDetail survive the merge and provConfirmed is stamped.
    expect(doc.alignmentTokens[0].metadata).toEqual({
      timeBegin: 5,
      timeEnd: 6,
      ...machine,
      provConfirmed: true,
    });
  });

  it('updateAlignmentBounds with the stored times writes nothing and confirms nothing', async () => {
    // A click on an edge grip with no drag sends the times the segment has.
    const machine = { prov: 'inferred', provSource: 'service:asr' };
    const raw = buildRawDoc({
      alignmentTokens: [
        {
          id: 'a-1',
          text: 'text-1',
          begin: 0,
          end: 3,
          metadata: { timeBegin: 1, timeEnd: 2, ...machine },
        },
      ],
    });
    const doc = makeDoc({ raw });
    const ok = await doc.updateAlignmentBounds('a-1', { timeBegin: 1.0001, timeEnd: 2 });
    expect(ok).toBe(true);
    expect(kinds(doc.client)).not.toContain('tokens.patchMetadata');
    expect(doc.alignmentTokens[0].metadata).toEqual({ timeBegin: 1, timeEnd: 2, ...machine });
  });

  it('updateAlignmentBounds refuses a range that runs into the same voice, and allows cross-talk', async () => {
    const raw = buildRawDoc({
      body: 'the cat sat',
      alignmentTokens: [
        {
          id: 'a-1',
          text: 'text-1',
          begin: 0,
          end: 3,
          metadata: { timeBegin: 0, timeEnd: 2, speaker: 'Ana' },
        },
        {
          id: 'a-2',
          text: 'text-1',
          begin: 4,
          end: 7,
          metadata: { timeBegin: 3, timeEnd: 5, speaker: 'Ana' },
        },
        {
          id: 'a-3',
          text: 'text-1',
          begin: 8,
          end: 11,
          metadata: { timeBegin: 6, timeEnd: 8, speaker: 'Ben' },
        },
      ],
    });
    const doc = makeDoc({ raw });
    // Ana's second segment dragged back over Ana's first: refused, nothing written.
    expect(await doc.updateAlignmentBounds('a-2', { timeBegin: 1, timeEnd: 5 })).toBe(false);
    expect(doc.error).toMatch(/previous segment ends at 0:02\.000/);
    expect(kinds(doc.client)).not.toContain('tokens.patchMetadata');
    // Ben's segment dragged back over Ana's: cross-talk, allowed.
    expect(await doc.updateAlignmentBounds('a-3', { timeBegin: 4, timeEnd: 8 })).toBe(true);
    expect(doc.alignmentTokens.find((t) => t.id === 'a-3').metadata).toMatchObject({
      timeBegin: 4,
      timeEnd: 8,
    });
  });

  it('updateAlignmentSpeaker confirms a machine-made segment, like any human edit', async () => {
    const machine = { prov: 'inferred', provSource: 'service:asr' };
    const raw = buildRawDoc({
      alignmentTokens: [
        {
          id: 'a-1',
          text: 'text-1',
          begin: 0,
          end: 3,
          metadata: { timeBegin: 0, timeEnd: 1, ...machine },
        },
      ],
    });
    const doc = makeDoc({ raw });
    expect(await doc.updateAlignmentSpeaker('a-1', 'Ana')).toBe(true);
    const patch = doc.client.calls.find((c) => c.kind === 'tokens.patchMetadata');
    expect(patch.args[1]).toEqual([
      { op: 'set', path: ['speaker'], value: 'Ana' },
      { op: 'set', path: ['provConfirmed'], value: true },
    ]);
    expect(doc.alignmentTokens[0].metadata).toEqual({
      timeBegin: 0,
      timeEnd: 1,
      ...machine,
      speaker: 'Ana',
      provConfirmed: true,
    });
  });

  it('confirmAlignment accepts a marked segment as it is, and leaves any other alone', async () => {
    const machine = { prov: 'inferred', provSource: 'service:asr' };
    const seg = (id, begin, end, metadata) => ({ id, text: 'text-1', begin, end, metadata });
    const raw = buildRawDoc({
      alignmentTokens: [
        seg('a-1', 0, 3, { timeBegin: 0, timeEnd: 1, ...machine }),
        seg('a-2', 4, 7, { timeBegin: 1, timeEnd: 2 }),
      ],
    });
    const doc = makeDoc({ raw });
    const saving = doc.confirmAlignment('a-1');
    // Shown before the server answers.
    const confirmed = { timeBegin: 0, timeEnd: 1, ...machine, provConfirmed: true };
    expect(doc.alignmentTokens[0].metadata).toEqual(confirmed);
    expect(await saving).toBe(true);
    // A person's, one accepted already and one that is gone write nothing.
    for (const id of ['a-2', 'a-1', 'a-9']) expect(await doc.confirmAlignment(id)).toBe(true);
    const sent = doc.client.calls.filter((c) => c.kind === 'tokens.patchMetadata');
    expect(sent.map((c) => c.args)).toEqual([
      ['a-1', [{ op: 'set', path: ['provConfirmed'], value: true }]],
    ]);
    const begun = doc.client.calls.filter((c) => c.kind === 'beginOperation').map((c) => c.args);
    expect(begun).toEqual([['Accept segment', { kind: 'review' }]]);
  });

  it('uploadMedia hands the progress callback to the client', async () => {
    const doc = makeDoc();
    const onProgress = () => {};
    const ok = await doc.uploadMedia(new Blob(['x']), { onProgress });
    expect(ok).toBe(true);
    const call = doc.client.calls.find((c) => c.kind === 'documents.uploadMedia');
    expect(call.args[0]).toBe('doc-1');
    expect(call.args[3]).toEqual({ onProgress });
  });

  // Deleting a segment leaves its text in the baseline unless asked not to,
  // and patches the document before the request goes out.
  it('deleteAlignment by default removes only the token; the text and words stay', async () => {
    const raw = buildRawDoc({
      alignmentTokens: [
        { id: 'a-1', text: 'text-1', begin: 0, end: 3, metadata: { timeBegin: 0, timeEnd: 1 } },
      ],
    });
    // A span pinned to the segment goes with it, as on the server.
    raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
      { id: 'sp-1', tokens: ['w-1'], value: 'DET' },
      { id: 'sp-2', tokens: ['a-1'], value: 'on the segment' },
    ];
    const doc = makeDoc({ raw });
    let seenWhenSent = null;
    doc.client.tokens.delete = async (...args) => {
      doc.client.calls.push({ kind: 'tokens.delete', args });
      seenWhenSent = doc.alignmentTokens.length;
      return {};
    };
    const ok = await doc.deleteAlignment('a-1');
    expect(ok).toBe(true);
    expect(kinds(doc.client)).toContain('tokens.delete');
    expect(kinds(doc.client)).not.toContain('texts.update');
    expect(seenWhenSent).toBe(0); // already gone locally when the request left
    expect(doc.body).toBe('the cat');
    expect(doc.alignmentTokens).toEqual([]);
    expect(doc.layerInfo.primaryTokenLayer.tokens.map((t) => t.id)).toEqual(['w-1', 'w-2']);
    expect(raw.textLayers[0].tokenLayers[1].spanLayers[0].spans.map((s) => s.id)).toEqual([
      'sp-1',
      'sp-2',
    ]); // the fixture is untouched: the patch works on a clone
    expect(doc.layerInfo.spanLayers.word[0].spans.map((s) => s.id)).toEqual(['sp-1']);
  });

  it('deleteAlignment with deleteText removes the text range', async () => {
    const raw = digested(
      buildRawDoc({
        alignmentTokens: [
          { id: 'a-1', text: 'text-1', begin: 0, end: 3, metadata: { timeBegin: 0, timeEnd: 1 } },
        ],
      }),
    );
    const doc = makeDoc({ raw });
    const ok = await doc.deleteAlignment('a-1', { deleteText: true });
    expect(ok).toBe(true);
    expect(kinds(doc.client)).toContain('texts.update'); // delete op on the body
    expect(doc.body).toBe('cat');
  });

  // A segment with no text has nothing for the text edit to delete, so the
  // cascade the deletion used to rely on never ran and the segment stayed.
  it('deleteAlignment with deleteText still deletes a segment that has no text', async () => {
    const raw = buildRawDoc({
      alignmentTokens: [
        { id: 'a-1', text: 'text-1', begin: 3, end: 3, metadata: { timeBegin: 0, timeEnd: 1 } },
      ],
    });
    const doc = makeDoc({ raw });
    const ok = await doc.deleteAlignment('a-1', { deleteText: true });
    expect(ok).toBe(true);
    expect(kinds(doc.client)).toContain('tokens.delete');
    expect(kinds(doc.client)).not.toContain('texts.update');
    expect(doc.alignmentTokens).toEqual([]);
    expect(doc.body).toBe('the cat');
  });

  it('deleteAlignments removes several segments in one request and leaves the text', async () => {
    const raw = buildRawDoc({
      alignmentTokens: [
        { id: 'a-1', text: 'text-1', begin: 0, end: 3, metadata: { timeBegin: 0, timeEnd: 1 } },
        { id: 'a-2', text: 'text-1', begin: 4, end: 4, metadata: { timeBegin: 1, timeEnd: 2 } },
        { id: 'a-3', text: 'text-1', begin: 4, end: 7, metadata: { timeBegin: 2, timeEnd: 3 } },
      ],
    });
    const doc = makeDoc({ raw });
    expect(await doc.deleteAlignments(['a-2', 'a-3', 'nope'])).toBe(true);
    const call = doc.client.calls.find((c) => c.kind === 'tokens.bulkDelete');
    expect(call.args[0]).toEqual(['a-2', 'a-3']);
    expect(doc.alignmentTokens.map((t) => t.id)).toEqual(['a-1']);
    expect(doc.body).toBe('the cat');
    expect(await doc.deleteAlignments(['nope'])).toBe(false);
  });

  it('deleteAlignment refuses an unknown segment', async () => {
    const doc = makeDoc();
    expect(await doc.deleteAlignment('nope')).toBe(false);
    expect(kinds(doc.client)).toEqual([]);
  });

  // alignBaseline makes a segment over text that is already there, by
  // offsets: the second "the" is the second one, never the first match.
  it('alignBaseline pins a token to the given code-point range without touching the body', async () => {
    const raw = buildRawDoc({
      body: 'the cat saw the dog',
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 4, end: 7 },
        { id: 'w-3', begin: 8, end: 11 },
        { id: 'w-4', begin: 12, end: 15 },
        { id: 'w-5', begin: 16, end: 19 },
      ],
      alignmentTokens: [
        { id: 'a-1', text: 'text-1', begin: 0, end: 7, metadata: { timeBegin: 0, timeEnd: 1 } },
      ],
    });
    const doc = makeDoc({ raw });
    const ok = await doc.alignBaseline({
      begin: 12,
      end: 19,
      timeBegin: 2,
      timeEnd: 3,
      speaker: 'Ana',
    });
    expect(ok).toBe(true);
    expect(kinds(doc.client)).not.toContain('texts.update');
    const create = doc.client.calls.find((c) => c.kind === 'tokens.create').args;
    expect(create.slice(0, 4)).toEqual(['alignL', 'text-1', 12, 19]);
    expect(create[5]).toEqual({ timeBegin: 2, timeEnd: 3, speaker: 'Ana' });
    expect(doc.body).toBe('the cat saw the dog');
    expect(doc.alignmentTokens.map((t) => [t.begin, t.end])).toEqual([
      [0, 7],
      [12, 19],
    ]);
  });

  it('alignBaseline refuses a range a neighbouring segment puts out of time order, an overlap, or nothing', async () => {
    const raw = buildRawDoc({
      body: 'the cat saw the dog',
      alignmentTokens: [
        { id: 'a-1', text: 'text-1', begin: 8, end: 11, metadata: { timeBegin: 2, timeEnd: 3 } },
      ],
    });
    const doc = makeDoc({ raw });
    // "the dog" lies after a segment that is later in time than [0, 1).
    expect(await doc.alignBaseline({ begin: 12, end: 19, timeBegin: 0, timeEnd: 1 })).toBe(false);
    expect(doc.error).toMatch(/out of time order/);
    // "cat saw" overlaps the existing segment (one starting with it may sit
    // either side of it).
    expect(await doc.alignBaseline({ begin: 4, end: 11, timeBegin: 2, timeEnd: 4 })).toBe(false);
    expect(doc.error).toMatch(/overlaps/);
    // A caret, a blank, and a range past the end are not selections.
    expect(await doc.alignBaseline({ begin: 4, end: 4, timeBegin: 0, timeEnd: 1 })).toBe(false);
    expect(await doc.alignBaseline({ begin: 3, end: 4, timeBegin: 0, timeEnd: 1 })).toBe(false);
    expect(await doc.alignBaseline({ begin: 12, end: 40, timeBegin: 3, timeEnd: 4 })).toBe(false);
    expect(kinds(doc.client)).toEqual([]);
    // The free stretch before the segment is fine.
    expect(await doc.alignBaseline({ begin: 0, end: 7, timeBegin: 0, timeEnd: 1 })).toBe(true);
  });

  // The three text-editing alignment mutations patch the document in place from
  // the batch's ids instead of refetching it: a full document GET grows with
  // the document and was the lag between Enter and the row appearing.
  it('createAlignment patches in place: no refetch, real id, the new text a sentence of its own', async () => {
    const doc = makeDoc({ raw: digested() }); // body 'the cat', one sentence [0,7), words the/cat
    const ok = await doc.createAlignment({ text: 'hi', timeBegin: 0, timeEnd: 1, speaker: 'Ana' });
    expect(ok).toBe(true);
    expect(kinds(doc.client)).not.toContain('documents.get');
    expect(doc.body).toBe('the cat\nhi');
    expect(doc.alignmentTokens).toHaveLength(1);
    const [a] = doc.alignmentTokens;
    expect(a.id).toMatch(/^tok-/); // the id the batch answered with, not a placeholder
    expect(a).toMatchObject({
      begin: 8,
      end: 10,
      metadata: { timeBegin: 0, timeEnd: 1, speaker: 'Ana' },
    });
    // The sentence the insert stretched is cut where the new text starts:
    // it keeps its id over its own text, and the new text is a sentence
    // under the id this page minted, made by the same batch.
    const [kept, own] = doc.layerInfo.sentenceTokenLayer.tokens;
    expect(kept).toEqual({ id: 's-1', text: 'text-1', begin: 0, end: 8 });
    expect(own).toMatchObject({ text: 'text-1', begin: 8, end: 10 });
    expect(own.id).toMatch(/^[0-9a-f-]{36}$/);
    // Words before the insert are untouched. The new text's words are the
    // server's ("Tokenize new text"), which this fake makes none of.
    expect(doc.layerInfo.primaryTokenLayer.tokens.map((t) => [t.begin, t.end])).toEqual([
      [0, 3],
      [4, 7],
    ]);
    expect(kinds(doc.client).filter((k) => k !== 'beginOperation' && k !== 'endOperation')).toEqual(
      ['texts.update', 'tokens.create', 'tokens.split', 'batch.submit'],
    );
  });

  it('createAlignment on an empty document seeds the sentence partition with the returned id', async () => {
    const raw = digested(buildRawDoc({ body: '', sentences: [], words: [], morphemes: [] }));
    const doc = makeDoc({ raw });
    const ok = await doc.createAlignment({ text: 'hello', timeBegin: 0, timeEnd: 2 });
    expect(ok).toBe(true);
    expect(kinds(doc.client)).not.toContain('documents.get');
    expect(doc.body).toBe('hello');
    expect(doc.alignmentTokens[0]).toMatchObject({ begin: 0, end: 5 });
    const [s] = doc.layerInfo.sentenceTokenLayer.tokens;
    expect(s.id).toMatch(/^tok-/);
    expect(s).toMatchObject({ begin: 0, end: 5 });
  });

  it('editAlignment shows the text in place at once, the segment keeping its id and the words resized or shifted', async () => {
    const raw = digested(
      buildRawDoc({
        body: 'the cat sat',
        words: [
          { id: 'w-1', begin: 0, end: 3 },
          { id: 'w-2', begin: 4, end: 7 },
          { id: 'w-3', begin: 8, end: 11 },
        ],
        alignmentTokens: [
          { id: 'a-1', text: 'text-1', begin: 4, end: 7, metadata: { timeBegin: 1, timeEnd: 2 } },
        ],
      }),
    );
    const doc = makeDoc({ raw });
    const saved = doc.editAlignment('a-1', { text: 'dogs', timeBegin: 1, timeEnd: 2 });
    // Shown before the server answers, with nothing deleted: which tokens go
    // is the answer's to say.
    expect(doc.body).toBe('the dogs sat');
    expect(doc.alignmentTokens.map((t) => [t.id, t.begin, t.end])).toEqual([['a-1', 4, 8]]);
    expect(doc.layerInfo.primaryTokenLayer.tokens.map((t) => [t.id, t.begin, t.end])).toEqual([
      ['w-1', 0, 3],
      ['w-2', 4, 8],
      ['w-3', 9, 12],
    ]);
    expect(doc.layerInfo.sentenceTokenLayer.tokens[0]).toMatchObject({ begin: 0, end: 12 });
    expect(await saved).toBe(true);
    const edit = doc.client.calls.find((c) => c.kind === 'texts.edit');
    expect(edit.args[1]).toEqual([{ type: 'replace', index: 4, length: 3, value: 'dogs' }]);
    expect(edit.args[3]).toMatchObject({ base: 'd:the cat sat' });
    expect(doc.client.calls.find((c) => c.kind === 'tokens.update').args.slice(0, 3)).toEqual([
      'a-1',
      4,
      8,
    ]);
    expect(kinds(doc.client)).not.toContain('tokens.create');
  });

  it('deleteAlignment in the middle keeps one separator and shifts what follows, in place', async () => {
    const raw = digested(
      buildRawDoc({
        body: 'the cat sat',
        words: [
          { id: 'w-1', begin: 0, end: 3 },
          { id: 'w-2', begin: 4, end: 7 },
          { id: 'w-3', begin: 8, end: 11 },
        ],
        alignmentTokens: [
          { id: 'a-1', text: 'text-1', begin: 4, end: 7, metadata: { timeBegin: 1, timeEnd: 2 } },
        ],
      }),
    );
    const doc = makeDoc({ raw });
    const ok = await doc.deleteAlignment('a-1', { deleteText: true });
    expect(ok).toBe(true);
    expect(kinds(doc.client)).not.toContain('documents.get');
    expect(doc.body).toBe('the sat');
    expect(doc.alignmentTokens).toEqual([]);
    expect(doc.layerInfo.primaryTokenLayer.tokens.map((t) => [t.id, t.begin, t.end])).toEqual([
      ['w-1', 0, 3],
      ['w-3', 4, 7],
    ]);
    expect(doc.layerInfo.sentenceTokenLayer.tokens[0]).toMatchObject({ begin: 0, end: 7 });
  });
});

describe('clearing an annotation cell', () => {
  it('deletes the existing span instead of storing an empty value', async () => {
    const raw = buildRawDoc();
    raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
      { id: 'sp-1', tokens: ['w-1'], value: 'DET' },
    ];
    const doc = makeDoc({ raw });
    const ok = await doc.updateTokenSpan('w-1', 'POS', '');
    expect(ok).toBe(true);
    expect(kinds(doc.client)).toContain('spans.delete');
    expect(kinds(doc.client)).not.toContain('spans.update');
    expect(doc.sentences[0].tokens[0].annotations.POS).toBeNull();
  });

  it('deletes a machine-made span too (no "verified empty" residue)', async () => {
    const raw = buildRawDoc();
    raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
      {
        id: 'sp-1',
        tokens: ['w-1'],
        value: 'DET',
        metadata: { prov: 'inferred', provSource: 'service:x' },
      },
    ];
    const doc = makeDoc({ raw });
    const ok = await doc.updateTokenSpan('w-1', 'POS', '');
    expect(ok).toBe(true);
    expect(kinds(doc.client)).toEqual(expect.arrayContaining(['spans.delete']));
    expect(kinds(doc.client)).not.toContain('spans.patchMetadata');
    expect(doc.sentences[0].tokens[0].annotations.POS).toBeNull();
  });

  it('is a no-op when there is nothing to clear', async () => {
    const doc = makeDoc();
    const ok = await doc.updateTokenSpan('w-1', 'POS', '');
    expect(ok).toBe(true);
    expect(kinds(doc.client)).not.toContain('spans.delete');
    expect(kinds(doc.client)).not.toContain('spans.create');
  });
});

describe('who is writing (provenance)', () => {
  const ANN = { id: 'ann@x.com', isAdmin: false };
  const LEAD = { id: 'lead@x.com', isAdmin: false };
  const ROOT = { id: 'root@x.com', isAdmin: true };
  const CONTRIBUTED = { prov: 'contributed', provSource: 'user:ann@x.com' };
  const MACHINE = { prov: 'inferred', provSource: 'service:x' };
  const REVIEW_ANN = { users: [ANN.id] };
  const projectWith = (review) => ({
    id: 'proj-1',
    vocabs: [],
    config: { plaid: review ? { review } : {}, igt: {} },
    maintainers: [LEAD.id],
    writers: [ANN.id],
  });
  const docAs = (user, review = REVIEW_ANN, client = makeFakeClient()) =>
    new IgtDocument({
      raw: buildRawDoc(),
      project: projectWith(review),
      vocabularies: {},
      client,
      projectId: 'proj-1',
      user,
    });

  it("a contributor is whoever the project's review lists name, whatever their role", () => {
    expect(docAs(ANN).contributorId).toBe('ann@x.com');
    expect(docAs(ANN, null).contributorId).toBe(null);
    expect(docAs(LEAD).contributorId).toBe(null);
    expect(docAs(ROOT).contributorId).toBe(null);
    expect(docAs(null).contributorId).toBe(null);
    expect(makeDoc().isContributor).toBe(false);
    // a maintainer can be reviewed too
    expect(docAs(LEAD, { users: [LEAD.id] }).contributorId).toBe('lead@x.com');
    // or a whole role, admins counting as maintainers
    expect(docAs(ANN, { roles: ['writer'] }).contributorId).toBe('ann@x.com');
    expect(docAs(LEAD, { roles: ['writer'] }).contributorId).toBe(null);
    expect(docAs(ROOT, { roles: ['maintainer'] }).contributorId).toBe('root@x.com');
  });

  it('a verifier writes plain and confirms what needs review, contributed included', async () => {
    const doc = docAs(LEAD);
    expect(doc.createStamp).toBe(null);
    expect(doc.editStamp(null)).toBe(null);
    expect(doc.editStamp(MACHINE)).toEqual({ provConfirmed: true });
    expect(doc.editStamp(CONTRIBUTED)).toEqual({ provConfirmed: true });
    expect(doc.editStamp({ ...MACHINE, provConfirmed: true })).toBe(null);
    expect(doc.confirmStamp(CONTRIBUTED)).toEqual({ provConfirmed: true });
    expect(doc.reviewable(CONTRIBUTED)).toBe(true);
    expect(doc.reviewableState('contributed')).toBe(true);
    expect(doc.adoptStamp('gloss:precedent', { value: 'cat' })).toEqual({
      prov: 'inferred',
      provSource: 'gloss:precedent',
      provConfirmed: true,
      provDetail: { value: 'cat' },
    });
  });

  it('a contributor stamps everything contributed and reviews machine proposals only', () => {
    const doc = docAs(ANN);
    expect(doc.createStamp).toEqual(CONTRIBUTED);
    expect(doc.editStamp(null)).toEqual({ ...CONTRIBUTED, provConfirmed: null });
    expect(doc.editStamp({ ...MACHINE, provConfirmed: true })).toEqual({
      ...CONTRIBUTED,
      provConfirmed: null,
    });
    expect(doc.confirmStamp(MACHINE)).toEqual({ ...CONTRIBUTED, provConfirmed: null });
    expect(doc.confirmStamp(CONTRIBUTED)).toBe(null);
    expect(doc.confirmStamp(null)).toBe(null);
    expect(doc.reviewable(MACHINE)).toBe(true);
    expect(doc.reviewable(CONTRIBUTED)).toBe(false);
    expect(doc.reviewableState('contributed')).toBe(false);
    expect(doc.adoptStamp('gloss:precedent', { value: 'cat' })).toEqual({
      ...CONTRIBUTED,
      provDetail: { value: 'cat', guess: 'gloss:precedent' },
    });
  });

  it("a contributor's new span, morpheme form edit and morpheme type edit carry the stamp", async () => {
    const client = makeFakeClient();
    const doc = docAs(ANN, REVIEW_ANN, client);
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'cat');
    const create = client.calls.find((c) => c.kind === 'spans.create');
    expect(create.args[3]).toEqual(CONTRIBUTED);
    expect(doc.sentences[0].tokens[0].morphemes[0].annotations.Gloss.metadata).toEqual(CONTRIBUTED);

    await doc.updateMorphemeForm('m-1', 'ca');
    const patch = client.calls.find((c) => c.kind === 'tokens.patchMetadata');
    expect(patch.args[1]).toEqual(metadataOps({ form: 'ca', ...CONTRIBUTED, provConfirmed: null }));
    expect(patch.args[1]).toContainEqual({ op: 'delete', path: ['provConfirmed'] });
    // The local copy applies the patch as the server does.
    const m = doc.sentences[0].tokens[0].morphemes[0];
    expect(m.metadata.prov).toBe('contributed');
    expect('provConfirmed' in m.metadata).toBe(false);
  });

  it("a contributor's edit of a confirmed span drops the confirmation on the server copy too", async () => {
    const client = makeFakeClient();
    const doc = docAs(ANN, REVIEW_ANN, client);
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', { ...MACHINE, provConfirmed: true });
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'NOM');
    const patch = client.calls.filter((c) => c.kind === 'spans.patchMetadata').pop();
    expect(applyMetadataOps({ ...MACHINE, provConfirmed: true }, patch.args[1])).toEqual(
      CONTRIBUTED,
    );
  });

  it("a contributor's discard leaves contributed work alone; a verifier's takes it", async () => {
    const asAnn = docAs(ANN);
    await asAnn.updateMorphemeSpan('m-1', 'Gloss', 'PL', CONTRIBUTED);
    await asAnn.updateMorphemeSpan('m-1', 'Gloss2', 'x', MACHINE).catch(() => {});
    expect(await asAnn.discardWordAnalysis('w-1')).toBe(true);
    expect(asAnn.sentences[0].tokens[0].morphemes[0].annotations.Gloss?.value).toBe('PL');

    const asLead = docAs(LEAD);
    await asLead.updateMorphemeSpan('m-1', 'Gloss', 'PL', CONTRIBUTED);
    expect(await asLead.discardWordAnalysis('w-1')).toBe(true);
    expect(asLead.sentences[0].tokens[0].morphemes[0].annotations.Gloss).toBeFalsy();
  });
});

describe('confirmWordAnalysis', () => {
  it('confirms the machine word token itself along with its morphemes, links and spans', async () => {
    const raw = buildRawDoc();
    const machine = { prov: 'inferred', provSource: 'service:punkt' };
    raw.textLayers[0].tokenLayers[1].tokens[0].metadata = { ...machine };
    raw.textLayers[0].tokenLayers[2].tokens[0].metadata = { form: 'ng', ...machine };
    raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
      { id: 'sp-1', tokens: ['w-1'], value: 'DET', metadata: { ...machine } },
    ];
    const doc = makeDoc({ raw });
    const ok = await doc.confirmWordAnalysis('w-1');
    expect(ok).toBe(true);
    const tokenPatches = doc.client.calls.filter((c) => c.kind === 'tokens.patchMetadata');
    expect(tokenPatches).toHaveLength(2); // word + its morpheme
    expect(kinds(doc.client)).toContain('spans.patchMetadata');
    const w = doc.sentences[0].tokens[0];
    expect(w.metadata.provConfirmed).toBe(true);
    expect(w.morphemes[0].metadata.provConfirmed).toBe(true);
    expect(w.annotations.POS.metadata.provConfirmed).toBe(true);
  });

  // An accept with nothing guessed in it reviews stored work: its operation
  // is of kind review, as a reader of the audit log counts it.
  it('an accept that adopts nothing is a review operation', async () => {
    const raw = buildRawDoc();
    raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
      {
        id: 'sp-1',
        tokens: ['w-1'],
        value: 'DET',
        metadata: { prov: 'inferred', provSource: 's' },
      },
    ];
    const doc = makeDoc({ raw });
    expect(await doc.confirmWordAnalysis('w-1')).toBe(true);
    const begun = doc.client.calls.filter((c) => c.kind === 'beginOperation').map((c) => c.args);
    expect(begun).toEqual([['Accept word analysis', { kind: 'review' }]]);
  });

  it('is a no-op when nothing on the word is machine-unverified and nothing is adopted', async () => {
    const doc = makeDoc();
    const ok = await doc.confirmWordAnalysis('w-1');
    expect(ok).toBe(true);
    expect(kinds(doc.client)).not.toContain('tokens.patchMetadata');
  });

  it('writes adopted guesses as spans, on the layer each target scope owns', async () => {
    const doc = makeDoc();
    const guessed = (source, value) => ({
      prov: 'inferred',
      provSource: source,
      provConfirmed: true,
      provDetail: { value },
    });
    const ok = await doc.confirmWordAnalysis('w-1', [
      { targetId: 'w-1', field: 'POS', value: 'DET', metadata: guessed('gloss:precedent', 'DET') },
      { targetId: 'm-1', field: 'Gloss', value: 'the', metadata: guessed('vocab:entry', 'the') },
    ]);
    expect(ok).toBe(true);
    const creates = doc.client.calls.filter((c) => c.kind === 'spans.create');
    expect(creates.map((c) => c.args.slice(0, 3))).toEqual([
      ['wsl-0', ['w-1'], 'DET'],
      ['msl-0', ['m-1'], 'the'],
    ]);
    // Born verified: a person pressed the key, so the value needs no review.
    expect(creates[0].args[3].provConfirmed).toBe(true);
    expect(creates[0].args[3].provSource).toBe('gloss:precedent');
  });

  it('skips an adoption whose cell has gained a value since the render', async () => {
    const raw = buildRawDoc();
    raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
      { id: 'sp-1', tokens: ['w-1'], value: 'N', metadata: {} },
    ];
    const doc = makeDoc({ raw });
    const ok = await doc.confirmWordAnalysis('w-1', [
      { targetId: 'w-1', field: 'POS', value: 'DET', metadata: {} },
    ]);
    expect(ok).toBe(true);
    expect(kinds(doc.client)).not.toContain('spans.create');
  });

  // A stored empty value (an import or another app can leave one) draws as
  // an empty cell showing the guess, and Enter on that cell writes the guess
  // over it. The whole-word accept does the same, on the span that is there.
  it('writes an adopted guess over a stored empty value, on that span', async () => {
    const raw = buildRawDoc();
    raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
      {
        id: 'sp-1',
        tokens: ['w-1'],
        value: '',
        metadata: { prov: 'inferred', provSource: 'import:x' },
      },
    ];
    const doc = makeDoc({ raw });
    const stamp = {
      prov: 'inferred',
      provSource: 'gloss:precedent',
      provConfirmed: true,
      provDetail: { value: 'DET' },
    };
    const ok = await doc.confirmWordAnalysis('w-1', [
      { targetId: 'w-1', field: 'POS', value: 'DET', metadata: stamp },
    ]);
    expect(ok).toBe(true);
    expect(kinds(doc.client)).not.toContain('spans.create');
    const updates = doc.client.calls.filter((c) => c.kind === 'spans.update');
    expect(updates.map((c) => c.args.slice(0, 2))).toEqual([['sp-1', 'DET']]);
    const pos = doc.sentences[0].tokens[0].annotations.POS;
    expect(pos.value).toBe('DET');
    expect(pos.metadata.provSource).toBe('gloss:precedent');
    expect(pos.metadata.provConfirmed).toBe(true);
    const begun = doc.client.calls.filter((c) => c.kind === 'beginOperation').map((c) => c.args);
    expect(begun).toEqual([['Accept word analysis', { kind: 'guess-adoption' }]]);
  });

  it('names the adoptions it writes, and none it skips', () => {
    const raw = buildRawDoc();
    raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
      { id: 'sp-1', tokens: ['w-1'], value: 'N', metadata: {} },
    ];
    const doc = makeDoc({ raw });
    const pos = { targetId: 'w-1', field: 'POS', value: 'DET', metadata: {} };
    const gloss = { targetId: 'm-1', field: 'Gloss', value: 'the', metadata: {} };
    const outside = { targetId: 'w-2', field: 'POS', value: 'N', metadata: {} };
    expect(doc.wordAdoptionsWritten('w-1', [pos, gloss, outside])).toEqual([gloss]);
    expect(doc.wordAdoptionsWritten('nope', [gloss])).toEqual([]);
  });

  it('ignores an adoption aimed at a token outside this word', async () => {
    const doc = makeDoc();
    const ok = await doc.confirmWordAnalysis('w-1', [
      { targetId: 'w-2', field: 'POS', value: 'N', metadata: {} },
    ]);
    expect(ok).toBe(true);
    expect(kinds(doc.client)).not.toContain('spans.create');
  });
});

describe('discardSentenceSpan', () => {
  const machine = { prov: 'inferred', provSource: 'service:translate' };

  const withTranslation = (metadata) => {
    const raw = buildRawDoc();
    raw.textLayers[0].tokenLayers[0].spanLayers[0].spans = [
      { id: 'tr-1', tokens: ['s-1'], value: 'the cat', metadata },
    ];
    return makeDoc({ raw });
  };

  it('deletes a machine-made translation nobody has vouched for', async () => {
    const doc = withTranslation({ ...machine });
    const ok = await doc.discardSentenceSpan('s-1', 'Translation');
    expect(ok).toBe(true);
    expect(doc.client.calls.filter((c) => c.kind === 'spans.delete')).toHaveLength(1);
    expect(doc.sentences[0].annotations.Translation).toBe(null);
  });

  it('leaves a human translation alone', async () => {
    const doc = withTranslation({});
    const ok = await doc.discardSentenceSpan('s-1', 'Translation');
    expect(ok).toBe(true);
    expect(kinds(doc.client)).not.toContain('spans.delete');
    expect(doc.sentences[0].annotations.Translation.value).toBe('the cat');
  });

  it('leaves a confirmed machine translation alone', async () => {
    const doc = withTranslation({ ...machine, provConfirmed: true });
    const ok = await doc.discardSentenceSpan('s-1', 'Translation');
    expect(ok).toBe(true);
    expect(kinds(doc.client)).not.toContain('spans.delete');
  });

  it('is a no-op when the sentence has no value at all', async () => {
    const doc = makeDoc();
    const ok = await doc.discardSentenceSpan('s-1', 'Translation');
    expect(ok).toBe(true);
    expect(kinds(doc.client)).not.toContain('spans.delete');
  });
});

describe('discardWordAnalysis', () => {
  const machine = { prov: 'inferred', provSource: 'service:polygloss-analyzer' };

  it('deletes machine morphemes/spans/links and resets a machine first morpheme', async () => {
    const raw = buildRawDoc({
      words: [{ id: 'w-1', begin: 0, end: 3 }],
      morphemes: [
        { id: 'm-1', begin: 0, end: 3, precedence: 1, metadata: { form: 'ab', ...machine } },
        { id: 'm-2', begin: 0, end: 3, precedence: 2, metadata: { form: 'c', ...machine } },
      ],
      body: 'abc',
    });
    raw.textLayers[0].tokenLayers[2].spanLayers[0].spans = [
      { id: 'sp-1', tokens: ['m-1'], value: 'X', metadata: { ...machine } },
      { id: 'sp-2', tokens: ['m-2'], value: 'Y', metadata: { ...machine } },
    ];
    const doc = makeDoc({ raw });
    const ok = await doc.discardWordAnalysis('w-1');
    expect(ok).toBe(true);
    const calls = doc.client.calls;
    // m-2 is deleted as a token (its span cascades — NOT deleted separately)
    expect(calls.filter((c) => c.kind === 'tokens.delete').map((c) => c.args[0])).toEqual(['m-2']);
    expect(calls.filter((c) => c.kind === 'spans.delete').map((c) => c.args[0])).toEqual(['sp-1']);
    const reset = calls.find((c) => c.kind === 'tokens.patchMetadata');
    expect(reset.args[0]).toBe('m-1');
    expect(reset.args[1]).toEqual(
      expect.arrayContaining([
        { op: 'delete', path: ['form'] },
        { op: 'delete', path: ['morphType'] },
        { op: 'delete', path: ['prov'] },
        { op: 'delete', path: ['provSource'] },
      ]),
    );
    expect(kinds(doc.client)).not.toContain('tokens.update');
  });

  it('keeps human pieces and renumbers survivors', async () => {
    const raw = buildRawDoc({
      words: [{ id: 'w-1', begin: 0, end: 3 }],
      morphemes: [
        { id: 'm-1', begin: 0, end: 3, precedence: 1, metadata: { form: 'a' } },
        { id: 'm-2', begin: 0, end: 3, precedence: 2, metadata: { form: 'b', ...machine } },
        { id: 'm-3', begin: 0, end: 3, precedence: 3, metadata: { form: 'c' } },
      ],
      body: 'abc',
    });
    const doc = makeDoc({ raw });
    expect(await doc.discardWordAnalysis('w-1')).toBe(true);
    const calls = doc.client.calls;
    expect(calls.filter((c) => c.kind === 'tokens.delete').map((c) => c.args[0])).toEqual(['m-2']);
    const upd = calls.filter((c) => c.kind === 'tokens.update');
    expect(upd.map((c) => [c.args[0], c.args[3]])).toEqual([['m-3', 2]]);
    expect(kinds(doc.client)).not.toContain('tokens.patchMetadata');
  });

  // H-SERVICES-1: a model cut the word, and a person glossed one of its pieces.
  const cutWord = (gloss) => {
    const raw = buildRawDoc({
      words: [{ id: 'w-1', begin: 0, end: 4 }],
      morphemes: [
        { id: 'm-1', begin: 0, end: 4, precedence: 1, metadata: { form: 'dog', ...machine } },
        { id: 'm-2', begin: 0, end: 4, precedence: 2, metadata: { form: 'x', ...machine } },
        { id: 'm-3', begin: 0, end: 4, precedence: 3, metadata: { form: 's', ...machine } },
      ],
      body: 'dogs',
    });
    raw.textLayers[0].tokenLayers[2].spanLayers[0].spans = [
      { id: 'sp-1', tokens: ['m-1'], value: 'dog', metadata: { ...machine } },
      { id: 'sp-2', tokens: ['m-2'], value: 'X', metadata: { ...machine } },
      { id: 'sp-3', tokens: ['m-3'], value: 'PL', metadata: gloss },
    ];
    return makeDoc({ raw });
  };

  it.each([
    ['typed', {}],
    ['confirmed', { ...machine, provConfirmed: true }],
  ])('keeps a machine morpheme whose gloss a person %s', async (_, gloss) => {
    const doc = cutWord(gloss);
    expect(doc.canDiscardWord('w-1')).toBe(true);
    expect(await doc.discardWordAnalysis('w-1')).toBe(true);
    const calls = doc.client.calls;
    const deleted = (kind) => calls.filter((c) => c.kind === kind).map((c) => c.args[0]);
    expect(deleted('tokens.delete')).toEqual(['m-2']);
    expect(deleted('spans.delete')).toEqual(['sp-1']);
    // The first keeps its form: reset beside "s", it would read as the whole
    // word.
    expect(deleted('tokens.patchMetadata')).toEqual([]);
    const shown = doc.sentences[0].tokens[0].morphemes;
    expect(shown.map((m) => [m.id, m.metadata.form])).toEqual([
      ['m-1', 'dog'],
      ['m-3', 's'],
    ]);
    expect(shown[1].annotations.Gloss.value).toBe('PL');
    // Nothing is left for a second press.
    expect(doc.canDiscardWord('w-1')).toBe(false);
  });

  // One table for both sides: plaid-agent's test_tools.py runs the assistant's
  // discard_analysis on the same cases. Morphemes count from 1.
  it.each(discardCases)('does what the assistant does: $name', async (c) => {
    const made = { machine, person: {}, confirmed: { ...machine, provConfirmed: true } };
    const raw = buildRawDoc({
      words: [{ id: 'w-1', begin: 0, end: 4 }],
      morphemes: c.morphemes.map((m, i) => ({
        id: `m-${i + 1}`,
        begin: 0,
        end: 4,
        precedence: i + 1,
        metadata: { form: `f${i + 1}`, ...made[m.made] },
      })),
      body: 'dogs',
    });
    const on = (key, build) =>
      c.morphemes.flatMap((m, i) => (m[key] ? [build(i + 1, { ...made[m[key]] })] : []));
    raw.textLayers[0].tokenLayers[2].spanLayers[0].spans = on('gloss', (n, metadata) => ({
      id: `g-${n}`,
      tokens: [`m-${n}`],
      value: 'X',
      metadata,
    }));
    const item = { id: 'i-1', form: 'x', metadata: { morphType: 'suffix' } };
    const vocabLinks = on('link', (n, metadata) => ({
      id: `l-${n}`,
      tokens: [`m-${n}`],
      vocabItem: item,
      metadata,
    }));
    const doc = makeDoc({ raw, vocabularies: { v1: { id: 'v1', items: [item], vocabLinks } } });
    const { deleted, reset, renumbered } = c;
    const some = Object.values(deleted).some((ids) => ids.length) || !!reset;
    expect(doc.canDiscardWord('w-1')).toBe(some);
    expect(await doc.discardWordAnalysis('w-1')).toBe(true);
    const args = (kind) => doc.client.calls.filter((x) => x.kind === kind).map((x) => x.args);
    const ids = (kind) => args(kind).map((a) => a[0]);
    expect(ids('tokens.delete')).toEqual(deleted.morphemes.map((n) => `m-${n}`));
    expect(ids('spans.delete')).toEqual(deleted.glosses.map((n) => `g-${n}`));
    expect(ids('vocabLinks.delete')).toEqual(deleted.links.map((n) => `l-${n}`));
    // A morpheme that stays keeps the type its entry gave it.
    const typed = c.typed.map((n) => `m-${n}`);
    expect(ids('tokens.patchMetadata')).toEqual([...(reset ? [`m-${reset}`] : []), ...typed]);
    const own = doc.sentences[0].tokens[0].morphemes;
    typed.forEach((id) => expect(own.find((m) => m.id === id).morphType).toBe('suffix'));
    expect(args('tokens.update').map((a) => [a[0], a[3]])).toEqual(
      renumbered.map(([n, precedence]) => [`m-${n}`, precedence]),
    );
  });

  it('is a no-op when nothing on the word is machine-unverified', async () => {
    const doc = makeDoc();
    expect(await doc.discardWordAnalysis('w-1')).toBe(true);
    expect(doc.client.calls.filter((c) => c.kind.endsWith('.delete'))).toHaveLength(0);
  });
});

describe('an entry may be linked from words and morphemes alike', () => {
  it('links a word to an item already linked from a morpheme', async () => {
    const doc = makeDoc({
      vocabularies: {
        v1: {
          id: 'v1',
          items: [{ id: 'i-1', form: 'foo' }],
          vocabLinks: [{ id: 'l1', tokens: ['m-1'], vocabItem: { id: 'i-1', form: 'foo' } }],
        },
      },
    });
    expect(await doc.linkVocab('w-1', 'i-1')).toBe(true);
    expect(kinds(doc.client)).toContain('vocabLinks.create');
  });

  it('Accept suggestions writes both kinds of link suggestion for one item', async () => {
    const doc = makeDoc({
      vocabularies: { v1: { id: 'v1', items: [{ id: 'i-1', form: 'foo' }], vocabLinks: [] } },
    });
    const n = await acceptLinks(
      doc,
      [
        { tokenId: 'm-1', vocabItemId: 'i-1' },
        { tokenId: 'w-1', vocabItemId: 'i-1' },
      ],
      'rule:test',
    );
    expect(n).toBe(2);
    const bulk = doc.client.calls.find((c) => c.kind === 'vocabLinks.bulkCreate');
    expect(bulk.args[0].map((l) => l.tokens[0])).toEqual(['m-1', 'w-1']);
  });
});

// A study reads the audit log and the provenance: what a built-in rule links
// is a service run naming the rule, and each link names the rule and its
// version.
describe('links by a built-in rule', () => {
  const detail = { model: 'builtin:precedent', version: '0.0.0+0123abcd' };
  const tags = { kind: 'service-run', ref: 'builtin:precedent' };

  it('Accept suggestions stamps the link rule and its version, under a service run naming it', async () => {
    const doc = makeDoc({
      vocabularies: { v1: { id: 'v1', items: [{ id: 'i-1', form: 'foo' }], vocabLinks: [] } },
    });
    const n = await acceptLinks(doc, [{ tokenId: 'w-1', vocabItemId: 'i-1' }], 'rule:test', {
      detail,
      ...tags,
    });
    expect(n).toBe(1);
    expect(doc.client.calls[0]).toEqual({
      kind: 'beginOperation',
      args: ['Accept suggestions', tags],
    });
    const bulk = doc.client.calls.find((c) => c.kind === 'vocabLinks.bulkCreate');
    expect(bulk.args[0][0].metadata).toEqual({
      prov: 'inferred',
      provSource: 'rule:test',
      provDetail: detail,
    });
  });
});

// The rule-based tokenizer is a built-in service: its words are one service
// run naming it. Words are substrate, which the provenance convention leaves
// unstamped, so they carry nothing else.
describe('the built-in tokenizer', () => {
  it('is one service run naming the rule, and stamps no provenance on the words', async () => {
    const doc = makeDoc({ raw: buildRawDoc({ body: 'the cat', words: [], morphemes: [] }) });
    expect(await doc.tokenize()).toBe(2);
    expect(doc.client.calls[0]).toEqual({
      kind: 'beginOperation',
      args: ['Tokenize', { kind: 'service-run', ref: 'builtin:rule-based-punctuation' }],
    });
    const bulk = doc.client.calls.find((c) => c.kind === 'tokens.bulkCreate');
    expect(bulk.args[0]).toHaveLength(2);
    for (const t of bulk.args[0]) expect(t.metadata).toBeUndefined();
  });
});

describe('confirmWordCell', () => {
  const machine = { prov: 'inferred', provSource: 'service:x' };
  const raw = () => {
    const r = buildRawDoc();
    r.textLayers[0].tokenLayers[2].tokens[0].metadata = { form: 'the', ...machine };
    r.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
      { id: 'pos-1', tokens: ['w-1'], value: 'DET', metadata: { ...machine } },
    ];
    r.textLayers[0].tokenLayers[2].spanLayers[0].spans = [
      { id: 'gl-1', tokens: ['m-1'], value: 'DEF', metadata: { ...machine } },
    ];
    return r;
  };
  const SET = [{ op: 'set', path: ['provConfirmed'], value: true }];

  it('confirms one span and leaves the rest of the word', async () => {
    const doc = makeDoc({ raw: raw() });
    expect(await doc.confirmWordCell({ scope: 'morpheme', spanId: 'gl-1' })).toBe(true);
    const sent = doc.client.calls.filter((c) => c.kind.endsWith('patchMetadata'));
    expect(sent.map((c) => [c.kind, ...c.args])).toEqual([['spans.patchMetadata', 'gl-1', SET]]);
    const w = doc.sentences[0].tokens[0];
    expect(w.morphemes[0].annotations.Gloss.metadata).toMatchObject({
      ...machine,
      provConfirmed: true,
    });
    expect(w.morphemes[0].annotations.Gloss.value).toBe('DEF');
    expect(w.annotations.POS.metadata.provConfirmed).toBeUndefined();
    expect(w.morphemes[0].metadata.provConfirmed).toBeUndefined();
    const begun = doc.client.calls.filter((c) => c.kind === 'beginOperation').map((c) => c.args);
    expect(begun).toEqual([['Accept Gloss', { kind: 'review' }]]);
  });

  it('confirms a morpheme form on its token', async () => {
    const doc = makeDoc({ raw: raw() });
    expect(await doc.confirmWordCell({ morphemeId: 'm-1' })).toBe(true);
    const sent = doc.client.calls.filter((c) => c.kind.endsWith('patchMetadata'));
    expect(sent.map((c) => [c.kind, ...c.args])).toEqual([['tokens.patchMetadata', 'm-1', SET]]);
    const w = doc.sentences[0].tokens[0];
    expect(w.morphemes[0].metadata.provConfirmed).toBe(true);
    expect(w.morphemes[0].annotations.Gloss.metadata.provConfirmed).toBeUndefined();
    const begun = doc.client.calls.filter((c) => c.kind === 'beginOperation').map((c) => c.args);
    expect(begun).toEqual([['Accept morpheme form', { kind: 'review' }]]);
  });

  it('is a no-op for a person’s, a confirmed, an unknown or an other-scope cell', async () => {
    const r = raw();
    r.textLayers[0].tokenLayers[1].spanLayers[0].spans[0].metadata = {};
    r.textLayers[0].tokenLayers[2].spanLayers[0].spans[0].metadata.provConfirmed = true;
    const doc = makeDoc({ raw: r });
    expect(await doc.confirmWordCell({ scope: 'word', spanId: 'pos-1' })).toBe(true);
    expect(await doc.confirmWordCell({ scope: 'morpheme', spanId: 'gl-1' })).toBe(true);
    expect(await doc.confirmWordCell({ scope: 'word', spanId: 'nope' })).toBe(true);
    // A span looked for in the other scope is not found.
    expect(await doc.confirmWordCell({ scope: 'word', spanId: 'gl-1' })).toBe(true);
    expect(await doc.confirmWordCell({ morphemeId: 'm-2' })).toBe(true);
    expect(kinds(doc.client).filter((k) => k.endsWith('patchMetadata'))).toEqual([]);
  });
});

describe('confirmSentenceSpan', () => {
  const machine = { prov: 'inferred', provSource: 'service:llm-translator' };
  const withTranslation = (metadata) => {
    const raw = buildRawDoc();
    const sid = raw.textLayers[0].tokenLayers[0].tokens[0].id;
    raw.textLayers[0].tokenLayers[0].spanLayers[0].spans = [
      { id: 'tr-1', tokens: [sid], value: 'the cat', ...(metadata ? { metadata } : {}) },
    ];
    return { raw, sid };
  };

  it('patches provConfirmed onto a machine-made translation and keeps its value', async () => {
    const { raw, sid } = withTranslation({ ...machine });
    const doc = makeDoc({ raw });
    expect(await doc.confirmSentenceSpan(sid, 'Translation')).toBe(true);
    const patch = doc.client.calls.find((c) => c.kind === 'spans.patchMetadata');
    expect(patch.args).toEqual(['tr-1', [{ op: 'set', path: ['provConfirmed'], value: true }]]);
    const span = doc.sentences[0].annotations.Translation;
    expect(span.value).toBe('the cat');
    expect(span.metadata).toMatchObject({ ...machine, provConfirmed: true });
  });

  it('is a review operation', async () => {
    const { raw, sid } = withTranslation({ ...machine });
    const doc = makeDoc({ raw });
    await doc.confirmSentenceSpan(sid, 'Translation');
    const begun = doc.client.calls.filter((c) => c.kind === 'beginOperation').map((c) => c.args);
    expect(begun).toEqual([['Accept Translation', { kind: 'review' }]]);
  });

  it('is a no-op for human, verified, or absent translations', async () => {
    for (const meta of [null, { ...machine, provConfirmed: true }]) {
      const { raw, sid } = withTranslation(meta);
      const doc = makeDoc({ raw });
      expect(await doc.confirmSentenceSpan(sid, 'Translation')).toBe(true);
      expect(kinds(doc.client)).not.toContain('spans.patchMetadata');
    }
    const doc = makeDoc();
    expect(await doc.confirmSentenceSpan(doc.sentences[0].id, 'Translation')).toBe(true);
    expect(await doc.confirmSentenceSpan(doc.sentences[0].id, 'Nope')).toBe(false);
  });
});

describe('multi-word expressions', () => {
  // Four words: "the cat sat down".
  const raw = () =>
    buildRawDoc({
      body: 'the cat sat down',
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 4, end: 7 },
        { id: 'w-3', begin: 8, end: 11 },
        { id: 'w-4', begin: 12, end: 16 },
      ],
    });
  const vocabs = (links = []) => ({
    v1: {
      id: 'v1',
      name: 'Lexicon',
      items: [
        { id: 'i-cat', form: 'cat', metadata: { morphType: 'stem' } },
        { id: 'i-sit', form: 'sit down', metadata: { morphType: 'phrase' } },
        { id: 'i-alt', form: 'sit down', metadata: { morphType: 'phrase' } },
      ],
      vocabLinks: links,
    },
  });
  const project = { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } };

  it('derives an MWE with lanes and a bracket piece per column', () => {
    const doc = makeDoc({
      raw: raw(),
      project,
      vocabularies: vocabs([
        { id: 'lk-1', tokens: ['w-3', 'w-4'], vocabItem: { id: 'i-sit', form: 'sit down' } },
        { id: 'lk-w', tokens: ['w-2'], vocabItem: { id: 'i-cat', form: 'cat' } },
      ]),
    });
    const s = doc.sentences[0];
    expect(s.mweLanes).toBe(1);
    expect(s.mwes).toHaveLength(1);
    expect(s.mwes[0]).toMatchObject({
      linkId: 'lk-1',
      lane: 0,
      first: 2,
      last: 3,
      memberTokenIds: ['w-3', 'w-4'],
      partial: false,
      prov: 'human',
    });
    expect(s.tokens.map((t) => t.mwePieces[0]?.piece ?? null)).toEqual([
      null,
      null,
      'start',
      'end',
    ]);
    // A word's own link is untouched by MWEs.
    expect(s.tokens[1].vocabItem?.form).toBe('cat');
    expect(s.tokens[1].mwePieces).toEqual([null]);
  });

  it('stacks overlapping MWEs on separate lanes and dots a skipped word', () => {
    const doc = makeDoc({
      raw: raw(),
      project,
      vocabularies: vocabs([
        { id: 'lk-1', tokens: ['w-1', 'w-2', 'w-3'], vocabItem: { id: 'i-sit', form: 'a' } },
        { id: 'lk-2', tokens: ['w-2', 'w-4'], vocabItem: { id: 'i-alt', form: 'b' } },
      ]),
    });
    const s = doc.sentences[0];
    expect(s.mweLanes).toBe(2);
    expect(s.mwes.map((e) => [e.linkId, e.lane])).toEqual([
      ['lk-1', 0],
      ['lk-2', 1],
    ]);
    expect(s.tokens.map((t) => t.mwePieces.map((p) => p?.piece ?? null))).toEqual([
      ['start', null],
      ['mid', 'start'],
      ['end', 'pass'],
      [null, 'end'],
    ]);
  });

  it('draws only the members that exist, and marks the MWE partial', () => {
    const doc = makeDoc({
      raw: raw(),
      project,
      vocabularies: vocabs([
        { id: 'lk-1', tokens: ['w-1', 'w-gone', 'w-3'], vocabItem: { id: 'i-sit', form: 'x' } },
        { id: 'lk-2', tokens: ['w-4', 'w-gone'], vocabItem: { id: 'i-alt', form: 'y' } },
      ]),
    });
    const s = doc.sentences[0];
    expect(s.mwes.map((e) => e.linkId)).toEqual(['lk-1']);
    expect(s.mwes[0].partial).toBe(true);
    expect(s.tokens.map((t) => t.mwePieces[0]?.piece ?? null)).toEqual([
      'start',
      'pass',
      'end',
      null,
    ]);
  });

  it('linkMwe links the words in text order and leaves their own links alone', async () => {
    const client = makeFakeClient();
    const doc = makeDoc({
      raw: raw(),
      project,
      client,
      vocabularies: vocabs([
        { id: 'lk-w', tokens: ['w-3'], vocabItem: { id: 'i-cat', form: 'cat' } },
      ]),
    });
    expect(await doc.linkMwe(['w-4', 'w-3'], 'i-sit')).toBe(true);
    const create = client.calls.find((c) => c.kind === 'vocabLinks.create');
    expect(create.args[0]).toBe('i-sit');
    expect(create.args[1]).toEqual(['w-3', 'w-4']);
    const s = doc.sentences[0];
    expect(s.mwes[0].item.form).toBe('sit down');
    expect(s.tokens[2].vocabItem?.form).toBe('cat');
  });

  it('refuses fewer than two distinct words', async () => {
    const doc = makeDoc({ raw: raw(), project, vocabularies: vocabs() });
    expect(await doc.linkMwe(['w-1', 'w-1'], 'i-sit')).toBe(false);
    expect(doc.error).toMatch(/two or more words/);
    expect(await doc.linkMwe(['w-1', 'm-1'], 'i-sit')).toBe(false);
  });

  it('refuses words of two sentences, when linking and when changing the words', async () => {
    const twoSentences = () => {
      const r = raw();
      const layer = r.textLayers[0].tokenLayers.find((l) => l.tokens.some((t) => t.id === 's-1'));
      const first = layer.tokens.find((t) => t.id === 's-1');
      layer.tokens.push({ ...first, id: 's-2', begin: 8 });
      first.end = 7;
      return r;
    };
    const client = makeFakeClient();
    const doc = makeDoc({
      raw: twoSentences(),
      project,
      client,
      vocabularies: vocabs([
        { id: 'lk-1', tokens: ['w-3', 'w-4'], vocabItem: { id: 'i-sit', form: 'sit down' } },
      ]),
    });
    expect(doc.sentences.map((x) => x.tokens.map((t) => t.id))).toEqual([
      ['w-1', 'w-2'],
      ['w-3', 'w-4'],
    ]);
    expect(await doc.linkMwe(['w-2', 'w-3'], 'i-sit')).toBe(false);
    expect(doc.error).toMatch(/within one sentence/);
    expect(await doc.setMweMembers('lk-1', ['w-2', 'w-3', 'w-4'])).toBe(false);
    expect(await doc.createAndLinkMwe(['w-1', 'w-4'], 'v1', 'the down', {})).toBe(false);
    expect(client.calls.filter((c) => c.kind.startsWith('vocabLinks.'))).toEqual([]);
    expect(await doc.linkMwe(['w-1', 'w-2'], 'i-sit')).toBe(true);
  });

  it('createAndLinkMwe makes the entry with its type, then links it', async () => {
    const client = makeFakeClient();
    const doc = makeDoc({ raw: raw(), project, client, vocabularies: vocabs() });
    const ok = await doc.createAndLinkMwe(['w-2', 'w-4'], 'v1', 'cat down', {
      morphType: 'phrase',
    });
    expect(ok).toBe(true);
    expect(kinds(client)).toEqual(
      expect.arrayContaining(['vocabItems.create', 'vocabLinks.create']),
    );
    const itemCall = client.calls.find((c) => c.kind === 'vocabItems.create');
    expect(itemCall.args.slice(0, 3)).toEqual(['v1', 'cat down', { morphType: 'phrase' }]);
    const s = doc.sentences[0];
    expect(s.mwes[0].item.form).toBe('cat down');
    expect(s.mwes[0].item.metadata.morphType).toBe('phrase');
    expect(s.tokens.map((t) => t.mwePieces[0]?.piece ?? null)).toEqual([
      null,
      'start',
      'pass',
      'end',
    ]);
    expect(doc.vocabularies.v1.items.map((i) => i.form)).toContain('cat down');
  });

  it('relinkMwe swaps the entry in one batch and keeps the words', async () => {
    const client = makeFakeClient();
    const doc = makeDoc({
      raw: raw(),
      project,
      client,
      vocabularies: vocabs([
        { id: 'lk-1', tokens: ['w-3', 'w-4'], vocabItem: { id: 'i-sit', form: 'sit down' } },
      ]),
    });
    expect(await doc.relinkMwe('lk-1', 'i-alt')).toBe(true);
    const k = kinds(client);
    expect(k.indexOf('vocabLinks.delete')).toBeLessThan(k.indexOf('vocabLinks.create'));
    expect(k.indexOf('vocabLinks.create')).toBeLessThan(k.indexOf('batch.submit'));
    const e = doc.sentences[0].mwes[0];
    expect(e.item.id).toBe('i-alt');
    expect(e.memberTokenIds).toEqual(['w-3', 'w-4']);
    expect(doc.vocabularies.v1.vocabLinks).toHaveLength(1);
  });

  it('setMweMembers re-covers the words, keeping entry and provenance', async () => {
    const client = makeFakeClient();
    const doc = makeDoc({
      raw: raw(),
      project,
      client,
      vocabularies: vocabs([
        {
          id: 'lk-1',
          tokens: ['w-3', 'w-4'],
          vocabItem: { id: 'i-sit', form: 'sit down' },
          metadata: { prov: 'inferred', provSource: 'rule' },
        },
      ]),
    });
    expect(await doc.setMweMembers('lk-1', ['w-4', 'w-2', 'w-3'])).toBe(true);
    const create = client.calls.find((c) => c.kind === 'vocabLinks.create');
    expect(create.args[1]).toEqual(['w-2', 'w-3', 'w-4']);
    expect(create.args[2]).toEqual({ prov: 'inferred', provSource: 'rule' });
    const e = doc.sentences[0].mwes[0];
    expect(e.memberTokenIds).toEqual(['w-2', 'w-3', 'w-4']);
    expect(e.prov).toBe('machine');
    // Down to one word: the MWE is simply removed.
    expect(await doc.setMweMembers(e.linkId, ['w-2'])).toBe(true);
    expect(doc.sentences[0].mwes).toEqual([]);
  });

  it('unlinkMwe removes the link and the bracket', async () => {
    const doc = makeDoc({
      raw: raw(),
      project,
      vocabularies: vocabs([
        { id: 'lk-1', tokens: ['w-3', 'w-4'], vocabItem: { id: 'i-sit', form: 'sit down' } },
      ]),
    });
    expect(await doc.unlinkMwe('lk-1')).toBe(true);
    expect(doc.sentences[0].mwes).toEqual([]);
    expect(doc.sentences[0].mweLanes).toBe(0);
    expect(doc.sentences[0].tokens[2].mwePieces).toEqual([]);
  });

  it('confirmMweLink flips a machine link to verified and ignores a human one', async () => {
    const client = makeFakeClient();
    const doc = makeDoc({
      raw: raw(),
      project,
      client,
      vocabularies: vocabs([
        {
          id: 'lk-1',
          tokens: ['w-3', 'w-4'],
          vocabItem: { id: 'i-sit', form: 'sit down' },
          metadata: { prov: 'inferred', provSource: 'rule' },
        },
        { id: 'lk-2', tokens: ['w-1', 'w-2'], vocabItem: { id: 'i-alt', form: 'the cat' } },
      ]),
    });
    expect(await doc.confirmMweLink('lk-1')).toBe(true);
    expect(doc.sentences[0].mwes.find((e) => e.linkId === 'lk-1').prov).toBe('verified');
    expect(await doc.confirmMweLink('lk-2')).toBe(false);
    const begun = client.calls.filter((c) => c.kind === 'beginOperation').map((c) => c.args);
    expect(begun).toEqual([['Accept multi-word expression', { kind: 'review' }]]);
  });

  it('accepting a machine-made link to an entry is a review operation', async () => {
    const client = makeFakeClient();
    const doc = makeDoc({
      raw: raw(),
      project,
      client,
      vocabularies: vocabs([
        {
          id: 'lk-1',
          tokens: ['w-1'],
          vocabItem: { id: 'i-the', form: 'the' },
          metadata: { prov: 'inferred', provSource: 'rule' },
        },
      ]),
    });
    expect(await doc.confirmVocabLink('w-1')).not.toBe(false);
    const begun = client.calls.filter((c) => c.kind === 'beginOperation').map((c) => c.args);
    expect(begun).toEqual([['Accept link', { kind: 'review' }]]);
  });

  // H6-2: a split that puts an MWE's words in two sentences is asked about.
  // The MWE is drawn in the sentence of its first word, so it is hidden when
  // fewer than two of its words are left there, and drawn in part otherwise.
  it('sentenceSplitLoss counts the MWEs a split hides or cuts', () => {
    const doc = makeDoc({
      raw: raw(),
      project,
      vocabularies: vocabs([
        { id: 'lk-1', tokens: ['w-3', 'w-4'], vocabItem: { id: 'i-sit', form: 'sit down' } },
        { id: 'lk-2', tokens: ['w-1', 'w-2', 'w-3'], vocabItem: { id: 'i-alt', form: 'a' } },
        { id: 'lk-w', tokens: ['w-2'], vocabItem: { id: 'i-cat', form: 'cat' } },
      ]),
    });
    const none = { annotations: 0, links: 0, hiddenMwes: 0, partialMwes: 0 };
    // "the cat sat | down": lk-1 keeps one word in its first sentence.
    expect(doc.sentenceSplitLoss([12])).toEqual({ ...none, hiddenMwes: 1 });
    // "the cat | sat down": lk-2 keeps two of its three words.
    expect(doc.sentenceSplitLoss([8])).toEqual({ ...none, partialMwes: 1 });
    // "the | cat sat down": lk-2 keeps one.
    expect(doc.sentenceSplitLoss([4])).toEqual({ ...none, hiddenMwes: 1 });
    // Two splits: each MWE counted once, by where it ends up.
    expect(doc.sentenceSplitLoss([8, 12])).toEqual({ ...none, hiddenMwes: 1, partialMwes: 1 });
    expect(doc.sentenceSplitLoss([4, 8])).toEqual({ ...none, hiddenMwes: 1 });
    // Inside a word, at the start: nothing splits.
    expect(doc.sentenceSplitLoss([5, 0])).toEqual(none);
    expect(doc.sentences[0].mwes).toHaveLength(2);
  });

  it('an MWE already in two sentences is counted only when a split shows less of it', () => {
    const r = raw();
    const sentences = r.textLayers[0].tokenLayers.find((tl) => tl.id === 'sentL');
    sentences.tokens = [
      { id: 's-1', begin: 0, end: 4 },
      { id: 's-2', begin: 4, end: 16 },
    ];
    const doc = makeDoc({
      raw: r,
      project,
      vocabularies: vocabs([
        // Hidden already: one word in its first sentence.
        { id: 'lk-1', tokens: ['w-1', 'w-2', 'w-3'], vocabItem: { id: 'i-sit', form: 'a' } },
      ]),
    });
    const none = { annotations: 0, links: 0, hiddenMwes: 0, partialMwes: 0 };
    expect(doc.sentenceSplitLoss([8])).toEqual(none);
  });

  it('merging the sentences again shows the MWE a split hid', async () => {
    const doc = makeDoc({
      raw: raw(),
      project,
      vocabularies: vocabs([
        { id: 'lk-1', tokens: ['w-3', 'w-4'], vocabItem: { id: 'i-sit', form: 'sit down' } },
      ]),
    });
    expect(doc.sentences[0].mwes.map((e) => e.linkId)).toEqual(['lk-1']);
    expect(await doc.splitSentence(12)).not.toBe(false);
    expect(doc.sentences).toHaveLength(2);
    expect(doc.sentences.flatMap((s) => s.mwes)).toEqual([]);
    expect(await doc.mergeSentence(doc.sentences[1].id)).not.toBe(false);
    expect(doc.sentences).toHaveLength(1);
    expect(doc.sentences[0].mwes.map((e) => e.linkId)).toEqual(['lk-1']);
    expect(doc.sentences[0].mwes[0].partial).toBe(false);
  });
});

describe('rename and copy', () => {
  // What a document is CALLED and copying it are the shared model's, not this
  // app's: one spelling, `rename` and `copyTo`, for the screen all three apps
  // mount and for this app's metadata tab. An igt method of its own here is a
  // second spelling that will drift from it.
  it('are inherited, with no igt spelling of either', () => {
    const own = Object.getOwnPropertyNames(IgtDocument.prototype);
    expect(own).not.toContain('updateName');
    expect(own).not.toContain('copyDocument');
    const doc = makeDoc();
    expect(typeof doc.rename).toBe('function');
    expect(typeof doc.copyTo).toBe('function');
  });

  it('copies under the given name and hands back the copy', async () => {
    const doc = makeDoc();
    expect(await doc.copyTo('Doc, copy')).toEqual({ id: 'doc-1', name: 'Doc, copy' });
    const call = doc._client.calls.find((c) => c.kind === 'documents.copy');
    expect(call.args).toEqual([doc.id, 'Doc, copy']);
  });

  it('reports the failure rather than a copy', async () => {
    const client = makeFakeClient();
    client.documents.copy = () => {
      throw new Error('nope');
    };
    const doc = makeDoc({ client });
    expect(await doc.copyTo('Doc, copy')).toBe(null);
  });

  it('renames through the client and shows the new name at once', async () => {
    const doc = makeDoc();
    expect(await doc.rename('  Renamed  ')).toBe(true);
    expect(doc.name).toBe('Renamed');
    const call = doc._client.calls.find((c) => c.kind === 'documents.update');
    expect(call.args).toEqual([doc.id, 'Renamed']);
  });
});

describe('reload', () => {
  it('re-reads in place, keeping identity and telling subscribers', async () => {
    // The Analyze island's mount effect is keyed on doc IDENTITY, so a refresh
    // that hands React a new IgtDocument destroys and rebuilds the island: the
    // reader loses their scroll position, the focused cell and any open
    // popover. `atAsOf` is right for time travel, which really is a different
    // document, and wrong for "what you are looking at just changed".
    const client = makeFakeClient();
    const doc = makeDoc({ client });
    const before = doc.dataVersion;
    let emitted = 0;
    doc.subscribe(() => {
      emitted += 1;
    });

    const returned = await doc.reload();

    expect(returned).toBeUndefined(); // nothing to swap in
    expect(emitted).toBeGreaterThan(0);
    expect(doc.dataVersion).toBeGreaterThan(before);
  });

  it('atAsOf still returns a NEW document, because a snapshot is one', async () => {
    const doc = makeDoc();
    const snapshot = await doc.atAsOf('2026-01-01T00:00:00Z');
    expect(snapshot).not.toBe(doc);
  });
});

// A patch copies the vocabularies, and the entry list is the whole lexicon: it
// is copied as a list of the same entries, and a patch that leaves the list as
// it was hands back the very list it was given.
describe('the entry list across a patch', () => {
  const lexicon = () => ({
    v1: {
      id: 'v1',
      name: 'Lexicon',
      items: [
        { id: 'vi-1', form: 'CAT', metadata: { morphType: 'stem' } },
        { id: 'vi-2', form: 'DOG', metadata: {} },
      ],
      vocabLinks: [],
    },
  });
  const docWith = (vocabularies) =>
    makeDoc({
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
      vocabularies,
    });

  it('a patch that does not touch the entries keeps the same list', async () => {
    const vocabs = lexicon();
    Object.freeze(vocabs.v1.items);
    const doc = docWith(vocabs);
    const before = doc.vocabularies.v1.items;
    expect(await doc.linkVocab('w-2', 'vi-1')).toBe(true);
    expect(doc.vocabularies.v1.items).toBe(before);
    expect(doc.vocabularies.v1.vocabLinks).toHaveLength(1);
    expect(doc.sentences[0].tokens[1].vocabItem?.form).toBe('CAT');
  });

  it('a new entry goes on a new list, and the list it came from is left alone', async () => {
    const vocabs = lexicon();
    Object.freeze(vocabs.v1.items);
    const doc = docWith(vocabs);
    const before = doc.vocabularies.v1.items;
    expect(await doc.createAndLinkVocabItem('w-1', 'v1', 'the')).toBe(true);
    const after = doc.vocabularies.v1.items;
    expect(after).not.toBe(before);
    expect(before.map((it) => it.form)).toEqual(['CAT', 'DOG']);
    expect(after.map((it) => it.form)).toEqual(['CAT', 'DOG', 'the']);
    expect(after[0]).toBe(before[0]);
    expect(doc.sentences[0].tokens[0].vocabItem?.form).toBe('the');
  });

  it('an entry changed by a patch is a new object, and the old one is left alone', async () => {
    const vocabs = lexicon();
    const doc = docWith(vocabs);
    const old = doc.vocabularies.v1.items[0];
    expect(await doc.setVocabItemMorphType('v1', 'vi-1', 'root')).toBe(true);
    expect(doc.vocabularies.v1.items[0].metadata.morphType).toBe('root');
    expect(old.metadata.morphType).toBe('stem');
    expect(doc.vocabularies.v1.items[1]).toBe(vocabs.v1.items[1]);
  });
});

// M2-4: History names the entry a link writes, as the app writes an entry
// elsewhere, its form with its number where it has one.
describe('the History label of a link names the entry', () => {
  const raw = () =>
    buildRawDoc({
      body: 'the cat sat down',
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 4, end: 7 },
        { id: 'w-3', begin: 8, end: 11 },
        { id: 'w-4', begin: 12, end: 16 },
      ],
    });
  const vocabularies = () => ({
    v1: {
      id: 'v1',
      name: 'Lexicon',
      items: [
        { id: 'i-cat', form: 'cat', metadata: {} },
        { id: 'i-cat2', form: 'cat', metadata: {} },
        { id: 'i-the', form: 'the', metadata: {} },
        { id: 'i-sit', form: 'sit down', metadata: { morphType: 'phrase' } },
        { id: 'i-alt', form: 'sit down', metadata: { morphType: 'phrase' } },
      ],
      vocabLinks: [],
    },
  });
  const project = { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } };
  const labels = (doc) =>
    doc.client.calls.filter((c) => c.kind === 'beginOperation').map((c) => c.args[0]);
  const docWith = (vocabs = vocabularies()) =>
    makeDoc({ raw: raw(), project, vocabularies: vocabs });

  it('a link to an entry, with its number', async () => {
    const doc = docWith();
    await doc.linkVocab('w-2', 'i-cat2');
    await doc.linkVocab('w-1', 'i-the');
    expect(labels(doc)).toEqual(['Link the entry "cat 2"', 'Link the entry "the"']);
  });

  it('a long form is cut at 40 characters, as a value is, and keeps its number', async () => {
    const long = 'abcdefghij'.repeat(5);
    const vocabs = vocabularies();
    vocabs.v1.items.push(
      { id: 'i-long', form: long, metadata: {} },
      { id: 'i-long2', form: long, metadata: {} },
    );
    const doc = docWith(vocabs);
    await doc.linkVocab('w-2', 'i-long2');
    expect(labels(doc)).toEqual([`Link the entry "${long.slice(0, 40)}… 2"`]);
  });

  it('a pick of a morpheme’s entry that writes no value', async () => {
    const doc = docWith();
    await doc.setMorphemePair('m-2', { itemId: 'i-cat2' });
    expect(labels(doc)).toEqual(['Link the entry "cat 2"']);
  });

  it('a link of every unlinked word reading the same', async () => {
    const doc = docWith();
    await doc.linkVocabMany(['w-2'], 'i-cat');
    expect(labels(doc)).toEqual(['Link the entry "cat 1"']);
  });

  it('a new entry, with the number it gets beside one spelled the same', async () => {
    const doc = docWith();
    await doc.createAndLinkVocabItem('w-2', 'v1', 'cat');
    await doc.createAndLinkVocabItem('w-1', 'v1', 'thee');
    expect(labels(doc)).toEqual([
      'Create and link the entry "cat 3"',
      'Create and link the entry "thee"',
    ]);
  });

  it('a multi-word expression linked, made, or pointed at another entry', async () => {
    const doc = docWith();
    await doc.linkMwe(['w-3', 'w-4'], 'i-alt');
    const linkId = doc.sentences[0].mwes[0].linkId;
    await doc.relinkMwe(linkId, 'i-sit');
    await doc.createAndLinkMwe(['w-1', 'w-2'], 'v1', 'the cat', { morphType: 'phrase' });
    expect(labels(doc)).toEqual([
      'Link multi-word expression "sit down 2"',
      'Change multi-word expression to "sit down 1"',
      'Create and link multi-word expression "the cat"',
    ]);
  });
});
