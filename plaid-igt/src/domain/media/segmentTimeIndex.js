// The segments of a document by time, for asking many times over whether any
// of them overlaps a stretch: speech detection's proposals are each checked
// against every segment, which on a long recording (1,000 proposals, 1,500
// segments) was a million and a half checks on every write.
//
// Segments are kept by start, with the latest end reached so far at each
// place. A stretch [begin, end) is overlapped only by segments that start
// before `end`, and of those only by ones at or after the last place where the
// latest end so far was still at or before `begin`, so the walk back from
// `end` stops there. Segments seldom overlap, so it stops at once.

const timeBeginOf = (t) => t.metadata?.timeBegin ?? 0;
const timeEndOf = (t) => t.metadata?.timeEnd ?? timeBeginOf(t);

/**
 * `tokens` (alignment tokens with `metadata.timeBegin`/`timeEnd`) indexed by
 * time. `some(begin, end, pred)` says whether a segment that overlaps
 * [begin, end) in time, ends excluded, passes `pred` (any, when none given).
 */
export function segmentTimeIndex(tokens) {
  const sorted = [...(tokens || [])].sort((a, b) => timeBeginOf(a) - timeBeginOf(b));
  const begins = sorted.map(timeBeginOf);
  const latestEnd = [];
  let latest = -Infinity;
  for (const tok of sorted) {
    latest = Math.max(latest, timeEndOf(tok));
    latestEnd.push(latest);
  }
  // The number of segments that start before `time`.
  const startingBefore = (time) => {
    let lo = 0;
    let hi = begins.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (begins[mid] < time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return {
    some(begin, end, pred = null) {
      for (let i = startingBefore(end) - 1; i >= 0 && latestEnd[i] > begin; i--) {
        const tok = sorted[i];
        if (timeEndOf(tok) > begin && (!pred || pred(tok))) return true;
      }
      return false;
    },
  };
}
