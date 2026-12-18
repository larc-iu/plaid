// Where each annotation of a stretch sits on a Structure tab's time line,
// by a fixed rule: never by time alone, as one long pause would then take
// the whole width and leave every word a sliver.
//
// - The stretch is cut at every annotation's start and end, of every tier.
//   Each piece between two cuts is a column.
// - Each annotation with text is at least as wide as its text, and
//   MIN_EM at least, up to a cap: CAP_EM, or CAP_MEDIAN times the median of
//   those widths if that is less. A text longer than the cap is cut, and its
//   title says it whole. A blank annotation is BLANK_EM wide at least.
// - The columns are made wide enough for each annotation in turn, the
//   narrowest spans first, what one lacks shared out among its columns by
//   their time (evenly where they have none). So a parent is as wide as its
//   children together, and the children stay inside it.
// - A column no annotation covers, a silence, is GAP_EM wide.
//
// The time line is then not in proportion to time, so it has no ticks: the
// stretch's start and end times are in the header above it. Pure.

export const MIN_EM = 1.5;
export const CAP_EM = 8;
const CAP_MEDIAN = 3;
const BLANK_EM = 0.6;
export const GAP_EM = 0.3;
// The room a box takes beyond its text: its padding, its borders and the
// gap of 2px between boxes, with room to spare for the type's rounding, in
// em.
export const PAD_EM = 1;
// The gap between boxes, which a box gives up from its column, in em.
const GAP_BOX_EM = 0.2;
// The least a column of a box with text takes: MIN_EM for the box and its gap.
const LEAST_EM = MIN_EM + GAP_BOX_EM;

const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/**
 * @param stretch  stretch.js stretchOf: `{tiers: {[tier]: [{id, value, from,
 *   to}]}}`, `from` and `to` along the stretch from 0 to 1
 * @param measure  (text) => its width in px, in the boxes' type
 * @param em  the boxes' em in px
 * @returns {{width, at: Map<id, [from, to]>, clipped: Set<id>}}: the time
 *   line's width in px, each annotation's place along it from 0 to 1, and
 *   the annotations whose text is cut
 */
export function timeLayout(stretch, measure, em) {
  const all = Object.values(stretch?.tiers ?? {}).flat();
  const at = new Map();
  const clipped = new Set();
  if (!all.length) return { width: 0, at, clipped };
  const key = (x) => Math.round(x * 1e9) / 1e9;
  const cuts = [...new Set(all.flatMap((a) => [key(a.from), key(a.to)]))].sort((a, b) => a - b);
  const index = new Map(cuts.map((c, i) => [c, i]));
  const n = cuts.length - 1;
  const width = new Array(Math.max(0, n)).fill(0);
  const covered = new Array(Math.max(0, n)).fill(false);
  const filled = all.filter((a) => a.value.trim());
  const natural = new Map(filled.map((a) => [a.id, measure(a.value.trim()) + PAD_EM * em]));
  const cap = Math.max(
    LEAST_EM * em,
    Math.min(
      CAP_EM * em,
      CAP_MEDIAN * median([...natural.values()].map((w) => Math.max(w, LEAST_EM * em))),
    ),
  );
  const spans = all
    .map((a) => {
      const i0 = index.get(key(a.from));
      const i1 = index.get(key(a.to));
      let need = BLANK_EM * em;
      if (natural.has(a.id)) {
        const w = Math.max(LEAST_EM * em, natural.get(a.id));
        if (w > cap) clipped.add(a.id);
        need = Math.min(w, cap);
      }
      return { a, i0, i1, need };
    })
    .filter((s) => s.i1 > s.i0)
    .sort((x, y) => x.i1 - x.i0 - (y.i1 - y.i0));
  for (const s of spans) {
    for (let k = s.i0; k < s.i1; k += 1) covered[k] = true;
    const have = width.slice(s.i0, s.i1).reduce((t, w) => t + w, 0);
    const lack = s.need - have;
    if (lack <= 0) continue;
    const time = cuts[s.i1] - cuts[s.i0];
    for (let k = s.i0; k < s.i1; k += 1) {
      const share = time > 0 ? (cuts[k + 1] - cuts[k]) / time : 1 / (s.i1 - s.i0);
      width[k] += lack * share;
    }
  }
  for (let k = 0; k < n; k += 1) if (!covered[k]) width[k] = GAP_EM * em;
  const total = width.reduce((t, w) => t + w, 0) || 1;
  const edge = [0];
  for (const w of width) edge.push(edge.at(-1) + w);
  for (const a of all) {
    const i0 = index.get(key(a.from));
    const i1 = index.get(key(a.to));
    at.set(a.id, [edge[i0] / total, edge[i1] / total]);
  }
  return { width: total, at, clipped };
}

/** Whether a text's first letter is of a right-to-left script. */
export const startsRightToLeft = (text) =>
  /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u.test(
    String(text ?? '').match(/\p{L}/u)?.[0] ?? '',
  );
