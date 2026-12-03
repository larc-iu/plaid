import { describe, it, expect } from 'vitest';
import { DocumentModel } from './DocumentModel.js';
import { isPendingId, newId, pendingIdsNow } from './pendingIds.js';

// The ids still pending stay the ones whose create has not landed, so the
// ids an edit made are found by asking each of them (rebase.js
// `createdIdsOf`) for as long as the page is open: a write's operation id is
// no pending id, and a create that landed is no longer pending, whether or
// not its write settled its ids itself.

const raw = () => ({
  id: 'd1',
  textLayers: [{ id: 'tl', tokenLayers: [{ id: 'tok', tokens: [] }] }],
});

// A client whose sends land, except the creates of the ids in `refuse`.
const client = (refuse) => ({
  withOperation: async (_label, send) => send(),
  keySeed: () => null,
  documents: { get: async () => raw() },
  projects: {},
  refuse,
});

describe('pending ids over a long session', () => {
  it('stay few after 1,000 writes, some of them refused creates', async () => {
    const refuse = new Set();
    const model = new DocumentModel({ raw: raw(), client: client(refuse) });
    model.onError = () => {};
    const sends = [];
    const groups = [];
    for (let i = 0; i < 1000; i += 1) {
      const id = newId();
      const refused = i % 50 === 0;
      if (refused) refuse.add(id);
      model._applyRawPatch((next) => {
        next.textLayers[0].tokenLayers[0].tokens.push({ id, begin: i, end: i + 1 });
      });
      sends.push(
        model._queueWrite('Failed to add a token', async () => {
          if (refused) throw Object.assign(new Error('HTTP 400 refused'), { status: 400 });
        }),
      );
      groups.push(model._unsent.at(-1)?.groupId);
      // Keep the document short: the test is about the ids, not its size.
      if (i % 100 === 99) {
        await Promise.all(sends);
        model._applyRawPatch((next) => {
          next.textLayers[0].tokenLayers[0].tokens = [];
        });
      }
    }
    await Promise.all(sends);
    await model.whenSaved();
    // Only the refused creates are still pending (20 of them).
    expect(pendingIdsNow().length).toBeLessThanOrEqual(20);
    expect(groups.filter(Boolean).length).toBeGreaterThan(0);
    expect(groups.some(isPendingId)).toBe(false);
  }, 120_000);
});
