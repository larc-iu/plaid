// The words of one segment as the Align view draws them: each a block with a
// place on the recording, whatever time it has or has not. The rules for the
// times themselves are wordTimes.js's. Pure.
//
// A word is FIRM when its time is current and `timingProblem` has nothing
// against it. Every other word is LOOSE: a guess (no time), out of date (its
// text has changed since), or broken (current, but outside its segment,
// reversed, or over a firm word). An out-of-date time that stands clear is
// drawn where it is. Any other loose word is laid out evenly in the room
// between its neighbours, so that blocks never overlap and a word whose time
// is impossible is still in reach. Nothing here is stored: a loose word gets a
// time once a person places it.

import { PROV_STATES, cpSlicer, provState } from '@larc-iu/plaid-client';
import { hasValidTimes, timeBeginOf, toMs } from './alignmentTimes.js';
import { isTokenIgnored, readIgnoredTokens } from './igtConfig.js';
import { isCurrentTiming, readTiming, timingProblem, wordsBySegment } from './wordTimes.js';

/** The least a dragged edge leaves of a word, and of each loose word beside it, in seconds. */
const MIN_WORD = 0.02;

// Two edges on the same millisecond are one edge.
const SAME = 0.0005;
const meet = (a, b) => Math.abs(a - b) < SAME;

/**
 * The segments of a document that have times, in the order of the recording,
 * each with its words: `[{ id, segment, speaker, text, words }]`, a word being
 * `{ id, text, metadata }`. Ignored tokens (punctuation) are not words.
 */
export const alignSegmentsOf = (info, body) => {
  const slice = cpSlicer(body || '');
  const layer = info?.primaryTokenLayer;
  const ignored = readIgnoredTokens(layer?.config);
  return wordsBySegment(layer?.tokens || [], info?.alignmentTokenLayer?.tokens || [])
    .filter(({ segment }) => segment && hasValidTimes(segment))
    .map(({ segment, words }) => ({
      id: segment.id,
      segment: segment.metadata,
      speaker: segment.metadata.speaker || '',
      text: slice(segment.begin, segment.end),
      words: words
        .map(({ id, begin, end, metadata }) => ({ id, text: slice(begin, end), metadata }))
        .filter(({ text }) => !isTokenIgnored(text, ignored)),
    }))
    .sort((a, b) => timeBeginOf({ metadata: a.segment }) - timeBeginOf({ metadata: b.segment }));
};

// The time of a word as one that counts for its neighbours.
const held = (text, timing) => ({ text, timing: timing && { ...timing, of: text } });

/**
 * `words` of a segment as blocks, in the order of the text:
 * `{ id, text, begin, end, timing, state, problem, cramped }`. `state` is
 * 'firm', 'guess', 'outOfDate' or 'broken'. `problem` is why its own time may
 * not stand (`timingProblem`), for an out-of-date or broken one. `cramped` is
 * a word laid out where there is no room for it.
 */
export const layoutWords = (words, segment) => {
  const timings = words.map((w) => readTiming(w.metadata));
  const standing = words.map((w) => held(w.text, null));
  const blocks = words.map(({ id, text }, i) => {
    const timing = timings[i];
    const block = { id, text, timing, state: 'guess', problem: null, cramped: false };
    if (!timing) return block;
    if (!isCurrentTiming(timing, text)) return { ...block, state: 'outOfDate' };
    const problem = timingProblem(standing, i, timing, segment);
    if (problem) return { ...block, state: 'broken', problem };
    standing[i] = held(text, timing);
    return { ...block, state: 'firm' };
  });
  const firm = [...standing];
  blocks.forEach((block, i) => {
    if (block.state !== 'outOfDate') return;
    block.problem = timingProblem(firm, i, block.timing, segment);
    if (!timingProblem(standing, i, block.timing, segment)) {
      standing[i] = held(block.text, block.timing);
    }
  });
  for (let i = 0; i < blocks.length; i += 1) {
    const own = standing[i].timing;
    if (own) {
      Object.assign(blocks[i], { begin: own.begin, end: own.end });
      continue;
    }
    let last = i;
    while (last + 1 < blocks.length && !standing[last + 1].timing) last += 1;
    const from = i > 0 ? blocks[i - 1].end : segment.timeBegin;
    const to = last + 1 < blocks.length ? standing[last + 1].timing.begin : segment.timeEnd;
    const count = last - i + 1;
    const edge = (n) =>
      n === 0 ? from : n === count ? to : toMs(from + ((to - from) * n) / count);
    const cramped = (to - from) / count < MIN_WORD - SAME;
    for (let n = 0; n < count; n += 1) {
      Object.assign(blocks[i + n], { begin: edge(n), end: edge(n + 1), cramped });
    }
    i = last;
  }
  return blocks;
};

