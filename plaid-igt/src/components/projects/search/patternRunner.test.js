import { describe, expect, it } from 'vitest';
import { buildRawDoc } from '@/domain/test-helpers.js';
import { readLayerIds } from '@/domain/documentReads';
import { getIgtLayerInfo } from '@/domain/layerInfo.js';
import {
  TooManyHitsError,
  TooManyToCountError,
  downloadPattern,
  runPattern,
} from './patternRunner.js';

// "the cat sat", a morpheme on each word: a POS on the first two words, a
// gloss on the cat's morpheme and a translation on the sentence.
const rawDoc = (id) => {
  const raw = buildRawDoc({
    body: 'the cat sat',
    words: [
      { id: 'w-1', begin: 0, end: 3 },
      { id: 'w-2', begin: 4, end: 7 },
      { id: 'w-3', begin: 8, end: 11 },
    ],
  });
  raw.id = id;
  raw.name = id;
  const { tokenLayers } = raw.textLayers[0];
  const fill = (layer, spans) =>
    tokenLayers
      .flatMap((l) => l.spanLayers || [])
      .find((l) => l.id === layer)
      .spans.push(...spans.map(([sid, token, value]) => ({ id: sid, tokens: [token], value })));
  fill('wsl-0', [
    ['p-1', 'w-1', 'D'],
    ['p-2', 'w-2', 'N'],
  ]);
  fill('msl-0', [['g-2', 'm-2', 'chat']]);
  fill('ssl-0', [['t-1', 's-1', 'le chat']]);
  return raw;
};
const project = { id: 'proj-1', vocabs: [], textLayers: rawDoc('x').textLayers };
const layerInfo = getIgtLayerInfo(project);

// `counts` is { docId: n } as the count by document answers it, `sentences`
// how many they are in, and `ids(docId)` the results found in a document.
const client = ({ counts, sentences = 1, ids = () => [['w-2']], groups = [] }) => {
  const asked = { reads: [], layers: [], finds: 0 };
  return {
    asked,
    server: { limits: async () => ({}) },
    query: async (q) => {
      if (q.find) {
        const docs = q.where.at(-1)[2].doc;
        asked.finds += 1;
        return { results: docs.flatMap((d) => ids(d).map((r) => [d, ...r])) };
      }
      if (!q.return.group.length) return { results: [[sentences]] };
      return { results: q.return.group[0].endsWith('.doc') ? Object.entries(counts) : groups };
    },
    documents: {
      get: async (id, _body, _asOf, layers) => {
        asked.reads.push(id);
        asked.layers.push(layers);
        return rawDoc(id);
      },
    },
  };
};
const run = (c, pattern) => runPattern(c, project, layerInfo, pattern);
const many = (n, each = (i) => i + 1) =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`d${i}`, each(i)]));

