// Short stretches of the files for the import's assistant (tableTurn.js):
// everything inside one annotation, every tier's values lined up with the
// values they lie in. Nothing here decides where a value goes: a value lies
// where the import links it (place.js linkParents), or, on a tier with no
// link to the stretch, where the import's times put it (placeAmong). Pure.

import { inOrder } from './outcomes.js';
import { linkParents, linkedTimesOf, ownTimes, placeAmong, timesOf } from './place.js';
import { fileSpeakersOf, structuresOf, tierKeys } from './settings.js';

/** The most values of one tier a stretch shows. */
export const STRETCH_VALUES = 12;
/** The most characters of one value in a stretch, an ellipsis after it. */
export const STRETCH_VALUE_CHARS = 60;
/** The most characters of all the stretches of a request, as JSON. */
export const STRETCHES_CHARS = 12_000;

const push = (map, key, x) => {
  if (map.has(key)) map.get(key).push(x);
  else map.set(key, [x]);
};
const textOf = (a) => String(a.value ?? '').trim();

// What a stretch is read from, for one file: its tiers, those above first,
// each with its key and its values (an annotation with text, or one another
// is linked to), and the values' links and times.
function read(file) {
  const keys = tierKeys(file);
  const speakers = fileSpeakersOf(file);
  const byId = new Map();
  const tierOf = new Map();
  for (const tier of file.tiers) {
    for (const a of tier.annotations) {
      if (!byId.has(a.id)) byId.set(a.id, a);
      tierOf.set(a, tier);
    }
  }
  const parentOf = linkParents(file, byId);
  const linkedTo = new Set(parentOf.values());
  const tierById = new Map();
  for (const t of file.tiers) if (!tierById.has(t.id)) tierById.set(t.id, t);
  const units = new Map();
  const unitOf = (a) => {
    if (!units.has(a))
      units.set(a, {
        ann: a,
        speaker: speakers.get(tierOf.get(a)),
        ...linkedTimesOf(a, parentOf, byId),
      });
    return units.get(a);
  };
  const above = (tier) => tierById.get(tier.parentRef) ?? null;
  const depthOf = (tier) => {
    const seen = new Set();
    for (let t = tier; t && !seen.has(t); t = above(t)) seen.add(t);
    return seen.size;
  };
  return {
    tiers: file.tiers
      .map((tier) => ({
        key: keys.get(tier),
        up: above(tier) && keys.get(above(tier)),
        depth: depthOf(tier),
        values: tier.annotations.filter((a) => textOf(a) || linkedTo.has(a)),
      }))
      .sort((x, y) => x.depth - y.depth),
    parentOf,
    keyOf: (a) => keys.get(tierOf.get(a)),
    unitOf,
    ordered: (anns) => inOrder(anns, (a) => (ownTimes(a) ? timesOf(byId, a) : null)),
  };
}

// Every annotation of the tier `key` with what lies inside it, `{key, ann,
// members, loose}`: `members` its values by tier key, those linked to it at
// any depth and those of the other trees its times hold, `loose` the keys
// of the topmost tiers of those trees. The tiers above it are not inside.
function stretchesOn(r, key) {
  // The keys above it: a key's tiers all have the same ones (tierKeys).
  const upOf = new Map(r.tiers.map((t) => [t.key, t.up]));
  const over = new Set();
  for (let k = upOf.get(key); k && !over.has(k); k = upOf.get(k)) over.add(k);
  const own = r.tiers.filter((t) => t.key === key).flatMap((t) => t.values);
  const place = placeAmong(own.map(r.unitOf));
  const out = new Map(own.map((a) => [a, { key, ann: a, members: new Map(), loose: new Set() }]));
  // The stretch each value is inside, a tier after the one above it.
  const inside = new Map();
  for (const tier of r.tiers) {
    if (over.has(tier.key)) continue;
    const loose = tier.key !== key && (!tier.up || over.has(tier.up));
    for (const a of tier.values) {
      const u = loose ? r.unitOf(a) : null;
      const s =
        tier.key === key
          ? out.get(a)
          : loose
            ? out.get(place(u, u.speaker).unit)
            : inside.get(r.parentOf.get(a));
      if (!s) continue;
      inside.set(a, s);
      push(s.members, tier.key, a);
      if (loose) s.loose.add(tier.key);
    }
  }
  // One of a single tier lines nothing up.
  return [...out.values()].filter((s) => s.members.size > 1);
}

// The tiers a stretch of a file may be of, those with no tier above them or
// with one under them, each `{list, share}`: `list` its stretches, `share`
// how much of each tier they would show, of 1.
function choicesOf(r) {
  const parents = new Set(r.tiers.map((t) => t.up));
  const keys = r.tiers.filter((t) => !t.up || parents.has(t.key)).map((t) => t.key);
  const total = new Map();
  for (const t of r.tiers) total.set(t.key, (total.get(t.key) ?? 0) + t.values.length);
  return [...new Set(keys)].map((key) => {
    const share = new Map();
    const list = stretchesOn(r, key);
    for (const { members } of list) {
      for (const [k, anns] of members)
        share.set(k, (share.get(k) ?? 0) + Math.min(anns.length, STRETCH_VALUES) / total.get(k));
    }
    return { list, share };
  });
}

