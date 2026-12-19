// The review of an ELAN, TextGrid or subtitle import as plain data: reading
// the files, what the files' structure sets each tier to (presetRoles), the
// near misses a person decides, and what each choice does to the rest. `useElanBatch` holds
// one of these in React state for the two import screens, and the converter
// runs the same functions with no React. Every step takes a session and
// returns a new one, never changing the one it was given.
//
//   let s = adoptBatch(emptySession(), parsed)
//   s = setRole(s, key, ROLES.UTTERANCE)
//   const build = sessionBuild(s, { media: matchMediaFiles(s.files, recordings) })

import { readEaf } from './readEaf.js';
import { readTextGridFile, preferTiers } from './readTextGrid.js';
import { readSubtitles } from '../subtitles/readSubtitles.js';
import {
  canonicalOf,
  compareSchemas,
  refOf,
  nearMissesUnder,
  tierIdsIn,
  validateBatch,
  nodeLabel,
  ROLES,
  SCOPE_OF_ROLE,
  anchorOf,
} from './schema.js';
import { buildElanBatch, defaultFieldName } from './buildDocuments.js';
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

/**
 * One entry per node in a field role, and one per sentence row, which keeps
 * its values as a field when its text is from the words, each named after
 * its tier.
 */
export const fieldTierEntries = (nodes, roles) =>
  nodes
    .map((node) => ({
      key: node.key,
      name: defaultFieldName(node),
      scope:
        SCOPE_OF_ROLE[roles[node.key]] ??
        (roles[node.key] === ROLES.UTTERANCE ? 'Sentence' : undefined),
    }))
    .filter((e) => e.scope);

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
 * A session with no files read. `roles` and `fieldNames` are by row key,
 * `rolesChosen` and `namesChosen` the row keys whose role or field name a
 * person chose, `nearMissChoices` the decision for each near-miss group by
 * its fold ('separate', or the name both are merged as). A row whose role is
 * null is not chosen yet (notChosenOf). `textFrom` holds, by row key, where a
 * person chose a sentence tier's text comes from (TEXT_FROM). A row not in
 * it takes the fixed rule (sessionBuild).
 */
export const emptySession = () => ({
  files: null,
  comparison: null,
  nearMissGroups: [],
  nearMissChoices: {},
  roles: {},
  rolesChosen: new Set(),
  fieldNames: {},
  namesChosen: new Set(),
  textFrom: {},
});

const SUBDIVISIONS = new Set(['Symbolic_Subdivision', 'Time_Subdivision']);
const FIELD_AT = {
  [ROLES.UTTERANCE]: ROLES.SENTENCE_FIELD,
  [ROLES.WORD]: ROLES.WORD_FIELD,
  [ROLES.MORPHEME]: ROLES.MORPH_FIELD,
};

/**
 * What each row is, from the rows a person chose (`chosen`, their `roles`)
 * and what the files state alone, as the ELAN screen's table sets it
 * (table.js structuralOf). Null for a row not chosen. In tree order:
 *
 *   - a tier with no annotations, or under a tier left out, is left out;
 *   - a subtitle file's cue tier is the sentences;
 *   - any other top tier is not chosen;
 *   - under the sentences their one subdivision with annotations is the
 *     words, and under the words their one subdivision the morphemes;
 *   - a one-to-one tier (Symbolic_Association) is a field of the sentence,
 *     word or morpheme it hangs from;
 *   - anything else, and anything under a tier not chosen, is not chosen.
 */
