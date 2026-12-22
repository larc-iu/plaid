// The values an import loses, in the order the Import card steps through
// them (ElanLost.jsx). Pure, a reading of the outcomes (outcomes.js).

import { LOST } from '@/import/elan/outcomes';

/**
 * The outcomes of `outcomes` not imported for a reason of LOST but
 * `leftOut`: the values of a tier assigned to a destination that do not get
 * there. A tier left out is a person's choice, and a blank value or a
 * morpheme that is its word again loses nothing. Pattern by pattern, file by
 * file, in file order.
 */
export const lostValues = (structures, outcomes) => {
  const byFile = new Map();
  for (const o of outcomes) {
    if (o.to || o.why === 'leftOut' || !LOST.has(o.why)) continue;
    if (!byFile.has(o.file)) byFile.set(o.file, []);
    byFile.get(o.file).push(o);
  }
  return structures.flatMap((st) => st.files.flatMap((f) => byFile.get(f.fileName) ?? []));
};

/** The place in `lost` of the annotation `ann` of `file`, or -1. */
export const placeIn = (lost, at) =>
  at ? lost.findIndex((o) => o.ann === at.ann && o.file === at.file) : -1;

/**
 * The place a step of `dir` (1 or -1) goes to in `lost`, round at the ends:
 * from `last`, the value last shown and its place then, `{file, ann, i}`.
 * Where a changed setting has taken that value out of the list, the one now
 * in its place comes next. With none shown yet, from the start.
 */
export const stepFrom = (lost, last, dir) => {
  const n = lost.length;
  if (!last) return dir > 0 ? 0 : n - 1;
  const i = placeIn(lost, last);
  const to = i >= 0 ? i + dir : dir > 0 ? last.i : last.i - 1;
  return ((to % n) + n) % n;
};
