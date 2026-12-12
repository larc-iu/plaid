// Where the ribbon over the selected block stands (Timeline.jsx), by one
// rule. `from` and `to` are the block's ends in pixels from the view's left
// edge, `view` the view's width and `ribbon` the ribbon's. `head`, the
// playhead's x the same way when it is within the block's times (ends
// included), else null.
//
// With the playhead in the block, the ribbon is centred on it, since Split
// acts there. Else its left end is at the block's left end, or at the view's
// when the block starts out of view. Either way it is kept inside the view,
// so over a block near either end, or one narrower than itself, it is whole.
// `stem` is where its stem comes down, from the ribbon's left end: at the
// playhead, or at the block's left end, kept inside the view too. A block
// wholly out of view has no ribbon: null.
export function ribbonPlace(from, to, view, ribbon, head = null) {
  const right = Math.max(to, from + 1);
  if (right <= 0 || from >= view) return null;
  const inView = (x) => Math.max(0, Math.min(x, view));
  const anchor = head === null ? inView(from) : inView(head);
  const want = head === null ? anchor : head - ribbon / 2;
  const x = Math.max(0, Math.min(want, view - ribbon));
  return { x, stem: anchor - x };
}
