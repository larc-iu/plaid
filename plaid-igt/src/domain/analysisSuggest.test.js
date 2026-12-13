import { describe, it, expect, vi } from 'vitest';
import { buildRawDoc, makeFakeClient, makeIgtDoc } from './test-helpers.js';
import {
  openAnalysisSources,
  analysisSourcesStatus,
  analysisTable,
  changedAnalysisForms,
  MAX_SOURCE_DOCS,
  analysisLayerIds,
} from './analysisSuggest.js';
import { resolveAnalysisForForm } from './analysisMemory.js';
import { narrowToLayers } from '../../../plaid-convert/src/igt/view/reads.js';

vi.spyOn(console, 'warn').mockImplementation(() => {});

// "kai tolu": kai glossed "go" on its morpheme, tolu bare.
const glossed = (id, gloss = 'go') => {
  const raw = buildRawDoc({ body: 'kai tolu' });
  raw.id = id;
  raw.textLayers[0].tokenLayers
    .find((l) => l.id === 'morphL')
    .spanLayers[0].spans.push({ id: `sp-${id}`, tokens: ['m-1'], value: gloss, metadata: {} });
  return raw;
};

// The open document, "kai kai tolu", nothing analyzed. `index` is the
// project's word forms as [document, form, count] rows, which the fake server
// answers the ranking and length queries from. `docs` are the documents read
// by id.
function open({ index, docs = {}, truncated = false, failOn = null } = {}) {
  const client = makeFakeClient();
  const asked = [];
  const queries = [];
  const layersAsked = [];
  client.query = async (q) => {
    queries.push(q);
    const spellings = q.where.find((c) => c[0] === 'in')?.[2];
    const counts = new Map();
    for (const [d, form, n] of index) {
      if (spellings && !spellings.includes(form)) continue;
      counts.set(d, (counts.get(d) || 0) + n);
    }
    return { results: [...counts], ...(truncated ? { truncated: true } : {}) };
  };
  client.documents.get = async (id, _body, _asOf, layers) => {
    asked.push(id);
    layersAsked.push(layers);
    if (id === failOn) throw new Error('gone');
    return docs[id];
  };
  const doc = makeIgtDoc({
    raw: buildRawDoc({
      body: 'kai kai tolu',
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 4, end: 7 },
        { id: 'w-3', begin: 8, end: 12 },
      ],
    }),
    client,
  });
  return { doc, asked, queries, layersAsked };
}

