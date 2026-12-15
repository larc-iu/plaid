import { describe, expect, it } from 'vitest';
import { regionCount, regionsFor } from './transcribeRegions.js';

const TAKES = { extras: { tasks: ['transcribe'], writes: ['transcript'], needs: ['segments'] } };
const ACCEPTS = {
  extras: { tasks: ['transcribe'], writes: ['transcript'], accepts: ['segments'] },
};
const PLAIN = { extras: { tasks: ['transcribe'], writes: ['segments', 'transcript'] } };
const PROPOSALS = [
  { id: 'vad-0-1.000-2.000', timeBegin: 1, timeEnd: 2, speaker: 'Ana', channel: 0 },
  { id: 'vad-1-1.500-3.000', timeBegin: 1.5, timeEnd: 3, channel: 1 },
  { id: 'vad-4.000-5.000', timeBegin: 4, timeEnd: 5 },
];

describe('regionsFor', () => {
  it('sends a run over the whole recording every proposal, times and speaker only', () => {
    expect(regionsFor(TAKES, PROPOSALS, null)).toEqual([
      { timeBegin: 1, timeEnd: 2, speaker: 'Ana' },
      { timeBegin: 1.5, timeEnd: 3 },
      { timeBegin: 4, timeEnd: 5 },
    ]);
  });

  it("sends a channel's run that channel's proposals alone", () => {
    expect(regionsFor(TAKES, PROPOSALS, { channel: 1, speaker: 'Ben' })).toEqual([
      { timeBegin: 1.5, timeEnd: 3 },
    ]);
    expect(regionsFor(TAKES, PROPOSALS, { channel: 2, speaker: '' })).toEqual([]);
  });

  it('sends a service that accepts segments the same', () => {
    expect(regionsFor(ACCEPTS, PROPOSALS, null)).toEqual(regionsFor(TAKES, PROPOSALS, null));
  });

  it('sends nothing to a service that neither needs nor accepts segments, or when there are none', () => {
    expect(regionsFor(PLAIN, PROPOSALS, null)).toEqual([]);
    expect(regionsFor(null, PROPOSALS, null)).toEqual([]);
    expect(regionsFor(TAKES, [], null)).toEqual([]);
    expect(regionsFor(TAKES, undefined, null)).toEqual([]);
  });
});

describe('regionCount', () => {
  it('counts what the chosen runs fill', () => {
    expect(regionCount(TAKES, PROPOSALS, null)).toBe(3);
    expect(regionCount(TAKES, PROPOSALS, [])).toBe(3);
    expect(regionCount(TAKES, PROPOSALS, [{ channel: 0 }, { channel: 1 }])).toBe(2);
    expect(regionCount(PLAIN, PROPOSALS, null)).toBe(0);
  });
});
