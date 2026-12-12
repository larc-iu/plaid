// Tab and Shift+Tab on the timeline step through its boxes, segments and
// proposals together in the transcript's order (`rows`, rowsNow). With a box
// selected (`selectedId`), the next or the previous one, and null past either
// end, where the focus leaves the timeline. With none, Tab takes the box
// playback is in or the first after it, Shift+Tab the box playback is in or
// the last before it (`at`, playback's time), and else the first or the last
// box. Null with no boxes at all.
export function tabTarget(rows, selectedId, at, step) {
  if (!rows.length) return null;
  const i = selectedId == null ? -1 : rows.findIndex((r) => r.id === selectedId);
  if (i >= 0) return rows[i + step] ?? null;
  if (step > 0) return rows.find((r) => r.timeEnd > at) ?? rows[0];
  return rows.findLast((r) => r.timeBegin < at) ?? rows[rows.length - 1];
}
