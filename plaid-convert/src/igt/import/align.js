// Matching a known word form against a position in a baseline string.
//
// Shared by the importers that are handed an ORDERED list of word forms with
// no character offsets and have to re-derive them: FLEx segments
// (flex/buildDocuments.js) and CLDF's Analyzed_Word (cldf/buildDocuments.js).
// Matching is case-folded because a stored form routinely differs in case from
// the surface it came from (the text says "За", the analysis stores "за").

import { composeText } from '../../client/codepoint.js';
import { message } from '../../messages.js';
import { isPictograph, isPunctOrSymbol } from '../../ui/domain/punctuationClasses.js';
import { escapeJsRegex } from '../../ui/lib/jsRegex.js';

/**
 * A reusable UTF-16 index → code-point index converter for one string.
 *
 * The client's `utf16ToCp` is `[...s.slice(0, u)].length`, which allocates and
 * spreads the whole prefix on every call. That is fine once and quadratic when
 * called per token: on a 370KB document body it took ~19s of a 24s import.
 * Building the mapping once makes each lookup O(1).
 *
 * Most bodies have no astral characters at all, in which case the two indexes
 * coincide and no table is needed.
 *
 * An index inside a surrogate pair maps to the code point containing it. That
 * case does not arise from real token boundaries, which always fall between
 * code points.
 */
export function makeCpIndexer(s) {
  if (!/[\uD800-\uDFFF]/.test(s)) return (u) => Math.min(Math.max(u, 0), s.length);
  const map = new Int32Array(s.length + 1);
  let cp = 0;
  let u = 0;
  while (u < s.length) {
    const size = s.codePointAt(u) > 0xffff ? 2 : 1;
    for (let k = 0; k < size; k += 1) map[u + k] = cp;
    u += size;
    cp += 1;
  }
  map[s.length] = cp;
  return (at) => map[Math.min(Math.max(at, 0), s.length)];
}

/** Case-fold one code point; tolerates Turkish/Azeri dotted İ → i. */
export const foldChar = (c) => {
  const l = c.toLowerCase();
  return l === 'i̇' ? 'i' : l;
};

/**
 * Does `body` (at UTF-16 index `at`) case-foldedly start with `form`?
 * Returns the UTF-16 index just past the match, or false.
 */
export function matchesAt(body, at, form) {
  let i = at;
  for (const fc of form) {
    if (i >= body.length) return false;
    const bc = String.fromCodePoint(body.codePointAt(i));
    // "I" is the capital of "i", and in Turkish and Azerbaijani of "ı".
    if (foldChar(bc) !== foldChar(fc) && !(bc === 'I' && fc === 'ı')) return false;
    i += bc.length;
  }
  return i;
}

/** Leipzig morpheme joints. */
const JOINT_RE = /([-=])/;

/**
 * Split an analyzed word into morpheme pieces.
 * "perro=s" → [{form:'perro', before:null}, {form:'s', before:'='}]
 * A space beside a joint ("mi-ro -talu", "PL- child") is no part of a piece.
 */
export function splitAnalyzed(word) {
  const parts = String(word ?? '').split(JOINT_RE);
  const pieces = [];
  let before = null;
  for (const part of parts) {
    if (part === '-' || part === '=') {
      before = part;
      continue;
    }
    pieces.push({ form: part.trim(), before });
    before = null;
  }
  return pieces.length ? pieces : [{ form: '', before: null }];
}

/** The surface form of an analyzed word: its pieces with the joints removed. */
export const surfaceOf = (word) =>
  splitAnalyzed(word)
    .map((p) => p.form)
    .join('');

// An affix or clitic given as an item of its own, with its joint: "-s", "ge-".
const LEADING_JOINT = /^\s*[-=]/;
const TRAILING_JOINT = /[-=]\s*$/;
const joinsBefore = (item) => LEADING_JOINT.test(item) && surfaceOf(item) !== '';
const joinsAfter = (item) => TRAILING_JOINT.test(item) && surfaceOf(item) !== '';

/**
 * How analyzed items make up the words of `text`, as lists of their indexes:
 * an item that begins with a joint goes with the item before it, and one that
 * ends with a joint with the item after it ("baby", "-s" for *babies*). Only
 * when there are more items than words in the text, which says that they are
 * not all words: otherwise each item is one. Where that leaves fewer words than
 * the text has, an affix the text writes as a word of its own ("koar teba" with
 * "=teba") is one too.
 */
