import { describe, it, expect } from 'vitest';
import { DocumentModel } from './DocumentModel.js';
import { isPendingId, newId } from './pendingIds.js';
import { createdIdsOf } from './rebase.js';
import { createdIdsByWalk } from '../test/randomDocument.js';

// A write's operation id is no pending id, and the ids an edit made are
// found in what it changed (rebase.js `createdIdsOf`), however many ids are
// pending in the page: a create whose answer named no id, or that was
// refused, stays pending (pendingIds.js).

const raw = () => ({
  id: 'd1',
  textLayers: [{ id: 'tl', tokenLayers: [{ id: 'tok', tokens: [] }] }],
});

const client = () => ({
  withOperation: async (_label, send) => send(),
  keySeed: () => null,
  documents: { get: async () => raw() },
  projects: {},
});

describe('pending ids over a long session', () => {
  it('1,000 writes, some refused, mint no operation id as a pending id', async () => {
    const model = new DocumentModel({ raw: raw(), client: client() });
    model.onError = () => {};
    const tokens = [];
    const sends = [];
    const groups = [];
    for (let i = 0; i < 1000; i += 1) {
      const id = newId();
      tokens.push(id);
      model._applyRawPatch((next) => {
        next.textLayers[0].tokenLayers[0].tokens.push({ id, begin: i, end: i + 1 });
      });
      sends.push(
        model._queueWrite('Failed to add a token', async () => {
          if (i % 50 === 0) throw Object.assign(new Error('HTTP 400 refused'), { status: 400 });
        }),
      );
      groups.push(model._unsent.at(-1)?.groupId);
    }
    await Promise.all(sends);
    expect(groups.every(Boolean)).toBe(true);
    expect(groups.some(isPendingId)).toBe(false);
    // The tokens' own ids stay pending: this stand-in client answers no id.
    expect(tokens.every(isPendingId)).toBe(true);
  }, 120_000);

  it('with thousands pending, reads only the lists an edit changed, once, and answers as every id read', () => {
    for (let i = 0; i < 3000; i += 1) newId();
    const watched = { reads: 0 };
    const row = (n) => ({
      get id() {
        watched.reads += 1;
        return `untouched-${n}`;
      },
      begin: n,
      end: n + 1,
    });
    const doc = {
      id: 'd1',
      textLayers: [
        {
          id: 'tl',
          tokenLayers: [
            { id: 'a', tokens: Array.from({ length: 2000 }, (_, n) => row(n)) },
            { id: 'b', tokens: [{ id: 'b1', begin: 0, end: 1 }] },
          ],
        },
      ],
    };
    const made = newId();
    const after = {
      ...doc,
      textLayers: [
        {
          ...doc.textLayers[0],
          tokenLayers: [
            doc.textLayers[0].tokenLayers[0],
            {
              id: 'b',
              tokens: [
                { id: 'b1', begin: 0, end: 1 },
                { id: made, begin: 1, end: 2 },
              ],
            },
          ],
        },
      ],
    };
    // The untouched list is read once in its life, the first time.
    expect(createdIdsOf(doc, after)).toEqual(new Set([made]));
    watched.reads = 0;
    expect(createdIdsOf(doc, after)).toEqual(new Set([made]));
    expect(watched.reads).toBe(0);
    expect(createdIdsByWalk(doc, after)).toEqual(new Set([made]));
  });
});
