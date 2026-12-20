// Every tier of a batch in one view: for each row of the table (table.js),
// the files that have it and a stretch of the first of them where it has an
// annotation, which the import screen draws on the row's line. And the
// stretch the screen opens on before any row is pointed at.
//
// Pure, on the table and the files it read.

import { BECOMES, groupsOf, LEFT_OUT, rowsOf } from './table.js';
import { tierIdsIn } from './schema.js';
import { firstWith, openingOf, openings, sentencesOf, stretchOf } from './stretch.js';

// The sentences of a file as its set of files shows them, as In Plaid
// draws them: the tiers set to Sentences, else the top tiers. Which of them
// is a file's opening is decided from the tiers alone (stretch.js).
function viewOf(file, rows) {
  const idsOf = (pred) => rows.filter(pred).flatMap((r) => tierIdsIn(r.row, file.fileName));
  const sentenceTiers = idsOf((r) => r.becomes === BECOMES.SENTENCES);
  const shown = sentenceTiers.length ? sentenceTiers : idsOf((r) => !r.parentKey);
  return { sentences: sentencesOf(file, shown) };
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
  const { sentences } = viewOf(file, set.rowsOf);
  if (!sentences.length) return null;
  const index = openingOf(file, sentences);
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
 * the row with a value, else the first that has it. Each set is shown at one stretch, the opening of its first file
 * (batchOpening's rule), so a row and the rows under it line up. Where the
 * row's tiers have no annotation with text in that stretch, the example is
 * the row's first annotation in that set in a sentence a file could open on
 * (stretch.js openings), its files in order, else its first annotation in
 * that set at all. `file` is the file's name, `index` the sentence's place among
 * its sentences, `stretch` that sentence's stretch and `tiers` the ids of
 * the row's tiers in that file. With no annotation in that set, `file` is
 * the set's first file, `index` is -1 and `sentence` and `stretch` are null.
 * `elsewhere` is true where the example is from another file than its top
 * tier's.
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
    // From the first set whose files give the row a value, so a tier empty
    // in one file and filled in another is never shown as empty (RP32 M2).
    let sample = having.length ? null : none(null, []);
    for (const set of having) {
      const x = sampleIn(set, r, openingOfSet(set));
      sample ??= x;
      if (x.stretch) {
        sample = x;
        break;
      }
    }
    out[r.key] = { files, total, ...sample };
  }
  // A row whose example is from another file than its top tier's says so
  // (`elsewhere`), as its section then mixes two files' sentences.
  const byKey = new Map(rowsOf(t).map((r) => [r.key, r]));
  for (const r of rowsOf(t)) {
    let top = r;
    while (top.parentKey && byKey.has(top.parentKey)) top = byKey.get(top.parentKey);
    const mine = out[r.key];
    const theirs = out[top.key];
    mine.elsewhere = top !== r && !!mine.stretch && !!theirs?.stretch && mine.file !== theirs.file;
  }
  return out;
}

const none = (file, tiers) => ({ file, index: -1, sentence: null, stretch: null, tiers });

// A row's example in one set of files: at the set's opening if the row has
// text there, else at its first annotation in a sentence a file could open
// on (stretch.js openings), its files in order, else at its first annotation
// at all. So a pause is an example only of a row with nothing else. An
// annotation with text that no sentence's stretch holds is shown alone, so
// a row is shown with none only where its tiers have no text at all.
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
      const { sentences } = viewOf(file, set.rowsOf);
      const only = pass === 'opening' ? openings(file, sentences) : null;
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
  for (const file of set.parsed) {
    const tiers = tierIdsIn(r.row, file.fileName);
    for (const tier of file.tiers) {
      if (!tiers.includes(tier.id)) continue;
      const a = tier.annotations.find((x) => String(x.value ?? '').trim());
      if (!a) continue;
      const alone = { id: a.id, value: String(a.value), from: 0, to: 1 };
      return {
        file: file.fileName,
        index: -1,
        sentence: null,
        stretch: { begin: null, end: null, tiers: { [tier.id]: [alone] } },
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

/** The most rows the Overview shows with every section open at first. */
export const OVERVIEW_OPEN_ROWS = 25;

/**
 * Whether a row folds into "left out": the fixed rules leave it out and it
 * is still set so, with no problem to fix (`problems`, its blocking ones). A
 * row set to anything else, or with a problem, is shown in place.
 */
export const foldedOut = (row, problems = []) =>
  row.preset === BECOMES.OUT &&
  row.becomes === BECOMES.OUT &&
  problems.length === 0 &&
  // A tier a pick can still make the sentences stays in sight (rule E),
  // unless it holds nothing.
  (row.why === LEFT_OUT.EMPTY || !row.choices?.includes(BECOMES.SENTENCES)) &&
  // A tier above the sentences stays at the head of its tree.
  row.why !== LEFT_OUT.ABOVE;

/**
 * The Overview's sections: one for each top tier, with every row under it,
 * in tree order, `[{key, label, rows}]`, `key` and `label` the top tier's.
 * Only the rows not folded into "left out" (foldedOut, `problemsOf(key)`
 * a row's blocking problems). `rows` are rowsOf's, all of them. In a
 * section the rows of `first` (keys: those not chosen when the screen
 * opened) come first, each part in tree order, so a row stays in its place
 * once chosen.
 */
export function overviewSections(rows, problemsOf = () => [], first = null) {
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const topOf = (r) => {
    let at = r;
    while (at.parentKey && byKey.has(at.parentKey)) at = byKey.get(at.parentKey);
    return at;
  };
  const out = [];
  const at = new Map();
  for (const r of rows) {
    if (foldedOut(r, problemsOf(r.key))) continue;
    const top = topOf(r);
    if (!at.has(top.key)) {
      at.set(top.key, { key: top.key, label: top.label, rows: [] });
      out.push(at.get(top.key));
    }
    at.get(top.key).rows.push(r);
  }
  // Sections of one name, their top tiers of different types, each say
  // their type, so that they can be told apart (RP12 F9).
  const named = new Map();
  for (const s of out) named.set(s.label, (named.get(s.label) ?? 0) + 1);
  for (const s of out) {
    if (named.get(s.label) > 1) s.type = byKey.get(s.key)?.row?.typeRef ?? null;
  }
  if (first?.size) {
    for (const s of out) {
      s.rows = [
        ...s.rows.filter((r) => first.has(r.key)),
        ...s.rows.filter((r) => !first.has(r.key)),
      ];
    }
  }
  return out;
}

/**
 * The sections open when the Overview is first shown, by key: all of them
 * where they hold OVERVIEW_OPEN_ROWS rows or fewer in all, else only the one
 * whose top tier is in the most files, of those the one of the most rows,
 * the first of those on a tie. None where that one alone holds more than
 * OVERVIEW_OPEN_ROWS rows: a long section opens when the person opens it.
 * `filesOf(key)` is how many files have a row.
 */
export function openAtFirst(sections, filesOf) {
  const rows = sections.reduce((n, s) => n + s.rows.length, 0);
  // One section is all there is: it is open, however long (RP10 F8).
  if (rows <= OVERVIEW_OPEN_ROWS || sections.length === 1) {
    return new Set(sections.map((s) => s.key));
  }
  let best = null;
  for (const s of sections) {
    const more = best ? filesOf(s.key) - filesOf(best.key) : 1;
    if (more > 0 || (more === 0 && s.rows.length > best.rows.length)) best = s;
  }
  return new Set(best && best.rows.length <= OVERVIEW_OPEN_ROWS ? [best.key] : []);
}