export function joinAffixes(text, items) {
  const each = items.map((_, i) => [i]);
  const isAffix = (s) => joinsBefore(s) || joinsAfter(s);
  if (!items.some(isAffix)) return each;
  const words = textRuns(text, 0, text.length).filter(
    (r) => !allPunct(text.slice(r.beginU16, r.endU16)),
  );
  // An item may be several words itself ("Timi Nepnep").
  const given = items
    .flatMap((item) => item.trim().split(/\s+/))
    .filter((w) => !allPunct(w) || isAffix(w));
  if (given.length <= words.length) return each;
  const joined = (stands) => {
    const groups = [];
    items.forEach((item, i) => {
      const before = joinsBefore(item) && !stands[i];
      const after = i > 0 && joinsAfter(items[i - 1]) && !stands[i - 1];
      if (i > 0 && (before || after)) groups.at(-1).push(i);
      else groups.push([i]);
    });
    return groups;
  };
  const all = joined([]);
  if (all.filter((g) => g.some((i) => !allPunct(items[i]))).length >= words.length) return all;
  // Fewer words than the text has: an affix that is one of the text's words,
  // and none of the other items, stands there by itself.
  const spare = new Map();
  const count = (key, n) => spare.set(key, (spare.get(key) ?? 0) + n);
  for (const run of textRuns(text, 0, text.length)) count(wordKey(text, run), 1);
  const takes = (item) => {
    const surface = surfaceOf(item);
    const key = wordKey(surface, { beginU16: 0, endU16: surface.length });
    const found = spare.get(key) > 0;
    if (found) count(key, -1);
    return found;
  };
  items.filter((item) => !isAffix(item)).forEach(takes);
  return joined(items.map((item) => isAffix(item) && takes(item)));
}

/** A word as `joinAffixes` compares it: without case and edge punctuation. */
function wordKey(text, run) {
  const { beginU16, endU16 } = trimEdges(text, run);
  return [...text.slice(beginU16, endU16)].map(foldChar).join('');
}

/**
 * The items of one group of `joinAffixes` as one word, or the `values` beside
 * them (their glosses) as one value, divided by the joints the items have.
 */
export function joinItems(items, values = items) {
  let joined = values[0] ?? '';
  for (let i = 1; i < items.length; i += 1) {
    const joint = joinsBefore(items[i]) ? items[i].trim()[0] : items[i - 1].trim().at(-1);
    const next = values[i] ?? '';
    joined = `${joined.replace(TRAILING_JOINT, '')}${joint}${next.replace(LEADING_JOINT, '')}`;
  }
  return joined;
}

// Punctuation and symbols, minus emoji: the same rule the app's ignored-token
// config applies to whole tokens (domain/igtConfig.js), from its table.
const isPunct = (c) => isPunctOrSymbol(c) && !isPictograph(c);

const allPunct = (s) => [...s].every(isPunct);

const beginsWithLetter = (form) => {
  const [first] = surfaceOf(form).trim();
  return first !== undefined && !isPunct(first);
};

// The whole character that begins at, or ends at, a UTF-16 index: punctuation
// outside the BMP (the Chakma danda) is two units, and neither is a mark.
const charAt = (s, u) => String.fromCodePoint(s.codePointAt(u));
const charBefore = (s, u) => {
  const pair = u >= 2 ? s.slice(u - 2, u) : '';
  return pair && pair.codePointAt(0) > 0xffff ? pair : s[u - 1];
};

/** The whitespace-delimited runs of body[begin, end), as UTF-16 spans. */
function textRuns(body, begin, end) {
  const runs = [];
  let i = begin;
  while (i < end) {
    while (i < end && /\s/.test(body[i])) i += 1;
    if (i >= end) break;
    const start = i;
    while (i < end && !/\s/.test(body[i])) i += 1;
    runs.push({ beginU16: start, endU16: i });
  }
  return runs;
}

/**
 * A run with its edge punctuation dropped, never trimmed away to nothing, and
 * never inside `keep`, the characters the analysis says are the word's own: a
 * word written "parar∅" or "'n" keeps the mark it covers, which is what the
 * project it came from had.
 */
function trimEdges(body, run, keep = null) {
  let { beginU16: b, endU16: e } = run;
  const floor = keep ? keep.beginU16 : run.endU16;
  const ceiling = keep ? keep.endU16 : run.beginU16;
  while (b < e && b < floor && isPunct(charAt(body, b))) b += charAt(body, b).length;
  while (e > b && e > ceiling && isPunct(charBefore(body, e))) e -= charBefore(body, e).length;
  return b < e ? { beginU16: b, endU16: e } : run;
}

