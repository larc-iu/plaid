// What an ELAN import changes, summed by kind. Each warning the build makes
// (writeDocuments.js) carries a `change` among its values, unused by its
// words: its kind, a count, the names it
// concerns (tiers, annotators or recordings) and, for a batch's own lines,
// its files. changesOf sums those over the tiers and files, one entry for
// each kind, so that a batch of many files says each kind of change once.
//
// Pure. The kinds are codes, never read from a warning's words.

import { message } from '../../../messages.js';
import { countsOf } from './counts.js';

// The screen says the limit a value too long went past (CHANGE.TOO_LONG).
export { METADATA_STRING_LENGTH } from '../coreLimits.js';

/** The kinds of change, in the order they are said. */
export const CHANGE = Object.freeze({
  LEFT_OUT: 'leftOut',
  TEXT_FROM_WORDS: 'textFromWords',
  NO_SENTENCES: 'noSentences',
  // Values longer than core stores, not imported (RP36 H1).
  TOO_LONG: 'tooLong',
  // Morpheme Type values that are not a type (outcomes.js).
  NOT_A_TYPE: 'notAType',
  // Values in no sentence, word or morpheme, over two or more, or only in
  // another speaker's (outcomes.js).
  NO_UNIT: 'noUnit',
  OVER: 'over',
  OTHER_SPEAKER: 'otherSpeaker',
  OVERLAPPING_TIMES: 'overlappingTimes',
  // Sentences that divide one timed annotation, none with times of its own.
  SHARED_TIMES: 'sharedTimes',
  // Times of words not kept, by reason (writeDocuments.js keepWordTimes).
  WORD_TIMES_REVERSED: 'wordTimesReversed',
  WORD_TIMES_UNTIMED: 'wordTimesUntimed',
  WORD_TIMES_OUTSIDE: 'wordTimesOutside',
  WORD_TIMES_OVERLAP: 'wordTimesOverlap',
  WORD_TIMES_NO_WORD: 'wordTimesNoWord',
  MORPHEME_TIMES: 'morphemeTimes',
  BAD_TIMES: 'badTimes',
  PLACEHOLDER_TIMES: 'placeholderTimes',
  ANNOTATORS: 'annotators',
  // Times of words kept.
  WORD_TIMES: 'wordTimes',
  // A tier set to Document Field: its values in one field, a line each.
  DOCUMENT_JOINED: 'documentJoined',
  NO_RECORDING: 'noRecording',
  RECORDINGS_NOT_CHOSEN: 'recordingsNotChosen',
  RECORDING_NOT_USED: 'recordingNotUsed',
});

const ORDER = Object.values(CHANGE);

/** The kinds that drop or alter nothing, said after the changes. */
export const NOTES = new Set([
  CHANGE.WORD_TIMES,
  CHANGE.DOCUMENT_JOINED,
  CHANGE.NO_RECORDING,
  CHANGE.RECORDINGS_NOT_CHOSEN,
  CHANGE.RECORDING_NOT_USED,
]);

/**
 * `text` (a message) marked as a change of `kind`: `n` how many of it, or
 * null where there is nothing to count, `names` the tiers (or annotators,
 * or recordings) it concerns, `files` the files of a batch's own line.
 */
export function change(text, kind, { n = null, names = [], files = null } = {}) {
  return message(text.message, { ...text.values, change: { kind, n, names, files } });
}

/**
 * The changes in `entries` (`{text, documents}`, a document's warnings with
 * the names of the documents they are of, or of their files, or a batch's
 * with none, or `{change}`, a change with no warning of its own), one for
 * each kind: `{kind, note, n, items}`, `n` the sum of the counts or null,
 * `items` `[{names, n, files}]`, one for each set of names, its count summed
 * and its files in order. A warning with no kind is its own entry, `{kind:
 * null, text}`, once for each text. Kinds in CHANGE order, notes last, then
 * the warnings with no kind.
 */
export function changesOf(entries) {
  const byKind = new Map();
  const plain = new Map();
  for (const { text = null, change: own = null, documents = null } of entries) {
    const c = own ?? (typeof text === 'object' ? text?.values?.change : null);
    if (!c) {
      const key = JSON.stringify(text);
      if (!plain.has(key)) plain.set(key, { kind: null, note: false, n: null, items: [], text });
      continue;
    }
    const kind = byKind.get(c.kind) ?? {
      kind: c.kind,
      note: NOTES.has(c.kind),
      n: null,
      items: [],
    };
    byKind.set(c.kind, kind);
    if (c.n != null) kind.n = (kind.n ?? 0) + c.n;
    const files = c.files ?? documents ?? [];
    const key = JSON.stringify(c.names);
    let item = kind.items.find((x) => JSON.stringify(x.names) === key);
    if (!item) {
      item = { names: c.names, n: null, files: [] };
      kind.items.push(item);
    }
    if (c.n != null) item.n = (item.n ?? 0) + c.n;
    for (const f of files) if (!item.files.includes(f)) item.files.push(f);
  }
  const rank = (k) => ORDER.indexOf(k.kind) + (k.note ? ORDER.length : 0);
  return [...[...byKind.values()].sort((a, b) => rank(a) - rank(b)), ...plain.values()];
}

// The change of each reason that loses a value (outcomes.js LOST).
const OF_REASON = {
  leftOut: CHANGE.LEFT_OUT,
  noUnit: CHANGE.NO_UNIT,
  over: CHANGE.OVER,
  otherSpeaker: CHANGE.OTHER_SPEAKER,
  tooLong: CHANGE.TOO_LONG,
  notAType: CHANGE.NOT_A_TYPE,
};

/**
 * The changes an import from outcomes makes (writeDocuments.js
 * buildFromOutcomes), one for each kind (changesOf): the values not
 * imported by reason, the sentences made of their words, the times of
 * morphemes not kept and the values on the document, each summed over the
 * outcomes by tier key, then the times of words kept and the build's own
 * lines.
 */
export function importChanges(build) {
  if (!build) return [];
  const entries = [];
  const add = (kind, n, key, list) => {
    if (n) entries.push({ change: { kind, n, names: [key], files: list } });
  };
  for (const [key, c] of countsOf(build.outcomes).byKey) {
    for (const [why, kind] of Object.entries(OF_REASON))
      add(kind, c.why[why], key, c.whyFiles[why]);
    add(CHANGE.TEXT_FROM_WORDS, c.fromWords, key, c.kindFiles.fromWords);
    add(CHANGE.TOO_LONG, c.linesTooLong, key, c.kindFiles.linesTooLong);
    add(CHANGE.MORPHEME_TIMES, c.morphemeTimes, key, c.kindFiles.morphemeTimes);
    add(CHANGE.DOCUMENT_JOINED, c.to.document, key, c.kindFiles.document);
  }
  for (const doc of build.documents)
    for (const { key, n } of doc.wordTimes) add(CHANGE.WORD_TIMES, n, key, [doc.id]);
  return changesOf([
    ...entries,
    ...build.warnings.map((text) => ({ text, documents: null })),
    ...build.losses.map((l) => ({ text: l.text, documents: l.files })),
  ]);
}
