// Segments (time-alignment tokens) as the Media and Tokenize tabs reason
// about them, without React or the document: which ones carry a given text,
// where sentence breaks would go to make one sentence per segment, and the
// sentence a new segment's text is cut into.

import { cpSlice, cpSlicer } from '@larc-iu/plaid-client';
import { lossPhrase } from '@ui/domain/annotationLoss.js';
import { isInvisible, isWordSpace as isSpace } from '@ui/domain/igtWordBreaks.js';
import { t, msg } from '@ui/lib/i18n.js';

/**
 * A segment's own stretch of the baseline, trimmed. `slice` is a `cpSlicer`
 * of `body`, for a caller that reads many segments of one text: `cpSlice`
 * spreads the whole body on every call.
 */
export const segmentText = (body, token, slice = null) =>
  (slice ? slice(token.begin, token.end) : cpSlice(body ?? '', token.begin, token.end)).trim();

/**
 * The segments whose text is `value` (trimmed on both sides), which for an
 * empty `value` is every segment with no text at all: the placeholders a
 * person makes and never types into.
 */
export const segmentsWithText = (tokens, body, value) => {
  const want = String(value ?? '').trim();
  const slice = cpSlicer(body ?? '');
  return (tokens || []).filter((tok) => segmentText(body, tok, slice) === want);
};

/**
 * Where the sentence layer would be split so that each segment starts a
 * sentence. A segment's start qualifies when it lies strictly inside a
 * sentence (a sentence already beginning there needs nothing) and not inside
 * a word, since a word belongs to one sentence and the server refuses a cut
 * through it. A cut that would leave a sentence showing nothing (whitespace,
 * direction marks) is not taken either: a transcription ends a sentence at its last word, so the space
 * before the next segment opens that segment's sentence. Splits only: a
 * segment that spans several sentences leaves them as they are. `body` is the
 * text all of these lie in.
 *
 * @returns {{positions: number[], insideWord: number}}
 *   positions in ascending order, plus how many starts were skipped for
 *   falling inside a word.
 */
export function splitPointsFromSegments({ sentences, words, alignments, body }) {
  const starts = new Set((sentences || []).map((s) => s.begin));
  const cps = alignments?.length ? Array.from(body ?? '') : [];
  // One character at a time: nearly every piece shows something in its first,
  // and a long text in one sentence is asked about once per segment.
  const blank = (a, z) => {
    for (let x = a; x < z; x++) if (!isInvisible(cps[x])) return false;
    return true;
  };
  const positions = [];
  let insideWord = 0;
  for (const { begin: p } of [...(alignments || [])].sort((a, b) => a.begin - b.begin)) {
    if (starts.has(p)) continue;
    const sentence = (sentences || []).find((s) => s.begin < p && p < s.end);
    if (!sentence) continue;
    if ((words || []).some((w) => w.begin < p && p < w.end)) {
      insideWord += 1;
      continue;
    }
    // The piece before the cut starts at the cut before it, if any.
    const from = Math.max(sentence.begin, positions.at(-1) ?? 0);
    if (blank(from, p) || blank(p, sentence.end)) continue;
    positions.push(p);
  }
  return { positions, insideWord };
}

// `[begin, end)` of the code points `cps` less the whitespace at both ends,
// or null when nothing else is there.
const trimmedExtent = (cps, begin, end) => {
  let b = begin;
  let e = end;
  while (b < e && isSpace(cps[b])) b += 1;
  while (e > b && isSpace(cps[e - 1])) e -= 1;
  return b < e ? [b, e] : null;
};

/**
 * The sentence that is exactly `segment`'s: the sentence's text and the
 * segment's, each without the whitespace at its ends, are the same stretch of
 * `body`. Null when no sentence is (the sentences do not line up with the
 * segment). `sentences` are the sentence tokens of the body.
 */
