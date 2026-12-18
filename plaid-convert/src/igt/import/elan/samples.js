// Every tier of a batch in one view: for each row of the table (table.js),
// the files that have it and a stretch of the first of them where it has an
// annotation, which the import screen draws on the row's line. And the
// stretch the screen opens on before any row is pointed at.
//
// Pure, on the table and the files it read.

import { BECOMES, groupsOf, rowsOf } from './table.js';
import { tierIdsIn } from './schema.js';
import { firstWith, openingOf, sentencesOf, stretchOf } from './stretch.js';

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

/**
 * For each row of the table, by key: `{files, total, file, index,
 * sentence, stretch, tiers}`. `files` are the names of the files that have the row,
 * in the batch's order, `total` how many files the batch has. `file` is the
 * first of them where the row's tiers have an annotation with text, its
 * name, `sentence` the first of its sentences where they do (stretch.js
 * firstWith) and `index` its place among them, `stretch` that sentence's stretch and `tiers` the ids of the
 * row's tiers in that file. With no such annotation anywhere, `file` is the
 * first file that has the row, `index` is -1 and `sentence` and `stretch`
 * are null.
 */
export function rowSamples(t) {
  const sets = setsOf(t);
  const order = new Map((t.session.files ?? []).map((f, i) => [f.fileName, i]));
  const total = order.size;
  const views = new Map();
  const viewIn = (set, file) => {
    if (!views.has(file)) views.set(file, viewOf(file, set.rowsOf));
    return views.get(file);
  };
  const out = {};
  for (const r of rowsOf(t)) {
    const having = sets.filter((s) => s.rows.includes(r.key));
    const files = having
      .flatMap((s) => s.files)
      .sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
    let found = null;
    for (const name of files) {
      const set = having.find((s) => s.files.includes(name));
      const file = set.parsed.find((f) => f.fileName === name);
      if (!file) continue;
      const tiers = tierIdsIn(r.row, name);
      const { sentences } = viewIn(set, file);
      const i = firstWith(file, sentences, tiers);
      if (i < 0) continue;
      found = {
        file: name,
        index: i,
        sentence: sentences[i],
        stretch: stretchOf(file, sentences[i]),
        tiers,
      };
      break;
    }
    out[r.key] = found
      ? { files, total, ...found }
      : {
          files,
          total,
          file: files[0] ?? null,
          index: -1,
          sentence: null,
          stretch: null,
          tiers: files[0] ? tierIdsIn(r.row, files[0]) : [],
        };
  }
  return out;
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
  const { sentences, words } = viewOf(file, set.rowsOf);
  if (!sentences.length) return { file: file.fileName, index: -1, sentence: null };
  const index = openingOf(file, sentences, words);
  return { file: file.fileName, index, sentence: sentences[index] };
}