/**
 * Does `form` occur in this run, verbatim or joint-stripped?
 *
 * Deliberately a yes/no, not a span. The joint-stripped candidate is the
 * morpheme pieces concatenated, which says what the analysis claims the word
 * IS, never where it sits: Plaid morphemes carry no extent of their own (they
 * span their word, ordered by precedence, with the form in metadata), so a
 * decomposition has no boundary to contribute. It is the text, via whitespace,
 * that says where a word ends. Letting this measure rather than select is what
 * once clipped Tsez *yegirxo* to the "yegirx" its analysis spells out.
 */
function occursIn(body, run, form) {
  const candidates = [...new Set([form, surfaceOf(form)])].filter((c) => c !== '');
  for (const c of candidates) {
    for (let at = run.beginU16; at <= run.endU16; at += 1) {
      const hit = matchesAt(body, at, c);
      if (hit !== false && hit <= run.endU16) return true;
    }
  }
  return false;
}

/**
 * Where `form` first occurs in a run at or after `start`, verbatim or
 * joint-stripped, as a UTF-16 span. Null when it does not occur there. Unlike
 * `occursIn` this one SELECTS an extent, which only a run holding several words
 * asks for: there the text between two matches is what separates them.
 */
function findIn(body, run, form, start) {
  const candidates = [...new Set([form, surfaceOf(form)])].filter((c) => c !== '');
  for (const c of candidates) {
    for (let at = Math.max(start, run.beginU16); at < run.endU16; at += 1) {
      const hit = matchesAt(body, at, c);
      if (hit !== false && hit <= run.endU16) return { beginU16: at, endU16: hit };
    }
  }
  return null;
}

/**
 * Where a form of several words ("gamba ʔass-itto") stands in the text, by
 * the index of its first run, or none: all its words but the last are the
 * text's own, one after another. The last one may be spelled another way, as
 * any word may.
 */
function severalWords(keys, form) {
  const words = surfaceOf(form).trim().split(/\s+/);
  if (words.length < 2) return { size: 1, starts: [] };
  const firsts = words.slice(0, -1).map((w) => wordKey(w, { beginU16: 0, endU16: w.length }));
  const starts = keys
    .map((_, k) => k)
    .filter((k) => k + words.length <= keys.length && firsts.every((w, i) => keys[k + i] === w));
  return { size: starts.length ? words.length : 1, starts };
}

/**
 * Align an ordered list of analyzed words against body[begin, end).
 *
 * CLDF calls Analyzed_Word "the sequence of words of the primary text to be
 * aligned with glosses", and that correspondence is POSITIONAL. It is not a
 * promise that the analyzed form occurs in the text: real corpora routinely
 * give the morphophonemic form, so Tsez writes "Allah-s" for surface
 * *Allahes*, "b-ukad-n" for *bukayn*, "yisi-a" for *yisä*. In the Tsez
 * Annotated Corpus only 2.4% of lines have analyzed words that concatenate
 * back to their own primary text, so matching characters cannot be the primary
 * strategy the way it is for FLEx (where the analysis IS derived from the
 * surface).
 *
 * So: walk the text's whitespace-delimited runs and the analyzed words in
 * lockstep. A word is normally one run, minus edge punctuation, because the
 * text is what says where words end. A character match only picks WHICH run a
 * form belongs to, and only when there are spare runs to skip: looking ahead is
 * allowed by the number of runs the analysis can afford to give up (extra runs
 * are punctuation the analysis left out), which keeps the two sequences in step
 * and cannot drift.
 *
 * One run holds SEVERAL words when there are more words left than runs left and
 * the characters of the next one are there too: "medio-día" is one run and two words wherever a
 * tokenizer splits inside a run (a hyphen, an apostrophe, a clitic), and our
 * own exports write such words. Each of those takes only its own characters,
 * and what lies between them belongs to no word, which is where it was before
 * the export. Without this the extra words took later runs by position, so
 * every annotation after them landed on the wrong word and the last word of the
 * sentence lost its own.
 *
 * And one word may be SEVERAL runs, where the analysis gives it so ("gamba
 * ʔass-itto") and the text has its words (severalWords).
 *
 * Returns {spans: [{beginU16, endU16} | null], warnings}.
 */
