import { describe, expect, it } from 'vitest';
import { getIgtLayerInfo } from '@/domain/layerInfo.js';
import { buildRawDoc } from '@/domain/test-helpers.js';
import { searchTarget } from '@/search/index.js';
import { compilePattern } from './compilePattern.js';
import { readValues } from './completionValues.js';
import { readEntryNames } from './entryNames.js';
import { runPattern } from './patternRunner.js';

const LEXICONS = {
  A: {
    name: 'Main',
    items: [
      { id: 'k1', form: 'ka' },
      { id: 'k2', form: 'ka' },
      { id: 'k21', form: 'ka', metadata: { parent: 'k2', senseOrder: 1 } },
      { id: 'b', form: 'ba' },
      { id: 'q1', form: 'q' },
    ],
  },
  B: { name: 'Loans', items: [{ id: 'q2', form: 'q' }] },
  // Two senses spelled da, each the first of a headword of its own.
  D: {
    name: 'Senses',
    items: [
      { id: 'mi', form: 'mi' },
      { id: 'lo', form: 'lo' },
      { id: 'mi1', form: 'da', metadata: { parent: 'mi', senseOrder: 1 } },
      { id: 'lo1', form: 'da', metadata: { parent: 'lo', senseOrder: 1 } },
      { id: 'lo2', form: 'da', metadata: { parent: 'lo', senseOrder: 2 } },
    ],
  },
  C: { name: 'Elsewhere', items: [{ id: 'z', form: 'ka' }] },
};
const project = {
  id: 'p',
  vocabs: [{ id: 'A' }, { id: 'B' }],
  textLayers: buildRawDoc({ body: 'x', words: [] }).textLayers,
};
const layerInfo = getIgtLayerInfo(project);
const refused = (status) => Object.assign(new Error('no'), { status });
const client = (rows = []) => ({
  server: { limits: async () => ({}) },
  vocabLayers: { get: async (id) => ({ id, ...LEXICONS[id] }) },
  vocabItems: {
    get: async (id) => {
      if (id === 'bad id') throw refused(400);
      if (id === 'down') throw refused(500);
      for (const [layer, { items }] of Object.entries(LEXICONS)) {
        const item = items.find((i) => i.id === id);
        if (item) return { ...item, layer };
      }
      throw refused(404);
    },
  },
  query: async () => ({ results: rows }),
});

describe('the entries of a project as a search shows them', () => {
  it('have the numbers of the dictionary, and their vocabulary where two spell one form', async () => {
    const names = await readEntryNames(client(), project);
    expect([...names.values()].map((e) => [e.name, e.number, e.vocab, e.shared])).toEqual([
      ['ka 1', '1', null, true],
      ['ka 2', '2', null, true],
      ['ka 2.1', '2.1', null, true],
      ['ba', '', null, false],
      ['q (Main)', '', 'Main', true],
      ['q (Loans)', '', 'Loans', true],
    ]);
  });

  it('say the headword of a sense that would read as another does', async () => {
    const names = await readEntryNames(client(), { ...project, vocabs: [{ id: 'D' }] });
    expect(['mi', 'mi1', 'lo1', 'lo2'].map((id) => names.get(id).name)).toEqual([
      'mi 1',
      'da 1.1 (sense of mi)',
      'da 1.1 (sense of lo)',
      'da 1.2',
    ]);
  });

  it('are the rows of a count, each asked for so that it finds itself alone', async () => {
    const rows = [
      ['k1', 5],
      ['k2', 4],
      ['b', 3],
      ['q2', 2],
      ['gone', 1],
    ];
    const result = await runPattern(client(rows), project, layerInfo, 'm[]@a count by a.entry');
    expect(result.rows.map((r) => r.values)).toEqual([
      ['ka 1'],
      ['ka 2'],
      ['ba'],
      ['q (Loans)'],
      ['Unknown entry'],
    ]);
    expect(result.rows.map(({ wanted: [w] }) => (w ? [w.form, w.id] : w))).toEqual([
      ['ka', 'k1'],
      ['ka', 'k2'],
      ['ba', 'b'],
      ['q', 'q2'],
      undefined,
    ]);
  });

  it('are listed under their spelling, words and morphemes together', async () => {
    // By form, one word is linked to both.
    const own = client();
    own.query = async (q) => ({
      results: q.return.group[0].endsWith('.form')
        ? [
            ['ka', 8],
            ['ba', 5],
          ]
        : [
            ['k1', 5],
            ['k21', 4],
            ['b', 5],
            ['gone', 1],
          ],
    });
    const both = ['w', 'm'].map((unit) => ({ unit, field: 'entry' }));
    const values = await readValues(own, project, searchTarget(project), both);
    expect(values.map((v) => [v.value, v.entry?.id, v.count])).toEqual([
      ['ka', undefined, 16],
      ['ka', 'k1', 10],
      ['ka', 'k21', 8],
      ['ba', undefined, 10],
    ]);
  });
});

describe('a pattern that names an entry by its id', () => {
  const compile = (id, form = 'ka') =>
    compilePattern(client(), project, layerInfo, `m[entry="${form}" & entry.id="${id}"]`);
  it('is refused, with its place, when the project has no such entry', async () => {
    await expect(compile('k1')).resolves.toMatchObject({ kind: 'hits' });
    for (const id of ['gone', 'bad id', 'z'])
      await expect(compile(id)).rejects.toMatchObject({
        name: 'SearchPatternError',
        col: 25,
        message: 'No entry in the lexicons of this project has this id',
      });
  });
  it('finds an entry spelled otherwise by now, and fails when it cannot be read', async () => {
    const { where } = await compile('b');
    expect(where).toEqual((await compile('b', 'ba')).where);
    await expect(compile('down')).rejects.toMatchObject({ status: 500 });
  });
});
