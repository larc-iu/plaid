// Which pitch range goes where, and the scale the pitch line is drawn on.
//
// A range is `{ floor, ceiling }` in Hz, set per speaker. In it the tracker
// looks for a voice, and the scale runs over it.

export const DEFAULT_PITCH_RANGE = { floor: 75, ceiling: 500 };
/** The lowest floor and the highest ceiling a range can have. */
export const PITCH_LIMITS = { floor: 40, ceiling: 1000 };

export const isPitchRange = (range) =>
  PITCH_LIMITS.floor <= range?.floor &&
  range.floor < range.ceiling &&
  range.ceiling <= PITCH_LIMITS.ceiling;

/** The range of `speaker` ('' for none) among the ones set. */
export const rangeOf = (ranges, speaker) => ranges[speaker || ''] ?? DEFAULT_PITCH_RANGE;

/**
 * `from` to `to` seconds cut where the range changes: `{ from, to, range }`.
 * `spans` are the stretches with a range of their own, `{ from, to, range }`,
 * and the rest has `base`. Where two overlap, the one that starts first has
 * the moment.
 */
export function rangePieces(spans, base, from, to) {
  const pieces = [];
  let at = from;
  for (const span of [...spans].sort((a, b) => a.from - b.from || a.to - b.to)) {
    if (span.to <= at) continue;
    if (span.from >= to) break;
    if (span.from > at) pieces.push({ from: at, to: span.from, range: base });
    const start = Math.max(at, span.from);
    at = Math.min(to, span.to);
    pieces.push({ from: start, to: at, range: span.range });
  }
  if (at < to) pieces.push({ from: at, to, range: base });
  return pieces;
}

/**
 * The scale over all of `ranges`: `{ low, high }` in Hz, at least an octave,
 * so that a level tone looks level.
 */
export function pitchScale(ranges) {
  const low = Math.min(...ranges.map((r) => r.floor));
  const high = Math.max(...ranges.map((r) => r.ceiling));
  if (high >= 2 * low) return { low, high };
  const middle = Math.sqrt(low * high);
  return { low: middle / Math.SQRT2, high: middle * Math.SQRT2 };
}

/** Where `hz` stands on the scale: 0 at its top, 1 at its bottom. Even in semitones. */
export const placeOnScale = ({ low, high }, hz) => Math.log(high / hz) / Math.log(high / low);

// The pitches that may be marked on the scale, from the closest set to the
// widest.
const MARKS = [
  Array.from({ length: 39 }, (_, i) => 50 + 25 * i),
  Array.from({ length: 20 }, (_, i) => 50 + 50 * i),
  [50, 100, 200, 400, 800],
  [100, 400],
];

/** The Hz marked on a scale `height` pixels tall: the closest set at least `gap` apart. */
export function scaleMarks(scale, height, gap = 14) {
  const inside = (marks) =>
    marks.filter((hz) => {
      const y = placeOnScale(scale, hz) * height;
      return y >= 5 && y <= height - 5;
    });
  const apart = (marks) =>
    marks.every(
      (hz, i) =>
        i === 0 || (placeOnScale(scale, marks[i - 1]) - placeOnScale(scale, hz)) * height >= gap,
    );
  for (const marks of MARKS) {
    const shown = inside(marks);
    if (shown.length > 0 && apart(shown)) return shown;
  }
  return [];
}

/**
 * The lanes of a picture, in the same order as the waveform's: one for each
 * channel when the channels are speakers, tracked in its speaker's range, or
 * else one of all of them, where each segment is tracked in its own speaker's
 * and the rest in the range of no speaker.
 *
 * `segments` are `{ from, to, speaker }`. `rangeFor(speaker)` is a speaker's
 * range and `levelOf(channel)` a channel's level.
 */
export function soundLanes({ channelSpeakers, segments, rangeFor, levelOf }) {
  if (channelSpeakers) {
    return channelSpeakers.map((speaker, channel) => {
      const base = rangeFor(speaker);
      return {
        channel,
        level: levelOf(channel),
        base,
        spans: [],
        scale: pitchScale([base]),
      };
    });
  }
  const base = rangeFor('');
  const spans = segments
    .map(({ from, to, speaker }) => ({ from, to, range: rangeFor(speaker) }))
    .filter(({ from, to }) => to > from);
  // Of the speakers in the document, so the scale is the same wherever the
  // view is.
  const ranges = spans.length > 0 ? spans.map((s) => s.range) : [base];
  return [{ channel: null, level: levelOf(null), base, spans, scale: pitchScale(ranges) }];
}
