// Where the ribbon over the selected block stands (Timeline.jsx), by one
// rule. `from` and `to` are the block's ends in pixels from the view's left
// edge, `view` the view's width and `ribbon` the ribbon's. Its left end is at
// the block's left end, or at the view's when the block starts out of view,
// and it is kept inside the view, so over a block near either end, or one
// narrower than itself, it still stands over some of the block. `stem` is
// where its stem comes down, from the ribbon's left end: at the block's left
// end, or at the view's when the block starts out of view. A block wholly out
// of view has no ribbon: null.
export function ribbonPlace(from, to, view, ribbon) {
  const right = Math.max(to, from + 1);
  if (right <= 0 || from >= view) return null;
  const anchor = Math.max(from, 0);
  const x = Math.max(0, Math.min(anchor, view - ribbon));
  return { x, stem: anchor - x };
}
