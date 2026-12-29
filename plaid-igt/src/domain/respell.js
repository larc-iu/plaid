// Respelling a word in place: the text write Bulk Edit's Respell words sends
// (components/projects/bulk), and the rules the Analyze grid's Respell box
// holds a new spelling to (R51, Luke 2026-10-26). Offsets are code points.

import { PLAID_NAMESPACE, SPLIT_ON_SPACE_KEY } from '@larc-iu/plaid-client';
import { isTokenIgnored, readIgnoredTokens } from './igtConfig.js';
import { t, msg } from '@ui/lib/i18n.js';

// Text edit directives for one text's respell rows ({ begin, end, new }).
// Applied in order server-side, so later (higher-offset) replacements go
// first: each op's indices then refer to text no earlier op has shifted.
// Every op is a whole-token replace, which is what keeps the token (see
// plaid.algos.text.ops `token-edit`).
export function respellOps(rows) {
  return [...rows]
    .sort((a, b) => b.begin - a.begin)
    .map((r) => ({ type: 'replace', index: r.begin, length: r.end - r.begin, value: r.new }));
}

// What `respellRefusal` answers for a spelling that is the word's own.
export const RESPELL_UNCHANGED = 'unchanged';

// The refusals, as the box shows them: messages, which `respellRefusal`
// answers translated.
export const RESPELL_EMPTY = msg('Type at least one character.');
export const RESPELL_SPACE = msg('No spaces or line breaks. Use Tokenize to split a word.');
export const RESPELL_MARK = msg('Start with a letter, not a combining mark.');
export const RESPELL_IGNORED = msg('Ignored token, not a word.');

// Whitespace and line breaks, NEL and the Unicode separators included (JS \s
// leaves out U+0085).
const SPACE = /[\s\u0085]/u;
const SPACES = /[\s\u0085]+/u;

/** The ignored-tokens rule of a document's word layer, for `respellRefusal`. */
export const respellIgnoredRule = (layerInfo) =>
  readIgnoredTokens(layerInfo?.primaryTokenLayer?.config);

/** The spelling a respell sends for `typed`: composed (NFC), as text is stored. */
const respelling = (typed) => String(typed ?? '').normalize('NFC');

/**
 * Whether a space typed inside a word splits it, on the text of `layerInfo`:
 * a token layer of it sets `splitOnSpace`, which holds for the whole text.
 */
export const splitsOnSpace = (layerInfo) =>
  (layerInfo?.primaryTextLayer?.tokenLayers || []).some(
    (layer) => layer.config?.[PLAID_NAMESPACE]?.[SPLIT_ON_SPACE_KEY] === true,
  );

/**
 * The spellings `typed` gives the word `old`, one per word it makes of it:
 * several when it holds a space and the text splits words there (`splits`,
 * splitsOnSpace). Spaces at its ends are left out and a run of them is one. A
 * word that holds a space itself (merged over it by hand) is not split here.
 */
export const respellParts = (old, typed, splits = false) =>
  splits && !SPACE.test(old)
    ? respelling(typed).split(SPACES).filter(Boolean)
    : [respelling(typed)].filter(Boolean);

/**
 * Why `typed` cannot respell the word `old`: one of the messages above, translated,
 * `RESPELL_UNCHANGED` when it spells the word as it is (canonically
 * equivalent text is the same spelling, and nothing is sent), or null when it
 * may be sent. A spelling starting with a combining mark is refused: the
 * server gives those marks to the letter before the word, outside it. So is
 * one the word layer's ignored-tokens rule (`ignored`, readIgnoredTokens'
 * shape) reads as no word: the word would leave the grid with its analysis.
 * With `splits`, a space makes several words (respellParts), and each is held
 * to the same.
 */
export function respellRefusal(old, typed, ignored = null, { splits = false } = {}) {
  const parts = respellParts(old, typed, splits);
  if (!parts.length) return t(RESPELL_EMPTY);
  if (parts.some((part) => SPACE.test(part))) return t(RESPELL_SPACE);
  if (parts.some((part) => /^\p{M}/u.test(part))) return t(RESPELL_MARK);
  if (parts.some((part) => isTokenIgnored(part, ignored))) return t(RESPELL_IGNORED);
  if (parts.length === 1 && parts[0] === respelling(old)) return RESPELL_UNCHANGED;
  return null;
}

