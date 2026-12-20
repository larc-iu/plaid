// The files of an ELAN, TextGrid or subtitle import as plain data: reading
// them, their rows (compareSchemas), and what the rows build. What each row
// becomes is the table's (table.js), whose tableSession gives the session
// sessionBuild builds. Every step takes a session and returns a new one,
// never changing the one it was given.
//
//   let s = adoptBatch(emptySession(), parsed)
//   const build = sessionBuild(tableSession(t), { media })

import { readEaf } from './readEaf.js';
import { readTextGridFile } from './readTextGrid.js';
import { readSubtitles } from '../subtitles/readSubtitles.js';
import {
  compareSchemas,
  tierIdsIn,
  validateBatch,
  nodeLabel,
  ROLES,
  SCOPE_OF_ROLE,
} from './schema.js';
import { buildElanBatch, defaultFieldName } from './buildDocuments.js';
import { byCodePoint } from '../../view/order.js';
import { message } from '../../../messages.js';
import { nameKey } from '../../../ui/lib/nameKey.js';
import { readTextFile } from '../../../ui/lib/textFile.js';

/** The import record's kind for the ELAN, TextGrid and subtitle screen. Stored, not shown. */
export const ELAN_IMPORT_KIND = 'ELAN'; // i18n-ignore: stored

/** Whether each document records the name of its recording, until the person says otherwise. */
export const RECORD_MEDIA_NAME_BY_DEFAULT = true;

/** A new project's name until the person gives one. Stored, not shown. */
export const ELAN_PROJECT_NAME = 'ELAN corpus'; // i18n-ignore: a default project name, stored

// An annotation file: an .eaf, or a Praat TextGrid or subtitles, which
// readTextGrid and readSubtitles read into the same shape.
const ANNOTATION = /\.(eaf|textgrid|srt|vtt)$/i;
const TEXTGRID = /\.textgrid$/i;
const SUBTITLES = /\.(srt|vtt)$/i;

/**
 * Where a sentence tier's text comes from: its own values, or its words
 * joined as FLEx joins a phrase (buildDocuments.js rebuildFromWords).
 */
export const TEXT_FROM = Object.freeze({ TIER: 'tier', WORDS: 'words' });

/** Split a picked file list into the annotation files and everything else. */
export const partitionPicked = (fileList) => {
  const all = [...(fileList || [])];
  return {
    eafs: all.filter((f) => ANNOTATION.test(f.name)),
    media: all.filter((f) => !ANNOTATION.test(f.name)),
  };
};

/** Read one annotation file (a File) by its name: .eaf, .TextGrid, .srt or .vtt. */
export const readAnnotationFile = async (file) =>
  TEXTGRID.test(file.name)
    ? readTextGridFile(file)
    : SUBTITLES.test(file.name)
      ? readSubtitles(await readTextFile(file, file.name), file.name)
      : readEaf(await readTextFile(file, file.name), file.name);

/** Whether some row below the sentence row `node` is the words. */
const wordsBelow = (nodes, roles, node) => {
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  return nodes.some((n) => {
    if (roles[n.key] !== ROLES.WORD) return false;
    for (let up = byKey.get(n.parentKey); up; up = byKey.get(up.parentKey)) {
      if (up.key === node.key) return true;
    }
    return false;
  });
};

/**
 * A session with no files read. `fieldNames` names each row's field after
 * its tier, by row key.
 */
export const emptySession = () => ({ files: null, comparison: null, fieldNames: {} });

// The rows not chosen yet (tableSession's), which the import waits for.
const notChosenOf = (s) => s.notChosen ?? new Set();

// The batch's rows, each field named after its tier.
const withRows = (s, files) => {
  const comparison = compareSchemas(files);
  return {
    ...s,
    files,
    comparison,
    fieldNames: Object.fromEntries(comparison.nodes.map((n) => [n.key, defaultFieldName(n)])),
  };
};

/** Take a parsed batch. */
export const adoptBatch = (s, parsed) => withRows(s, parsed);

/** Drop one file from the batch: its rows are read again from what is left. */
export function removeFile(s, fileName) {
  const kept = (s.files || []).filter((f) => f.fileName !== fileName);
  return kept.length ? withRows(s, kept) : emptySession();
}

/**
 * What refuses the mapping as it stands (validateBatch), and the problems the
 * table found (tableSession's `problems`).
 */
