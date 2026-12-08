import { describe, expect, it } from 'vitest';
import { metadataOps } from '@larc-iu/plaid-client';
import { CHUNK } from '@/domain/bulk';
import { IGT_NAMESPACE } from '@/domain/igtConfig';
import { parseTable, FORM, IGNORE } from './vocabBulk.js';
import {
  BULK_ADD_GROUP,
  bulkAddDefaults,
  bulkAddFieldNames,
  bulkAddTable,
  plannedWrites,
  planVocabAddition,
  tableEntries,
  writeBulkAdd,
} from './vocabBulkWrite.js';

// Bulk Add's writes, which the dialog, the fidelity round trip and the
// converter share: what is sent, in what chunks, under which operation.

/** A client that records what it is sent. */
const recorder = () => {
  const sent = [];
  return {
    sent,
    client: {
      vocabItems: {
        bulkCreate: async (specs) => sent.push(['create', specs]),
        bulkUpdate: async (updates) => sent.push(['update', updates]),
      },
      withOperation: async (label, fn, group) => {
        sent.push(['operation', label, group]);
        await fn((message) => sent.push(['message', message]));
      },
    },
  };
};

describe('writeBulkAdd', () => {
  it('sends the creates and then the updates, in chunks, and counts them', async () => {
    const { client, sent } = recorder();
    const specs = Array.from({ length: CHUNK + 1 }, (_, i) => ({
      vocabLayerId: 'v',
      form: `w${i}`,
    }));
    const progress = [];
    const done = await writeBulkAdd(client, {
      specs,
      updates: [{ id: 'e1', patch: { gloss: 'fish' } }],
      onProgress: (p) => progress.push(p),
    });
    expect(done).toEqual({ created: CHUNK + 1, updated: 1 });
    expect(sent.map(([kind, body]) => [kind, body.length])).toEqual([
      ['create', CHUNK],
      ['create', 1],
      ['update', 1],
    ]);
    expect(sent[2][1]).toEqual([{ id: 'e1', metadata: metadataOps({ gloss: 'fish' }) }]);
    expect(progress.map((p) => p.phase)).toEqual(['adding', 'adding', 'updating']);
  });
});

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
    expect(plan.counts).toEqual({
      blank: 1,
      new: 2,
      identical: 1,
      enrich: 3,
      conflict: 0,
      ambiguous: 0,
    });
    expect(plan.results).toEqual({ created: 2, updated: 2 });
    // The second kai row fills the entry the first one makes.
    expect(plan.decisions.map((d) => [d.line, d.kind, d.action])).toEqual([
      [2, 'new', 'create'],
      [3, 'new', 'create'],
      [4, 'enrich', 'update'],
      [5, 'enrich', 'update'],
      [6, 'enrich', 'update'],
      [7, 'identical', 'skip'],
      [8, 'blank', 'skip'],
    ]);
  });

  it('is what writeBulkAdd sends: the planned ids, then the values on what exists', () => {
    const plan = planVocabAddition({ rows }, answers, { vocabulary }, { mint: counter() });
    expect(plannedWrites(plan)).toEqual({
      specs: [
        { id: 'id-1', form: 'tami', metadata: { gloss: 'fish', pos: 'n' }, vocabLayerId: 'v' },
        { id: 'id-2', form: 'kai', metadata: { gloss: 'food', pos: 'v' }, vocabLayerId: 'v' },
      ],
      updates: [
        { id: 'n1', patch: { gloss: 'hand' } },
        { id: 'h1', patch: { pos: 'v' } },
      ],
    });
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
    expect(plan.entries.find((e) => e.rejected?.length)?.rejected).toEqual([
      { field: 'pos', value: 'v' },
    ]);
  });

  it('takes the entries a screen already read from the same rows', () => {
    const entries = tableEntries(rows, answers, { vocabulary });
    const a = planVocabAddition({ rows }, answers, { vocabulary }, { mint: counter() });
    const b = planVocabAddition({ rows, entries }, answers, { vocabulary }, { mint: counter() });
    expect(b.entries).toBe(entries);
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
    const created = sent.find(([kind]) => kind === 'create')[1];
    expect(created.map((c) => [c.form, c.metadata])).toEqual([
      ['tami', { gloss: 'fish', morphType: 'root', pos: 'n' }],
      ['ka', { gloss: 'PL', morphType: 'suffix' }],
    ]);
    // Every create carries an id minted here, so a resend makes the same ones.
    expect(created.every((c) => typeof c.id === 'string')).toBe(true);
    expect(result.entries[1].rejected).toEqual([{ field: 'pos', value: 'X' }]);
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
    const created = sent.find(([kind]) => kind === 'create')[1];
    expect(created.map((c) => c.metadata)).toEqual([
      { gloss: 'fish' },
      { gloss: 'PL', morphType: 'suffix' },
    ]);
  });
});
