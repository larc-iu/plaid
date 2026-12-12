import { describe, it, expect } from 'vitest';
import {
  playsRange,
  proposalSelection,
  resolveSelection,
  rowSelection,
  sameSelection,
  segmentSelection,
} from './selectionRow.js';

// Two speakers over the same times, and a proposal.
const ANA = { id: 'ana', metadata: { timeBegin: 10, timeEnd: 12, speaker: 'Ana' } };
const BO = { id: 'bo', metadata: { timeBegin: 10, timeEnd: 12, speaker: 'Bo' } };
const P = { id: 'vad-20.000-22.000', timeBegin: 20, timeEnd: 22 };

describe('the selection of a row', () => {
  it('is the row picked, not another row at its times', () => {
    expect(resolveSelection(segmentSelection(BO), [ANA, BO], [])).toEqual({
      start: 10,
      end: 12,
      kind: 'segment',
      id: 'bo',
    });
    expect(resolveSelection(segmentSelection(ANA), [ANA, BO], [])).toMatchObject({ id: 'ana' });
  });

  it("takes the row's times as they are now, and goes with the row", () => {
    const moved = { ...BO, metadata: { ...BO.metadata, timeEnd: 13 } };
    expect(resolveSelection(segmentSelection(BO), [ANA, moved], [])).toMatchObject({
      id: 'bo',
      end: 13,
    });
    expect(resolveSelection(segmentSelection(BO), [ANA], [])).toBeNull();
    expect(resolveSelection(proposalSelection(P), [], [P])).toMatchObject({ id: P.id, start: 20 });
    expect(resolveSelection(proposalSelection(P), [], [])).toBeNull();
  });

  it('leaves a stretch as it is', () => {
    const free = { start: 1, end: 2, free: true };
    expect(resolveSelection(free, [ANA], [P])).toBe(free);
    expect(resolveSelection(null, [ANA], [P])).toBeNull();
  });

  it('is made from a transcript row', () => {
    expect(rowSelection({ kind: 'proposal', id: P.id, timeBegin: 20, timeEnd: 22 })).toEqual(
      proposalSelection(P),
    );
  });

  it('is the same selection only for the same row at the same times', () => {
    expect(sameSelection(segmentSelection(ANA), segmentSelection(ANA))).toBe(true);
    expect(sameSelection(segmentSelection(ANA), segmentSelection(BO))).toBe(false);
    expect(sameSelection({ start: 1, end: 2, free: true }, { start: 1, end: 2 })).toBe(false);
    expect(sameSelection(null, null)).toBe(true);
  });
});

// REV-ASTRAFIX L3: Ana's row playing is not Bo's at the same times.
describe('the row being played', () => {
  it('is told by row when both name one, else by times', () => {
    const playing = { start: 10, end: 12, id: 'ana' };
    expect(playsRange(playing, { start: 10, end: 12, id: 'ana' })).toBe(true);
    expect(playsRange(playing, { start: 10, end: 12, id: 'bo' })).toBe(false);
    expect(playsRange({ start: 10, end: 12 }, { start: 10, end: 12, id: 'bo' })).toBe(true);
    expect(playsRange(null, { start: 10, end: 12 })).toBe(false);
  });
});
