// The time of a word: the `timing` key of a word token's metadata,
// `{ begin, end, of, ...provenance }`.
//
// `begin` and `end` are seconds on the recording, as a segment's are. `of` is
// the word's text when the time was set. The provenance keys are the ordinary
// ones and speak of the time alone: the word's own stay beside `timing`. Every
// helper of plaid-client's provenance.js takes the map as it is.
//
// A time is CURRENT while `of` is the word's text (compared in NFC), and out of
// date once it is not. Any app, service or script can change a word without
// knowing of its time: core keeps a token's metadata on the first half of a
// split and on the survivor of a merge. So nobody trusts a time without asking
// for it here. An out-of-date time is kept until a person sets it again or
// says it is still right.
//
// A word's time lies inside the time of the segment that covers the word. The
// current times of one segment's words follow the text and do not overlap.
// Gaps are fine, and every time is optional. Two edges up to TOLERANCE on the
// wrong side of each other are the same moment.
//
// Pure, over plain values. A word here is `{ text, timing }` and a segment's
// time `{ timeBegin, timeEnd }` (alignmentTimes.js has the rules for
// segments). The Python copy is plaid_client/workflows/igt/word_times.py, and
// both are held to wordTimes.conformance.json.

import { mergeMetadata } from '../../client/metadataOps.js';
import { PROV, sameStoredValue, survivingProvenance } from '../../client/provenance.js';
import { MIN_SEGMENT } from './alignmentTimes.js';

/** The key of a word's time in its token's metadata. */
export const TIMING_KEY = 'timing';

/**
 * How far one edge may pass another and still be on it, in seconds. Times made
 * by adding floats (a begin and a length) miss each other by about 1e-15, and
 * nobody hears a millionth of a second.
 */
export const TOLERANCE = 1e-6;

// Whether `a` is no later than `b`. False when either is no number.
const reaches = (a, b) => a - b <= TOLERANCE;
const isInside = ({ begin, end }, { timeBegin, timeEnd }) =>
  reaches(timeBegin, begin) && reaches(end, timeEnd);

/** A word's time as stored, or null when it has none that can be read. */
export const readTiming = (metadata) => {
  const timing = metadata?.[TIMING_KEY];
  return Number.isFinite(timing?.begin) && Number.isFinite(timing?.end) ? timing : null;
};

/** Whether `timing` was set on the word as it reads now, `text`. */
export const isCurrentTiming = (timing, text) =>
  typeof timing?.of === 'string' && sameStoredValue(timing.of, text);

/**
 * The time a reader may trust, for an export, for playing the word and for
 * drawing it as known: current, and ending after it begins. Else null.
 */
export const currentTiming = (metadata, text) => {
  const timing = readTiming(metadata);
  return timing && isCurrentTiming(timing, text) && timing.begin < timing.end ? timing : null;
};

/**
 * A time for the word `text`, which had none. `stamp` is its writer's: the
 * `createStamp` of a person's writerPolicy (null for a verifier), or a machine
 * writer's stampInferred.
 */
export const newTiming = ({ begin, end, text }, stamp = null) => ({
  begin,
  end,
  of: text,
  ...(stamp || {}),
});

/**
 * The time of the word `text` as a person sets it over `timing`, what the word
 * has (null for none). `writer` is the person's writerPolicy. Another begin or
 * end is a change of the value. The same two are the time accepted as it is,
 * which also makes an out-of-date one current ("Still right").
 */
export const placedTiming = (timing, { begin, end, text }, writer) => {
  if (!timing) return newTiming({ begin, end, text }, writer.createStamp);
  const changes = timing.begin !== begin || timing.end !== end;
  return mergeMetadata(
    { ...timing, begin, end, of: text },
    writer.valueEditStamp(timing, { changes }),
  );
};

/** `timing` with the confirm of `writer`, or as it is with nothing to confirm. */
export const confirmedTiming = (timing, writer) => {
  const stamp = writer.confirmStamp(timing);
  return stamp ? mergeMetadata(timing, stamp) : timing;
};

/**
 * The time of a word respelled from `was` to `text`: a current one stays
 * current, and one that was out of date is left as it is, neither cleared nor
 * made current, since nobody looked at it. Typed back to the text it was set
 * on, it reads as current again.
 */
export const respelledTiming = (timing, was, text) => {
  if (!timing || sameStoredValue(was, text)) return timing;
  if (isCurrentTiming(timing, was)) return { ...timing, of: text };
  return timing;
};

// A time without the producer's probability, which was for another stretch.
const withoutProb = (timing) =>
  Object.fromEntries(Object.entries(timing).filter(([key]) => key !== PROV.probKey));

/**
 * The time of the word `text` merged from `words`: from the earliest begin to
 * the latest end when every one has a current time, else null. It takes the
 * mark that most needs review, as the merged word does, without the producer's
 * probability, which was for another stretch. Nothing is stamped: who merges
 * two words says nothing about their times.
 *
 * A SPLIT gives neither half a time.
 */
