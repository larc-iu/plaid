import { playsRange } from './selectionRow.js';

// Closer than this to a stretch's end, playback is at its end.
const AT_END = 0.05;

/**
 * Where to play `range` from when it is played on, in seconds: from `at`, the
 * playhead, or from its start. The whole rule, with no other place deciding:
 *
 * - The playhead outside the stretch, or at its end: its start.
 * - Left inside it by another stretch, paused or played to its end, as with
 *   two people talking at once: its start.
 * - Otherwise on from the playhead: the stretch itself paused there, or ended
 *   there and was extended since, or somebody moved playback there.
 *
 * `played` is the stretch playing or paused partway, null once playback was
 * moved or played freely. `ended` is the last stretch played to its end and
 * where that was, `{ at, range }`. It says nothing once the playhead is
 * elsewhere, or another stretch has been played. Which stretch is which goes
 * by the row (`playsRange`), so a row whose id changes hands it over
 * (`playedAs` in useMediaOperations).
 */
export const playFrom = (range, { at, played = null, ended = null }) => {
  const inside = Number.isFinite(at) && at >= range.start && at < range.end - AT_END;
  if (!inside) return range.start;
  const leftBy = played ?? (ended && Math.abs(at - ended.at) < AT_END ? ended.range : null);
  return !leftBy || playsRange(leftBy, range) ? at : range.start;
};
