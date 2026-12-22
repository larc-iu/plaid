// The things a pattern looks for, numbered in the order they are written, so
// that a hit and the pattern box can show which is which.

import { fillersOf } from './match.js';
import { parse } from './parser.js';

/** The unit items of a sequence that can match, in the order written: those in
 * bodies and in parentheses too, and none under !. */
export const unitItemsOf = (seq) =>
  seq.items.flatMap((it) => {
    if (it.absent) return [];
    if (it.kind === 'unit') return [it, ...(it.parts || []).flatMap(unitItemsOf)];
    return it.kind === 'group' ? it.alts.flatMap(unitItemsOf) : [];
  });

/** Whether a test of the item `it` is of something that is there, `absent` being
 * whether it stands under an odd number of !. A sentence is seen by its fields
 * alone, so one it must not have shows nothing, but for an empty one that was
 * asked for. */
export const showsTest = (it, test, absent) => it.unit !== 's' || !absent || test.kind === 'filled';

/**
 * The elements of a parsed pattern, one for each of unitItemsOf()'s, as places
 * in its text `src`: [{ start, end, headEnd, text, mark }]. `end` leaves out the
 * element's name, and `headEnd` its body and its repetition too, `text` being
 * what is written up to there. `mark` numbers the things looked for from 0, and
 * is null for an element that is none of them:
 *   - one that only fills a gap, such as `w[]*` between two words
 *   - a sentence with no brackets, or whose brackets only say what it must not
 *     have, and a word with none around something that is looked for
 * Alternatives that ask the same things in the same order look for the same ones,
 * and have their numbers: `( w[entry="ka"] | m[entry="ka"] )` looks for one, and
 * `( w{ m[pos="n"] m[pos="v"] } | m[pos="n"] .. m[pos="v"] )` for two.
 */
export function markedElements(seq, src) {
  // The parser goes by characters, and a string by UTF-16 units.
  const offsets = [0];
  for (const c of src) offsets.push(offsets.at(-1) + c.length);
  const textOf = (it) => src.slice(offsets[it.start], offsets[it.headEnd]);

  const fillers = fillersOf(seq);
  const isLookedFor = (it) => {
    if (fillers.has(it)) return false;
    const shows = (c, absent) => {
      if (c.args) return c.args.some((a) => shows(a, absent));
      return c.kind === 'not' ? shows(c.arg, !absent) : showsTest(it, c, absent);
    };
    if (it.cond) return shows(it.cond, false);
    return it.unit !== 's' && !(it.parts || []).flatMap(unitItemsOf).some(isLookedFor);
  };
  const lookedForIn = (s) => unitItemsOf(s).filter(isLookedFor);

  const marks = new Map();
  let next = 0;
  const visit = (s) => {
    for (const it of s.items) {
      if (it.absent) continue;
      if (it.kind === 'unit') {
        if (isLookedFor(it)) marks.set(it, next++);
        (it.parts || []).forEach(visit);
      } else if (it.kind === 'group') {
        const [first, ...others] = it.alts;
        visit(first);
        const own = lookedForIn(first);
        for (const alt of others) {
          const its = lookedForIn(alt);
          const same = (x, i) => textOf(x).slice(1) === textOf(own[i]).slice(1);
          if (its.length === own.length && its.every(same))
            its.forEach((x, i) => marks.set(x, marks.get(own[i])));
          else visit(alt);
        }
      }
    }
  };
  visit(seq);
  return unitItemsOf(seq).map((it) => ({
    start: offsets[it.start],
    end: offsets[it.end],
    headEnd: offsets[it.headEnd],
    text: textOf(it),
    mark: marks.get(it) ?? null,
  }));
}

/** Whether elements look for several things, which are then told apart. */
export const hasSeveralMarks = (elements) =>
  new Set(elements.map((e) => e.mark).filter((mark) => mark !== null)).size > 1;

/** The elements of the pattern `src` when its hits tell several things apart,
 * else []: one that looks for a single thing, that asks for counts, or that
 * cannot be read. */
export function patternMarks(src) {
  try {
    const { seq, output } = parse(src);
    const elements = output ? [] : markedElements(seq, src);
    return hasSeveralMarks(elements) ? elements : [];
  } catch (err) {
    if (err.name !== 'SearchPatternError') throw err;
    return [];
  }
}
