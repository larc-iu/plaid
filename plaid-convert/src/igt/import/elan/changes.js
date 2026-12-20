// What an ELAN import changes, summed by kind. Each warning the build makes
// (buildDocuments.js) carries a `change` among its values, unused by its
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
  TEXT_DIFFERS: 'textDiffers',
  NO_SENTENCES: 'noSentences',
  EMPTY_ANNOTATIONS: 'emptyAnnotations',
  UNDER_EMPTY: 'underEmpty',
  STRAY_ANNOTATIONS: 'strayAnnotations',
  // Values in no annotation of the tier above them, by midpoint (a point by
  // where it falls).
  NOT_HELD: 'notHeld',
  // Values of a tier kept whose sentence, word or morpheme is not imported
  // (RP32 M1).
  UNDER_NOT_IMPORTED: 'underNotImported',
  // Marks beside a value of a tier kept, in one sentence (RP25 M2).
  MARKS_BESIDE: 'marksBeside',
  // Values longer than core stores, not imported (RP36 H1).
  TOO_LONG: 'tooLong',
  // Values in no sentence, word or morpheme, over two or more, or only in
  // another speaker's (outcomes.js).
  NO_UNIT: 'noUnit',
  OVER: 'over',
  OTHER_SPEAKER: 'otherSpeaker',
  EMPTY_WORDS: 'emptyWords',
  SEVERAL_JOINED: 'severalJoined',
  ON_TWO_SENTENCES: 'onTwoSentences',
  FIELD_WINS: 'fieldWins',
  RESPELLED: 'respelled',
  ALIGNED_BY_POSITION: 'alignedByPosition',
  OVERLAPPING_TIMES: 'overlappingTimes',
  WORD_TIMES: 'wordTimes',
  MORPHEME_TIMES: 'morphemeTimes',
  BAD_TIMES: 'badTimes',
  PLACEHOLDER_TIMES: 'placeholderTimes',
  ANNOTATORS: 'annotators',
  // Notes: nothing of the files is dropped or altered.
  MARKS_ONLY: 'marksOnly',
  // A tier On the document: its values in one field, a line each.
  DOCUMENT_JOINED: 'documentJoined',
  WORDS_WITH_SPACES: 'wordsWithSpaces',
  NO_RECORDING: 'noRecording',
  RECORDINGS_NOT_CHOSEN: 'recordingsNotChosen',
  RECORDING_NOT_USED: 'recordingNotUsed',
});

const ORDER = Object.values(CHANGE);

/** The kinds that drop or alter nothing, said after the changes. */
export const NOTES = new Set([
  CHANGE.MARKS_ONLY,
  CHANGE.DOCUMENT_JOINED,
  CHANGE.WORDS_WITH_SPACES,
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
 * the names of the documents they are of, or a batch's with none, or
 * `{change}`, a change with no warning of its own), one for
 * each kind: `{kind, note, n, items}`, `n` the sum of the counts or null,
 * `items` `[{names, n, files}]`, one for each set of names, its count summed
 * and its files in order. A warning with no kind is its own entry, `{kind:
 * null, text}`, once for each text. Kinds in CHANGE order, notes last, then
 * the warnings with no kind. `fileOf` names a document's file, by the
 * document's name.
 */
export function changesOf(entries, fileOf = (name) => name) {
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
    const files = c.files ?? (documents ?? []).map(fileOf);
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

/**
 * The changes an ELAN build makes: the sentences whose text it writes from
 * their words (`build.textFrom`, by row, named by `labelOf(rowKey)`), the
 * batch's lines and the documents' losses, summed (changesOf), each
 * document named by its file.
 */
export function buildChanges(build, labelOf = (key) => key) {
  if (!build) return [];
  const files = new Map(build.documents.map((d) => [d.name, d.id]));
  const fromWords = Object.entries(build.textFrom ?? {}).flatMap(([key, e]) =>
    e.value === 'words' && e.fromWords
      ? [
          {
            change: {
              kind: CHANGE.TEXT_FROM_WORDS,
              n: e.fromWords,
              names: [labelOf(key)],
              files: e.files ?? [],
            },
          },
        ]
      : [],
  );
  // The values of every tier set to Leave out, by tier: nothing with text is
  // left out without a line.
  const leftOut = (build.stats?.skipped ?? []).map((x) => ({
    change: { kind: CHANGE.LEFT_OUT, n: x.values, names: [x.label], files: x.files ?? [] },
  }));
  return changesOf(
    [
      ...leftOut,
      ...fromWords,
      ...build.warnings.map((text) => ({ text, documents: null })),
      ...build.losses.map((l) => ({ text: l.text, documents: l.documents })),
    ],
    (name) => files.get(name) ?? name,
  );
}

// The change of each reason that loses a value (outcomes.js LOST).
const OF_REASON = {
  leftOut: CHANGE.LEFT_OUT,
  noUnit: CHANGE.NO_UNIT,
  over: CHANGE.OVER,
  otherSpeaker: CHANGE.OTHER_SPEAKER,
  tooLong: CHANGE.TOO_LONG,
};

/**
 * The changes an import from outcomes makes (writeDocuments.js
 * buildFromOutcomes), one for each kind (changesOf): the values not
 * imported by reason, the sentences made of their words, the times of words
 * and morphemes not kept and the values on the document, each summed over
 * the outcomes by tier name, then the build's own lines.
 */
export function importChanges(build) {
  if (!build) return [];
  const files = new Map(build.documents.map((d) => [d.name, d.id]));
  const entries = [];
  const add = (kind, n, name, list) => {
    if (n) entries.push({ change: { kind, n, names: [name], files: list } });
  };
  for (const [name, c] of countsOf(build.outcomes).byName) {
    for (const [why, kind] of Object.entries(OF_REASON))
      add(kind, c.why[why], name, c.whyFiles[why]);
    add(CHANGE.TEXT_FROM_WORDS, c.fromWords, name, c.files);
    add(CHANGE.WORD_TIMES, c.wordTimes, name, c.files);
    add(CHANGE.MORPHEME_TIMES, c.morphemeTimes, name, c.files);
    add(CHANGE.DOCUMENT_JOINED, c.to.document, name, c.files);
  }
  return changesOf(
    [
      ...entries,
      ...build.warnings.map((text) => ({ text, documents: null })),
      ...build.losses.map((l) => ({ text: l.text, documents: l.documents })),
    ],
    (name) => files.get(name) ?? name,
  );
}