export function sentenceOfSegment(sentences, body, segment) {
  if (!segment) return null;
  const home = (sentences || []).find((s) => s.begin <= segment.begin && segment.begin < s.end);
  if (!home || home.end < segment.end) return null;
  const cps = Array.from(cpSlice(body ?? '', home.begin, home.end));
  const own = trimmedExtent(cps, segment.begin - home.begin, segment.end - home.begin);
  const all = trimmedExtent(cps, 0, cps.length);
  return own && all && own[0] === all[0] && own[1] === all[1] ? home : null;
}

/**
 * Where to cut the sentences so that the text a new segment adds is a
 * sentence of its own, as machine transcription cuts them (plaid-client-py
 * `AlignmentProcessor._update_sentence_partitioning`): at the start of the
 * segment's text and at the start of the text after it. `sentences` and
 * `words` are as the insert leaves them, `body` the new body, `segment` the
 * new segment's extent and `inserted` the extent of the text the insert
 * added, its padding included, all in code points.
 *
 * When the new text lands inside a sentence with older text on both sides
 * of it, the sentences are left as they are (Luke, 2026-12-11): a cut there
 * would make three sentences out of one shaped by hand, could cut relations
 * between its words, and would leave its translation on a part of it. So a
 * cut only ever separates the new text from older text on one side, at the
 * end, at the front, or between two sentences, and nothing on the older
 * text is cut.
 *
 * A cut is taken as Split at segments takes a segment's start
 * (`splitPointsFromSegments`): strictly inside a sentence, never inside a
 * word, and never one that would leave a sentence showing nothing.
 * The cuts are made in turn, each on the sentences the one before leaves.
 * When the piece before a cut is new text alone, cut off the front of a
 * sentence that was there, that sentence keeps its own text, the piece after
 * the cut (`keep: 'right'`), and so its translation and every value on it.
 * Otherwise the piece before the cut keeps the sentence, as any split.
 *
 * `ids` are the ids of the sentences the cuts make, taken in order. Answers
 * `{ cuts, sentences }`: each cut `{ of, at, keep, id, original }` (`of` the
 * sentence cut, `keep` 'right' or null, `original` its metadata) and the sentences after them, in order. With
 * no sentences at all there is nothing to cut: `cuts` is empty and
 * `sentences` is the partition to make, the piece holding the segment's
 * text under the first id, or one sentence over the body when older text is
 * on both sides of the new text.
 */
export function newSegmentSentenceCuts({ sentences, words, body, segment, inserted, ids }) {
  const cps = Array.from(body ?? '');
  const length = cps.length;
  const fresh = !(sentences || []).length;
  if (fresh && !length) return { cuts: [], sentences: [] };
  let current = fresh
    ? [{ id: null, begin: 0, end: length }]
    : [...sentences].sort((a, b) => a.begin - b.begin);
  const made = new Set();
  const onlyNew = (a, z) => {
    for (let x = a; x < z; x++) {
      if ((x < inserted.begin || x >= inserted.end) && !isSpace(cps[x])) return false;
    }
    return true;
  };
  let after = segment.end;
  while (after < length && isSpace(cps[after])) after += 1;
  // Older text on both sides of the new text, in the sentence it lands in.
  const home = current.find((s) => s.begin <= segment.begin && segment.begin < s.end);
  const older = (a, z) => !onlyNew(a, z);
  if (home && older(home.begin, segment.begin) && older(after, home.end)) {
    return fresh
      ? { cuts: [], sentences: [{ id: ids[0], begin: 0, end: length }] }
      : { cuts: [], sentences: current };
  }
  const cuts = [];
  for (const at of [segment.begin, after]) {
    if (!(at > 0 && at < length)) continue;
    const { positions } = splitPointsFromSegments({
      sentences: current,
      words,
      alignments: [{ begin: at }],
      body,
    });
    if (!positions.length) continue;
    const hit = current.find((s) => s.begin < at && at < s.end);
    const id = fresh ? null : ids[cuts.length];
    const keep = !fresh && !made.has(hit.id) && onlyNew(hit.begin, at) ? 'right' : null;
    cuts.push({ of: hit.id, at, keep, id, original: hit.metadata ?? null });
    made.add(id);
    const left = { ...hit, end: at };
    const right = { ...hit, begin: at };
    if (keep) left.id = id;
    else right.id = id;
    current = current.flatMap((s) => (s === hit ? [left, right] : [s]));
  }
  if (!fresh) return { cuts, sentences: current };
  // A partition made whole: the piece holding the segment's text first.
  const own = current.findIndex((s) => s.begin <= segment.begin && segment.begin < s.end);
  const order = [own, ...current.keys()].filter((i, k, all) => all.indexOf(i) === k);
  const named = current.map((s) => ({ begin: s.begin, end: s.end }));
  order.forEach((i, k) => {
    named[i].id = ids[k];
  });
  return { cuts: [], sentences: named };
}