export function alignWords(body, begin, end, forms) {
  const runs = textRuns(body, begin, end);
  const spans = [];
  const warnings = [];
  // The run being consumed, and where the next word may start inside it once an
  // earlier word has taken part of it.
  let ri = 0;
  let from = null;
  // Whether any word was placed with no character match, and which runs a word
  // took: what the warning at the end is about.
  let guessed = false;
  const claimed = new Set();
  const noMarks = forms.every(beginsWithLetter);
  const keys = forms.some((form) => /\s/.test(form)) ? runs.map((run) => wordKey(body, run)) : [];
  const several = forms.map((form) => severalWords(keys, form));
  // How many runs the forms from each one on need.
  const need = several.map(({ size }) => size);
  for (let i = need.length - 2; i >= 0; i -= 1) need[i] += need[i + 1];

  forms.forEach((form, fi) => {
    // Still inside a run an earlier word took only part of.
    if (from != null) {
      const found = findIn(body, runs[ri], form, from);
      if (found) {
        spans.push(found);
        from = found.endU16;
        claimed.add(ri);
        return;
      }
      ri += 1;
      from = null;
    }

    // How many runs we may skip without starving the forms still to come.
    const slack = Math.max(0, runs.length - ri - need[fi]);
    const first = several[fi].starts.find((k) => k >= ri && k <= ri + slack);
    let hit = first ?? -1;
    for (let j = ri; hit < 0 && j <= Math.min(ri + slack, runs.length - 1); j += 1) {
      if (occursIn(body, runs[j], form)) {
        hit = j;
      }
    }
    if (hit < 0 && ri >= runs.length) {
      warnings.push(message('no text left to align "{form}" to', { form }));
      spans.push(null);
      return;
    }
    // With no match it takes the next run, past punctuation standing free of
    // any word that the analysis left out ("– Allahes"), unless it may itself
    // stand for that mark: DoReCo's pause "<p:>" for a "/" in the text.
    let j = hit >= 0 ? hit : ri;
    if (hit < 0 && noMarks) {
      while (j < ri + slack && allPunct(body.slice(runs[j].beginU16, runs[j].endU16))) j += 1;
    }
    let run = runs[j];
    claimed.add(j);
    if (first !== undefined) {
      for (let k = 1; k < several[fi].size; k += 1) claimed.add((j += 1));
      run = { beginU16: run.beginU16, endU16: runs[j].endU16 };
    }
    // Where this form's own characters are in that run, when they are there.
    const own = hit >= 0 ? findIn(body, run, form, run.beginU16) : null;
    const whole = trimEdges(body, run, own);
    // More words left than runs left: this run may hold several of them. A mark
    // given as an item of its own ("y-egir-x" and "." for "yegirxo.") leaves the
    // word all its letters where it stands after them. Any other item leaves this one its own characters,
    // unless it is not here but in the next run, which leaves this one whole.
    const next = forms[fi + 1];
    if (next !== undefined && need[fi + 1] >= runs.length - j) {
      const afterAll = allPunct(next) && findIn(body, run, next, whole.endU16);
      const mine = afterAll ? whole : own;
      const nextIsHere = mine && findIn(body, run, next, mine.endU16);
      const nextIsLater = !!runs[j + 1] && occursIn(body, runs[j + 1], next);
      if (mine && mine.endU16 < run.endU16 && (nextIsHere || (own && !nextIsLater))) {
        if (hit < 0) guessed = true;
        spans.push(mine);
        ri = j;
        from = mine.endU16;
        return;
      }
    }
    // Cover the whole run, not just the matched part. A run this word does not
    // share is consumed by it alone, so whatever the analysis does not account
    // for belongs to no other token: Tsez writes "yegirxo" but analyzes it as
    // "y-egir-x", and matching alone left that final "o" outside every word,
    // where it could not be annotated and would not tile on export. Edge
    // punctuation still stays out, so "zown." keeps its full stop separate. The
    // morpheme forms are unaffected, since they live in token metadata rather
    // than in the text extent.
    if (hit < 0) guessed = true;
    spans.push(whole);
    ri = j + 1;
    from = null;
  });

  // Worth saying when a word was placed by position alone, or when a run with
  // letters in it went to no word at all. A run of punctuation the analysis
  // leaves out is neither, and counting words alone called that a mismatch.
  const leftOver = runs.filter(
    (run, j) => !claimed.has(j) && !allPunct(body.slice(run.beginU16, run.endU16)),
  );
  if (forms.length && runs.length !== (need[0] ?? 0) && (guessed || leftOver.length)) {
    warnings.push(
      message(
        '{forms, plural, one {# analyzed word} other {# analyzed words}} for {runs, plural, one {# word of text} other {# words of text}}, aligned by position',
        { forms: forms.length, runs: runs.length },
      ),
    );
  }
  return { spans, warnings };
}

