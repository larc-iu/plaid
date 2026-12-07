import { describe, it, expect } from 'vitest';
import { buildRawDoc } from '@/domain/test-helpers.js';
import { getIgtLayerInfo } from '@/domain/layerInfo.js';
import { runHitsDownload, TooManyHitsError } from './searchRunner.js';

// The download reads every document with a hit, not the Hits view's twelve,
// and asks for every hit id in each, up to the file's cap.

const rawDoc = (id) => {
  const raw = buildRawDoc({ body: 'the cat' });
  raw.id = id;
  raw.name = id;
  return raw;
};
const project = { id: 'proj-1', vocabs: [], textLayers: rawDoc('x').textLayers };
const layerInfo = getIgtLayerInfo(project);
const WORDS = { kind: 'token', layerId: 'wordL' };

// `counts` is { docId: n } as the grouped count answers it. A per-document
// id query answers the document's second word.
const client = (counts) => {
  const asked = { reads: [], limits: [] };
  return {
    asked,
    query: async (q) => {
      if (q.return) return { results: Object.entries(counts) };
      asked.limits.push(q.limit);
      return { results: [['w-2']] };
    },
    documents: {
      get: async (id) => {
        asked.reads.push(id);
        return rawDoc(id);
      },
    },
  };
};
const linkOf = (docId, sentenceId) => `https://x/#${docId}/${sentenceId}`;

describe('runHitsDownload', () => {
  it('reads every document with a hit, busiest first, asking for all its hits', async () => {
    const counts = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`d${i}`, i + 1]));
    const c = client(counts);
    const progress = [];
    const { header, rows } = await runHitsDownload(c, project, layerInfo, WORDS, 'cat', 'exact', {
      linkOf,
      onProgress: (done, total) => progress.push([done, total]),
    });
    expect(c.asked.reads).toHaveLength(15);
    expect(c.asked.reads[0]).toBe('d14');
    expect(new Set(c.asked.limits)).toEqual(new Set([20000]));
    expect(rows).toHaveLength(15);
    expect(header.slice(-3)).toEqual(['Plaid ID', 'Document ID', 'Check']);
    expect(rows[0].slice(-4, -1)).toEqual(['https://x/#d14/s-1', 'w-2', 'd14']);
    expect(progress.at(-1)).toEqual([15, 15]);
  });

  it('refuses more than 20,000 hits before reading any document', async () => {
    const c = client({ a: 15000, b: 5001 });
    await expect(
      runHitsDownload(c, project, layerInfo, WORDS, 'cat', 'exact', { linkOf }),
    ).rejects.toBeInstanceOf(TooManyHitsError);
    expect(c.asked.reads).toEqual([]);
  });

  it('has no download for lexicon hits', async () => {
    await expect(
      runHitsDownload(client({}), project, layerInfo, { kind: 'lexicon' }, 'x', 'exact', {
        linkOf,
      }),
    ).rejects.toThrow();
  });
});
