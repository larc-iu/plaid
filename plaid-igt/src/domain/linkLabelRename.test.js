import { describe, it, expect } from 'vitest';
import { MAX_BATCH_OPS } from '@larc-iu/plaid-client';
import { fakeClient } from '../../../plaid-client-js/src/testing.js';
import { renameLinkLabel } from './linkLabelRename.js';

const LAYER = { id: 'links', config: { igt: { labels: ['old'] } }, constraints: { igt: [] } };

// Renames with `documents` documents of `perDocument` links each, and answers
// the writes of its one batch.
const rename = async (documents, perDocument) => {
  const results = [];
  for (let d = 0; d < documents; d++)
    for (let i = 0; i < perDocument; i++) results.push([`r-${d}-${i}`, `d-${d}`]);
  const client = fakeClient({
    answer: ({ kind }) => (kind === 'query' ? { results, truncated: false } : undefined),
  });
  const out = await renameLinkLabel(client, LAYER, 'old', 'new');
  const writes = client.calls.filter((c) => /^(relations|relationLayers)\./.test(c.kind));
  return { out, writes, updates: writes.filter((c) => c.kind === 'relations.bulkUpdate') };
};

describe('renameLinkLabel', () => {
  it('writes each document apart up to the size of one batch', async () => {
    const { writes, updates } = await rename(MAX_BATCH_OPS - 2, 1);
    expect(updates).toHaveLength(MAX_BATCH_OPS - 2);
    expect(writes).toHaveLength(MAX_BATCH_OPS);
  });

  // 600 documents of 501 links are two writes each, 1,200: sent as two
  // requests, the second of which could fail with the first one stored.
  it.each([
    [MAX_BATCH_OPS - 1, 1],
    [600, 501],
  ])('stays one batch for %i documents of %i links', async (documents, perDocument) => {
    const { out, writes, updates } = await rename(documents, perDocument);
    expect(writes.length).toBeLessThanOrEqual(MAX_BATCH_OPS);
    const ids = updates.flatMap((c) => c.args[0].map((r) => r.id));
    expect(new Set(ids).size).toBe(documents * perDocument);
    expect(out.renamed).toBe(ids.length);
  });
});