export function presetRoles(comparison, roles, chosen) {
  const nodes = comparison?.nodes ?? [];
  const subtitles = new Set(
    (comparison?.files ?? []).filter((f) => f.subtitles).map((f) => f.fileName),
  );
  // How many subdivisions with annotations each row has under it, the most
  // in any one set of files.
  const subdivisions = new Map();
  for (const g of comparison?.groups ?? []) {
    const count = new Map();
    for (const n of g.nodes) {
      if (!n.parentKey || !n.annotationCount || !SUBDIVISIONS.has(n.stereotype)) continue;
      const parent = g.rowOf.get(n.parentKey);
      count.set(parent, (count.get(parent) ?? 0) + 1);
    }
    for (const [k, n] of count) subdivisions.set(k, Math.max(n, subdivisions.get(k) ?? 0));
  }
  const out = {};
  for (const n of nodes) {
    if (chosen.has(n.key)) {
      out[n.key] = roles[n.key] ?? null;
      continue;
    }
    const parent = n.parentKey ? out[n.parentKey] : undefined;
    if (!n.annotationCount || parent === ROLES.OFF) out[n.key] = ROLES.OFF;
    else if (!n.parentKey) {
      out[n.key] =
        n.files.length && n.files.every((f) => subtitles.has(f)) ? ROLES.UTTERANCE : null;
    } else if (parent == null) out[n.key] = null;
    else if (n.stereotype === 'Symbolic_Association') {
      out[n.key] = FIELD_AT[out[anchorOf(nodes, n, out)?.key]] ?? null;
    } else if (
      SUBDIVISIONS.has(n.stereotype) &&
      subdivisions.get(n.parentKey) === 1 &&
      (parent === ROLES.UTTERANCE || parent === ROLES.WORD)
    ) {
      out[n.key] = parent === ROLES.UTTERANCE ? ROLES.WORD : ROLES.MORPHEME;
    } else out[n.key] = null;
  }
  return out;
}

/** The row keys not chosen yet, which the import waits for. */
export const notChosenOf = (s) =>
  s.notChosen ??
  new Set((s.comparison?.nodes ?? []).filter((n) => s.roles[n.key] == null).map((n) => n.key));

/**
 * Adopt a schema: every row as the files' structure sets it (presetRoles),
 * and each field named after its tier, keeping a role or name a person chose
 * only on a row with the very same key. A row's key says its place
 * (compareSchemas). A choice whose key is gone is dropped.
 */
function applySchema(s, result) {
  const keys = new Set(result.nodes.map((n) => n.key));
  const rolesChosen = new Set([...s.rolesChosen].filter((k) => keys.has(k)));
  const namesChosen = new Set([...s.namesChosen].filter((k) => keys.has(k)));
  const roles = presetRoles(result, s.roles, rolesChosen);
  const textFrom = Object.fromEntries(
    Object.entries(s.textFrom ?? {}).filter(([k]) => keys.has(k)),
  );
  const fieldNames = Object.fromEntries(
    result.nodes.map((n) => [
      n.key,
      namesChosen.has(n.key) ? s.fieldNames[n.key] : defaultFieldName(n),
    ]),
  );
  return { ...s, comparison: result, roles, rolesChosen, fieldNames, namesChosen, textFrom };
}

/**
 * Take a parsed batch. Its near misses are what it reads like before any of
 * them is decided.
 */
export function adoptBatch(s, parsed, options) {
  const result = compareSchemas(parsed, null, options);
  return applySchema(
    {
      ...s,
      files: parsed,
      nearMissGroups: result.nearMisses,
      nearMissChoices: {},
    },
    result,
  );
}

/**
 * Re-read the batch under a new set of merge decisions. A pair under parents
 * that read alike can be merged once the parents are (nearMissesUnder), and a
 * merge that no longer can be is undecided again.
 */
export function chooseNearMiss(s, fold, choice, options) {
  const under = nearMissesUnder(s.files, s.nearMissGroups, {
    ...s.nearMissChoices,
    [fold]: choice,
  });
  return applySchema(
    { ...s, nearMissGroups: under.groups, nearMissChoices: under.choices },
    compareSchemas(s.files, canonicalOf(under.choices), options),
  );
}

/**
 * Drop one file from the batch. The schema is re-derived from what is left,
 * since a tier tree that only the removed file had is no longer part of it.
 */
