import { describe, expect, it, vi } from 'vitest';
import { labelText } from '@ui/lib/bidi.js';
import { buildRawDoc } from '@/domain/test-helpers.js';
import { getIgtLayerInfo } from '@/domain/layerInfo.js';
import { TooManyHitsError, downloadPattern, runPattern } from './patternRunner.js';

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
// how many they are in, `ids(docId)` the results found in a document, and
// `marks` what each further item of the pattern matched there, or a promise.
const client = ({ counts, sentences = 1, ids = () => [['w-2']], groups = [], marks = [] }) => {
  const asked = { reads: [], layers: [], finds: 0, marks: 0 };
  return {
    asked,
    server: { limits: async () => ({}) },
    query: async (q) => {
      if (q.find) {
        const docs = q.where.at(-1)[2].doc;
        if (!q.find[1].startsWith('?r')) {
          asked.marks += 1;
          const tokens = await marks[asked.marks - 1];
          return { results: docs.flatMap((d) => tokens.map((id) => [d, id])) };
        }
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
    return {
      marks: row.marks.map((m) => row.text.slice(m.begin, m.end)),
      notes: row.notes.map(labelText),
      translation: row.translation,
      hitBegin: row.hitBegin,
    };
  };

  it('mark the words matched and say what each was asked', async () => {
    const translation = 'le chat';
    expect(await rowOf('w[form="cat"]', [['w-2']])).toEqual({
      marks: ['cat'],
      notes: [],
      translation,
      hitBegin: 4,
    });
    expect((await rowOf('w[POS]', [['w-1'], ['w-2']])).notes).toEqual(['POS: D', 'POS: N']);
    expect(await rowOf('m[form="cat"]', [['m-2']])).toMatchObject({
      marks: ['cat'],
      notes: ['morpheme: cat'],
    });
    expect((await rowOf('m[Gloss="chat"]', [['m-2']])).notes).toEqual(['cat · Gloss: chat']);
    expect(await rowOf('s[Translation=/chat/]', [['s-1']])).toEqual({
      marks: [],
      notes: ['Translation: le chat'],
      translation,
      hitBegin: null,
    });
  });

  it('mark every item of a sequence, one in two results once', async () => {
    const row = await rowOf('w[] .. w[form]', [
      ['w-1', 'w-2'],
      ['w-1', 'w-3'],
    ]);
    expect(row.marks).toEqual(['the', 'cat', 'sat']);
  });

  // A sentence is found whole. The words are what was looked for in it.
  it('mark what the items inside a sentence matched', async () => {
    const found = { counts: { d1: 1 }, ids: () => [['s-1']] };
    const rowFor = async (pattern, marks) => {
      const { groups } = await run(client({ ...found, marks }), pattern);
      const [row] = groups[0].rows;
      return [row.marks.map((m) => row.text.slice(m.begin, m.end)), row.notes.map(labelText), row];
    };
    const [marked, notes, row] = await rowFor('s{ m[Gloss="chat"], w[POS="D"] }', [
      ['m-2'],
      ['w-1'],
    ]);
    expect(marked).toEqual(['the', 'cat']);
    expect(notes).toEqual(['POS: D', 'cat · Gloss: chat']);
    expect(row.hitBegin).toBe(0);
    // Each says which element of the pattern it matched, and so do its values.
    expect(row.matched).toEqual([
      { id: 's-1', unit: 's', elements: [0], values: {} },
      { id: 'w-1', unit: 'w', elements: [2], values: { 'wsl-0': [2] } },
      { id: 'm-2', unit: 'm', elements: [1], values: { 'msl-0': [1] } },
    ]);
    // An absent item is asked for nowhere, so this client has no answer to give.
    expect((await rowFor('s{ w[POS="D"], !w[POS="V"] }', [['w-1']]))[0]).toEqual(['the']);
    expect((await rowFor('s[Translation=/chat/]', []))[0]).toEqual([]);
  });

  it('say each element that a token matched', async () => {
    const both = client({ counts: { d1: 1 }, ids: () => [['s-1']], marks: [['w-1'], ['w-1']] });
    const inBody = await run(both, 's{ w[POS="D"], w[form="the"] }');
    expect(inBody.groups[0].rows[0].matched[1]).toEqual({
      id: 'w-1',
      unit: 'w',
      elements: [1, 2],
      values: { 'wsl-0': [1], form: [2] },
    });
    const twice = client({
      counts: { d1: 1 },
      ids: () => [
        ['w-1', 'w-2'],
        ['w-2', 'w-3'],
      ],
    });
    const { groups, elements } = await run(twice, 'w[] w[form]');
    expect(groups[0].rows[0].matched.map((x) => x.elements)).toEqual([[0], [0, 1], [1]]);
    expect(elements).toHaveLength(2);
  });

  it('mark nothing in a sentence that is no hit', async () => {
    const c = client({ counts: { d1: 1 }, ids: () => [], marks: [['w-1']] });
    expect((await run(c, 's{ w[] }')).groups[0].rows).toEqual([]);
  });

  it('read the morphemes when only an item inside is one', async () => {
    const c = client({ counts: { d1: 1 }, ids: () => [['s-1']], marks: [['m-2']] });
    await run(c, 's{ m[Gloss="chat"] }');
    expect(c.asked.layers[0]).toEqual(expect.arrayContaining(['morphL', 'msl-0']));
  });

  it('are shown before marks that take long, and without marks that fail', async () => {
    let answer;
    const slow = new Promise((resolve) => {
      answer = resolve;
    });
    const found = { counts: { d1: 1 }, ids: () => [['s-1']] };
    const result = await run(client({ ...found, marks: [slow] }), 's{ w[POS="D"] }');
    expect(result.groups[0].rows[0].marks).toEqual([]);
    answer(['w-1']);
    expect((await result.marked)[0].rows[0].marks).toEqual([{ begin: 0, end: 3 }]);

    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failed = Promise.reject(new Error('timeout'));
    const without = await run(client({ ...found, marks: [failed] }), 's{ w[POS="D"] }');
    expect(without.groups[0].rows[0].marks).toEqual([]);
    expect(without.marked).toBeUndefined();
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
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

  // SCL2-2: a common term's hits are in the biggest documents, and each was
  // read whole, every field of it, for a few context lines.
  it('read only the layers their rows show', async () => {
    const layersOf = async (pattern) => {
      const c = client({ counts: { d1: 1 } });
      await run(c, pattern);
      return c.asked.layers[0].filter((id) => /^(m|w|s)sl|^morphL/.test(id)).sort();
    };
    expect(await layersOf('w[form="cat"]')).toEqual(['ssl-0']);
    expect(await layersOf('w[POS="N"]')).toEqual(['ssl-0', 'wsl-0']);
    expect(await layersOf('m[Gloss="chat"]')).toEqual(['morphL', 'msl-0', 'ssl-0']);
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
