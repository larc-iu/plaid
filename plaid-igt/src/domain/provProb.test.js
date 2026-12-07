// provProb is the producer's probability for the value a span holds, however
// a contributor entered it (R5, Luke 2026-10-24, superseding PICKER-REAL's "a
// typed value carries none"): a value the producer weighed carries its
// probability, picked or typed, and a value it never weighed carries none. A
// verifier's new value carries no provenance at all (the owner's ruling of
// 2026-12-07), so the number matters only for a contributor's.
import { describe, it, expect, beforeEach } from 'vitest';
import { buildRawDoc, makeFakeClient, resetIds, makeIgtDoc, settle } from './test-helpers.js';

// Wren's work is reviewed in these projects unless `verifier` says otherwise.
const review = (verifier) =>
  verifier ? { plaid: {} } : { plaid: { review: { users: ['wren@example.com'] } } };

const machineGloss = ({ verifier = false, value = 'was' } = {}) => {
  const raw = buildRawDoc();
  const gloss = raw.textLayers[0].tokenLayers[2].spanLayers[0];
  gloss.spans.push({
    id: 'sp-1',
    tokens: ['m-1'],
    value,
    metadata: {
      prov: 'inferred',
      provSource: 'service:m',
      provProb: 0.62,
      provDetail: { valueProbs: { was: 0.62, cop: 0.04 } },
    },
  });
  const client = makeFakeClient({ reloadDoc: structuredClone(raw) });
  const doc = makeIgtDoc({
    raw,
    project: { id: 'proj-1', vocabs: [], config: review(verifier) },
    vocabularies: {},
    client,
    user: { id: 'wren@example.com' },
  });
  return { doc, client };
};
const glossMeta = (doc) => doc.sentences[0].tokens[0].morphemes[0].annotations.Gloss.metadata;

beforeEach(() => resetIds());

describe('provProb follows the value', () => {
  it('a typed value the producer never weighed drops it', async () => {
    const { doc } = machineGloss();
    await doc.updateMorphemeSpan('m-1', 'Gloss', '1sg-ERG');
    await settle(4);
    expect(glossMeta(doc).provProb).toBeUndefined();
    expect(glossMeta(doc).prov).toBe('contributed');
    expect(glossMeta(doc).provDetail.valueProbs.was).toBe(0.62);
  });

  it('a typed value the producer weighed carries its probability', async () => {
    const { doc } = machineGloss();
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'cop');
    await settle(4);
    expect(glossMeta(doc).provProb).toBe(0.04);
    expect(glossMeta(doc).prov).toBe('contributed');
  });

  it('a pick sets the picked alternative’s', async () => {
    const { doc } = machineGloss();
    await doc.setMorphemePair('m-1', { field: 'Gloss', value: 'cop', prob: 0.04 });
    await settle(4);
    expect(glossMeta(doc).provProb).toBe(0.04);
    expect(glossMeta(doc).prov).toBe('contributed');
  });

  it('a pick from a value list carries its probability through the span updater', async () => {
    const { doc } = machineGloss();
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'cop', null, { adopted: true, prob: 0.04 });
    await settle(4);
    expect(glossMeta(doc).provProb).toBe(0.04);
  });

  it("a verifier's typed or picked value carries no provenance at all", async () => {
    for (const write of [
      (doc) => doc.updateMorphemeSpan('m-1', 'Gloss', '1sg-ERG'),
      (doc) => doc.updateMorphemeSpan('m-1', 'Gloss', 'cop'),
      (doc) => doc.setMorphemePair('m-1', { field: 'Gloss', value: 'cop', prob: 0.04 }),
      (doc) => doc.updateMorphemeSpan('m-1', 'Gloss', 'cop', null, { adopted: true, prob: 0.04 }),
    ]) {
      const { doc } = machineGloss({ verifier: true });
      await write(doc);
      await settle(4);
      expect(glossMeta(doc) ?? {}).toEqual({});
    }
  });
});

