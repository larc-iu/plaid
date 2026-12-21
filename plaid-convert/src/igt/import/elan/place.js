// Where a value goes among the units of a file: the one place this is
// decided, called only from outcomes.js. Pure.

import { isAlignableStereotype, stereotypeOf } from './readEaf.js';

const isTimed = (a) => a.beginMs != null && a.endMs != null;
const isSlotted = (a) => a.slotIndex != null && a.endSlotIndex != null;

/**
 * The annotation whose times an annotation has: itself, or for a reference
 * annotation the one it refers to, in turn. Null where a reference leads
 * nowhere.
 */
export function sourceOf(byId, ann) {
  const seen = new Set();
  let a = ann;
  while (a && a.kind === 'ref' && !seen.has(a)) {
    seen.add(a);
    a = byId.get(a.ref);
  }
  return a && a.kind !== 'ref' ? a : null;
}

/**
 * An annotation's times in whole microseconds, `{begin, end}`, from
 * sourceOf, or null for none. A TextGrid's are its own seconds, finer than
 * a millisecond (A-H7), not the milliseconds the reader rounds them to.
 * Whole numbers keep every midpoint and boundary exact, so a tie in the
 * file is a tie here.
 */
const MICRO = (seconds) => Math.round(seconds * 1e6);
export function timesOf(byId, ann) {
  const a = sourceOf(byId, ann);
  if (!a || !isTimed(a)) return null;
  return a.beginSeconds != null
    ? { begin: MICRO(a.beginSeconds), end: MICRO(a.endSeconds) }
    : { begin: a.beginMs * 1000, end: a.endMs * 1000 };
}

// One convention for every contains test (edge ruling 2): a unit holds
// the instants in (start, end]. A value's instant is its midpoint, a
// point's its time.
const instantOf = (a) => (a.begin + a.end) / 2;
const holds = (u, at) => at > u.begin && at <= u.end;

