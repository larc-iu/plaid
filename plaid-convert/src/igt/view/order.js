// The package's one order for text. Every list of text the package returns
// or writes (an export's files, a reader's results, the fidelity catalog,
// the loss report) that it sorts by the text itself sorts by one of the two
// options below, and by nothing else. Both are plain code, the same on
// every machine, in every browser and in every language a person uses the
// app in: no Intl collator, no localeCompare (the owner's ruling on the
// standalone package, 2026-12-08, decision 4). A collator is out because it
// follows the machine's language wherever the locale asked for is not
// supported (V8 has no 'und', so 'und' is the machine's own) and its tables
// change with the ICU version, which differs between browsers and Node.
// The purity guard (purity.test.js) fails on a localeCompare or an Intl
// constructor anywhere in the package but the few it lists. Pure.
//
// What the two options use of the engine is the Unicode Character Database
// alone (String.prototype.normalize and toLowerCase, which take no locale),
// so they agree everywhere for every character both engines know.
//
// 1. Data files, the ones a program reads (the archive): by code point.
//    Not by UTF-16 unit, so an astral character files after U+FFFD. A string
//    files before every longer string it begins, so "" is first. No
//    normalization: two spellings of one letter are two strings.
// 2. Lists a person reads (the LaTeX book's vocabulary and abbreviations,
//    the documents and files an import reads, the fields of a FLEx lexicon):
//    by a folded key, the string decomposed (NFD), the combining diacritics
//    of the Latin, Greek and Cyrillic kind taken out (the blocks U+0300 to
//    U+036F, U+1AB0 to U+1AFF, U+1DC0 to U+1DFF, U+20D0 to U+20FF and U+FE20
//    to U+FE2F) and lower-cased, compared by code point with each run of
//    ASCII digits read as its number (CL2 before CL10), ties by the strings'
//    own code points. So "Äbu" files with "abu", before "ana", in every
//    language. Every other mark stays: a vowel sign or a virama of
//    Devanagari, Bengali, Meitei Mayek, Tamil or Thai is a letter of the
//    word, not an accent on it. Digits of other scripts are characters.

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

// The combining diacritics rule 2 takes out, and nothing else.
const DIACRITICS = [
  [0x0300, 0x036f],
  [0x1ab0, 0x1aff],
  [0x1dc0, 0x1dff],
  [0x20d0, 0x20ff],
  [0xfe20, 0xfe2f],
];
const isDiacritic = (cp) => DIACRITICS.some(([lo, hi]) => cp >= lo && cp <= hi);

/** The key rule 2 files `s` by: decomposed, diacritics out, lower-cased. */
export function foldedKey(s) {
  let out = '';
  for (const ch of String(s).normalize('NFD')) if (!isDiacritic(ch.codePointAt(0))) out += ch;
  return out.toLowerCase();
}

const isDigit = (c) => c >= 48 && c <= 57;

// `x` against `y` by code point, a run of ASCII digits in both against each
// other by its number (leading zeros aside, then by length, then by digits).
function byCodePointAndNumber(x, y) {
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    const cx = x.codePointAt(i);
    const cy = y.codePointAt(j);
    if (isDigit(cx) && isDigit(cy)) {
      let ei = i;
      while (ei < x.length && isDigit(x.charCodeAt(ei))) ei += 1;
      let ej = j;
      while (ej < y.length && isDigit(y.charCodeAt(ej))) ej += 1;
      const nx = x.slice(i, ei).replace(/^0+/, '');
      const ny = y.slice(j, ej).replace(/^0+/, '');
      if (nx.length !== ny.length) return nx.length - ny.length;
      if (nx !== ny) return nx < ny ? -1 : 1;
      i = ei;
      j = ej;
      continue;
    }
    if (cx !== cy) return cx - cy;
    i += cx > 0xffff ? 2 : 1;
    j += cy > 0xffff ? 2 : 1;
  }
  return x.length - i - (y.length - j);
}

/** `a` against `b` by their folded keys, numbers as numbers, ties by code point: rule 2. */
export const byFolded = (a, b) =>
  byCodePointAndNumber(foldedKey(a), foldedKey(b)) || byCodePoint(a, b);
