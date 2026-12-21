// Every number an import gives, as a sum over its outcomes (outcomes.js).
// Nothing here decides where a value goes. Pure.

import { LOST } from './outcomes.js';
import { BECOMES as B, tierKeys } from './settings.js';
import { message } from '../../../messages.js';

const tallyOf = () => ({
  annotations: 0,
  imported: 0,
  lost: 0,
  to: {},
  why: {},
  files: [],
  whyFiles: {},
  first: {},
  fromWords: 0,
  firstFromWords: null,
  linesTooLong: 0,
  wordTimes: 0,
  kindFiles: {},
  morphemeTimes: 0,
  joined: 0,
  joinedInto: new Set(),
  firstJoined: null,
});

const addFile = (list, file) => {
  if (!list.includes(file)) list.push(file);
};

const count = (t, o) => {
  t.annotations += 1;
  // The files that have each of these counts (M36).
  const has = (kind) => addFile((t.kindFiles[kind] ??= []), o.file);
  if (o.to) {
    t.imported += 1;
    t.to[o.to] = (t.to[o.to] ?? 0) + 1;
    if (o.to === 'document') has('document');
    if (o.kept) {
      t.fromWords += 1;
      t.firstFromWords ??= o;
      has('fromWords');
    }
    if (o.lineTooLong) {
      t.linesTooLong += 1;
      has('linesTooLong');
    }
    if (o.ownTimes && o.to === 'word') {
      t.wordTimes += 1;
      has('wordTimes');
    }
    if (o.ownTimes && o.to === 'morpheme') {
      t.morphemeTimes += 1;
      has('morphemeTimes');
    }
    if (o.unit && o.joined > 1) {
      t.joined += 1;
      t.joinedInto.add(`${o.file}\u0000${o.to}\u0000${o.unit}\u0000${o.field}`);
      t.firstJoined ??= o;
    }
  } else {
    t.why[o.why] = (t.why[o.why] ?? 0) + 1;
    if (LOST.has(o.why)) t.lost += 1;
    addFile((t.whyFiles[o.why] ??= []), o.file);
    t.first[o.why] ??= o;
  }
  addFile(t.files, o.file);
};

/**
 * The outcomes summed: in all, by tier key (settings.js tierKeys) and by file, each a tally
 * `{annotations, imported, lost, to: {destination: n}, why: {reason: n},
 * files, whyFiles, first, fromWords, firstFromWords, wordTimes,
 * morphemeTimes}`: `files` the names of the files it has outcomes in, in
 * order, `whyFiles` those of each reason, `kindFiles` those of each of
 * fromWords, linesTooLong, wordTimes, morphemeTimes and document, `first` the first outcome of each
 * reason, `fromWords` the sentences made of their words with their own line
 * kept in a field (the first of them `firstFromWords`), `linesTooLong`
 * those whose line is too long to keep, the times of words and morphemes not kept, and
 * `joined` the values joined with another in one field of one unit,
 * `joinedInto` those fields (the first such value `firstJoined`).
 */
export function countsOf(outcomes) {
  const all = tallyOf();
  const byKey = new Map();
  const byFile = new Map();
  for (const o of outcomes) {
    count(all, o);
    for (const [map, key] of [
      [byKey, o.key],
      [byFile, o.file],
    ]) {
      if (!map.has(key)) map.set(key, tallyOf());
      count(map.get(key), o);
    }
  }
  return { all, byKey, byFile };
}

/** The reasons a row says, in this order: every reason a set row can have. */
export const ROW_REASONS = Object.freeze([
  'noUnit',
  'over',
  'otherSpeaker',
  'tooLong',
  'notAType',
  'sameAsWord',
]);

/**
 * What a row says, from its tally and its setting: `values` its values with
 * text, and for a row set to import something `imported` and, for each
 * reason of ROW_REASONS it has, `{why, n, files, first}`. `values` is
 * `imported` plus every `n`, always: blanks are no values, and a row set
 * to Leave out or not chosen says only how many it leaves or has.
 */
export function rowLine(tally, setting) {
  const values = tally.annotations - (tally.why.empty ?? 0);
  if (!setting || setting.becomes === B.OUT) return { values, imported: null, notImported: [] };
  return {
    values,
    imported: tally.imported,
    notImported: ROW_REASONS.filter((why) => tally.why[why]).map((why) => ({
      why,
      n: tally.why[why],
      files: tally.whyFiles[why],
      first: tally.first[why],
    })),
  };
}

/**
 * The names of the files of `files` none of whose tiers is set to Sentences,
 * the one thing that refuses an import.
 */
export const filesWithoutSentences = (files, settings) =>
  files
    .filter(
      (f) => ![...tierKeys(f).values()].some((key) => settings.get(key)?.becomes === B.SENTENCES),
    )
    .map((f) => f.fileName);

// At most this many file names in a line, then how many more.
const FILES_NAMED = 5;

/** Files by name, the first FILES_NAMED of them and how many more. */
export const namedFiles = (names) =>
  names.length > FILES_NAMED
    ? message('{files} and {n} more', {
        files: names.slice(0, FILES_NAMED).join(', '),
        n: names.length - FILES_NAMED,
      })
    : names.join(', ');