export function removeFile(s, fileName, options) {
  const kept = (s.files || []).filter((f) => f.fileName !== fileName);
  if (!kept.length) {
    return { ...s, files: null, comparison: null, nearMissGroups: [], nearMissChoices: {} };
  }
  const result = compareSchemas(kept, null, options);
  // The merge decisions stand for every pair the batch still has: dropping
  // them would un-fold the tiers the mapping is filed under.
  const folds = new Set(result.nearMisses.map((g) => g.fold));
  const under = nearMissesUnder(
    kept,
    result.nearMisses,
    Object.fromEntries(Object.entries(s.nearMissChoices).filter(([fold]) => folds.has(fold))),
  );
  const canonical = canonicalOf(under.choices);
  return applySchema(
    { ...s, files: kept, nearMissGroups: under.groups, nearMissChoices: under.choices },
    canonical ? compareSchemas(kept, canonical, options) : result,
  );
}

/**
 * Give a tier a role, and every row not chosen what the structure then sets
 * it to (presetRoles). A TextGrid's tree is read off the tiers before each
 * one in the file, so a tier picked for the sentences is read again as the
 * file's first: a translation or word tier listed before it then hangs under
 * it. It takes the sentences. A tier that moved under it and was chosen as
 * the sentences is not chosen any more. Every other tier keeps its role and
 * field name.
 */
export function setRole(s, key, role) {
  const nodes = s.comparison?.nodes ?? [];
  const node = nodes.find((n) => n.key === key);
  const files = s.files;
  // Only in the files of the row: another file's tier of the same name may
  // be another row.
  const flipped =
    role === ROLES.UTTERANCE && node
      ? files.map((f) => preferTiers(f, tierIdsIn(node, f.fileName)))
      : files;
  if (flipped.every((f, i) => f === files[i])) {
    const rolesChosen = node ? new Set([...s.rolesChosen, key]) : s.rolesChosen;
    return {
      ...s,
      rolesChosen,
      roles: presetRoles(s.comparison, { ...s.roles, [key]: role }, rolesChosen),
    };
  }
  // Roles chosen and names by tier, file and id (refOf), which a re-read
  // keeps.
  const roleOf = new Map();
  const nameOf = new Map();
  const nameChosen = new Set();
  const textOf = new Map();
  for (const n of nodes) {
    for (const ref of n.refs) {
      if (s.rolesChosen.has(n.key)) roleOf.set(ref, s.roles[n.key]);
      nameOf.set(ref, s.fieldNames[n.key]);
      if (s.textFrom?.[n.key]) textOf.set(ref, s.textFrom[n.key]);
      if (s.namesChosen.has(n.key)) nameChosen.add(ref);
    }
  }
  // A tier now under the one picked, chosen as the sentences, is not chosen.
  const chosen = new Set(node.refs);
  flipped.forEach((f, i) => {
    f.tiers.forEach((tier, j) => {
      const was = files[i].tiers[j];
      if (tier.parentRef === was.parentRef || !chosen.has(refOf(f.fileName, tier.parentRef))) {
        return;
      }
      const ref = refOf(f.fileName, tier.id);
      if (roleOf.get(ref) === ROLES.UTTERANCE) roleOf.delete(ref);
    });
  });
  const result = compareSchemas(flipped, canonicalOf(s.nearMissChoices));
  // The files are the same, so a re-read row's role and name are those of
  // its first tier, and chosen where that tier's were. A row that holds a
  // tier of the one picked takes the pick, whatever its other tiers had: the
  // re-read can join it to a row of another file.
  const picked = (n) => n.refs.some((ref) => chosen.has(ref));
  const rolesChosen = new Set(
    result.nodes.filter((n) => picked(n) || roleOf.has(n.refs[0])).map((n) => n.key),
  );
  const given = Object.fromEntries(
    result.nodes.map((n) => [n.key, picked(n) ? ROLES.UTTERANCE : roleOf.get(n.refs[0])]),
  );
  return {
    ...s,
    rolesChosen,
    namesChosen: new Set(result.nodes.filter((n) => nameChosen.has(n.refs[0])).map((n) => n.key)),
    files: flipped,
    comparison: result,
    roles: presetRoles(result, given, rolesChosen),
    fieldNames: Object.fromEntries(
      result.nodes.map((n) => [n.key, nameOf.get(n.refs[0]) ?? defaultFieldName(n)]),
    ),
    textFrom: Object.fromEntries(
      result.nodes.filter((n) => textOf.has(n.refs[0])).map((n) => [n.key, textOf.get(n.refs[0])]),
    ),
  };
}

