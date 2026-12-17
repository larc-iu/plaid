import { describe, expect, it } from 'vitest';
import { FEATURES } from './catalog.js';

// A snapshot of one document of sentences and segments, each `[begin, end]`
// in the text, a segment with its speaker third.
const snapshot = (sentences, segments) => ({
  documents: [
    {
      metadata: {},
      spans: [],
      tokens: [
        ...sentences.map(([begin, end]) => ({
          layer: 'token:sentence',
          begin,
          end,
          metadata: {},
        })),
        ...segments.map(([begin, end, speaker]) => ({
          layer: 'token:time-alignment',
          begin,
          end,
          metadata: speaker ? { timeBegin: 0, timeEnd: 1, speaker } : { timeBegin: 0, timeEnd: 1 },
        })),
      ],
    },
  ],
});
const ALIGNMENT = [
  'document.partlyAligned',
  'alignment.severalInSentence',
  'alignment.straddlesSentences',
  'alignment.mixedSpeakersInSentence',
];
const counts = (snap) =>
  Object.fromEntries(ALIGNMENT.map((k) => [k, FEATURES.find((f) => f.key === k).detect(snap)]));

describe('the alignment detectors', () => {
  it('count segments against the sentences they fall in, cross or miss', () => {
    // Sentences [0,10) [10,20) [20,30) [30,40). Two segments of two speakers
    // in the first, one of no speaker and one of A in the second, one
    // crossing from the second into the third, none over the fourth.
    const snap = snapshot(
      [
        [30, 40],
        [0, 10],
        [10, 20],
        [20, 30],
      ],
      [
        [5, 10, 'B'],
        [0, 5, 'A'],
        [10, 12],
        [12, 15, 'A'],
        [15, 25, 'A'],
      ],
    );
    expect(counts(snap)).toEqual({
      'document.partlyAligned': 1,
      'alignment.severalInSentence': 2,
      'alignment.straddlesSentences': 1,
      'alignment.mixedSpeakersInSentence': 2,
    });
    // Every sentence touched by a segment: not partly aligned.
    expect(counts(snapshot([[0, 10]], [[0, 10]]))['document.partlyAligned']).toBe(0);
  });

  it('count a document of 100,000 sentences and segments', () => {
    const n = 100000;
    const sentences = Array.from({ length: n }, (_, i) => [i * 10, i * 10 + 10]);
    const segments = Array.from({ length: n }, (_, i) => [i * 10, i * 10 + 10, i % 2 ? 'A' : 'B']);
    segments.push([5, 15]);
    expect(counts(snapshot(sentences, segments))).toEqual({
      'document.partlyAligned': 0,
      'alignment.severalInSentence': 0,
      'alignment.straddlesSentences': 1,
      'alignment.mixedSpeakersInSentence': 0,
    });
  });
});
