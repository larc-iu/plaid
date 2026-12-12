import { describe, it, expect } from 'vitest';
import { offeredSpeaker } from './stickySpeaker.js';

// The speaker the New segment row offers over a stretch, which since every
// drag runs free (2026-12-12) may lie over several segments, partly or wholly.
describe('offeredSpeaker', () => {
  const seg = (timeBegin, timeEnd, speaker) => ({ metadata: { timeBegin, timeEnd, speaker } });
  const segments = [seg(4, 6, 'Ana'), seg(9, 12, 'Ben'), seg(14, 16)];

  it('is the speaker saved last over a gap, or with no stretch', () => {
    expect(offeredSpeaker('Ana', segments, { start: 6, end: 9 })).toBe('Ana');
    expect(offeredSpeaker('Ana', segments, null)).toBe('Ana');
  });

  it('is none over a stretch that runs partly into a segment of that speaker', () => {
    expect(offeredSpeaker('Ana', segments, { start: 5.5, end: 8 })).toBe('');
    expect(offeredSpeaker('Ana', segments, { start: 2, end: 4.5 })).toBe('');
  });

  it('is none over a stretch wholly across segments, one of them that speaker', () => {
    expect(offeredSpeaker('Ben', segments, { start: 2, end: 17 })).toBe('');
    expect(offeredSpeaker('Ana', segments, { start: 3, end: 13 })).toBe('');
  });

  it('is kept over segments of other speakers and unlabelled ones', () => {
    expect(offeredSpeaker('Cleo', segments, { start: 2, end: 17 })).toBe('Cleo');
    expect(offeredSpeaker('Ana', segments, { start: 8, end: 15 })).toBe('Ana');
  });
});