// Each of `parts` where it stands in the text, joined by spaces from `begin`,
// and `kept`, how many of its letters `isKept` (by a letter's place among
// those of all parts) says are the old word's.
const placeParts = (parts, begin, isKept) => {
  let at = 0;
  return parts.map((part, index) => {
    const from = at;
    at += [...part].length;
    let kept = 0;
    for (let i = from; i < at; i += 1) if (isKept(i)) kept += 1;
    return { form: part, begin: begin + from + index, end: begin + at + index, kept };
  });
};

// A word of `length` letters left as it is, `parts[whole]`, with the others
// typed before and after it.
const wordsBeside = (length, parts, whole, begin) => {
  const before = parts.slice(0, whole);
  const after = parts.slice(whole + 1);
  const end = begin + length;
  const gaps = [];
  if (before.length) {
    gaps.push({ start: begin, end: begin, value: `${before.join(' ')} `, side: 'after' });
  }
  if (after.length) gaps.push({ start: end, end, value: ` ${after.join(' ')}`, side: 'before' });
  const from = [...before.join('')].length;
  const placed = placeParts(parts, begin, (i) => i >= from && i < from + length);
  return { gaps, parts: placed, home: whole };
};

/**
 * How the word `old`, in the text at `begin`, is typed as `parts` (two or
 * more, respellParts), as Edit text would send it: `{ gaps, parts, home }`.
 * `gaps` are the edits, `{ start, end, value }` in code points of the text:
 * the one change of its letters, and each space an insert of its own, so a
 * letter that stays is never typed over. `parts` has each word's extent in the
 * text after it, and `kept`, whether it holds a letter of `old`. `home` is the
 * index of the one the word itself goes on as, the first of those with the
 * most of its letters (plaid-core split-spaced-words), or -1 when none is left.
 * A part that is the word as it was is the word, with the others typed beside
 * it.
 */
export function splitWord(old, parts, begin) {
  const was = [...old];
  const whole = parts.indexOf(respelling(old));
  if (whole >= 0) return wordsBeside(was.length, parts, whole, begin);
  const now = parts.flatMap((part) => [...part]);
  let front = 0;
  while (front < was.length && front < now.length && was[front] === now[front]) front += 1;
  let back = 0;
  while (
    back < was.length - front &&
    back < now.length - front &&
    was[was.length - 1 - back] === now[now.length - 1 - back]
  ) {
    back += 1;
  }
  // Where a space stands, as the number of letters before it.
  const cuts = new Set();
  let letters = 0;
  for (const part of parts.slice(0, -1)) cuts.add((letters += [...part].length));

  const changed = { start: front, end: was.length - back };
  const until = now.length - back;
  const changes = changed.start < changed.end || front < until;
  const gaps = [];
  const space = (at) => gaps.push({ start: begin + at, end: begin + at, value: ' ' });
  for (let i = 1; i < front || (i === front && !changes); i += 1) if (cuts.has(i)) space(i);
  if (changes) {
    let value = '';
    for (let i = front; i < until; i += 1) value += (cuts.has(i) ? ' ' : '') + now[i];
    if (cuts.has(until)) value += ' ';
    const { start, end } = changed;
    // Typed at the word's own edge, it is this word's and not its neighbour's.
    const side =
      start !== end ? null : end === was.length ? 'before' : start === 0 ? 'after' : null;
    gaps.push({ start: begin + start, end: begin + end, value, ...(side ? { side } : {}) });
    for (let i = until + 1; i < now.length; i += 1) {
      if (cuts.has(i)) space(i - now.length + was.length);
    }
  }

  const placed = placeParts(parts, begin, (i) => i < front || i >= until);
  const most = Math.max(...placed.map((part) => part.kept));
  return {
    gaps,
    parts: placed,
    home: most > 0 ? placed.findIndex((part) => part.kept === most) : -1,
  };
}
