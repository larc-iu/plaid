// Every tier of a batch in one view: for each row of the table (table.js),
// the files that have it and a stretch of the first of them where it has an
// annotation, which the import screen draws on the row's line. And the
// stretch the screen opens on before any row is pointed at.
//
// Pure, on the table and the files it read.

import { BECOMES, groupsOf, rowsOf } from './table.js';
import { tierIdsIn } from './schema.js';
import { firstWith, openingOf, openings, sentencesOf, stretchOf } from './stretch.js';

// The sentences of a file as its set of files shows them: the tiers set to
// Sentences, else the top tiers. And the tiers set to Words.
function viewOf(file, rows) {
  const idsOf = (pred) => rows.filter(pred).flatMap((r) => tierIdsIn(r.row, file.fileName));
  const sentenceTiers = idsOf((r) => r.becomes === BECOMES.SENTENCES);
  const shown = sentenceTiers.length ? sentenceTiers : idsOf((r) => !r.parentKey);
  return {
    sentences: sentencesOf(file, shown),
    words: idsOf((r) => r.becomes === BECOMES.WORDS),
  };
}

// Each set of files with its rows, as table rows, and its parsed files.
function setsOf(t) {
  const byName = new Map((t.session.files ?? []).map((f) => [f.fileName, f]));
  const rows = rowsOf(t);
  return groupsOf(t).map((g) => {
    const mine = new Set(g.rows);
    return {
      ...g,
      rowsOf: rows.filter((r) => mine.has(r.key)),
      parsed: g.files.map((name) => byName.get(name)).filter(Boolean),
    };
  });
}

// The one stretch a set of files is shown at: the opening sentence of its
// first file, `{file, index, sentence}` with the parsed file, or null for a
// set with no parsed file or no sentences.
function openingIn(set) {
  const file = set.parsed[0];
  if (!file) return null;
  const { sentences, words } = viewOf(file, set.rowsOf);
  if (!sentences.length) return null;
  const index = openingOf(file, sentences, words);
  return { file, sentences, index, sentence: sentences[index] };
}

const hasText = (stretch, tiers) =>
  tiers.some((id) => (stretch.tiers[id] ?? []).some((a) => a.value.trim()));

/**
 * For each row of the table, by key: `{files, total, file, index,
 * sentence, stretch, tiers}`. `files` are the names of the files that have
 * the row, in the batch's order, `total` how many files the batch has.
 *
 * The example comes from the first set of files, largest first, that has
 * the row. Each set is shown at one stretch, the opening of its first file
 * (batchOpening's rule), so a row and the rows under it line up. Where the
 * row's tiers have no annotation with text in that stretch, the example is
 * the row's first annotation in that set in a sentence a file could open on
 * (stretch.js openings), its files in order, else its first annotation in
 * that set at all. `file` is the file's name, `index` the sentence's place among
 * its sentences, `stretch` that sentence's stretch and `tiers` the ids of
 * the row's tiers in that file. With no annotation in that set, `file` is
 * the set's first file, `index` is -1 and `sentence` and `stretch` are null.
 */
export function rowSamples(t) {
  const sets = setsOf(t);
  const order = new Map((t.session.files ?? []).map((f, i) => [f.fileName, i]));
  const total = order.size;
  const openings = new Map();
  const openingOfSet = (set) => {
    if (!openings.has(set.id)) openings.set(set.id, openingIn(set));
    return openings.get(set.id);
  };
  const out = {};
  for (const r of rowsOf(t)) {
    const having = sets.filter((s) => s.rows.includes(r.key));
    const files = having
      .flatMap((s) => s.files)
      .sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
    const set = having[0];
    out[r.key] = { files, total, ...(set ? sampleIn(set, r, openingOfSet(set)) : none(null, [])) };
  }
  return out;
}

const none = (file, tiers) => ({ file, index: -1, sentence: null, stretch: null, tiers });

// A row's example in one set of files: at the set's opening if the row has
// text there, else at its first annotation in a sentence a file could open
// on (stretch.js openings), its files in order, else at its first annotation
// at all. So a pause is an example only of a row with nothing else.
function sampleIn(set, r, opening) {
  if (opening) {
    const name = opening.file.fileName;
    const tiers = tierIdsIn(r.row, name);
    const stretch = stretchOf(opening.file, opening.sentence);
    if (hasText(stretch, tiers)) {
      return { file: name, index: opening.index, sentence: opening.sentence, stretch, tiers };
    }
  }
  for (const pass of ['opening', 'any']) {
    for (const file of set.parsed) {
      const tiers = tierIdsIn(r.row, file.fileName);
      const { sentences, words } = viewOf(file, set.rowsOf);
      const only = pass === 'opening' ? openings(file, sentences, words) : null;
      const i = firstWith(file, sentences, tiers, only);
      if (i < 0) continue;
      return {
        file: file.fileName,
        index: i,
        sentence: sentences[i],
        stretch: stretchOf(file, sentences[i]),
        tiers,
      };
    }
  }
  const first = set.files[0] ?? null;
  return none(first, first ? tierIdsIn(r.row, first) : []);
}

/**
 * The stretch a batch opens on: the opening sentence (stretch.js openingOf)
 * of the first file of the largest set of files, `{file, index,
 * sentence}`, the file by name. Null for a table with no files.
 */
export function batchOpening(t) {
  const [set] = setsOf(t);
  const file = set?.parsed[0];
  if (!file) return null;
  const opening = openingIn(set);
  if (!opening) return { file: file.fileName, index: -1, sentence: null };
  return { file: file.fileName, index: opening.index, sentence: opening.sentence };
}