export const mergedTiming = (words, text) => {
  const timings = words.map((w) => currentTiming({ [TIMING_KEY]: w.timing }, w.text));
  if (!timings.length || timings.some((timing) => !timing)) return null;
  return newTiming(
    {
      begin: Math.min(...timings.map((timing) => timing.begin)),
      end: Math.max(...timings.map((timing) => timing.end)),
      text,
    },
    withoutProb(survivingProvenance(timings)),
  );
};

/**
 * `timing` inside its segment's time, current or not: as it is when it lies
 * there already, trimmed, or null when less than MIN_SEGMENT of it is left.
 * Its mark stays, without the probability of the time it was: who moves a
 * segment's edge says nothing about its words.
 */
export const trimmedTiming = (timing, segment) => {
  if (isInside(timing, segment)) return timing;
  const begin = Math.max(timing.begin, segment.timeBegin);
  const end = Math.min(timing.end, segment.timeEnd);
  return end - begin < MIN_SEGMENT - TOLERANCE ? null : { ...withoutProb(timing), begin, end };
};

/**
 * The metadata fragment (for mergeMetadata and metadataOps) that gives a word
 * holding `metadata` the time `timing`, or none for null. Empty when that is
 * what it has.
 */
export const timingPatch = (metadata, timing) => {
  const had = metadata?.[TIMING_KEY] ?? null;
  return had === timing ? {} : { [TIMING_KEY]: timing };
};

/**
 * Why the word at `index` of `words`, one segment's in the order of the text,
 * may not have the time `{ begin, end }`: 'reversed' when it does not end after
 * it begins, 'outside' when it leaves the segment's time (or `segment` is null,
 * a word no segment covers), 'overlap' when it meets the current time of
 * another word or stands on the wrong side of it. Null for a good one.
 */
export const timingProblem = (words, index, { begin, end }, segment) => {
  if (!(begin < end)) return 'reversed';
  if (!segment || !isInside({ begin, end }, segment)) return 'outside';
  const clash = words.some((w, i) => {
    const other = i === index ? null : currentTiming({ [TIMING_KEY]: w.timing }, w.text);
    return !!other && !(i < index ? reaches(other.end, begin) : reaches(end, other.begin));
  });
  return clash ? 'overlap' : null;
};

/**
 * `words` by the segment that covers the whole of each: `[{ segment, words }]`
 * in the order of the text, every segment once, and last the words no segment
 * covers, with `segment` null. Words and segments are tokens (`begin`, `end`),
 * in any order, and no two segments overlap in the text.
 */
export const wordsBySegment = (words, segments) => {
  const byBegin = (a, b) => a.begin - b.begin;
  const groups = [...segments].sort(byBegin).map((segment) => ({ segment, words: [] }));
  const uncovered = { segment: null, words: [] };
  let at = 0;
  for (const word of [...words].sort(byBegin)) {
    while (at < groups.length && groups[at].segment.end <= word.begin) at += 1;
    const group = groups[at];
    const covers = group && group.segment.begin <= word.begin && word.end <= group.segment.end;
    (covers ? group : uncovered).words.push(word);
  }
  return [...groups, uncovered];
};

/**
 * What is wrong with the times of one segment's `words`, in the order of the
 * text: `problems`, `[{ index, problem }]` as `timingProblem` names them, the
 * later word of an overlap, and `outOfDate`, the indexes of the words whose
 * time is out of date. Such a time is no fault, and is asked nothing more.
 */
export const checkTimings = (words, segment) => {
  const problems = [];
  const outOfDate = [];
  let reached = -Infinity;
  words.forEach(({ text, timing }, index) => {
    if (!timing) return;
    if (!isCurrentTiming(timing, text)) {
      outOfDate.push(index);
      return;
    }
    const problem =
      timingProblem([], index, timing, segment) ??
      (reaches(reached, timing.begin) ? null : 'overlap');
    if (problem) problems.push({ index, problem });
    if (problem !== 'reversed') reached = Math.max(reached, timing.end);
  });
  return { problems, outOfDate };
};

/**
 * The times of one segment's `words`, in the order of the text, that an export
 * may write and an import may keep: for each word its time where that is
 * current, lies inside `segment` and does not meet the one kept before it,
 * else null. Of two that overlap the later word's is not used, and one that is
 * not used takes no room from the next.
 */
export const usableTimings = (words, segment) => {
  let reached = -Infinity;
  return words.map(({ text, timing }) => {
    const good = currentTiming({ [TIMING_KEY]: timing }, text);
    if (!good || timingProblem([], 0, good, segment) || !reaches(reached, good.begin)) return null;
    reached = good.end;
    return good;
  });
};