describe('the hits of a pattern', () => {
  const rowOf = async (pattern, ids) => {
    const { groups } = await run(client({ counts: { d1: 1 }, ids: () => ids }), pattern);
    const [row] = groups[0].rows;
    expect(row).toMatchObject({ sentenceId: 's-1', sentenceIndex: 0, dir: 'ltr' });
    expect(row.sentence.annotations.Translation.value).toBe('le chat');
    return {
      matched: Object.fromEntries(
        [...row.matched].map(([id, { fields }]) => [id, [...fields.keys()]]),
      ),
      hitBegin: row.hitBegin,
    };
  };

  it('name the tokens matched and the fields each was asked', async () => {
    expect(await rowOf('w[form="cat"]', [['w-2']])).toEqual({
      matched: { 'w-2': [] },
      hitBegin: 4,
    });
    expect(await rowOf('w[POS]', [['w-1'], ['w-2']])).toEqual({
      matched: { 'w-1': ['POS'], 'w-2': ['POS'] },
      hitBegin: 0,
    });
    expect(await rowOf('m[form="cat"]', [['m-2']])).toEqual({
      matched: { 'm-2': [] },
      hitBegin: 4,
    });
    expect(await rowOf('m[Gloss="chat"]', [['m-2']])).toEqual({
      matched: { 'm-2': ['Gloss'] },
      hitBegin: 4,
    });
    expect(await rowOf('s[Translation=/chat/]', [['s-1']])).toEqual({
      matched: { 's-1': ['Translation'] },
      hitBegin: null,
    });
  });

  it('name every item of a sequence, one in two results once', async () => {
    const row = await rowOf('w[] .. w[form]', [
      ['w-1', 'w-2'],
      ['w-1', 'w-3'],
    ]);
    expect(Object.keys(row.matched)).toEqual(['w-1', 'w-2', 'w-3']);
  });

  // A sentence is found whole. The words are what was looked for in it.
  it('name what the items inside a sentence matched, and which of them', async () => {
    const c = client({ counts: { d1: 1 }, ids: () => [['s-1']] });
    const { groups, elements } = await run(c, 's{ m[Gloss="chat"], w[POS="D"], !w[POS="V"] }');
    const [row] = groups[0].rows;
    expect([...row.matched].map(([id, m]) => [id, m.elements])).toEqual([
      ['s-1', [0]],
      ['w-1', [2]],
      ['m-2', [1]],
    ]);
    expect(row.hitBegin).toBe(0);
    expect(elements.map((e) => e.unit)).toEqual(['s', 'm', 'w']);
    // The server is asked for the hits and for nothing more.
    expect(c.asked.finds).toBe(1);
  });

  it('are none in a sentence the server found nothing in', async () => {
    const c = client({ counts: { d1: 1 }, ids: () => [] });
    expect((await run(c, 's{ w[] }')).groups[0].rows).toEqual([]);
  });

  it('keep the sentences of the first five hundred tokens of a document', async () => {
    const body = Array.from({ length: 300 }, () => 'ka ka').join(' ');
    const words = Array.from({ length: 600 }, (_, i) => ({
      id: `w${i}`,
      begin: i * 3,
      end: i * 3 + 2,
    }));
    const sentences = Array.from({ length: 200 }, (_, i) => ({
      id: `s${i}`,
      begin: i * 9,
      end: Math.min(i * 9 + 9, body.length),
    }));
    const c = client({ counts: { d1: 600 }, ids: () => words.map((w) => [w.id]) });
    c.documents.get = async (id) => ({ ...buildRawDoc({ body, words, sentences }), id });
    const { groups } = await run(c, 'w[]');
    expect(groups[0].capped).toBe(true);
    expect(groups[0].rows.flatMap((r) => [...r.matched.keys()])).toEqual(
      words.slice(0, 501).map((w) => w.id),
    );
  });

  it('are all shown when the last sentence passes five hundred', async () => {
    const words = Array.from({ length: 501 }, (_, i) => ({
      id: `w${i}`,
      begin: i * 3,
      end: i * 3 + 2,
    }));
    const body = Array.from({ length: 501 }, () => 'ka').join(' ');
    const c = client({ counts: { d1: 501 }, ids: () => words.map((w) => [w.id]) });
    c.documents.get = async (id) => ({ ...buildRawDoc({ body, words }), id });
    const { groups } = await run(c, 'w[]');
    expect(groups[0].rows.flatMap((r) => [...r.matched.keys()])).toHaveLength(501);
    expect(groups[0].capped).toBe(false);
  });

  it('are read in twelve documents at most, the ones with most hits, with one query', async () => {
    const c = client({ counts: many(15), sentences: 60 });
    const result = await run(c, 'w[]');
    expect(result).toMatchObject({
      mode: 'hits',
      level: 'word',
      totalHits: 120,
      totalSentences: 60,
      totalDocs: 15,
      remainingDocs: 3,
      remainingHits: 6,
    });
    expect(result.groups.map((g) => g.docId)).toEqual(
      Array.from({ length: 12 }, (_, i) => `d${14 - i}`),
    );
    expect(c.asked.finds).toBe(1);
  });

  it('say when a document has more than its rows show', async () => {
    const { groups } = await run(client({ counts: { d1: 3 } }), 'w[]');
    expect(groups[0]).toMatchObject({ docHits: 3, capped: true });
  });

  // A row shows every field of its sentence, whatever the pattern named.
  it('read every field of the project and nothing of another app', async () => {
    const c = client({ counts: { d1: 1 } });
    await run(c, 'w[form="cat"]');
    expect(c.asked.layers[0].sort()).toEqual(readLayerIds(project).sort());
    expect(c.asked.layers[0]).toEqual(
      expect.arrayContaining(['morphL', 'msl-0', 'wsl-0', 'ssl-0']),
    );
  });

  it('join a linked morpheme by the type of its entry', async () => {
    const vocab = {
      id: 'v-1',
      name: 'Lexicon',
      items: [{ id: 'e-1', form: 'cat', metadata: { morphType: 'enclitic' } }],
    };
    const c = client({ counts: { d1: 1 } });
    c.vocabLayers = { get: async () => vocab };
    c.documents.get = async (id) => {
      const raw = rawDoc(id);
      raw.textLayers[0].tokenLayers.find((l) => l.id === 'morphL').vocabs = [
        { id: 'v-1', vocabLinks: [{ id: 'l-1', tokens: ['m-2'], vocabItem: { id: 'e-1' } }] },
      ];
      return raw;
    };
    const { groups } = await runPattern(
      c,
      { ...project, vocabs: [{ id: 'v-1' }] },
      layerInfo,
      'w[]',
    );
    expect(groups[0].rows[0].sentence.tokens[1].morphemes[0].morphType).toBe('enclitic');
  });
});