export const sessionProblems = (s) =>
  s.comparison
    ? [
        ...validateBatch(s.comparison, s.roles, {
          notChosen: notChosenOf(s),
          fromWords: (key) => s.textFrom?.[key] === TEXT_FROM.WORDS,
        }),
        ...sharedFields(s),
        ...(s.problems ?? []),
      ]
    : [];

/**
 * sessionBuild of one file of the session alone, as a batch of it builds it:
 * the screen's preview, which a large batch would otherwise make wait for
 * every file. Null where the session does not have the file.
 */
export function sessionBuildFile(s, fileName, options) {
  const c = s.comparison;
  const group = c?.groups.find((g) => g.files.some((f) => f.fileName === fileName));
  if (!group) return null;
  const only = (files) => (files ?? []).filter((f) => f.fileName === fileName);
  return sessionBuild(
    {
      ...s,
      files: only(s.files),
      comparison: { ...c, files: only(c.files), groups: [{ ...group, files: only(group.files) }] },
    },
    options,
  );
}

/**
 * Two tiers of one layout read into one field of one level: the build keeps
 * a field's values by its name, so one tier's would replace the other's.
 * Per-speaker tiers of one row are one tier here and never meet themselves,
 * nor do tiers under two different sentence tiers (two speakers'), as a
 * sentence is of one of them, nor two rows of no speaker in common (DoReCo's
 * `orig@A` under `tx@A` and `orig@B` under `tx@B`).
 * Each problem's values carry `rows`, the row keys it names.
 */
function sharedFields(s) {
  const out = new Map();
  for (const group of s.comparison.groups) {
    const rowsOf = new Map();
    const byKey = new Map(group.nodes.map((n) => [n.key, n]));
    const sentencesOf = (node) => {
      for (let up = byKey.get(node.parentKey); up; up = byKey.get(up.parentKey)) {
        const row = group.rowOf.get(up.key);
        if (s.roles[row] === ROLES.UTTERANCE) return row;
      }
      return '';
    };
    for (const node of group.nodes) {
      const row = group.rowOf.get(node.key);
      const scope = SCOPE_OF_ROLE[s.roles[row]];
      if (!scope) continue;
      const name = nameKey(s.fieldNames?.[row] || defaultFieldName(node)).trim();
      const at = `${scope}\u0000${name}\u0000${sentencesOf(node)}`;
      if (!rowsOf.has(at)) rowsOf.set(at, new Map());
      const prev = rowsOf.get(at).get(row);
      rowsOf.get(at).set(row, {
        label: nodeLabel(node),
        speakers: [...(prev?.speakers ?? []), ...(node.participants ?? [])],
      });
    }
    const glosses = new Set(s.gloss ?? []);
    // Two rows meet where they share a speaker, or either has none.
    const meet = (a, b) =>
      !a.speakers.length || !b.speakers.length || a.speakers.some((x) => b.speakers.includes(x));
    for (const [at, all] of rowsOf) {
      const list = [...all];
      const rows = new Map(
        list
          .filter(([k, a]) => list.some(([j, b]) => j !== k && meet(a, b)))
          .map(([k, a]) => [k, a.label]),
      );
      if (rows.size < 2) continue;
      const values = {
        tiers: [...rows.values()].join(', '),
        field: at.split('\u0000')[1],
        // The rows it is about, for the step that made it to say so.
        rows: [...rows.keys()],
      };
      // Rows set to Glosses have no field to choose: one of them may stay.
      const p = [...rows.keys()].every((k) => glosses.has(k))
        ? message('{tiers}: set only one of these tiers to Glosses.', values)
        : message('{tiers}: one field, “{field}”. Give all but one another field.', values);
      out.set(JSON.stringify(p), p);
    }
  }
  return [...out.values()];
}

/**
 * The batch the import would write, or null while the mapping is refused.
 * `media` is matchMediaFiles over the session's files. Rows not chosen are
 * built as left out, and not counted as such (notChosenOf). Throws what
 * buildElanBatch throws.
 *
 * Where some tier is the words, each sentence tier's text is its own, from
 * the words only in a file where its annotations are all blank, unless
 * `textFrom` chooses for the row. The build says what it took in `textFrom`,
 * by row key, `{value, suggested, chosen, sentences, fromWords,
 * files}`: `suggested` is the fixed rule's, `fromWords` of the row's
 * `sentences` take their text from the words, which with "Text from this
 * tier" are those of the documents where the words are not all found in the
 * tier's text. A sentence tier always keeps its own values as a sentence
 * field, named by its `fieldNames` entry, when its text is from the words. One entry for each sentence row with a row of words below
 * it, none where there is none.
 *
 * @param options.recordMediaName  write the recording's name the file gives
 *   into each document's metadata.
 * @param options.keepProperties  keep the files' HEADER properties as
 *   document fields (buildDocuments.js headerPropertiesOf).
 * @param options.ignoredTokens  the stored ignored-tokens rule of the project
 *   the documents go into, which makes the words of an utterance no tier
 *   divides. Left out, the rule a new project starts with.
 */
