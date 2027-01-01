// The split the link popover of an unsplit word's morpheme offers: the word is
// two lexicon entries put together ("rukfreg" is ruk=freg). A fixed rule, with
// no ranking and no counts:
//
//   1. nothing when an entry is spelled like the whole word;
//   2. nothing unless exactly one cut gives two parts that are each spelled
//      like an entry;
//   3. the mark between them is the one the app draws between morphemes of
//      those entries' types (morphemeJoiner): "=" beside a clitic, else "-".
//      Nothing when the entries a part is spelled like call for different
//      marks, and nothing when no entry of a part has a type that can stand on
//      its side ("s" a suffix before a stem, an infix, a circumfix).
//
// A cut that step 3 refuses is a cut all the same: it counts at step 2, so the
// other cut of such a word is not offered either.
//
// A cut falls between two characters as a reader sees them, where the cursor
// can stand: never between a letter and its combining mark.
//
// Spelled like is the popover's own match: the entries of every vocabulary by
// collationKey (pickerLexicon's byForm), with the word's edge punctuation and
// without it.

import { collationKey } from '@ui/domain/collation.js';
import { PIECE_SEPARATOR } from '@ui/domain/pieces.js';
import { morphemeJoiner } from './affixMarkers.js';

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

// The types of no whole side of a word cut in two: inside another morpheme,
// around it or between two, and an expression of several words.
const NEITHER_SIDE = [
  'infix',
  'circumfix',
  'simulfix',
  'suprafix',
  'infixing interfix',
  'prefixing interfix',
  'suffixing interfix',
  'phrase',
  'discontiguous phrase',
];
const NOT_FIRST = new Set([...NEITHER_SIDE, 'suffix', 'enclitic']);
const NOT_LAST = new Set([...NEITHER_SIDE, 'prefix', 'proclitic']);
const someFit = (types, not) => types.some((type) => !not.has(type?.toLowerCase()));

/**
 * @param {object} args
 * @param {string} args.form the morpheme's form
 * @param {string} [args.lexiconForm] the form with its edge punctuation trimmed
 * @param {object[]} args.lexicons pickerLexicon per vocabulary
 * @returns {{ forms: [string, string], joiner: '-'|'=' }|null} the two
 *   morphemes as the split writes them, the punctuation at the edges kept
 */
export function entrySplit({ form, lexiconForm = form, lexicons }) {
  // "_" stands for a gap in a morpheme's form, and a split reads it as one.
  if (!form || form.includes(PIECE_SEPARATOR)) return null;
  const entries = (text) => {
    const key = collationKey(text);
    return lexicons.flatMap((lx) =>
      (lx.byForm.get(key) || []).map((it) => lx.morphTypeOf(it.id) ?? null),
    );
  };
  if (entries(form).length || entries(lexiconForm).length) return null;
  const at = form.indexOf(lexiconForm);
  const before = form.slice(0, at);
  const after = form.slice(at + lexiconForm.length);
  const chars = [...graphemes.segment(lexiconForm)].map((g) => g.segment);
  let found = null;
  for (let i = 1; i < chars.length; i++) {
    const left = chars.slice(0, i).join('');
    const leftTypes = entries(left);
    if (!leftTypes.length) continue;
    const right = chars.slice(i).join('');
    const rightTypes = entries(right);
    if (!rightTypes.length) continue;
    if (found) return null;
    found = { forms: [before + left, right + after], leftTypes, rightTypes };
  }
  if (!found) return null;
  if (!someFit(found.leftTypes, NOT_FIRST) || !someFit(found.rightTypes, NOT_LAST)) return null;
  const joiners = new Set(
    found.leftTypes.flatMap((l) => found.rightTypes.map((r) => morphemeJoiner(l, r))),
  );
  return joiners.size === 1 ? { forms: found.forms, joiner: [...joiners][0] } : null;
}
