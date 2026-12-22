import { beforeEach, describe, expect, it, vi } from 'vitest';
import { findResults } from '@/search/index.js';
import { TALL_LIST_PAGE_SIZE } from '@ui/hooks/usePagedList.js';
import { hitSentences } from './noteSearches.js';

vi.mock('@/search/index.js', async (orig) => ({ ...(await orig()), findResults: vi.fn() }));

// Texts of so many sentences, each of one word found once or twice.
const corpus = (sizes) => {
  const docs = new Map(
    sizes.map((n, d) => [
      `d${d}`,
      {
        document: { id: `d${d}` },
        sentences: Array.from({ length: n }, (_, s) => ({
          id: `d${d}s${s}`,
          tokens: [{ id: `d${d}s${s}w` }, { id: `d${d}s${s}v` }],
        })),
      },
    ]),
  );
  const hitsOf = (id) =>
    docs.get(id).sentences.flatMap((s, i) => s.tokens.slice(0, 1 + (i % 2)).map((w) => [w.id]));
  findResults.mockImplementation(async (_client, _plan, ids) => ({
    byDoc: new Map(ids.map((id) => [id, hitsOf(id)])),
  }));
  return {
    all: [...docs.values()].flatMap((d) => d.sentences.map((s) => s.id)),
    count: {
      plan: { elements: [], matcher: () => () => new Map() },
      byDoc: [...docs.keys()].map((id) => [id, hitsOf(id).length]),
    },
    documents: { read: async (id) => docs.get(id) },
  };
};
const idsOf = (rows) => rows.map((r) => r.sentence.id);

beforeEach(() => {
  findResults.mockReset();
});

describe('the sentences a search finds, page by page', () => {
  it.each([
    ['the reviewer’s six texts', [36, 28, 17, 20, 39, 24]],
    ['one text over a page', [81]],
    ['many short texts', Array.from({ length: 60 }, () => 1)],
    ['a full last page', [25, 25]],
  ])('shows every one once, a full page at a time: %s', async (_, sizes) => {
    const { all, count, documents } = corpus(sizes);
    const source = hitSentences({}, documents, count);
    const pages = [];
    while (!source.done) pages.push(idsOf(await source.more()));
    expect(pages.flat()).toEqual(all);
    expect(pages.slice(0, -1).every((p) => p.length === TALL_LIST_PAGE_SIZE)).toBe(true);
    expect(pages.at(-1).length).toBeGreaterThan(0);
  });

  it('skips none after a page that failed to load', async () => {
    const { all, count, documents } = corpus([20, 40, 10]);
    const read = documents.read;
    let failing = 'd1';
    documents.read = async (id) => {
      if (id === failing) throw new Error('timeout');
      return read(id);
    };
    const source = hitSentences({}, documents, count);
    await expect(source.more()).rejects.toThrow('timeout');
    failing = null;
    const rows = [];
    while (!source.done) rows.push(...(await source.more()));
    expect(idsOf(rows)).toEqual(all);
  });
});
