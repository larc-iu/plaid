// The items of a pattern a change can be made to: Bulk Edit's "Replace in a
// field" finds what it changes by a pattern, and changes what one item of it
// matches.
//
// A name given in the pattern is a choice. A pattern with no name has one when
// it is a single item. An item that is repeated is none, since its name stands
// for the first of several, and neither is a name two units share.

import { parse } from './parser.js';

const repeated = (it) => Boolean(it.quant) && it.quant.max !== 1;

/** Every unit item of a sequence, those in bodies and in parentheses too. */
const unitItems = (seq) =>
  seq.items.flatMap((it) =>
    it.kind === 'unit'
      ? [it, ...(it.parts || []).flatMap(unitItems)]
      : it.kind === 'group'
        ? it.alts.flatMap(unitItems)
        : [],
  );

// The unit a pattern of one item finds, or null.
const loneUnit = (seq) => {
  if (seq.items.length !== 1) return null;
  const [it] = seq.items;
  if (repeated(it)) return null;
  if (it.kind === 'unit') return it.unit;
  const units = new Set(it.alts.map(loneUnit));
  return units.size === 1 ? [...units][0] : null;
};

const targetsOf = (tree) => {
  const items = unitItems(tree.seq).filter((it) => it.name);
  if (!items.length) {
    const unit = loneUnit(tree.seq);
    return unit ? [{ name: null, unit }] : [];
  }
  return [...new Set(items.map((it) => it.name))].flatMap((name) => {
    const own = items.filter((it) => it.name === name);
    const units = new Set(own.map((it) => it.unit));
    return units.size === 1 && !own.some(repeated) ? [{ name, unit: own[0].unit }] : [];
  });
};

const freeName = (tree) => {
  const taken = new Set(unitItems(tree.seq).map((it) => it.name));
  for (let i = 0; ; i += 1) {
    const name = i < 26 ? String.fromCodePoint(97 + i) : `a${i}`;
    if (!taken.has(name)) return name;
  }
};

/**
 * { targets, offers } for a pattern. `targets` are [{ name, unit }], `name`
 * null for the only item of a pattern without names. A pattern without a name
 * to choose has `offers`, the ways to give one: [{ item, pattern }], the item
 * as it would stand and the whole pattern with it named. Where the only item is
 * a target already, they are of the items inside its braces. Throws a
 * SearchPatternError.
 */
export function targetChoices(src) {
  const tree = parse(src);
  const targets = targetsOf(tree);
  if (targets.some((x) => x.name)) return { targets, offers: [] };
  const chars = [...src];
  const name = freeName(tree);
  const offers = unitItems(tree.seq).flatMap((it) => {
    if (it.name || (targets.length && tree.seq.items.includes(it))) return [];
    const upTo = (from, to) => chars.slice(from, to).join('');
    const pattern = `${upTo(0, it.end)}@${name}${upTo(it.end)}`;
    try {
      if (!targetsOf(parse(pattern)).some((x) => x.name === name)) return [];
    } catch (err) {
      // An item that may be absent, or stands in one alternative, takes none.
      if (err.name !== 'SearchPatternError') throw err;
      return [];
    }
    return [{ item: `${upTo(it.start, it.end)}@${name}`, pattern }];
  });
  return { targets, offers };
}
