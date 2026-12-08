// The two orders an export sorts text by. Both are plain code, the same on
// every machine, in every browser and in every language a person uses the
// app in: no Intl collator, no localeCompare (the owner's ruling on the
// standalone package, 2026-12-08). A collator is out because it follows the
// machine's language wherever the locale asked for is not supported (V8 has
// no 'und', so 'und' is the machine's own) and its tables change with the
// ICU version, which differs between browsers and Node. Pure.
//
// 1. Data files, the ones a program reads (the archive): by code point.
// 2. Lists a person reads (the LaTeX book's vocabulary and abbreviations):
//    by a folded key, the string decomposed (NFD), its combining marks taken
//    out and lower-cased, compared by code point, ties by the strings' own
//    code points. So "Äbu" files with "abu", before "ana", in every language.

/** `a` against `b` by Unicode code point (not UTF-16 unit): rule 1. */
export function byCodePoint(a, b) {
  const x = String(a);
  const y = String(b);
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    const cx = x.codePointAt(i);
    const cy = y.codePointAt(j);
    if (cx !== cy) return cx - cy;
    i += cx > 0xffff ? 2 : 1;
    j += cy > 0xffff ? 2 : 1;
  }
  return x.length - i - (y.length - j);
}

const MARKS = /\p{M}/gu;

/** The key rule 2 files `s` by: decomposed, marks out, lower-cased. */
export const foldedKey = (s) => String(s).normalize('NFD').replace(MARKS, '').toLowerCase();

/** `a` against `b` by their folded keys, ties by code point: rule 2. */
export const byFolded = (a, b) => byCodePoint(foldedKey(a), foldedKey(b)) || byCodePoint(a, b);