// A morpheme's provProb is the producer's probability for its form (CWoMP
// writes one per morpheme), so a form a person changes drops it too.
const machineMorpheme = ({ verifier = false, form = 'the' } = {}) => {
  const raw = buildRawDoc();
  raw.textLayers[0].tokenLayers[2].tokens[0].metadata = {
    form,
    prov: 'inferred',
    provSource: 'service:m',
    provProb: 0.7,
    provDetail: { form: 'the', formProbs: { the: 0.7, thee: 0.2 } },
  };
  const client = makeFakeClient({ reloadDoc: structuredClone(raw) });
  const doc = makeIgtDoc({
    raw,
    project: { id: 'proj-1', vocabs: [], config: review(verifier) },
    vocabularies: {},
    client,
    user: { id: 'wren@example.com' },
  });
  return { doc, client };
};
const morphemeMeta = (doc) =>
  doc._raw.textLayers[0].tokenLayers[2].tokens.find((t) => t.id === 'm-1').metadata;

describe('provProb follows a morpheme form', () => {
  it('a typed form the producer never weighed drops it, provDetail stays', async () => {
    const { doc } = machineMorpheme();
    await doc.updateMorphemeForm('m-1', 'thy');
    await settle(4);
    expect(morphemeMeta(doc).provProb).toBeUndefined();
    expect(morphemeMeta(doc).prov).toBe('contributed');
    expect(morphemeMeta(doc).provDetail.form).toBe('the');
  });

  it('a typed form the producer weighed carries its probability', async () => {
    const { doc } = machineMorpheme();
    await doc.updateMorphemeForm('m-1', 'thee');
    await settle(4);
    expect(morphemeMeta(doc).provProb).toBe(0.2);
    expect(morphemeMeta(doc).prov).toBe('contributed');
  });

  it('a re-typed form that changes nothing keeps it', async () => {
    const { doc } = machineMorpheme();
    await doc.updateMorphemeForm('m-1', 'the');
    await settle(4);
    expect(morphemeMeta(doc).provProb).toBe(0.7);
    expect(morphemeMeta(doc).prov).toBe('contributed');
  });

  it("a verifier's new form carries no provenance, one left as it was is confirmed", async () => {
    const typed = machineMorpheme({ verifier: true });
    await typed.doc.updateMorphemeForm('m-1', 'thee');
    await settle(4);
    expect(morphemeMeta(typed.doc)).toEqual({ form: 'thee' });
    const kept = machineMorpheme({ verifier: true });
    await kept.doc.updateMorphemeForm('m-1', 'the');
    await settle(4);
    expect(morphemeMeta(kept.doc)).toMatchObject({
      prov: 'inferred',
      provConfirmed: true,
      provProb: 0.7,
    });
  });

  it('a split drops it from the piece whose form changed', async () => {
    const { doc } = machineMorpheme();
    await doc.splitMorpheme('m-1', 'th', 'e');
    await settle(4);
    expect(morphemeMeta(doc).form).toBe('th');
    expect(morphemeMeta(doc).provProb).toBeUndefined();
  });
});

// Core stores every string composed (NFC), so the value held, typed again
// decomposed, is no change (REV-PROVEDIT-1). A gloss re-committed as it was
// writes nothing, as igt's re-commit of a value always has, and a morpheme
// form left as it was confirms it.
describe('the same value in another Unicode form is no change', () => {
  const NFC = 'caf' + String.fromCodePoint(0xe9);
  const NFD = 'cafe' + String.fromCodePoint(0x301);

  it("a verifier's NFD gloss over the stored NFC writes nothing", async () => {
    const { doc, client } = machineGloss({ verifier: true, value: NFC });
    await doc.updateMorphemeSpan('m-1', 'Gloss', NFD);
    await settle(4);
    expect(client.calls.filter((c) => c.kind.startsWith('spans.'))).toEqual([]);
    expect(glossMeta(doc)).toMatchObject({ prov: 'inferred', provProb: 0.62 });
  });

  it("a verifier's NFD form over the stored NFC confirms the morpheme", async () => {
    const { doc } = machineMorpheme({ verifier: true, form: NFC });
    await doc.updateMorphemeForm('m-1', NFD);
    await settle(4);
    expect(morphemeMeta(doc)).toMatchObject({
      prov: 'inferred',
      provConfirmed: true,
      provProb: 0.7,
    });
  });

  it("a contributor's NFD form keeps the producer's probability", async () => {
    const { doc } = machineMorpheme({ form: NFC });
    await doc.updateMorphemeForm('m-1', NFD);
    await settle(4);
    expect(morphemeMeta(doc)).toMatchObject({ prov: 'contributed', provProb: 0.7 });
  });
});
