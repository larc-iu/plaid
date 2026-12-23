// Segments whose text is not in time order, as a FLEx import with times can
// store them: B is heard first and its text comes after A's.
import { describe, it, expect, beforeEach } from 'vitest';
import { buildRawDoc, resetIds, makeIgtDoc, settle } from '../test-helpers.js';
import { segmentServer } from '../../test/segmentServer.js';

const seg = (id, begin, end, timeBegin, timeEnd) => ({
  id,
  text: 'text-1',
  begin,
  end,
  metadata: { timeBegin, timeEnd },
});
const outOfOrder = () =>
  buildRawDoc({
    body: 'alpha bravo',
    alignmentTokens: [seg('a', 0, 5, 10, 12), seg('b', 6, 11, 0, 2)],
  });
const open = (server) => makeIgtDoc({ raw: structuredClone(server.stored), client: server.client });
const idle = async (doc) => {
  while (doc.isSaving) await settle();
};

beforeEach(() => resetIds());

describe('segments already out of time order', () => {
  it('a text edit that leaves the times alone is saved', async () => {
    const server = segmentServer(outOfOrder());
    const doc = open(server);
    expect(await doc.editAlignment('a', { text: 'alpho', timeBegin: 10, timeEnd: 12 })).toBe(true);
    await idle(doc);
    expect(await doc.editAlignment('b', { text: 'bravi', timeBegin: 0, timeEnd: 2 })).toBe(true);
    await idle(doc);
    expect(server.body).toBe('alpho bravi');
  });

  it('a new end is saved, and a new start out of order is still refused', async () => {
    const server = segmentServer(outOfOrder());
    const doc = open(server);
    expect(await doc.updateAlignmentBounds('a', { timeBegin: 10, timeEnd: 11 })).toBe(true);
    await idle(doc);
    expect(server.segments().find((t) => t.id === 'a').metadata.timeEnd).toBe(11);
    expect(await doc.updateAlignmentBounds('a', { timeBegin: 9, timeEnd: 11 })).toBe(false);
    expect(doc.error).toMatch(/out of order with the previous segment/);
  });
});