// The Split sentences at segments confirmation, for `n` breaks, `insideWord`
// segments left alone and the split's `loss` (`sentenceSplitLoss`).
export const segmentSplitDescription = (n, insideWord, loss) => {
  const lost = lossPhrase(loss);
  const crossing = (loss?.annotations || 0) + (loss?.links || 0);
  return [
    t(
      '{n, plural, one {# sentence break will be added where segments start.} other {# sentence breaks will be added where segments start.}}',
      { n },
    ),
    insideWord
      ? t(
          '{n, plural, one {# segment starts inside a word and is left alone.} other {# segments start inside a word and are left alone.}}',
          { n: insideWord },
        )
      : '',
    lost
      ? t(
          '{crossing, plural, one {{n, plural, one {Deletes {lost} that crosses the new break.} other {Deletes {lost} that crosses the new breaks.}}} other {{n, plural, one {Deletes {lost} that cross the new break.} other {Deletes {lost} that cross the new breaks.}}}}',
          { crossing, n, lost },
        )
      : '',
    mweSplitSentences(loss),
  ]
    .filter(Boolean)
    .join(' ');
};

// What a sentence split does to the MWEs it hides or shows in part, each
// kind `[key, n, plain, marked]`: the sentence, and the same with its count
// in <strong>, for tx().
const MWE_SPLIT = [
  [
    'hidden',
    'hiddenMwes',
    msg(
      '{n, plural, one {# multi-word expression will not be shown until the sentences are merged again.} other {# multi-word expressions will not be shown until the sentences are merged again.}}',
    ),
    msg(
      '{n, plural, one {<strong># multi-word expression</strong> will not be shown until the sentences are merged again.} other {<strong># multi-word expressions</strong> will not be shown until the sentences are merged again.}}',
    ),
  ],
  [
    'partial',
    'partialMwes',
    msg(
      '{n, plural, one {# multi-word expression will be shown only in part until the sentences are merged again.} other {# multi-word expressions will be shown only in part until the sentences are merged again.}}',
    ),
    msg(
      '{n, plural, one {<strong># multi-word expression</strong> will be shown only in part until the sentences are merged again.} other {<strong># multi-word expressions</strong> will be shown only in part until the sentences are merged again.}}',
    ),
  ],
];

/**
 * What a sentence split's confirmation says about the MWEs it hides or shows
 * in part (`sentenceSplitLoss`'s `hiddenMwes` and `partialMwes`): one
 * `{ key, n, message }` per kind that has any, `message` a whole sentence
 * with its count in `<strong>`, for `tx(message, { n, strong })`.
 */
export const mweSplitNotes = (loss = {}) =>
  MWE_SPLIT.filter(([, field]) => loss?.[field] > 0).map(([key, field, , marked]) => ({
    key,
    n: loss[field],
    message: marked,
  }));

/** What `mweSplitNotes` says, as plain sentences one after another, or '' for none. */
export const mweSplitSentences = (loss) =>
  MWE_SPLIT.filter(([, field]) => loss?.[field] > 0)
    .map(([, field, plain]) => t(plain, { n: loss[field] }))
    .join(' ');
