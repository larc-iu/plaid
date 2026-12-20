// Every number an import gives, as a sum over its outcomes (outcomes.js).
// Nothing here decides where a value goes. Pure.

import { LOST } from './outcomes.js';
import { BECOMES as B, tierName } from './settings.js';
import { message } from '../../../messages.js';

const tallyOf = () => ({ annotations: 0, imported: 0, lost: 0, to: {}, why: {}, files: [] });

const count = (t, o) => {
  t.annotations += 1;
  if (o.to) {
    t.imported += 1;
    t.to[o.to] = (t.to[o.to] ?? 0) + 1;
  } else {
    t.why[o.why] = (t.why[o.why] ?? 0) + 1;
    if (LOST.has(o.why)) t.lost += 1;
  }
  if (!t.files.includes(o.file)) t.files.push(o.file);
};

/**
 * The outcomes summed: in all, by tier name and by file, each a tally
 * `{annotations, imported, lost, to: {destination: n}, why: {reason: n},
 * files}`, `files` the names of the files it has outcomes in, in order.
 */
export function countsOf(outcomes) {
  const all = tallyOf();
  const byName = new Map();
  const byFile = new Map();
  for (const o of outcomes) {
    count(all, o);
    for (const [map, key] of [
      [byName, o.name],
      [byFile, o.file],
    ]) {
      if (!map.has(key)) map.set(key, tallyOf());
      count(map.get(key), o);
    }
  }
  return { all, byName, byFile };
}

/**
 * The names of the files of `files` none of whose tiers is set to Sentences,
 * the one thing that refuses an import.
 */
export const filesWithoutSentences = (files, settings) =>
  files
    .filter((f) => !f.tiers.some((t) => settings.get(tierName(t).name)?.becomes === B.SENTENCES))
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