// The tier each tier of a stretch lies in and the value of it each value
// lies in: `Map<key, {under, at}>`. A linked tier's are its links. A tier
// with no link lies in the tier with the most values, no more than its own,
// that holds each of its values by time, of two the one earlier in the file.
function nesting(r, { key, ann, members, loose }) {
  const out = new Map();
  for (const [k, list] of members) {
    if (k === key || loose.has(k)) continue;
    const at = new Map(list.map((a) => [a, r.parentOf.get(a)]));
    out.set(k, { under: r.keyOf(r.parentOf.get(list[0])), at });
  }
  const held = [{ k: key, place: () => ({ unit: ann }), size: 1 }];
  const flat = [...members].filter(([k]) => loose.has(k)).sort((x, y) => x[1].length - y[1].length);
  for (const [k, list] of flat) {
    const units = list.map(r.unitOf);
    let best = null;
    for (const h of held) {
      if (best && h.size <= best.size) continue;
      const at = new Map(units.map((u) => [u.ann, h.place(u, u.speaker).unit]));
      if ([...at.values()].every(Boolean)) best = { under: h.k, at, size: h.size };
    }
    out.set(k, { under: best.under, at: best.at });
    held.push({ k, place: placeAmong(units), size: list.length });
  }
  return out;
}

// A stretch as the assistant gets it: a row for each tier with a value in
// it, a tier after the one it lies in, `values` a list for each value shown
// of that tier, `more` how many of its values are not shown.
function rowsOf(r, stretch, idOf) {
  const cut = (a) => {
    const chars = [...textOf(a).replace(/\s+/gu, ' ')];
    return chars.length > STRETCH_VALUE_CHARS
      ? `${chars.slice(0, STRETCH_VALUE_CHARS).join('')}…`
      : chars.join('');
  };
  const nested = nesting(r, stretch);
  const rows = [{ tier: idOf.get(stretch.key), values: [[cut(stretch.ann)]] }];
  const below = (over, shown) => {
    for (const [k, { under, at }] of nested) {
      if (under !== over) continue;
      const list = stretch.members.get(k);
      const mine = [];
      const values = [];
      for (const p of shown) {
        if (mine.length === STRETCH_VALUES) break;
        const inside = r.ordered(list.filter((a) => at.get(a) === p));
        const some = inside.slice(0, STRETCH_VALUES - mine.length);
        mine.push(...some);
        values.push(some.map(cut));
      }
      const more = list.length - mine.length;
      if (mine.length)
        rows.push({ tier: idOf.get(k), in: idOf.get(over), values, ...(more ? { more } : {}) });
      below(k, mine);
    }
  };
  below(stretch.key, [stretch.ann]);
  return rows;
}

/**
 * The stretches of `files` for a request: a list of lists of rows (rowsOf),
 * STRETCHES_CHARS characters at most. Files are taken by their pattern
 * (structuresOf), from each the file with values on the most tiers. A
 * pattern's stretch is one annotation of the tier whose annotations show
 * the largest share of all the tiers (choicesOf), a tier not shown yet
 * counted twice: so of the sentences, not of a word or the whole text. Of
 * those the one with the most tiers, one not shown yet counted twice, then
 * the most values. Only a tier it shows whole counts (STRETCH_VALUES values
 * or fewer), and tiers of the same contents count as one, so it is short,
 * and no pause written on every tier where the file has more. First one for
 * each pattern that has a tier to add, then one more for each pattern, of
 * other annotations. One that does not fit in what is left is not shown.
 *
 * @param idOf  each tier key's id in the request
 */
export function linedUp(files, idOf) {
  const patterns = structuresOf(files).map((st) => {
    const filled = st.files.map((f) => f.tiers.filter((t) => t.annotations.some(textOf)).length);
    const r = read(st.files[filled.indexOf(Math.max(...filled))]);
    return { r, choices: choicesOf(r), used: new Set() };
  });
  const out = [];
  const shown = new Set();
  const isNew = (k) => !shown.has(k);
  let left = STRETCHES_CHARS - 2;
  // The first of `list` with the highest score, scores compared in order.
  const top = (list, scoreOf) => {
    let best = null;
    for (const x of list) {
      const score = scoreOf(x);
      const by = best ? score.map((n, i) => n - best.score[i]).find((d) => d) : 1;
      if (by > 0) best = { x, score };
    }
    return best;
  };
  for (const first of [true, false]) {
    for (const { r, choices, used } of patterns) {
      const free = (s) => ![...s.members.values()].some((anns) => anns.some((a) => used.has(a)));
      const open = choices.map(({ list, share }) => ({ share, list: list.filter(free) }));
      const tier = top(
        open.filter((c) => c.list.length),
        ({ share }) => [[...share].reduce((n, [k, part]) => n + part * (isNew(k) ? 2 : 1), 0)],
      );
      const best = top(tier?.x.list ?? [], ({ members }) => {
        const whole = [...members].filter(([, anns]) => anns.length <= STRETCH_VALUES);
        const contents = (some) =>
          new Set(some.map(([, anns]) => anns.map(textOf).join('\u0000'))).size;
        return [
          contents(whole) + contents(whole.filter(([k]) => isNew(k))),
          whole.reduce((n, [, anns]) => n + anns.length, 0),
        ];
      });
      if (!best || (first && ![...best.x.members.keys()].some(isNew))) continue;
      const rows = rowsOf(r, best.x, idOf);
      const chars = JSON.stringify(rows).length + 1;
      if (chars > left) continue;
      left -= chars;
      out.push(rows);
      for (const [k, list] of best.x.members) {
        shown.add(k);
        for (const a of list) used.add(a);
      }
    }
  }
  return out;
}
