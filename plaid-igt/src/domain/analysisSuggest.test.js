import { describe, it, expect, vi } from 'vitest';
import { buildRawDoc, makeFakeClient, makeIgtDoc } from './test-helpers.js';
import {
  openAnalysisSources,
  analysisSourcesStatus,
  analysisTable,
  changedAnalysisForms,
  MAX_SOURCE_DOCS,
} from './analysisSuggest.js';
import { resolveAnalysisForForm } from './analysisMemory.js';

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

// The open document, "kai kai tolu", nothing analyzed. `index` answers the
// word form index, `docs` the documents read by id.
function open({ index, docs = {}, truncated = false, failOn = null } = {}) {
  const client = makeFakeClient();
  const asked = [];
  client.query = async () => ({ results: index, ...(truncated ? { truncated: true } : {}) });
  client.documents.get = async (id) => {
    asked.push(id);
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
  return { doc, asked };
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
