import { describe, expect, it } from 'vitest';
import cases from './wordTimes.conformance.json';
import { MIN_SEGMENT } from './alignmentTimes.js';
import { isMachine, needsReview, provState, writerPolicy } from '../../client/provenance.js';
import {
  checkTimings,
  confirmedTiming,
  currentTiming,
  isCurrentTiming,
  mergedTiming,
  placedTiming,
  readTiming,
  respelledTiming,
  timingPatch,
  timingProblem,
  trimmedTiming,
  usableTimings,
  wordsBySegment,
} from './wordTimes.js';

// The Python copy reads the same file (tests/test_igt_word_times_mirror.py).
describe('word times, by the cases both clients are held to', () => {
  it.each(cases.read)('read: $about', ({ metadata, text, timing, current, trusted }) => {
    expect(readTiming(metadata)).toEqual(timing);
    expect(isCurrentTiming(readTiming(metadata), text)).toBe(current);
    expect(currentTiming(metadata, text)).toEqual(trusted ? timing : null);
  });

  it.each(cases.placed)('placed: $about', ({ timing, begin, end, text, writer, gives }) => {
    expect(placedTiming(timing, { begin, end, text }, writerPolicy(writer))).toEqual(gives);
  });

  it.each(cases.confirmed)('confirmed: $about', ({ timing, writer, gives }) => {
    expect(confirmedTiming(timing, writerPolicy(writer))).toEqual(gives);
  });

  it.each(cases.respelled)('respelled: $about', ({ timing, was, text, gives }) => {
    expect(respelledTiming(timing, was, text)).toEqual(gives);
  });

  it.each(cases.merged)('merged: $about', ({ words, text, gives }) => {
    expect(mergedTiming(words, text)).toEqual(gives);
  });

  it.each(cases.trimmed)('trimmed: $about', ({ timing, segment, gives }) => {
    expect(trimmedTiming(timing, segment)).toEqual(gives);
  });

  it.each(cases.patches)('patch: $about', ({ metadata, timing, gives }) => {
    expect(timingPatch(metadata, timing)).toEqual(gives);
  });

  it.each(cases.problems)('problem: $about', ({ words, index, begin, end, segment, gives }) => {
    expect(timingProblem(words, index, { begin, end }, segment)).toBe(gives);
  });

  it.each(cases.segments)('segments: $about', ({ words, segments, gives }) => {
    const token = ([begin, end], at) => ({ at, begin, end });
    const groups = wordsBySegment(words.map(token), segments.map(token));
    expect(groups.map((g) => g.words.map((w) => w.at))).toEqual(gives);
    expect(groups.at(-1).segment).toBeNull();
  });

  it.each(cases.checks)('check: $about', ({ words, segment, problems, outOfDate, usable }) => {
    expect(checkTimings(words, segment)).toEqual({ problems, outOfDate });
    expect(usableTimings(words, segment)).toEqual(
      words.map(({ timing }, i) => (usable.includes(i) ? timing : null)),
    );
  });
});

describe('a time beside the rest', () => {
  it('the provenance helpers read the map as it is', () => {
    const timing = { begin: 1, end: 2, of: 'a', prov: 'inferred', provSource: 'service:x' };
    expect(provState(timing)).toBe('machine');
    expect(isMachine(timing) && needsReview(timing)).toBe(true);
    expect(provState({ begin: 1, end: 2, of: 'a' })).toBe('human');
  });

  it('nothing handed in is changed', () => {
    const timing = Object.freeze({ begin: 1, end: 5, of: 'a', prov: 'inferred', provSource: 'x' });
    placedTiming(timing, { begin: 2, end: 5, text: 'b' }, writerPolicy('bo'));
    confirmedTiming(timing, writerPolicy());
    respelledTiming(timing, 'a', 'b');
    trimmedTiming(timing, { timeBegin: 2, timeEnd: 3 });
  });

  it('the shortest time is the shortest segment', () => {
    expect(MIN_SEGMENT).toBe(0.01);
  });
});