/** Say where the text of the sentence tier of row `key` comes from (TEXT_FROM). */
export const setTextFrom = (s, key, from) => ({
  ...s,
  textFrom: { ...s.textFrom, [key]: from },
});

/**
 * Put a whole mapping on the rows at once, as if a person chose each role
 * and name: `roles` and `names` by row key. A role for the sentences goes on
 * last, since that pick can re-read a TextGrid's tree (setRole) and every
 * other row's role is carried through the re-read. A name goes on a row the
 * table still has after that. A key the table does not have is passed over.
 */
export function applyMapping(s, { roles = {}, names = {} }) {
  const has = (state, key) => (state.comparison?.nodes ?? []).some((n) => n.key === key);
  const order = Object.entries(roles).sort(
    ([, a], [, b]) => (a === ROLES.UTTERANCE ? 1 : 0) - (b === ROLES.UTTERANCE ? 1 : 0),
  );
  let out = s;
  for (const [key, role] of order) if (has(out, key)) out = setRole(out, key, role);
  for (const [key, name] of Object.entries(names)) if (has(out, key)) out = setName(out, key, name);
  return out;
}

/** Name the field (or orthography) a tier becomes. */
export const setName = (s, key, name) => ({
  ...s,
  fieldNames: { ...s.fieldNames, [key]: name },
  namesChosen: new Set([...s.namesChosen, key]),
});

/**
 * What refuses the mapping as it stands (validateBatch), and the problems the
 * wizard found (wizardSession's `problems`).
 */
export const sessionProblems = (s) =>
  s.comparison
    ? [
        ...validateBatch(s.comparison, s.roles, { notChosen: notChosenOf(s) }),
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
 * sentence is of one of them.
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
      rowsOf.get(at).set(row, nodeLabel(node));
    }
    const glosses = new Set(s.gloss ?? []);
    for (const [at, rows] of rowsOf) {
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
 * The near-miss groups nobody has decided yet. The import waits for them. A
 * pair that cannot be merged has nothing to decide: its tiers stay apart.
 */
export const undecidedNearMisses = (s) =>
  s.nearMissGroups.filter((g) => g.mergeable && !s.nearMissChoices[g.fold]);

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
 * @param options.ignoredTokens  the stored ignored-tokens rule of the project
 *   the documents go into, which makes the words of an utterance no tier
 *   divides. Left out, the rule a new project starts with.
 */
export function sessionBuild(
  s,
  { media, recordMediaName = RECORD_MEDIA_NAME_BY_DEFAULT, ignoredTokens = undefined },
) {
  if (!s.files || !s.comparison || sessionProblems(s).length) return null;
  const options = {
    fieldNames: s.fieldNames,
    mediaByFile: media.byFile,
    mediaTracks: media.tracks,
    recordMediaName,
    ignoredTokens,
    notChosen: notChosenOf(s),
  };
  const rows = s.comparison.nodes;
  const sentences = rows.filter(
    (n) => s.roles[n.key] === ROLES.UTTERANCE && wordsBelow(rows, s.roles, n),
  );
  if (!sentences.length) {
    return { ...buildElanBatch(s.comparison, s.roles, options), textFrom: {} };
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
  // "Text from this tier").
  for (const [key, entry] of Object.entries(textFrom)) {
    const source = build.stats.textSource[key] ?? { sentences: 0, fromWords: 0, files: [] };
    entry.sentences = source.sentences;
    entry.fromWords = source.fromWords;
    entry.files = source.files;
  }
  return { ...build, textFrom };
}
