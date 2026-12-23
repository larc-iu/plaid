// Segments whose text is not in time order, as a FLEx import with times can
// store them: B is heard first and its text comes after A's.
import { describe, it, expect, beforeEach } from 'vitest';
import { buildRawDoc, resetIds, makeIgtDoc, settle } from '../test-helpers.js';
import { mergePlan } from '@/components/documents/media/proposalReshape.js';
import { segmentServer } from '../../test/segmentServer.js';

const seg = (id, begin, end, timeBegin, timeEnd, extra = {}) => ({
  id,
  text: 'text-1',
  begin,
  end,
  metadata: { timeBegin, timeEnd, ...extra },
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

  it('a start a millisecond on is held to the time order too', async () => {
    const raw = buildRawDoc({
      body: 'alpha bravo',
      alignmentTokens: [
        seg('a', 0, 5, 10, 12, { speaker: 'Ana' }),
        seg('b', 6, 11, 10, 12, { speaker: 'Ben' }),
      ],
    });
    const server = segmentServer(raw);
    const doc = open(server);
    expect(await doc.updateAlignmentBounds('a', { timeBegin: 10.001, timeEnd: 12 })).toBe(false);
    expect(server.sent).toEqual([]);
  });

  it('merges only with the segment the transcript shows below it', async () => {
    const raw = buildRawDoc({
      body: 'alpha bravo charlie',
      alignmentTokens: [seg('a', 0, 5, 10, 12), seg('b', 6, 11, 0, 2), seg('c', 12, 19, 20, 22)],
    });
    const server = segmentServer(raw);
    const doc = open(server);
    // By time: b, a, c. In the text c comes after b.
    const plan = mergePlan(doc.alignmentTokens, [], 'b');
    expect(plan).toEqual({ kind: 'segments', nextId: 'a' });
    const error = 'The two segments are not next to each other in the text.';
    expect(doc.segmentMergePlan('b', plan)).toEqual({ error });
    // The last by time or in the text, and not in the other.
    expect(doc.segmentMergePlan('c', { nextId: 'a' })).toEqual({ error });
    expect(await doc.mergeSegment('b', plan)).toBe(false);
    expect(server.sent).toEqual([]);
    expect(server.segments().map((t) => t.id)).toEqual(['a', 'b', 'c']);
  });
});
