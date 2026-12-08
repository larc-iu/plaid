import { describe, expect, it } from 'vitest';
import { metadataOps } from '@larc-iu/plaid-client';
import { CHUNK } from '@/domain/bulk';
import { IGT_NAMESPACE } from '@/domain/igtConfig';
import { parseTable, FORM, IGNORE } from './vocabBulk.js';
import {
  BULK_ADD_GROUP,
  bulkAddCreates,
  bulkAddDefaults,
  bulkAddFieldNames,
  bulkAddTable,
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

  it('writes no metadata key for an entry with none', () => {
    expect(
      bulkAddCreates('v', [
        { form: 'a', metadata: {} },
        { form: 'b', metadata: { gloss: 'x' } },
      ]),
    ).toEqual([
      { vocabLayerId: 'v', form: 'a' },
      { vocabLayerId: 'v', form: 'b', metadata: { gloss: 'x' } },
    ]);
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