// Whether a block is drawn where its own time is stored, and not where there
// was room for it.
const inPlace = ({ begin, end, timing }) =>
  !!timing && meet(timing.begin, begin) && meet(timing.end, end);

/**
 * What a person's move of one edge of block `index` to `time` places:
 * `[{ index, begin, end }]`, empty when the edge has not moved. `side` is
 * 'begin' or 'end'. The word takes its other edge as it is drawn. Where its
 * stored edge is a firm neighbour's too, that one's goes along, unless
 * `alone`. Only two firm words share an edge. A word drawn by a guess, or one
 * whose time is out of date, has none to share: it moves alone, and stops at
 * any stored time drawn in its place, out of date or not. Every edge
 * stops at the segment's, at the firm word it comes to, and MIN_WORD short of
 * whatever it would leave nothing of.
 */
export const moveEdge = (blocks, segment, { index, side, time, alone = false }) => {
  const block = blocks[index];
  if (!block || block.cramped) return [];
  const step = side === 'end' ? 1 : -1;
  const other = side === 'end' ? 'begin' : 'end';
  const was = block[side];
  const beside = blocks[index + step];
  // A time Plaid does not trust never moves one it does.
  const guessed = block.state !== 'firm' || !inPlace(block);
  const shared = !alone && !guessed && beside?.state === 'firm' && meet(beside[other], was);

  let farthest;
  if (shared) {
    farthest = beside[side] - step * MIN_WORD;
  } else {
    let at = index + step;
    const stopsAt = (b) => b.state === 'firm' || (guessed && inPlace(b));
    while (blocks[at] && !stopsAt(blocks[at])) at += step;
    const wall = blocks[at]
      ? blocks[at][other]
      : side === 'end'
        ? segment.timeEnd
        : segment.timeBegin;
    farthest = wall - step * MIN_WORD * (Math.abs(at - index) - 1);
  }
  const nearest = block[other] + step * MIN_WORD;
  // Along the direction that makes the word longer. A word already past a
  // limit may stay where it is.
  const along = (t) => t * step;
  const most = Math.max(along(farthest), along(was));
  const least = Math.min(along(nearest), along(was));
  const clamp = (t) => Math.min(most, Math.max(least, along(t))) * step;
  const clamped = clamp(time);
  const stops = clamped === most * step || clamped === least * step;
  const at = stops ? clamped : clamp(toMs(clamped));
  if (meet(at, was)) return [];
  const moved = (i, edge) => ({
    index: i,
    begin: blocks[i].begin,
    end: blocks[i].end,
    [edge]: at,
  });
  return [moved(index, side), ...(shared ? [moved(index + step, other)] : [])];
};

/**
 * What is left to do on a segment, by its blocks. `stop` is why it cannot be
 * marked as checked, null when it can: `{ reason, count }`, the reason of the
 * first word in the text whose time does not stand ('noTime', 'outOfDate', or
 * a `timingProblem`) and how many words have that one. `unchecked` is how many
 * have a time that stands and that nobody has `checked` yet. `mine` is whether
 * any of it is for the writer whose `reviewable` is given.
 */
export const segmentWork = (blocks, reviewable) => {
  const firm = blocks.filter((b) => b.state === 'firm');
  const unchecked = firm.filter(
    ({ timing }) => ![PROV_STATES.HUMAN, PROV_STATES.VERIFIED].includes(provState(timing)),
  );
  const reasons = blocks.filter((b) => b.state !== 'firm').map(reasonOf);
  const stop = reasons.length
    ? { reason: reasons[0], count: reasons.filter((reason) => reason === reasons[0]).length }
    : null;
  return {
    stop,
    unchecked: unchecked.length,
    checked: blocks.length > 0 && !stop && !unchecked.length,
    mine: !!stop || firm.some(({ timing }) => reviewable(timing)),
  };
};

const reasonOf = ({ state, problem }) =>
  state === 'guess' ? 'noTime' : state === 'outOfDate' ? 'outOfDate' : problem;
