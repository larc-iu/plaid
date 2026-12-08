import { describe, expect, it } from 'vitest';
import { IGT_NAMESPACE } from '@/domain/igtConfig';
import { checkPlan } from './planShape.js';
import { parseTable, FORM, IGNORE } from './vocabBulk.js';
import {
  BULK_ADD_GROUP,
  bulkAddDefaults,
  bulkAddFieldNames,
  bulkAddParts,
  bulkAddTable,
  planVocabAddition,
  sameTargets,
  TableTooLarge,
  tableEntries,
} from './vocabBulkWrite.js';

// Bulk Add as a plan, which the dialog, the fidelity round trip and the
// converter share: what it writes, sent as one import under its operation.

/** A client that records what it is sent. */
const recorder = () => {
  const sent = [];
  return {
    sent,
    client: {
      imports: { ingest: async (body) => sent.push(['import', body]) && {} },
      withOperation: async (label, fn, group) => {
        sent.push(['operation', label, group]);
        return fn((message) => sent.push(['message', message]));
      },
    },
  };
};

// Ids in the order they are minted.
const counter = () => {
  let n = 0;
  return () => `id-${(n += 1)}`;
};

describe('planVocabAddition', () => {
  const TABLE = [
    'Form\tGloss\tPOS',
    'tami\tfish\tn',
    'kai\tfood\t',
    'kai\t\tv',
    'nima\thand\t',
    'pele\tsing\tv',
    'loa\t\t',
    '\tstray\t',
  ].join('\n');
  const { rows } = parseTable(TABLE);
  const FIELDS = { gloss: { inline: true }, pos: { inline: true, tagset: 'POS' } };
  const vocabulary = {
    id: 'v',
    name: 'Lake',
    project: 'p',
    timeModified: '2026-12-08T10:00:00Z',
    config: {
      [IGT_NAMESPACE]: {
        fields: FIELDS,
        tagsets: { POS: { mode: 'closed', values: [{ value: 'n' }, { value: 'v' }] } },
      },
    },
    items: [
      // Two headwords spelled alike, a headword with a sense, a lone one.
      { id: 'h1', form: 'pele', metadata: { gloss: 'sing' } },
      { id: 'h2', form: 'pele', metadata: { gloss: 'dance' } },
      { id: 'n1', form: 'nima', metadata: { pos: 'n' } },
      { id: 'n2', form: 'nima', metadata: { gloss: 'arm', parent: 'n1', senseOrder: 1 } },
      { id: 'l1', form: 'loa', metadata: {} },
    ],
  };
  const answers = bulkAddDefaults(rows, ['gloss', 'pos']);

  it('names the vocabulary, the time it was read, the entries to make and the values to set', () => {
    const plan = planVocabAddition({ rows }, answers, { vocabulary }, { mint: counter() });
    expect(plan.project).toEqual({
      id: 'p',
      vocabs: [
        {
          id: 'v',
          expected: { timeModified: '2026-12-08T10:00:00Z' },
          items: [
            { id: 'id-1', form: 'tami', metadata: { gloss: 'fish', pos: 'n' } },
            { id: 'id-2', form: 'kai', metadata: { gloss: 'food', pos: 'v' } },
          ],
          // nima's headword takes the gloss, and the one pele whose gloss
          // the row repeats takes its part of speech.
          setItemMetadata: [
            { id: 'n1', metadata: { gloss: 'hand' } },
            { id: 'h1', metadata: { pos: 'v' } },
          ],
        },
      ],
    });
    expect(plan.review.counts).toEqual({
      blank: 1,
      new: 2,
      identical: 1,
      enrich: 3,
      conflict: 0,
      ambiguous: 0,
    });
    expect(plan.results).toEqual({ created: 2, updated: 2 });
    // The second kai row fills the entry the first one makes.
    expect(plan.review.decisions.map((d) => [d.line, d.kind, d.action])).toEqual([
      [2, 'new', 'create'],
      [3, 'new', 'create'],
      [4, 'enrich', 'update'],
      [5, 'enrich', 'update'],
      [6, 'enrich', 'update'],
      [7, 'identical', 'skip'],
      [8, 'blank', 'skip'],
    ]);
  });

  it('is a well formed plan of an addition to an existing vocabulary', () => {
    const ids = {
      p: '019b0000-0000-7000-8000-000000000001',
      v: '019b0000-0000-7000-8000-000000000002',
    };
    const plan = planVocabAddition({ rows }, answers, {
      vocabulary: { ...vocabulary, id: ids.v, project: ids.p, items: [] },
    });
    expect(checkPlan(plan)).toEqual([]);
  });

  it('follows the strategies and a row of its own', () => {
    const plan = planVocabAddition(
      { rows },
      {
        ...answers,
        strategies: { enrich: 'skip', conflict: 'new', ambiguous: 'new' },
        overrides: { 5: 'fill' },
      },
      { vocabulary },
      { mint: counter() },
    );
    // Filling is skipped but for the row told to fill, and the second kai
    // row, which only fills, leaves the first one's entry as it was.
    expect(plan.project.vocabs[0].setItemMetadata).toEqual([
      { id: 'n1', metadata: { gloss: 'hand' } },
    ]);
    expect(plan.project.vocabs[0].items).toEqual([
      { id: 'id-1', form: 'tami', metadata: { gloss: 'fish', pos: 'n' } },
      { id: 'id-2', form: 'kai', metadata: { gloss: 'food' } },
    ]);
  });

  it('judges a value by the tagset the snapshot gives, ahead of the config', () => {
    const tagsets = { gloss: null, pos: { mode: 'closed', values: [{ value: 'n' }] } };
    const plan = planVocabAddition(
      { rows },
      answers,
      { vocabulary, fields: [{ name: 'gloss' }, { name: 'pos' }], tagsets },
      { mint: counter() },
    );
    // `v` is off this list, so kai's pos is left out of the row.
    expect(plan.project.vocabs[0].items[1]).toEqual({
      id: 'id-2',
      form: 'kai',
      metadata: { gloss: 'food' },
    });
    expect(plan.review.entries.find((e) => e.rejected?.length)?.rejected).toEqual([
      { field: 'pos', value: 'v' },
    ]);
  });

  it('takes the entries a screen already read from the same rows', () => {
    const entries = tableEntries(rows, answers, { vocabulary });
    const a = planVocabAddition({ rows }, answers, { vocabulary }, { mint: counter() });
    const b = planVocabAddition({ rows, entries }, answers, { vocabulary }, { mint: counter() });
    expect(b.review.entries).toBe(entries);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it('gives the same plan byte for byte from the same input and ids, and touches nothing it is given', () => {
    const frozen = structuredClone(vocabulary);
    const run = () =>
      JSON.stringify(planVocabAddition({ rows }, answers, { vocabulary }, { mint: counter() }));
    const first = run();
    expect(run()).toBe(first);
    expect(vocabulary).toEqual(frozen);
  });
});

describe('bulkAddTable', () => {
  const TABLE = [
    'Form\tGloss\tMorph type\tPOS',
    'tami\tfish\tRoot\tn',
    '-ka\tPL\tSuffix\tX',
    '',
  ].join('\n');
  const vocabulary = {
    id: 'v',
    name: 'Lake',
    items: [],
    config: {
      [IGT_NAMESPACE]: {
        fields: { gloss: { type: 'text' }, pos: { type: 'text', tagset: 'POS' } },
        tagsets: { POS: { mode: 'closed', values: [{ value: 'n' }] } },
      },
    },
  };

  it('reads the columns as the dialog guesses them', () => {
    const { rows } = parseTable(TABLE);
    const answers = bulkAddDefaults(rows, ['gloss', 'pos', 'morphType']);
    expect(answers.mapping).toEqual([FORM, 'gloss', 'morphType', 'pos']);
    expect(answers.hasHeader).toBe(true);
    expect(answers.strategies).toEqual({ enrich: 'fill', conflict: 'skip', ambiguous: 'skip' });
  });

  it("stores the app's own morph types, leaves out what a closed tagset refuses, under the import's operation", async () => {
    const { client, sent } = recorder();
    const { rows } = parseTable(TABLE);
    const fieldNames = bulkAddFieldNames([
      { name: 'gloss' },
      { name: 'pos' },
      { name: 'morphType' },
      { name: 'seeAlso', type: 'item' },
    ]);
    expect(fieldNames).toEqual(['gloss', 'pos', 'morphType']);
    const answers = bulkAddDefaults(rows, fieldNames);
    const result = await bulkAddTable(client, { vocabulary, rows, answers });
    expect(sent[0]).toEqual(['operation', 'Bulk add to Lake', BULK_ADD_GROUP]);
    expect(BULK_ADD_GROUP).toEqual({ kind: 'import', ref: 'format:table' });
    // One import, refused if the vocabulary changed since it was read.
    const imports = sent.filter(([kind]) => kind === 'import');
    expect(imports).toHaveLength(1);
    const [vocab] = imports[0][1].project.vocabs;
    expect(vocab.expected).toEqual({ timeModified: null });
    const created = vocab.items;
    expect(created.map((c) => [c.form, c.metadata])).toEqual([
      ['tami', { gloss: 'fish', morphType: 'root', pos: 'n' }],
      ['ka', { gloss: 'PL', morphType: 'suffix' }],
    ]);
    // Every create carries an id minted here, so a resend makes the same ones.
    expect(created.every((c) => typeof c.id === 'string')).toBe(true);
    expect(result.plan.review.entries[1].rejected).toEqual([{ field: 'pos', value: 'X' }]);
    expect(sent.at(-1)).toEqual(['message', 'Bulk add: 2 entries added, 0 updated']);
  });

  it('leaves a column out when told', async () => {
    const { client, sent } = recorder();
    const { rows } = parseTable(TABLE);
    const answers = bulkAddDefaults(rows, ['gloss', 'pos', 'morphType']);
    await bulkAddTable(client, {
      vocabulary,
      rows,
      answers: { ...answers, mapping: [FORM, 'gloss', IGNORE, IGNORE] },
    });
    const created = sent.find(([kind]) => kind === 'import')[1].project.vocabs[0].items;
    expect(created.map((c) => c.metadata)).toEqual([
      { gloss: 'fish' },
      { gloss: 'PL', morphType: 'suffix' },
    ]);
  });
});

describe('one request for a Bulk Add', () => {
  const vocabulary = {
    id: '019b0000-0000-7000-8000-000000000002',
    project: '019b0000-0000-7000-8000-000000000001',
    name: 'Lake',
    config: {},
    items: [],
  };
  const rows = parseTable(
    ['form\tgloss', ...Array.from({ length: 200 }, (_, i) => `w${i}\tg${i}`)].join('\n'),
  ).rows;
  const answers = bulkAddDefaults(rows, ['gloss']);

  it('is the whole plan when it fits', () => {
    const plan = planVocabAddition({ rows }, answers, { vocabulary });
    const parts = bulkAddParts(plan, { maxBytes: 1_000_000 });
    expect(parts).toHaveLength(1);
    expect(parts[0].project.vocabs[0].items).toHaveLength(200);
    expect(parts[0].project.vocabs[0].expected).toEqual({ timeModified: null });
  });

  it('is refused, before anything is sent, when it would take more than one', async () => {
    const plan = planVocabAddition({ rows }, answers, { vocabulary });
    expect(() => bulkAddParts(plan, { maxBytes: 2_000 })).toThrow(TableTooLarge);
    expect(() => bulkAddParts(plan, { maxBytes: 2_000 })).toThrow(
      'This table is too large to add at once. Split it into smaller tables and add each.',
    );
    const { client, sent } = recorder();
    await expect(
      bulkAddTable(client, { vocabulary, rows, answers, limits: { maxBytes: 2_000 } }),
    ).rejects.toThrow(TableTooLarge);
    expect(sent).toEqual([]);
  });
});

describe('sameTargets', () => {
  const config = (fields, tagsets = {}) => ({ [IGT_NAMESPACE]: { fields, tagsets } });
  const screen = {
    vocabulary: {
      config: config(
        { gloss: {}, note: {}, pos: { tagset: 'POS' } },
        { POS: { mode: 'open', values: [] } },
      ),
    },
  };
  const entries = [{ form: 'a', values: { note: 'x', pos: 'n' } }];

  it('holds while every field the table writes is declared with the tagset the screen read', () => {
    const fresh = config(
      { gloss: {}, note: {}, pos: { tagset: 'POS' }, extra: {} },
      { POS: { mode: 'open', values: [] } },
    );
    expect(sameTargets(screen, { config: fresh }, entries)).toBe(true);
  });

  it('fails when a field the table writes is gone', () => {
    const fresh = config(
      { gloss: {}, pos: { tagset: 'POS' } },
      { POS: { mode: 'open', values: [] } },
    );
    expect(sameTargets(screen, { config: fresh }, entries)).toBe(false);
  });

  it('fails when its tagset changed', () => {
    const fresh = config(
      { gloss: {}, note: {}, pos: { tagset: 'POS' } },
      { POS: { mode: 'closed', values: [{ value: 'v' }] } },
    );
    expect(sameTargets(screen, { config: fresh }, entries)).toBe(false);
  });
});
