// Regex helpers for the Grew → Plaid-QL compiler.
//
// Plaid runs java.util.regex patterns as a substring search against the decoded
// value, so we anchor with ^/$ wherever we mean a whole-value match. FEATS are
// stored one span per feature with value "Key=Value", which is why feature
// constraints become anchored patterns over that "Key=Value" string.

// A literal goes into a Java regex through the one escaper, literals.js.
import { literalRegex } from './literals.js';

// Plaid supports only the case-insensitive flag; drop anything else.
export const normalizeFlags = (flags) => (flags && flags.includes('i') ? 'i' : '');

// One literal, or any of a list of them.
const anyOf = (vals) => {
  const list = [vals].flat().map(literalRegex);
  return list.length === 1 ? list[0] : `(?:${list.join('|')})`;
};

// A FEATS span value that means "feature `name` is defined (any value)".
export const featDefinedRegex = (name) => `^${literalRegex(name)}=`;

// "feature `name` is defined AND its value is not `val`" (nor any of a list),
// a negative lookahead over the stored "name=value" string.
export const featNeqRegex = (name, val) => `^${literalRegex(name)}=(?!${anyOf(val)}$)`;

// The exact stored value for `feat=val`.
export const featEqValue = (name, val) => `${name}=${val}`;

// A user's regex over one feature's VALUE, as a regex over the stored
// "name=value". The local matcher (rewrite/match.js) searches the value alone,
// so here too the regex is a search anywhere in the value, and the user's `^`
// means the start of the value: each one outside a character class becomes a
// lookbehind for "name=". Prefixing the regex as written read `^S` as
// `^Number=(?:^S)`, which matches nothing, and read `in` as "starts with in".
// A `$` needs nothing, the value ends where the span does.
export const featValueRegex = (name, pattern) => {
  const key = `^${literalRegex(name)}=`;
  return `${key}.*?(?:${valueAnchors(pattern, `(?<=${key})`)})`;
};

// A user's regex over a sentence's text, whose `$` means the end of what a
// person reads: the text runs on over the space or line break before the next
// sentence, as sentenceTextRegex has it. Right after a character and not after
// that space, or `[^.]$` would find the space after a full stop.
export const textRegex = (pattern) => valueAnchors(pattern, '^', '(?<=\\S)(?=\\s*$)');

// `pattern` with every `^` that is an anchor replaced by `start`, and every
// `$` by `end`. Escapes,
// `\Q…\E` quoting and character classes (nested, as Java reads them) are
// copied as they are, so `\^`, `[^a]` and `[a^]` keep their meaning.
const valueAnchors = (pattern, start, end = '$') => {
  let out = '';
  let depth = 0;
  for (let i = 0; i < pattern.length; i += 1) {
    const c = pattern[i];
    if (c === '\\') {
      const quoteEnd = pattern[i + 1] === 'Q' ? pattern.indexOf('\\E', i + 2) : -2;
      let stop = i + 2;
      if (quoteEnd >= 0) stop = quoteEnd + 2;
      else if (quoteEnd === -1) stop = pattern.length;
      out += pattern.slice(i, stop);
      i = stop - 1;
    } else if (depth > 0) {
      if (c === '[') depth += 1;
      else if (c === ']') depth -= 1;
      out += c;
    } else if (c === '[') {
      depth = 1;
      out += c;
      // A `]` first in a class (after any `^`) is a literal, not its end.
      if (pattern[i + 1] === '^') out += pattern[(i += 1)];
      if (pattern[i + 1] === ']') out += pattern[(i += 1)];
    } else {
      out += c === '^' ? start : c === '$' ? end : c;
    }
  }
  return out;
};

// A FEATS span that holds a feature: a name and a value either side of the
// first `=`, neither of them blank. The same reading as utils/feats.js
// `normalizeFeature`, which is how the local matcher reads a span.
const FEATURE_PAIR = '[^=]*[^=\\s][^=]*=[\\s\\S]*\\S';
export const featurePairRegex = `^${FEATURE_PAIR}`;

// A FEATS span that holds a feature other than exactly `pair` (or a list's).
export const otherFeaturePairRegex = (pair) => `^(?!${anyOf(pair)}$)${FEATURE_PAIR}`;

// A deprel value that is NOT exactly one of `labels` (Grew `-[^a|b]->`).
export const negatedLabelRegex = (labels) => `^(?!(?:${labels.map(literalRegex).join('|')})$)`;

// "value is not exactly `val`" (nor any of a list) for a single-valued span
// layer (upos<>VERB).
export const notExactlyRegex = (val) => `^(?!${anyOf(val)}$)`;

// A sentence whose text is `val`, or is not. The sentence token runs on over
// the space or line break before the next one.
export const sentenceTextRegex = (val) => `^${anyOf(val)}\\s*$`;
export const notSentenceTextRegex = (val) => `^(?!${anyOf(val)}\\s*$)`;

// The deprel regex for an edge-feature label like `1=nsubj, 2=pass`. Each
// number names a part of the label by position (`nsubj:pass` is 1=nsubj,
// 2=pass), so each feature is a lookahead on its own part: `2=pass` finds
// "nsubj:pass" and not "pass". Keys are 1, 2, … (the caller checks).
export const featuresLabelRegex = (feats) =>
  '^' +
  feats.map((f) => `(?=(?:[^:]*:){${Number(f.key) - 1}}${literalRegex(f.val)}(?::|$))`).join('');
