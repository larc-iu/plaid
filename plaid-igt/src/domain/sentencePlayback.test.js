import { describe, it, expect } from 'vitest';
import { sentenceSegment, sentenceStretch } from './sentencePlayback.js';

// A segment over [begin, end) of the text, played from timeBegin to timeEnd.
const seg = (begin, end, timeBegin, timeEnd) => ({
  id: `a-${begin}`,
  begin,
  end,
  metadata: { timeBegin, timeEnd },
});

describe('what a sentence plays', () => {
  const sentence = { begin: 10, end: 20 };

  it('plays nothing without a recording', () => {
    expect(sentenceStretch(sentence, [seg(10, 20, 1, 2)], false)).toBeNull();
  });

  it('plays nothing when no segment overlaps the sentence', () => {
    // Touching at an edge is not overlapping.
    expect(sentenceStretch(sentence, [seg(0, 10, 0, 1), seg(20, 30, 3, 4)], true)).toBeNull();
    expect(sentenceStretch(sentence, [], true)).toBeNull();
  });

  it('plays the one segment that is exactly the sentence', () => {
    expect(sentenceStretch(sentence, [seg(10, 20, 1.25, 2.5)], true)).toEqual({
      start: 1.25,
      end: 2.5,
    });
  });

  it('plays a segment inside the sentence', () => {
    expect(sentenceStretch(sentence, [seg(12, 15, 4, 5)], true)).toEqual({ start: 4, end: 5 });
  });

  it('plays the segments at both edges whole, where they only partly overlap', () => {
    const segments = [seg(0, 12, 0, 3), seg(12, 18, 3, 5), seg(18, 30, 5, 9)];
    expect(sentenceStretch(sentence, segments, true)).toEqual({ start: 0, end: 9 });
  });

  it('plays one segment that covers the sentence and more, whole', () => {
    expect(sentenceStretch(sentence, [seg(0, 40, 2, 12)], true)).toEqual({ start: 2, end: 12 });
  });

  it('plays straight through a gap between two segments', () => {
    const segments = [seg(10, 14, 1, 2), seg(15, 20, 6, 7)];
    expect(sentenceStretch(sentence, segments, true)).toEqual({ start: 1, end: 7 });
  });

  it('takes the earliest start and the latest end, whatever order the segments come in', () => {
    // Out of order by text and by time, and overlapping in time (two speakers).
    const segments = [seg(16, 20, 8, 9.5), seg(10, 13, 2, 4), seg(13, 16, 1.5, 3)];
    expect(sentenceStretch(sentence, segments, true)).toEqual({ start: 1.5, end: 9.5 });
  });

  it('counts a zero-width segment strictly inside the sentence, and not one on its edge', () => {
    expect(sentenceStretch(sentence, [seg(15, 15, 3, 4)], true)).toEqual({ start: 3, end: 4 });
    expect(sentenceStretch(sentence, [seg(10, 10, 3, 4)], true)).toBeNull();
    expect(sentenceStretch(sentence, [seg(20, 20, 3, 4)], true)).toBeNull();
  });

  it('leaves out the segments that do not overlap', () => {
    const segments = [seg(0, 9, 0, 1), seg(11, 19, 2, 3), seg(25, 30, 8, 9)];
    expect(sentenceStretch(sentence, segments, true)).toEqual({ start: 2, end: 3 });
  });
});

describe('the segment a sentence opens in Align', () => {
  const sentence = { begin: 10, end: 20 };

  it('is the one heard first, whatever order they come in', () => {
    const segments = [seg(16, 20, 8, 9.5), seg(0, 4, 0, 1), seg(10, 13, 2, 4)];
    expect(sentenceSegment(sentence, segments, true).id).toBe('a-10');
  });

  it('is none where the sentence plays nothing', () => {
    expect(sentenceSegment(sentence, [seg(0, 4, 0, 1)], true)).toBeNull();
    expect(sentenceSegment(sentence, [seg(10, 13, 2, 4)], false)).toBeNull();
  });
});