/**
 * Place words whose exact text is known, in order, in body[begin, end).
 *
 * Our own CLDF export writes each word as it stands in the text beside its
 * analysis (Surface_Word), because the analysis alone cannot say where two
 * words that share a whitespace run divide when a form is not the surface
 * ("medio" segmented mid-o). Each word takes the first occurrence of its text
 * after the previous word. Returns {spans, warnings} like alignWords, or null
 * when a word is empty or not there in order, so the caller aligns by
 * position instead.
 */
export function alignSurfaces(body, begin, end, surfaces) {
  const spans = [];
  let at = begin;
  for (const surface of surfaces) {
    if (surface === '') return null;
    const found = findSurface(body, surface, at);
    if (!found || found.endU16 > end) return null;
    spans.push(found);
    at = found.endU16;
  }
  return { spans, warnings: [] };
}

// A list cell cannot hold a tab, so the export writes each run of tabs and
// line breaks inside a word as one space. A space in a surface therefore matches any
// run of whitespace in the text.
function findSurface(body, surface, at) {
  if (!surface.includes(' ')) {
    const i = body.indexOf(surface, at);
    return i < 0 ? null : { beginU16: i, endU16: i + surface.length };
  }
  const re = new RegExp(surface.split(/ +/).map(escapeJsRegex).join('\\s+'), 'g');
  re.lastIndex = at;
  const m = re.exec(body);
  return m ? { beginU16: m.index, endU16: m.index + m[0].length } : null;
}

/**
 * Whether placing these ordered spans would leave a letter in no word inside
 * the whitespace run of one of them: between a span's edge and the next span
 * or the run's end, only punctuation may go uncovered. Words that share a run
 * ("ca" + "n't", "medio" + "día") and edge punctuation ("zown.", "«casa»")
 * leave none. Used to refuse an `alignSurfaces` result on a file whose word
 * forms only look like literal text: "yegirx" found inside "yegirxo", or "ama"
 * inside "ama-ka", where the word tier left the clitic off.
 */
export function cutsAWord(body, spans) {
  return spans.some((span, i) => {
    const floor = spans[i - 1]?.endU16 ?? 0;
    for (let j = span.beginU16; j > floor; ) {
      const c = charBefore(body, j);
      if (/\s/.test(c)) break;
      if (!isPunct(c)) return true;
      j -= c.length;
    }
    const ceiling = spans[i + 1]?.beginU16 ?? body.length;
    for (let j = span.endU16; j < ceiling; ) {
      const c = charAt(body, j);
      if (/\s/.test(c)) break;
      if (!isPunct(c)) return true;
      j += c.length;
    }
    return false;
  });
}

const nfd = (s) => String(s ?? '').normalize('NFD');

/**
 * The spelling of a line to place its words in. Each cell an importer reads
 * is composed (NFC), so a word that ends between a letter and a mark that
 * composes with it (`ka`, then a tone mark that is a word of its own, in
 * `ká`) is not in the line as read. Decomposed (NFD), the line and its words
 * hold it again. `places(text, forms)` says whether the forms are found in
 * the text as the importer finds them. Returns `{ text, forms, decomposed }`:
 * the line and the words as given when they are found so, else decomposed
 * when that finds them and leaves no letter of the line outside a word
 * (`cutsAWord`). A body built of such lines is composed with its tokens'
 * edges (`composeOnEdges`), which keeps only the character a word edge falls
 * inside decomposed, as the server stores it (Luke, 2026-10-09).
 */
export function placingSpelling(text, forms, places) {
  const given = { text, forms, decomposed: false };
  if (!forms.length || places(text, forms)) return given;
  const t = nfd(text);
  if (t === text) return given;
  const f = forms.map(nfd);
  const spans = places(t, f);
  return spans && !cutsAWord(t, spans) ? { text: t, forms: f, decomposed: true } : given;
}

/**
 * `body` composed as the server composes a text whose tokens begin and end at
 * `edges` (code points): every character composed but one a token edge falls
 * inside (plaid-client `composeText` with the edges as cuts). Returns
 * `{ body, at, tokenEdges }`: `at` moves an offset of `body` onto the composed
 * one, and `tokenEdges` (the edges moved, null when the body is all composed)
 * is what the text is created with, so the server stores it as composed here.
 */
export function composeOnEdges(body, edges) {
  const cuts = new Set(edges);
  const { text, at } = composeText(body, cuts);
  const kept = text !== text.normalize('NFC');
  return {
    body: text,
    at,
    tokenEdges: kept ? [...new Set([...cuts].map(at))].sort((a, b) => a - b) : null,
  };
}
