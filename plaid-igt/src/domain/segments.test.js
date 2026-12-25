import { describe, it, expect } from 'vitest';
import { segmentText, segmentsWithText, splitPointsFromSegments } from './segments.js';

const seg = (id, begin, end) => ({ id, begin, end });

describe('segmentsWithText', () => {
  // "the cat saw the dog": segments over "the cat" (0-7), nothing (7-7),
  // whitespace only (7-8), and "the dog" (12-19).
  const body = 'the cat saw the dog';
  const tokens = [seg('a', 0, 7), seg('b', 7, 7), seg('c', 7, 8), seg('d', 12, 19)];

  it('finds the segments with no text, whitespace counting as none', () => {
    expect(segmentsWithText(tokens, body, '').map((t) => t.id)).toEqual(['b', 'c']);
  });

  it('finds the segments whose text is exactly the value, trimmed on both sides', () => {
    expect(segmentsWithText(tokens, body, ' the dog ').map((t) => t.id)).toEqual(['d']);
    expect(segmentsWithText(tokens, body, 'the')).toEqual([]);
  });

  it('reads a segment as its own stretch of the baseline', () => {
    expect(segmentText(body, seg('x', 8, 12))).toBe('saw');
  });

  it('counts offsets in code points, with or without a slicer of the body', () => {
    // An astral character before the segment: two UTF-16 units, one code point.
    const astral = '\u{1F600} ab cd';
    const tokens2 = [seg('a', 2, 4), seg('b', 5, 7)];
    expect(segmentsWithText(tokens2, astral, 'cd').map((t) => t.id)).toEqual(['b']);
    expect(segmentText(astral, tokens2[0])).toBe('ab');
  });
});

describe('splitPointsFromSegments', () => {
  // One sentence over the whole body, words at every space.
  const body = 'the cat saw the dog';
  const sentences = [{ id: 's', begin: 0, end: body.length }];
  const words = [
    [0, 3],
    [4, 7],
    [8, 11],
    [12, 15],
    [16, 19],
  ].map(([b, e], i) => ({ id: `w${i}`, begin: b, end: e }));

  it('takes each segment start inside a sentence, in order, once', () => {
    const alignments = [seg('a', 12, 19), seg('b', 8, 11), seg('c', 8, 11), seg('d', 0, 7)];
    expect(splitPointsFromSegments({ sentences, words, alignments, body })).toEqual({
      positions: [8, 12],
      insideWord: 0,
    });
  });

  it('skips a start where a sentence already begins, and one outside every sentence', () => {
    const two = [
      { id: 's1', begin: 0, end: 8 },
      { id: 's2', begin: 8, end: 19 },
    ];
    const alignments = [seg('a', 8, 11), seg('b', 25, 30)];
    expect(splitPointsFromSegments({ sentences: two, words, alignments, body }).positions).toEqual(
      [],
    );
  });

  it('skips a start inside a word and counts it', () => {
    const alignments = [seg('a', 5, 7), seg('b', 12, 19)];
    expect(splitPointsFromSegments({ sentences, words, alignments, body })).toEqual({
      positions: [12],
      insideWord: 1,
    });
  });

  // igt-baseline-text-r2#1: a transcription ends a sentence at its last word,
  // so each segment starts one space into its own sentence.
  it('takes no cut that leaves a sentence of whitespace alone', () => {
    const text = 'k\u{1d465}i lo \u0645\u0648 ta';
    const made = [
      { id: 's1', begin: 0, end: 6 },
      { id: 's2', begin: 6, end: 9 },
      { id: 's3', begin: 9, end: 12 },
    ];
    const at = (...begins) => ({
      words: [],
      alignments: begins.map((b, i) => seg(`a${i}`, b, 12)),
      body: text,
    });
    expect(splitPointsFromSegments({ sentences: made, ...at(0, 7, 10) }).positions).toEqual([]);
    // Nor one before trailing whitespace, nor a second one across a space.
    const one = [{ id: 's', begin: 0, end: 13 }];
    expect(
      splitPointsFromSegments({ sentences: one, ...at(3, 4, 7, 12), body: `${text}\n` }).positions,
    ).toEqual([3, 7]);
  });

  it('takes no cut that leaves a sentence showing nothing: a next-line character, direction marks', () => {
    for (const mark of ['\u0085', '\u200f', '\u200e \u202b']) {
      const text = `${mark}ta mo${mark}`;
      const n = text.length;
      const cuts = splitPointsFromSegments({
        sentences: [{ id: 's', begin: 0, end: n }],
        words: [],
        alignments: [
          seg('a', mark.length, n),
          seg('b', n - 2 - mark.length, n),
          seg('c', n - mark.length, n),
        ],
        body: text,
      });
      expect(cuts.positions).toEqual([n - 2 - mark.length]);
    }
  });
});
