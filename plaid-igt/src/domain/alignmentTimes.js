// Moved to plaid-convert/src/igt/domain/alignmentTimes.js, whose problems are
// messages as data: here the two the screens show are in the app's language.
import { tm } from '../../../plaid-ui/src/lib/i18n.js';
import {
  overlapProblem as overlapSaid,
  rangeProblem as rangeSaid,
} from '../../../plaid-convert/src/igt/domain/alignmentTimes.js';

export * from '../../../plaid-convert/src/igt/domain/alignmentTimes.js';

/** Why a segment may not take these times, or null, in the app's language. */
export const rangeProblem = (...args) => tm(rangeSaid(...args));

/** Why a segment may not overlap another, or null, in the app's language. */
export const overlapProblem = (...args) => tm(overlapSaid(...args));

const timeBeginOf = (tok) => tok.metadata?.timeBegin ?? 0;
const timeEndOf = (tok) => tok.metadata?.timeEnd ?? timeBeginOf(tok);

/** A time to the millisecond, as every screen shows it and every segment made here stores it. */
export const toMs = (seconds) => Math.round(seconds * 1000) / 1000;

/**
 * The times a write stores for segment `id` (null for a new one) of `tokens`,
 * from the times asked for: each to the millisecond. One that is the
 * segment's own already stays as stored. One that meets another segment, to
 * the millisecond, takes that segment's edge as stored, which may be no whole
 * millisecond (an import's, a service's): the two show the same time, and a
 * thousandth of a second of overlap between them would be real.
 */
export const timesToStore = (tokens, id, { timeBegin, timeEnd }) => {
  const own = (tokens || []).find((tok) => tok.id === id);
  const others = (tokens || []).filter((tok) => tok.id !== id);
  const stored = (time, was, edgeOf, pick) => {
    if (own && Math.abs(time - was) < 0.0005) return was;
    const ms = toMs(time);
    const met = others.map(edgeOf).filter((edge) => toMs(edge) === ms);
    return met.length ? met.reduce((a, b) => pick(a, b)) : ms;
  };
  return {
    timeBegin: stored(timeBegin, own && timeBeginOf(own), timeEndOf, Math.max),
    timeEnd: stored(timeEnd, own && timeEndOf(own), timeBeginOf, Math.min),
  };
};