export function sessionBuild(
  s,
  {
    media,
    recordMediaName = RECORD_MEDIA_NAME_BY_DEFAULT,
    keepProperties = true,
    ignoredTokens = undefined,
  },
) {
  if (!s.files || !s.comparison || sessionProblems(s).length) return null;
  const options = {
    fieldNames: s.fieldNames,
    mediaByFile: media.byFile,
    mediaTracks: media.tracks,
    recordMediaName,
    keepProperties,
    ignoredTokens,
    notChosen: notChosenOf(s),
  };
  const rows = s.comparison.nodes;
  const sentences = rows.filter(
    (n) => s.roles[n.key] === ROLES.UTTERANCE && wordsBelow(rows, s.roles, n),
  );
  if (!sentences.length) {
    return withTimesOut(s, { ...buildElanBatch(s.comparison, s.roles, options), textFrom: {} });
  }
  const chosen = s.textFrom ?? {};
  const blankIn = (n, fileName) => {
    const file = s.files.find((f) => f.fileName === fileName);
    const tiers = new Set(tierIdsIn(n, fileName));
    const anns = (file?.tiers ?? []).filter((x) => tiers.has(x.id)).flatMap((x) => x.annotations);
    return anns.length > 0 && anns.every((a) => !String(a.value ?? '').trim());
  };
  const textFrom = Object.fromEntries(
    sentences.map((n) => {
      const suggested =
        n.files.length && n.files.every((f) => blankIn(n, f)) ? TEXT_FROM.WORDS : TEXT_FROM.TIER;
      const isChosen = Object.hasOwn(chosen, n.key);
      const value = isChosen ? chosen[n.key] : suggested;
      return [n.key, { value, suggested, chosen: isChosen }];
    }),
  );
  // A row a person chose for takes the choice in every file. Otherwise each
  // file whose annotations of the row are all blank takes its words.
  const fromWords = Object.keys(textFrom).filter(
    (k) => textFrom[k].chosen && textFrom[k].value === TEXT_FROM.WORDS,
  );
  const fromWordsIn = sentences
    .filter((n) => !textFrom[n.key].chosen)
    .flatMap((n) => n.files.filter((f) => blankIn(n, f)).map((f) => `${f}\u0000${n.key}`));
  const build = buildElanBatch(s.comparison, s.roles, {
    ...options,
    textFromWords: fromWords,
    textFromWordsIn: fromWordsIn,
  });
  // What the build did, whatever the choice: how many of the tier's
  // sentences take their text from the words (all, with "Text from the
  // words", those of the documents where the words are not in the text, with
  // "Text from this tier if it holds the words").
  for (const [key, entry] of Object.entries(textFrom)) {
    const source = build.stats.textSource[key] ?? { sentences: 0, fromWords: 0, files: [] };
    entry.sentences = source.sentences;
    entry.fromWords = source.fromWords;
    entry.differs = source.differs ?? 0;
    entry.first = source.first ?? null;
    entry.files = source.files;
  }
  return withTimesOut(s, { ...build, textFrom });
}

/**
 * A build with the tiers a setting by times left out (table.js timesPlan,
 * the session's `timesOut`) counted among the tiers left out, each by its own
 * name, which says which of the row's tiers it is.
 */
function withTimesOut(s, build) {
  if (!build || !s.timesOut?.length) return build;
  const byLabel = new Map((build.stats.skipped ?? []).map((x) => [x.label, { ...x }]));
  const order = new Map((s.files ?? []).map((f, i) => [f.fileName, i]));
  for (const x of s.timesOut) {
    if (!x.values) continue;
    const prev = byLabel.get(x.id) ?? { label: x.id, values: 0, tiers: [], files: [] };
    byLabel.set(x.id, {
      ...prev,
      values: prev.values + x.values,
      tiers: [...new Set([...prev.tiers, x.id])].sort(byCodePoint),
      files: [...new Set([...prev.files, x.file])].sort((a, b) => order.get(a) - order.get(b)),
    });
  }
  const skipped = [...byLabel.values()].sort((a, b) => b.values - a.values);
  return { ...build, stats: { ...build.stats, skipped } };
}