describe('the analysis suggestion sources', () => {
  it('reads the documents holding the open document’s unanalyzed forms, once', async () => {
    const { doc, asked } = open({
      index: [
        ['d-a', 'kai', 3],
        ['d-b', 'other', 9],
      ],
      docs: { 'd-a': glossed('d-a') },
    });
    expect(analysisTable(doc)).toBe(null);
    const p = openAnalysisSources(doc);
    expect(analysisSourcesStatus(doc)).toBe('loading');
    expect(openAnalysisSources(doc)).toBe(p);
    await p;
    expect(analysisSourcesStatus(doc)).toBe('ready');
    expect(asked).toEqual(['d-a']);
    const a = resolveAnalysisForForm('kai', analysisTable(doc));
    expect(a.morphemes[0].fields.Gloss).toBe('go');
    expect(resolveAnalysisForForm('tolu', analysisTable(doc))).toBe(null);
  });

  it('ranks on the server by the forms and their lowercase, and reads only the rule’s layers', async () => {
    const { doc, asked, queries, layersAsked } = open({
      index: [
        ['d-a', 'kai', 1],
        ['d-b', 'kai', 4],
        ['d-c', 'KAI', 9], // another casing: never a source, so no rank
        ['d-d', 'other', 50],
      ],
      docs: { 'd-a': glossed('d-a'), 'd-b': glossed('d-b') },
    });
    await openAnalysisSources(doc);
    expect(asked).toEqual(['d-b', 'd-a']);
    // One row per document: grouped by the document alone.
    expect(queries.every((q) => q.return.group.length === 1)).toBe(true);
    expect(queries.find((q) => q.where.length === 2).where[1]).toEqual([
      'in',
      '?t.value',
      ['kai', 'tolu'],
    ]);
    const ids = analysisLayerIds(doc.layerInfo);
    expect(ids).toEqual(
      expect.arrayContaining([
        doc.layerInfo.primaryTokenLayer.id,
        doc.layerInfo.morphemeTokenLayer.id,
      ]),
    );
    expect(layersAsked).toEqual([ids, ids]);
  });

  it('suggests from a read of only the rule’s layers what a whole read suggests', async () => {
    // kai typed, glossed on its morpheme and tagged on the word, in a
    // document with a translation the narrowed read drops.
    const source = () => {
      const raw = glossed('d-a');
      const layers = raw.textLayers[0].tokenLayers;
      layers.find((l) => l.id === 'morphL').tokens[0].metadata = { morphType: 'root' };
      layers
        .find((l) => l.id === 'wordL')
        .spanLayers[0].spans.push({
          id: 'pos-1',
          tokens: ['w-1'],
          value: 'V',
          metadata: {},
        });
      layers
        .find((l) => l.id === 'sentL')
        .spanLayers[0].spans.push({
          id: 'tr-1',
          tokens: ['s-1'],
          value: 'go home',
          metadata: {},
        });
      return raw;
    };
    const suggested = async (narrow) => {
      const { doc } = open({ index: [['d-a', 'kai', 1]], docs: { 'd-a': source() } });
      doc.client.documents.get = async (_id, _body, _asOf, layers) =>
        narrow ? narrowToLayers(source(), layers) : source();
      await openAnalysisSources(doc);
      return resolveAnalysisForForm('kai', analysisTable(doc));
    };
    const whole = await suggested(false);
    expect(whole.word.fields).toEqual({ POS: 'V' });
    expect(whole.morphemes[0]).toMatchObject({ morphType: 'root', fields: { Gloss: 'go' } });
    expect(await suggested(true)).toEqual(whole);
  });

  it('reads at most the cap of documents', async () => {
    const index = Array.from({ length: MAX_SOURCE_DOCS + 5 }, (_, i) => [`d-${i}`, 'kai', 1]);
    const docs = Object.fromEntries(index.map(([id]) => [id, glossed(id)]));
    const { doc, asked } = open({ index, docs });
    await openAnalysisSources(doc);
    expect(asked).toHaveLength(MAX_SOURCE_DOCS);
  });

  it('suggests nothing when the index is cut at the server’s cap', async () => {
    const { doc } = open({
      index: [['d-a', 'kai', 3]],
      docs: { 'd-a': glossed('d-a') },
      truncated: true,
    });
    await openAnalysisSources(doc);
    expect(analysisSourcesStatus(doc)).toBe('failed');
    expect(analysisTable(doc)).toBe(null);
  });

  it('suggests nothing when one document cannot be read, never a partial answer', async () => {
    const { doc } = open({
      index: [
        ['d-a', 'kai', 3],
        ['d-b', 'kai', 1],
      ],
      docs: { 'd-a': glossed('d-a') },
      failOn: 'd-b',
    });
    await openAnalysisSources(doc);
    expect(analysisSourcesStatus(doc)).toBe('failed');
    expect(analysisTable(doc)).toBe(null);
  });

  it('counts the open document live, and says which forms changed', async () => {
    const { doc } = open({ index: [] });
    await openAnalysisSources(doc);
    const before = analysisTable(doc);
    expect(resolveAnalysisForForm('kai', before)).toBe(null);
    await doc.updateMorphemeSpan('virtual:w-1', 'Gloss', 'walk');
    const after = analysisTable(doc);
    expect(after).not.toBe(before);
    expect(resolveAnalysisForForm('kai', after).morphemes[0].fields.Gloss).toBe('walk');
    expect([...changedAnalysisForms(before, after)]).toEqual(['kai']);
    expect(analysisTable(doc)).toBe(after);
  });

  it('gives a past state nothing to read', () => {
    const { doc } = open({ index: [] });
    expect(openAnalysisSources(Object.create(doc, { asOf: { value: '2026-01-01' } }))).toBe(null);
  });
});