// The first index of the sorted `list` whose key is above `at` (or at or
// above it, `orEqual`).
const firstAbove = (list, keyOf, at, orEqual = false) => {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (orEqual ? keyOf(list[mid]) < at : keyOf(list[mid]) <= at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

// One set of units read for placing: sorted by start, the largest end so
// far at each, their midpoints sorted, and the units on each pair of times.
function indexed(units) {
  const sorted = units.map((u, i) => ({ ...u, i })).sort((x, y) => x.begin - y.begin || x.i - y.i);
  const maxEnd = [];
  for (const [k, u] of sorted.entries())
    maxEnd.push(Math.max(u.end, k ? maxEnd[k - 1] : -Infinity));
  const mids = sorted.map((u) => (u.begin + u.end) / 2).sort((x, y) => x - y);
  const exact = new Map();
  for (const u of units) {
    const key = `${u.begin}\u0000${u.end}`;
    exact.set(key, [...(exact.get(key) ?? []), u]);
  }
  return { sorted, maxEnd, mids, exact };
}

// The unit of `ix` a value with times `a` goes to, `{unit}`, or `{why}`:
// on its very times, else over two or more units' midpoints, else the
// shortest unit holding its instant, then the earliest start (edge ruling
// 3). Two or more units on the same times that would take it are a tie,
// and it belongs to none of them: `over`, with `tie` set. `held`: whether
// a unit takes it on its times or holds its instant, with no test for
// `over`.
function find(ix, a, held = false) {
  const on = ix.exact.get(`${a.begin}\u0000${a.end}`) ?? [];
  if (on.length > 1) return { why: 'over', tie: true };
  if (on.length) return { unit: on[0].ann };
  const midsIn = firstAbove(ix.mids, (m) => m, a.end) - firstAbove(ix.mids, (m) => m, a.begin);
  if (midsIn > 1 && !held) return { why: 'over' };
  const at = instantOf(a);
  let best = null;
  let tied = false;
  // Units starting before the instant, back while one may still reach it.
  for (let k = firstAbove(ix.sorted, (u) => u.begin, at, true) - 1; k >= 0; k -= 1) {
    if (ix.maxEnd[k] < at) break;
    const u = ix.sorted[k];
    if (!holds(u, at)) continue;
    const longer = best ? u.end - u.begin - (best.end - best.begin) : -1;
    if (longer < 0 || (longer === 0 && u.begin < best.begin)) {
      best = u;
      tied = false;
    } else if (longer === 0 && u.begin === best.begin) tied = true;
  }
  if (tied) return { why: 'over', tie: true };
  return best ? { unit: best.ann } : { why: 'noUnit' };
}

/**
 * Placing among `units`, each `{ann, speaker, begin, end}` in file
 * order (the owner's rules of 2026-12-20). A function from a value's times
 * and its speaker to `{unit}` (the unit's annotation) or `{why}`:
 * - Where the value's speaker has units here, only theirs count. Otherwise
 *   every speaker's do (rule P).
 * - On the very times of a counted unit: that unit.
 * - Holding the midpoints of two or more counted units: `over` (rule A),
 *   the units counted one by one, two on the same times as two.
 * - Else the counted unit holding its midpoint, the shortest, the earliest
 *   on a tie (rule M).
 * - Two or more counted units of the same times that would take it, on
 *   its very times or holding its midpoint: `over`, in none of them.
 * - None: `otherSpeaker` where another speaker's unit is on its very times
 *   or holds its midpoint (over or not), else `noUnit`. A value with no
 *   times, or ending before it starts, `noUnit`. A unit ending before it
 *   starts holds nothing (M1).
 * Every "holds" is (start, end].
 */
export function placeAmong(units) {
  const timed = units.filter((u) => u.begin != null && u.end != null && u.begin <= u.end);
  const all = indexed(timed);
  const speakers = new Set(units.map((u) => u.speaker).filter(Boolean));
  const own = new Map();
  const of = (speaker) => {
    if (!speakers.has(speaker)) return all;
    if (!own.has(speaker)) own.set(speaker, indexed(timed.filter((u) => u.speaker === speaker)));
    return own.get(speaker);
  };
  return (a, speaker = '') => {
    if (!a || a.begin == null || a.end == null || a.begin > a.end) return { why: 'noUnit' };
    const ix = of(speaker);
    const found = find(ix, a);
    if (found.unit || found.why === 'over' || ix === all) return found;
    const other = find(all, a, true);
    return other.unit || other.tie ? { why: 'otherSpeaker' } : found;
  };
}

/** The parent of a timed child that ties between parent annotations (M3). */
export const AMBIGUOUS = Object.freeze({ id: null, kind: 'ambiguous' });

/**
 * The annotation each annotation of `file` is linked to in ELAN, as a Map:
 * a reference annotation's is the one it names, an annotation of a tier in
 * time under another (Included_In, Time_Subdivision) the one of the parent
 * tier it lies in. With times, where placeAmong puts it among the parent
 * tier's annotations. With no times of its own, by TIME_ORDER: the child's
 * slots between the parent's own, or, as ELAN writes the inner boundaries
 * of a subdivision as slots with no time, the chain of shared slots from
 * the parent's start slot, ending on a slot with no time or on the
 * parent's end slot. One whose slots lie in two parent annotations has
 * none (edge ruling 8). A timed child that ties between two parent
 * annotations of the same times has AMBIGUOUS (M3).
 */
export function linkParents(file, byId) {
  const parentOf = new Map();
  const tierById = new Map();
  for (const tier of file.tiers) if (!tierById.has(tier.id)) tierById.set(tier.id, tier);
  for (const tier of file.tiers) {
    for (const a of tier.annotations) {
      if (a.kind === 'ref' && byId.has(a.ref)) parentOf.set(a, byId.get(a.ref));
    }
    const parentTier = tier.parentRef ? tierById.get(tier.parentRef) : null;
    const st = stereotypeOf(file, tier);
    if (!parentTier || !st || !isAlignableStereotype(st)) continue;
    const timed = placeAmong(
      parentTier.annotations
        .filter(isTimed)
        .map((p) => ({ ann: p, speaker: '', begin: p.beginMs, end: p.endMs })),
    );
    const bySlot = parentTier.annotations
      .filter(isSlotted)
      .sort((x, y) => x.slotIndex - y.slotIndex || x.endSlotIndex - y.endSlotIndex);
    const chain = new Map(bySlot.map((p) => [p.slotIndex, p]));
    const reach = [];
    for (const [k, p] of bySlot.entries())
      reach.push(Math.max(p.endSlotIndex, k ? reach[k - 1] : -Infinity));
    // The one parent annotation that holds the child's slots, null for
    // none, or `false` where two do (edge ruling 8).
    const holding = (child, at) => {
      let found = null;
      for (let k = at - 1; k >= 0 && reach[k] >= child.endSlotIndex; k -= 1) {
        if (bySlot[k].endSlotIndex < child.endSlotIndex) continue;
        if (found) return false;
        found = bySlot[k];
      }
      return found;
    };
    for (const child of tier.annotations) {
      if (child.kind !== 'alignable') continue;
      let parent = null;
      if (isTimed(child)) {
        const r = timed({ begin: child.beginMs, end: child.endMs });
        if (r.tie) {
          parentOf.set(child, AMBIGUOUS);
          continue;
        }
        parent = r.unit ?? null;
      } else if (isSlotted(child)) {
        if (child.slotIndex === child.endSlotIndex) continue;
        const found = holding(
          child,
          firstAbove(bySlot, (x) => x.slotIndex, child.slotIndex),
        );
        if (found === false) continue;
        parent = found;
        if (!parent) {
          const q = chain.get(child.slotIndex) ?? null;
          if (q && (child.endMs == null || child.endSlotIndex === q.endSlotIndex)) parent = q;
        }
      }
      if (!parent) continue;
      if (isSlotted(child) && child.endSlotIndex !== parent.endSlotIndex) {
        chain.set(child.endSlotIndex, parent);
      }
      parentOf.set(child, parent);
    }
  }
  return parentOf;
}
