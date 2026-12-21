// Which transcript rows are drawn. A long transcript draws only the rows near
// its scroll box's view, and stands in for the rest with empty blocks of the
// height they would take, so the scroll bar and every row's place stay as if
// all were drawn. Five thousand rows drawn whole took seconds to open and
// slowed every frame of playback.
//
// A row's height is measured once it is drawn. One never drawn counts as
// `estimate`. Heights here are slots: the row and the gap after it.

// Up to this many rows every row is drawn, as before: the cost is small, and
// the browser's find in page sees them all.
export const WINDOW_FROM = 100;

// The rows' place from the top: `offsets[i]` is where row i starts and
// `offsets[n]` is the whole height.
export function offsetsOf(heights) {
  const offsets = new Float64Array(heights.length + 1);
  for (let i = 0; i < heights.length; i++) offsets[i + 1] = offsets[i] + heights[i];
  return offsets;
}

// The row at height `y`, clamped to the rows there are. -1 with none.
export function indexAt(offsets, y) {
  const n = offsets.length - 1;
  if (n <= 0) return -1;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

// The rows from `start` up to `end` (not included) that a view `height` tall
// scrolled to `top` shows, with `overscan` pixels more on either side.
export function windowOf(offsets, top, height, overscan) {
  const n = offsets.length - 1;
  if (n <= 0) return { start: 0, end: 0 };
  const start = Math.max(0, indexAt(offsets, top - overscan));
  const last = indexAt(offsets, top + Math.max(0, height) + overscan);
  return { start, end: Math.min(n, Math.max(start, last) + 1) };
}

// What the list draws, in order: `{ index }` for a row, `{ gap: [from, to] }`
// for rows `from` up to `to` (not included) left out. The rows of the window
// and every row in `pinned` (indices) are drawn, each in its place.
export function planOf(n, start, end, pinned = []) {
  const shown = new Set();
  for (let i = Math.max(0, start); i < Math.min(n, end); i++) shown.add(i);
  for (const i of pinned) if (Number.isInteger(i) && i >= 0 && i < n) shown.add(i);
  const order = [...shown].sort((a, b) => a - b);
  const plan = [];
  let next = 0;
  for (const i of order) {
    if (i > next) plan.push({ gap: [next, i] });
    plan.push({ index: i });
    next = i + 1;
  }
  if (next < n) plan.push({ gap: [next, n] });
  return plan;
}

// The height of the block standing in for rows `from` up to `to`. The list
// puts `gap` after the block as after a row, so the block is one gap short.
export const gapHeight = (offsets, from, to, gap) => Math.max(0, offsets[to] - offsets[from] - gap);