describe('the other outputs of a pattern', () => {
  it('count alone reads no document', async () => {
    const c = client({ counts: { d1: 2, d2: 1 }, sentences: 2 });
    expect(await run(c, 'w[] count')).toMatchObject({
      mode: 'count',
      totalHits: 3,
      totalSentences: 2,
      totalDocs: 2,
    });
    expect(c.asked.reads).toEqual([]);
  });

  it('count by gives every value, most first, and shows two hundred', async () => {
    const groups = Array.from({ length: 250 }, (_, i) => [`v${String(i).padStart(3, '0')}`, 1]);
    const c = client({ counts: {}, groups: [...groups, ['zz', 9]] });
    const result = await run(c, 'w[]@a count by a.POS');
    expect(result).toMatchObject({ mode: 'values', totalValues: 251, totalHits: 259 });
    expect(result.rows).toHaveLength(200);
    expect(result.allRows).toHaveLength(251);
    expect(result.rows[0]).toMatchObject({ values: ['zz'], count: 9 });
    expect(result.rows[1].values).toEqual(['v000']);
  });
});

const linkOf = (docId, sentenceId) => `https://x/#${docId}/${sentenceId}`;

// Core cuts a grouped answer at its cap, whose counts are then too low.
it('a count of a part of the matches is refused', async () => {
  const c = client({ counts: {}, groups: [['x', 1]] });
  const { query } = c;
  c.query = async (q) => ({ ...(await query(q)), truncated: true });
  await expect(run(c, 'w[]@a count by a.form')).rejects.toBeInstanceOf(TooManyToCountError);
});

describe('the spreadsheet of a pattern', () => {
  const download = (c, pattern, opts) =>
    downloadPattern(c, project, layerInfo, pattern, { linkOf, ...opts });

  it('reads every document with a hit, busiest first', async () => {
    const c = client({ counts: many(15) });
    const progress = [];
    const { header, rows } = await download(c, 'w[form="cat"]', {
      onProgress: (done, total) => progress.push([done, total]),
    });
    expect(c.asked.reads).toHaveLength(15);
    expect(c.asked.reads[0]).toBe('d14');
    expect(rows).toHaveLength(15);
    expect(header.slice(-3)).toEqual(['Plaid ID', 'Document ID', 'Check']);
    expect(rows[0].slice(-4, -1)).toEqual(['https://x/#d14/s-1', 'w-2', 'd14']);
    expect(progress.at(-1)).toEqual([15, 15]);
  });

  it('has a token of several results once', async () => {
    const pairs = [
      ['w-1', 'w-2'],
      ['w-1', 'w-3'],
    ];
    const c = client({ counts: { d1: 2 }, ids: () => pairs });
    const { header, rows } = await download(c, 'w[] .. w[]');
    const id = header.indexOf('Plaid ID');
    expect(rows.map((r) => r[id])).toEqual(['w-1', 'w-2', 'w-3']);
  });

  it('refuses more than 20,000 hits before reading any document', async () => {
    const c = client({ counts: { a: 15000, b: 5001 } });
    await expect(download(c, 'w[]')).rejects.toBeInstanceOf(TooManyHitsError);
    expect(c.asked.reads).toEqual([]);
  });

  it('has none for hits of two units', async () => {
    const pattern = '( w[form="x"] | m[form="x"] )';
    await expect(download(client({ counts: { a: 1 } }), pattern)).rejects.toThrow();
  });
});
