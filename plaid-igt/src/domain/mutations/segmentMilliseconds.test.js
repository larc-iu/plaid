// The times of a segment made or moved here are whole milliseconds, as the
// screen shows them, whatever fraction the recording's clock or a drag gave.
// One that meets another segment meets it exactly, also where that segment is
// stored between two milliseconds.
import { describe, it, expect, beforeEach } from 'vitest';
import { buildRawDoc, resetIds, makeIgtDoc, settle } from '../test-helpers.js';
import { segmentServer } from '../../test/segmentServer.js';
import { conflictingPairs, timesToStore } from '../alignmentTimes.js';

const seg = (id, begin, end, timeBegin, timeEnd, extra = {}) => ({
  id,
  text: 'text-1',
  begin,
  end,
  metadata: { timeBegin, timeEnd, ...extra },
});
const open = (alignmentTokens) => {
  const server = segmentServer(buildRawDoc({ body: 'alpha bravo', alignmentTokens }));
  const doc = makeIgtDoc({ raw: structuredClone(server.stored), client: server.client });
  const idle = async () => {
    while (doc.isSaving) await settle();
  };
  return { server, doc, idle };
};
const timesOf = (server) =>
  server
    .segments()
    .map((t) => [t.metadata.timeBegin, t.metadata.timeEnd, t.metadata.speaker ?? null]);

beforeEach(() => resetIds());

describe('segment times are stored to the millisecond', () => {
  it('a new segment, words made one, and a dragged edge', async () => {
    const { server, doc, idle } = open([seg('a', 0, 5, 0, 2)]);
    await doc.alignBaseline({ begin: 6, end: 11, timeBegin: 2.00021, timeEnd: 3.84537 });
    await idle();
    await doc.createAlignment({ text: 'charlie', timeBegin: 4.12345, timeEnd: 5.55555 });
    await idle();
    await doc.updateAlignmentBounds('a', { timeBegin: 0, timeEnd: 1.99951 });
    await idle();
    expect(timesOf(server)).toEqual([
      [0, 2, null],
      [2, 3.845, null],
      [4.123, 5.556, null],
    ]);
  });

  it.each([
    ['no speaker', {}],
    ['one speaker', { speaker: 'Ana' }],
  ])('a time typed as the neighbour shows it meets the neighbour, with %s', async (_, who) => {
    const { server, doc, idle } = open([
      seg('a', 0, 5, 0, 3.84537, who),
      seg('b', 6, 11, 4, 6, who),
    ]);
    expect(doc.segmentTimesProblem('b', { timeBegin: 3.845, timeEnd: 6 })).toBeNull();
    expect(await doc.updateAlignmentBounds('b', { timeBegin: 3.845, timeEnd: 6 })).toBe(true);
    await idle();
    const speaker = who.speaker ?? null;
    expect(timesOf(server)).toEqual([
      [0, 3.84537, speaker],
      [3.84537, 6, speaker],
    ]);
    expect(conflictingPairs(server.segments())).toEqual([]);
  });

  it('meets a segment after it the same way, and leaves the edge not moved as stored', () => {
    const tokens = [seg('a', 0, 5, 1.00049, 2), seg('b', 6, 11, 3.84467, 5)];
    expect(timesToStore(tokens, 'a', { timeBegin: 1.00049, timeEnd: 3.845 })).toEqual({
      timeBegin: 1.00049,
      timeEnd: 3.84467,
    });
  });
});
