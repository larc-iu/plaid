// CLDF ExampleTable → importable document models. Pure.
//
// CLDF stores no character offsets: an example is a Primary_Text plus an
// ORDERED Analyzed_Word list, exactly the shape the FLEx importer already
// solves, so word offsets are re-derived by walking the baseline (../align.js).
// Two things make it harder than FLEx:
//
//  - An analyzed word carries morpheme joints that the primary text does not
//    ("perro=s" vs "perros"), and often is not in the text at ALL: real corpora
//    give the morphophonemic form, so Tsez writes "Allah-s" for surface
//    *Allahes*. Alignment is therefore POSITIONAL, with a character match used
//    only to choose which word a form belongs to. See alignWords.
//  - A dataset may have no usable Primary_Text at all, in which case the
//    baseline is synthesized by joining the analyzed words. That is a real
//    loss of the original spacing and punctuation, and it is reported.
//
// Morphemes need no alignment: a Plaid morpheme shares its word's full extent
// and carries `metadata.form`, so splitting the analyzed word is enough.
//
// morphType is inferred ONLY for clitics. Leipzig's "-" says a boundary exists
// but not what sits on either side ("un-break-able" gives no way to know
// "break" is the stem), so guessing would assert what the data does not say.
// "=" does mean clitic, and is read by the grid's rule (see typeByJoints
// below). An interior "=" types nothing under it, so it comes back as "-" on a
// later export.

import { equalsChain } from '../../domain/mutations/equalsRule.js';
import {
  makeCpIndexer,
  splitAnalyzed,
  surfaceOf,
  alignWords,
  alignSurfaces,
  composeOnEdges,
  joinAffixes,
  joinItems,
  placingSpelling,
} from '../align.js';
import { sameName } from '../../../ui/lib/nameKey.js';
import { entryForm } from '../../../client/entryForms.js';
import { METADATA_STRING_LENGTH } from '../coreLimits.js';
import { cell, columnCell, columnList, list, customColumnsOf } from './readDataset.js';
import { isReservedFieldName } from '../../domain/vocabFields.js';
import {
  DEFAULT_IGNORED_TOKENS,
  SENTENCE_ROLES,
  isOrthographyKey,
  isTokenIgnored,
  orthographyKey,
} from '../../domain/igtConfig.js';
import { isLangTag, withLangSuffix } from '../../domain/fieldNames.js';
import { message } from '../../../messages.js';

/**
 * Grouping sentinel: one document per example row. Not every corpus is running
 * text. APiCS is a survey whose examples are standalone illustrations, each
 * with its own audio, and one document apiece is the faithful reading of that,
 * not a workaround.
 */
export const PER_EXAMPLE = '__example__';

/**
 * Grouping sentinel: follow the dataset's own ContributionTable, one document
 * per contribution.
 */
export const BY_CONTRIBUTION = '__contribution__';

/** Grouping sentinel: the whole corpus as a single document. */
export const SINGLE_TEXT = '__single__';

// "=" says a clitic boundary is here, but not which side the clitic is on:
// "perro=s" (host + enclitic) and "se=lo" (proclitic + host) are written
// alike. The pieces are typed by the rule typing "=" in the grid applies
// (R47, equalsChain): the first piece before a "=" a proclitic, the last after
// one an enclitic, a two-piece word's second an enclitic, an interior "="
// neither. Each "=" is recorded as typing it records it, so a later split in
// the grid reads the word as it reads one typed there (REV-CLITIC CL-8).

// The kept pieces of a word, typed by their "=" joints.
const typeByJoints = (pieces) => {
  const typed = equalsChain(pieces.map((p) => p.before === '='));
  return pieces.map(({ before: _before, ...m }, k) => ({ ...m, ...typed[k] }));
};

// The analyzed words of a row, and how a list beside them (its glosses, a
// per-word column) is read against them. An empty item of Analyzed_Word is no
// word. A list as long as Analyzed_Word gives a value to each of its items, so
// the value of an empty one goes with it. Any other list is read against the
// words alone. An affix given as an item of its own is joined to its word, and
// the values beside the two with it (joinAffixes), but not in our own export,
// where every item is a word and "o-" can be one.
const readWords = (examples, row, own) => {
  const items = list(examples, row, 'analyzedWord');
  const kept = items.map((_, i) => i).filter((i) => items[i] !== '');
  const words = kept.map((i) => items[i]);
  const text = cell(examples, row, 'primaryText');
  const groups = own || text === '' ? words.map((_, i) => [i]) : joinAffixes(text, words);
  return {
    analyzed: groups.map((g) => joinItems(g.map((i) => words[i]))),
    // `pieces` keeps a place for each joined item with no value, for values
    // that go to the morphemes. A word's own value has no such places.
    beside: (values, { pieces = false } = {}) => {
      const each = values.length === items.length ? kept.map((i) => values[i]) : values;
      return groups.map((g) => {
        const at = g.filter((i) => pieces || (each[i] ?? '') !== '');
        if (at.every((i) => (each[i] ?? '') === '')) return '';
        return joinItems(
          at.map((i) => words[i]),
          at.map((i) => each[i] ?? ''),
        );
      });
    },
    linesUp: (values) => values.length === items.length || values.length === kept.length,
  };
};

// ---- options ----------------------------------------------------------------

// Columns our own exporter writes that are bookkeeping, not annotation, in
// our own datasets only: Surface_Word says where each word stands in the text
// (see alignSurfaces), and Speaker is derived from the media timeline. In
// someone else's dataset a column of either name is their data.
const SURFACE_COLUMN = 'Surface_Word';
const OWN_SKIP_COLUMNS = new Set(['Speaker', SURFACE_COLUMN]);
const skipColumn = (name, own) => name === 'Plaid_ID' || (own && OWN_SKIP_COLUMNS.has(name));
// Our exporter's custom-column prefixes, so a round trip lands back where it
// started rather than flattening everything to sentence scope.
const PREFIXES = [
  ['Sentence_', 'Sentence'],
  ['Word_', 'Word'],
  ['Morpheme_', 'Morpheme'],
  ['Orthography_', 'Orthography'],
];

/**
 * Was this dataset written by our own exporter? Only then do the scope
 * prefixes below mean anything: a foreign column that merely happens to start
 * with "Sentence_" is somebody else's name for something else, and truncating
 * it would be us reading our own convention into their data. Our exporter
 * always writes a Plaid_ID column, so its presence is the signal.
 */
const isOwnExport = (component) => (component?.columns || []).some((c) => c.name === 'Plaid_ID');

/**
 * The field name a column carries. CSVW only lets a column be called so much
 * (see columnName in src/export/cldf.js), so our exporter percent-encodes what
 * a name may not hold: "Sentence_Free%20translation" is the field "Free
 * translation". Only our own datasets are decoded — in someone else's, a "%"
 * is as likely to be theirs as ours.
 */
const decodeColumnName = (name, own) => {
  if (!own || !name.includes('%')) return name;
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
};

const recognizePrefix = (name, own) => {
  if (!own) return null;
  for (const [prefix, scope] of PREFIXES) {
    if (name.startsWith(prefix) && name.length > prefix.length) {
      return { scope, name: decodeColumnName(name.slice(prefix.length), own) };
    }
  }
  return null;
};

/**
 * Does this column read as one value per analyzed word?
 *
 * CLDF aligns a per-word tier with a tab, exactly as it does Analyzed_Word and
 * Gloss, so a column whose tab-separated pieces count out against the analysis
 * on most rows is a word tier and cannot readily be anything else. tsezacp
 * ships Part_of_Speech that way: 53024 tags, lining up on 4851 of its 4948
 * analyzed rows. Leaving that off by default threw the whole tier away.
 *
 * Only rows with more than one word count as evidence. A one-word sentence
 * matches any single value at all, so counting it would let a column that is
 * nothing of the kind qualify on a small or one-word-heavy dataset.
 */
function isPerWordColumn(examples, name) {
  const col = (examples?.columns || []).find((c) => c.name === name);
  if (!col?.separator) return false;
  let agree = 0;
  let total = 0;
  for (const row of examples.rows || []) {
    const words = list(examples, row, 'analyzedWord').length;
    if (words < 2 || columnCell(examples, row, name) === '') continue;
    total += 1;
    if (columnList(examples, row, name).length === words) agree += 1;
  }
  return total > 0 && agree > total / 2;
}

/**
 * The custom column a dataset without a ContributionTable names its texts by,
 * a plain text-id column, or null.
 */
const textIdColumnOf = (examples) =>
  customColumnsOf(examples).find((n) => /^text[_ ]?id$/i.test(n)) ??
  customColumnsOf(examples).find((n) => /text[_ ]?id$/i.test(n)) ??
  null;

// The rows of the example table by the text each is a line of, under a
// grouping, in first-seen order. Every mode is spelled out. Letting one of
// them ride on a falsy groupBy made "one text for everything" and "by the
// dataset's own text ids" the same value, so the two collided in the review UI
// and the first silently did the second's job.
const groupRows = (examples, rows, groupBy) => {
  const keyOf = (row) => {
    if (groupBy === PER_EXAMPLE) return cell(examples, row, 'id');
    if (groupBy === BY_CONTRIBUTION) return cell(examples, row, 'contributionReference') || '';
    if (groupBy === SINGLE_TEXT || !groupBy) return '';
    return columnCell(examples, row, groupBy);
  };
  const groups = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
};

// The media ids an example names, which may be a list.
const mediaIdsOf = (examples, row) => list(examples, row, 'mediaReference').filter((id) => id);

// The media ids the lines of a text name, when they all name the same: the
// text's recording. Null otherwise: a clip on one line of several, or a clip on
// each, is not.
const sharedMedia = (examples, rows) => {
  const named = rows.map((r) => mediaIdsOf(examples, r));
  const [first] = named;
  const same = (ids) => ids.length === first.length && ids.every((id, i) => id === first[i]);
  return first.length > 0 && named.every(same) ? first : null;
};

// The rows that are lines of a text, as opposed to alternative translations of
// a line. The TextCorpus spec uses exampleReference for "linking alternative
// translations", and tsezacp writes every line twice, once with an English
// Translated_Text and once with a Russian one pointing back at the first.
// Taken literally that doubles the corpus and buries half of it in an untitled
// document. A row carrying its OWN analysis is still a line, so the test is a
// reference plus no analysis. A row whose reference leads to no line is a line
// too, or its text would be nowhere.
const alternativeTest = (examples) => {
  const exampleById = new Map((examples?.rows || []).map((r) => [cell(examples, r, 'id'), r]));
  const refersOnly = (row) =>
    !!cell(examples, row, 'exampleReference') && list(examples, row, 'analyzedWord').length === 0;
  return (row) => {
    if (!refersOnly(row)) return false;
    const line = exampleById.get(cell(examples, row, 'exampleReference'));
    return !!line && !refersOnly(line);
  };
};

/**
 * Heuristic import options for a dataset: whether the gloss is morpheme- or
 * word-scoped, and what to do with each custom column.
 *
 * Gloss scope: our own export names the scope of the field its Gloss column
 * was filled from (the column's dc:type), and that is followed. Any other
 * dataset glosses morphemes when some row says MORPHEME_ALIGNED, or else when
 * some row has a word whose form and gloss split into the same number of
 * pieces. WORD_ALIGNED is not read as word glosses: in CLDF it says only that
 * some word's morphemes and gloss pieces do not line up.
 */
export function deriveImportOptions(dataset) {
  const examples = dataset.components?.ExampleTable;
  const rows = examples?.rows || [];
  const stated = rows.map((row) => cell(examples, row, 'lgrConformance')).filter((c) => c !== '');
  const splits = (row) => {
    const words = list(examples, row, 'analyzedWord');
    const glosses = list(examples, row, 'gloss');
    return words.some((w, i) => {
      const wp = splitAnalyzed(w).length;
      return wp > 1 && wp === splitAnalyzed(glosses[i] ?? '').length;
    });
  };
  const ownScope = isOwnExport(examples) ? examples.byTerm?.gloss?.scope : null;
  const morphemeAligned =
    ownScope === 'Morpheme' || ownScope === 'Word'
      ? ownScope === 'Morpheme'
      : stated.includes('MORPHEME_ALIGNED') || rows.some(splits);

  // How the examples split into texts. CLDF's own answer is
  // contributionReference, but a dataset without a ContributionTable often
  // carries a plain text-id column instead, and one document of every sentence
  // in the corpus is not a usable import.
  // An example with its own media is a self-contained unit, so it gets its own
  // document. That is the only grouping under which the media survives, since
  // a Plaid document holds one file for the whole text.
  // Lines that all name one recording are the lines of its text, not such
  // units: the text keeps it.
  const byText = examples?.byTerm?.contributionReference
    ? BY_CONTRIBUTION
    : (textIdColumnOf(examples) ?? SINGLE_TEXT);
  const isAlternative = alternativeTest(examples);
  const lines = rows.filter((r) => !isAlternative(r));
  const withMedia = [...groupRows(examples, lines, byText).values()].filter((group) =>
    group.some((r) => mediaIdsOf(examples, r).length > 0),
  );
  const isOneRecording =
    withMedia.some((group) => group.length > 1) &&
    withMedia.every((group) => sharedMedia(examples, group));
  const groupBy = withMedia.length && !isOneRecording ? PER_EXAMPLE : byText;

  const own = isOwnExport(examples);
  const customColumns = {};
  for (const name of customColumnsOf(examples)) {
    if (skipColumn(name, own) || name === groupBy) continue;
    const known = recognizePrefix(name, own);
    if (known) {
      customColumns[name] = known;
      continue;
    }
    // A tier that counts out per word is a word tier, and is imported: the
    // data says what its extent is, so dropping it would be a choice, not
    // caution.
    if (isPerWordColumn(examples, name)) {
      customColumns[name] = { scope: 'Word', name, enabled: true };
      continue;
    }
    // Anything else is off by default, at sentence scope: with no prefix and
    // no per-word shape telling us otherwise, the whole row is the only extent
    // we can honestly claim it applies to.
    customColumns[name] = { scope: 'Sentence', name, enabled: false };
  }

  // Our own export names the field each of Gloss, Translated_Text and Comment
  // was filled from (the column's dc:title), and that field comes back under
  // its own name. Any other dataset's get CLDF's.
  const fieldOf = (term, fallback) => {
    const name = own ? examples.byTerm?.[term]?.field : null;
    return typeof name === 'string' && name.trim() ? name : fallback;
  };
  return {
    glossScope: morphemeAligned ? 'Morpheme' : 'Word',
    glossField: fieldOf('gloss', 'Gloss'),
    translationField: fieldOf('translatedText', 'Translation'),
    commentField: fieldOf('comment', 'Note'),
    groupBy,
    customColumns,
  };
}

/**
 * How the examples could be split into texts, for the review UI:
 * `{value, label}` entries. One document per example is always on offer, since
 * whether a corpus is running text or a bag of illustrations is a judgement
 * the data cannot always settle.
 */
export function groupingChoices(dataset) {
  const examples = dataset.components?.ExampleTable;
  if (!examples) return [];
  const choices = [];
  if (examples.byTerm?.contributionReference) {
    choices.push({ value: BY_CONTRIBUTION, label: message('By the dataset\u2019s own text ids') });
  }
  // Drop only the columns that provably cannot group: APiCS offers markup_text
  // and sort, which hold a near-unique value per row, so grouping by them is
  // per-example grouping with a confusing name on it. No threshold separates
  // the rest (Source at 0.24 distinct/row is a plausible text id, markup_gloss
  // at 0.79 is not), so everything that does repeat stays on offer and the
  // choice is the user's.
  const rows = examples.rows || [];
  const own = isOwnExport(examples);
  // The text-id column is what deriveImportOptions groups by when there is
  // no ContributionTable, so it stays on offer whatever its values: a
  // dataset of one text, or of one line a text, has it as its default.
  const textId = examples.byTerm?.contributionReference ? null : textIdColumnOf(examples);
  for (const name of customColumnsOf(examples)) {
    if (skipColumn(name, own)) continue;
    // A column that counts out per word is a word tier, and a list of tags is
    // not a document id however many times it repeats.
    if (isPerWordColumn(examples, name)) continue;
    const distinct = new Set(rows.map((r) => columnCell(examples, r, name))).size;
    if (name !== textId && distinct <= 1) continue;
    if (name !== textId && rows.length >= 10 && distinct > rows.length / 2) continue;
    choices.push({ value: name, label: message('By {name}', { name }) });
  }
  choices.push({ value: PER_EXAMPLE, label: message('One document per example') });
  choices.push({ value: SINGLE_TEXT, label: message('One text for everything') });
  return choices;
}

/** The columns a dataset offers for mapping, with whether they can be per-word. */
export function customColumnChoices(dataset) {
  const examples = dataset.components?.ExampleTable;
  const own = isOwnExport(examples);
  return customColumnsOf(examples)
    .filter((n) => !skipColumn(n, own))
    .map((name) => {
      const column = examples.columns.find((c) => c.name === name);
      return {
        name,
        // What the review lists it as: its titles, which our own export
        // writes beside a percent-encoded name, else the name.
        label: column?.title || name,
        // Only a list column can align with Analyzed_Word.
        canBePerWord: !!column?.separator,
        suggested: recognizePrefix(name, own),
      };
    });
}

/**
 * The CLDF components the import reads. A dataset's other tables (a
 * ParameterTable, a FormTable...) are read off the zip and used by nothing,
 * which a conversion reports. columnChoices.test.js holds this to the
 * components the import's code names.
 */
export const READ_COMPONENTS = Object.freeze([
  'ExampleTable',
  'LanguageTable',
  'ContributionTable',
  'MediaTable',
  'EntryTable',
  'SenseTable',
]);

/** What the gloss may be scoped to: split into morphemes, or kept whole on the word. */
export const GLOSS_SCOPES = ['Morpheme', 'Word'];

const COLUMN_SCOPES = ['Sentence', 'Word', 'Morpheme', 'Orthography'];

/**
 * Where a column (one of customColumnChoices) may go: Sentence always, the
 * others only for a list column, which can align with Analyzed_Word.
 */
export const columnScopes = (choice) =>
  COLUMN_SCOPES.filter((s) => choice.canBePerWord || s === 'Sentence');

/**
 * A column's mapping once `scope` is chosen for it, null for "Don't import":
 * switched off it keeps its scope and name for when it is switched on again,
 * switched on it keeps the name it had, else takes the column's.
 */
export const columnMapping = (mapping, column, scope) =>
  scope === null
    ? { ...mapping, enabled: false }
    : { scope, name: mapping?.name || column, enabled: true };

// ---- media -------------------------------------------------------------------

/**
 * The media file a document points at, resolved to bytes inside the same
 * archive: either the one its contribution names, or, when a document IS one
 * example, the one that example's own mediaReference names. A MediaTable row
 * may give the file as a relative Download_URL (a file beside the dataset,
 * which is what our own exporter writes) or as Path_In_Zip. An absolute URL
 * cannot be resolved without going to the network, so it is reported rather
 * than fetched.
 */
function makeMediaIndex(dataset) {
  const table = dataset.components?.MediaTable;
  const byId = new Map();
  const byContribution = new Map();
  // A contribution's recording is its first row typed audio or video, else
  // its first row: a transcript or a PDF listed first is not it (H2-13-3).
  const playable = (row) => /^(audio|video)\//i.test(cell(table, row, 'mediaType') || '');
  for (const row of table?.rows || []) {
    byId.set(cell(table, row, 'id'), row);
    const c = cell(table, row, 'contributionReference');
    if (!c) continue;
    const kept = byContribution.get(c);
    if (!kept || (!playable(kept) && playable(row))) byContribution.set(c, row);
  }
  return { table, byId, byContribution, playable };
}

// A relative URL decoded, or null when an escape in it is malformed.
const decodedUrl = (url) => {
  try {
    return decodeURIComponent(url);
  } catch {
    return null;
  }
};

// A path with its "." and ".." segments resolved: "./media/a.wav" is
// "media/a.wav", as a relative URL is (H2-13-4). Null when a ".." climbs past
// the archive's root, which names no file in it (REV-G3-5).
const withoutDotSegments = (p) => {
  const out = [];
  for (const seg of p.split('/')) {
    if (seg === '.') continue;
    if (seg === '..') {
      if (!out.length) return null;
      out.pop();
    } else out.push(seg);
  }
  return out.join('/');
};

// The MediaTable row for ids an example names: the first typed audio or
// video, else the first there is a row for.
const mediaRowOf = (index, ids) => {
  const rows = ids.map((id) => index.byId.get(id)).filter(Boolean);
  return rows.find(index.playable) ?? rows[0] ?? null;
};

// The file a MediaTable row names, resolved in the archive.
function resolveMedia(dataset, { table }, row, warnings) {
  if (!row) return null;
  const url = cell(table, row, 'downloadUrl');
  const inZip = cell(table, row, 'pathInZip');
  const name = cell(table, row, 'name') || 'media';
  if (url && /^[a-z][a-z0-9+.-]*:/i.test(url)) {
    warnings.push(
      message('Media for "{name}" is a remote URL ({url}) and was not downloaded', { name, url }),
    );
    return null;
  }
  const path = inZip || url;
  if (!path) return null;
  const at = (key) => (key == null ? undefined : dataset.entries?.[key]);
  const entry = (p) =>
    at(withoutDotSegments(`${dataset.baseDir}${p}`)) ?? at(withoutDotSegments(p));
  // A relative URL is percent-encoded ("Story%20one.wav"), the archive's
  // entry is not.
  const decoded = inZip ? path : decodedUrl(path);
  const found = entry(path) ? path : decoded && entry(decoded) ? decoded : null;
  if (!found) {
    warnings.push(message('Media file "{path}" is not in the archive', { path }));
    return null;
  }
  return { bytes: entry(found), name: found.split('/').at(-1) };
}

// The first of `names` that `taken` does not hold, else the first of them
// numbered: "Note (2)".
const freeName = (taken, ...names) => {
  const free = names.find((name) => !taken.has(name));
  if (free !== undefined) return free;
  let n = 2;
  while (taken.has(`${names[0]} (${n})`)) n += 1;
  return `${names[0]} (${n})`;
};

// ---- the build ---------------------------------------------------------------

const asInt = (v) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
};

/**
 * @returns {{documents, languages, lexicon, schema, stats, warnings}}
 *   documents: [{id, name, metadata, body, tokenEdges, sentences, words, warnings}]
 *   All begin/end are CODE POINTS in body space. `tokenEdges` is what the
 *   text is created with (see composeOnEdges), null for a body all composed.
 */
export function buildCldfDocuments(dataset, options = {}) {
  const o = { ...deriveImportOptions(dataset), ...options };
  const examples = dataset.components?.ExampleTable;
  const contributions = dataset.components?.ContributionTable;
  const ownExamples = isOwnExport(examples);
  // Each row's words, read once.
  const readRows = new Map();
  const wordsOf = (row) => {
    if (!readRows.has(row)) readRows.set(row, readWords(examples, row, ownExamples));
    return readRows.get(row);
  };
  const warnings = [];
  // Custom columns whose field name another field of their scope has already
  // taken, as `{column, wanted, name}`.
  const nameClashes = [];

  // Custom columns that survived the user's choices, split by scope. The one
  // the texts are grouped by names them, and is not a field too.
  const custom = Object.entries(o.customColumns || {})
    .filter(([column, m]) => m && m.enabled !== false && column !== o.groupBy)
    .map(([column, m]) => ({ column, ...m }));

  // A per-word tier, the gloss line among them, is read by position, so on a
  // row whose tag count does not match the analyzed words the tags shift or
  // run out. tsezacp does this on 97 of its 4948 rows. Nothing else notices,
  // so say so once per column rather than let the tier look complete.
  const perWord = custom.filter((c) => c.scope !== 'Sentence').map((c) => c.column);
  const glossColumn = examples?.byTerm?.gloss;
  if (glossColumn) perWord.unshift(glossColumn.name);
  for (const column of perWord) {
    let off = 0;
    for (const row of examples?.rows || []) {
      const { analyzed, linesUp } = wordsOf(row);
      const values =
        column === glossColumn?.name
          ? list(examples, row, 'gloss')
          : columnList(examples, row, column);
      if (!analyzed.length || values.every((v) => v === '')) continue;
      if (!linesUp(values)) off += 1;
    }
    if (off) {
      warnings.push(
        message(
          '"{column}" does not line up with the analyzed words on {n, plural, one {# example} other {# examples}}. Its values there are read by position and may be shifted or missing.',
          { column, n: off },
        ),
      );
    }
  }

  // --- languages ---
  const hasValue = (v) => v != null && v !== '';
  const decimalOrNull = (value) => {
    const n = Number(String(value ?? '').trim());
    return String(value ?? '').trim() !== '' && Number.isFinite(n) ? n : null;
  };
  const languageTable = dataset.components?.LanguageTable;
  const languageById = new Map();
  for (const row of languageTable?.rows || []) {
    languageById.set(cell(languageTable, row, 'id'), {
      name: cell(languageTable, row, 'name'),
      glottocode: cell(languageTable, row, 'glottocode'),
      iso639P3: cell(languageTable, row, 'iso639P3code'),
      // Numbers, as the project stores them and the CLDF column declares
      // (decimal). Read as text they came back as "40.4" and the map lost them.
      latitude: decimalOrNull(cell(languageTable, row, 'latitude')),
      longitude: decimalOrNull(cell(languageTable, row, 'longitude')),
    });
  }

  // `metadata` without the values longer than the server stores, which refuses
  // the whole document or entry. `said(field)` is the warning for one.
  const storable = (metadata, said) =>
    Object.fromEntries(
      Object.entries(metadata).filter(([field, value]) => {
        const fits = String(value).length <= METADATA_STRING_LENGTH;
        if (!fits) warnings.push(said(field));
        return fits;
      }),
    );
  const max = METADATA_STRING_LENGTH;

  // --- contributions (document identity) ---
  const contributionById = new Map();
  const ownContributions = isOwnExport(contributions);
  for (const row of contributions?.rows || []) {
    const meta = {};
    for (const [term, label] of [
      ['description', 'Description'],
      ['contributor', 'Contributor'],
      ['citation', 'Citation'],
      ['source', 'Source'],
    ]) {
      // Source is a list column (tsezacp cites "Abdulaev2010" on all 78 of its
      // texts), and provenance is the last thing a corpus should lose.
      const v = list(contributions, row, term).filter(Boolean).join('; ');
      if (v) meta[label] = v;
    }
    // Columns the ContributionTable carries beyond the CLDF terms are document
    // metadata, which is exactly what our own exporter puts there.
    for (const name of customColumnsOf(contributions)) {
      if (name === 'Plaid_ID') continue;
      const v = columnCell(contributions, row, name);
      if (v) meta[decodeColumnName(name, ownContributions)] = v;
    }
    contributionById.set(cell(contributions, row, 'id'), {
      name: cell(contributions, row, 'name'),
      metadata: meta,
    });
  }

  // --- alternative translations ---
  const alternativesFor = new Map();
  const isAlternative = alternativeTest(examples);
  // Alternative translations whose line has another one in the same field.
  let unkeptTranslations = 0;
  const languageLabel = (id) => languageById.get(id)?.name || id;
  // A meta language as a writing-system tag: its ISO 639-3 code, else its own
  // ID when that is shaped like a tag. A Glottocode is not one.
  const languageTag = (id) => languageById.get(id)?.iso639P3 || (isLangTag(id) ? id : null);
  // Only qualify the field name when the dataset really does translate into
  // more than one meta language, and then by code, the way every importer
  // names a field that is one of several languages ("Translation (eng)"). One
  // language needs no disambiguation. A language with no code keeps its name.
  // A qualified field records the language it is in (translationLangs, read
  // into the schema below): only a bare "Translation" is known by the setup
  // to be in the project's meta language, and a FLEx export sends a field
  // that records none under the one tag it uses for glosses.
  const translationLangs = new Map();
  // What each sentence field bound to a CLDF term holds: Translated_Text a
  // translation, Comment a note. Read into the schema below as the field's
  // role. A custom column's field gets the one its name proposes, at setup.
  const sentenceRoles = new Map();
  if (o.commentField) sentenceRoles.set(o.commentField, SENTENCE_ROLES.NOTE);
  // The fields CLDF's Gloss, Translated_Text and Comment fill, by scope and
  // name: they are in the dataset's meta language (deriveSetupData). A gloss
  // line that does not segment goes to the word field of the gloss's name.
  const boundFields = new Set([
    `${o.glossScope}:${o.glossField}`,
    `Word:${o.glossField}`,
    `Sentence:${o.translationField}`,
    `Sentence:${o.commentField}`,
  ]);
  const translationFieldFor = (metaLanguageId) => {
    if (!metaLanguageId || metaLanguageIds.size <= 1) {
      sentenceRoles.set(o.translationField, SENTENCE_ROLES.TRANSLATION);
      return o.translationField;
    }
    const tag = languageTag(metaLanguageId);
    const name = withLangSuffix(o.translationField, tag ?? languageLabel(metaLanguageId));
    if (tag) translationLangs.set(name, tag);
    sentenceRoles.set(name, SENTENCE_ROLES.TRANSLATION);
    return name;
  };

  for (const row of examples?.rows || []) {
    if (!isAlternative(row)) continue;
    const target = cell(examples, row, 'exampleReference');
    if (!alternativesFor.has(target)) alternativesFor.set(target, []);
    alternativesFor.get(target).push(row);
  }

  // --- group example rows into documents ---
  const mediaIndex = makeMediaIndex(dataset);
  const groups = groupRows(
    examples,
    (examples?.rows || []).filter((row) => !isAlternative(row)),
    o.groupBy,
  );
  if (!groups.size) groups.set('', []);

  const objectLanguageIds = new Set();
  const metaLanguageIds = new Set();
  // The project's meta language comes from the lines that become sentences,
  // not from the alternative translations hanging off them: tsezacp's primary
  // translation is English and its alternatives Russian, and "two meta
  // languages, so none" would be a worse answer than "English".
  const primaryMetaLanguageIds = new Set();
  // Collected up front: the translation field is named after its meta language
  // only when the dataset actually uses more than one.
  for (const row of examples?.rows || []) {
    const m = cell(examples, row, 'metaLanguageReference');
    if (m) metaLanguageIds.add(m);
  }
  // --- field names for the custom columns ---
  // A custom column can want the same field name as one bound to a CLDF term,
  // or as another custom column.
  // A project with both `Translation` and `Translation (en)` exports the second
  // as Translated_Text and the first as Sentence_Translation, and on the way
  // back both ask to be `Translation`. The loser keeps the name the FILE gives
  // it, which is a real name from the dataset rather than one invented here,
  // and is numbered only where that name is taken too.
  //
  // DECIDED ONCE, here, not per row. Read per row it answered from whatever
  // that row happened to fill in, so a row where the bound field was blank let
  // the custom column take the plain name: one column landed under two field
  // names in one document, the setup built a span layer for each, and half the
  // values went to each.
  const claimed = Object.fromEntries(COLUMN_SCOPES.map((s) => [s, new Set()]));
  for (const row of examples?.rows || []) {
    if (o.translationField && cell(examples, row, 'translatedText')) {
      claimed.Sentence.add(translationFieldFor(cell(examples, row, 'metaLanguageReference')));
    }
    if (o.commentField && cell(examples, row, 'comment')) claimed.Sentence.add(o.commentField);
    // Only the scope the gloss is given: at Morpheme scope a Word column of
    // the gloss's name is the word's own gloss, and both are kept.
    if (list(examples, row, 'gloss').some((g) => g !== '')) {
      claimed[o.glossScope].add(o.glossField);
    }
  }
  for (const c of custom) {
    const wanted = c.name;
    c.name = freeName(claimed[c.scope], wanted, c.column);
    if (c.name !== wanted) nameClashes.push({ column: c.column, wanted, name: c.name });
    claimed[c.scope].add(c.name);
  }

  const documents = [];
  let synthesizedBodies = 0;
  // The words whose value in a Morpheme column does not divide as they do, by
  // column.
  const undivided = new Map();
  // Examples naming media that is not their document's.
  let unkeptMedia = 0;
  // Analyzed words with no text left to place them in.
  let unalignedWords = 0;

  for (const [key, rows] of groups) {
    // Position orders a text's lines when the dataset states it; file order
    // otherwise (which is what a dataset without Position is asserting). It
    // counts within a contribution, so where a document takes the lines of
    // several, one contribution's lines all come before the next one's.
    const textOf = (r) => cell(examples, r, 'contributionReference');
    const textOrder = [...new Set(rows.map(textOf))];
    const rank = new Map(textOrder.map((t, i) => [t, i]));
    const ordered = rows.every((r) => asInt(cell(examples, r, 'position')) !== null)
      ? [...rows].sort(
          (a, b) =>
            rank.get(textOf(a)) - rank.get(textOf(b)) ||
            asInt(cell(examples, a, 'position')) - asInt(cell(examples, b, 'position')),
        )
      : rows;

    // The key is a contribution's id only when the texts are the dataset's own.
    const contributionId = o.groupBy === BY_CONTRIBUTION ? key : null;
    const contribution = contributionById.get(contributionId);
    const docWarnings = [];
    const texts = [];
    const parsed = [];

    for (const row of ordered) {
      const { analyzed, beside } = wordsOf(row);
      const primary = cell(examples, row, 'primaryText');
      // No primary text: synthesize one from the analyzed words. The original
      // spacing and punctuation are not recoverable, so say so.
      const synthesized = primary === '' && analyzed.length > 0;
      const text = synthesized ? analyzed.map(surfaceOf).join(' ') : primary;
      if (text === '') {
        docWarnings.push(
          message('Example {id} has no text. Skipped.', { id: cell(examples, row, 'id') || '?' }),
        );
        continue;
      }
      if (synthesized) synthesizedBodies += 1;
      const lang = cell(examples, row, 'languageReference');
      if (lang) objectLanguageIds.add(lang);
      const metaLang = cell(examples, row, 'metaLanguageReference');
      if (metaLang) primaryMetaLanguageIds.add(metaLang);
      // Our own export writes each word as it stands in the text. A word that
      // begins or ends inside a character (a tone mark that is a word of its
      // own) stands there only in the line decomposed (placingSpelling).
      const surfaces = ownExamples ? String(row[SURFACE_COLUMN] ?? '') : '';
      const surfaceList =
        surfaces && surfaces.split('\t').length === analyzed.length ? surfaces.split('\t') : null;
      const spelled = placingSpelling(
        text,
        surfaceList ?? [],
        (t, forms) => alignSurfaces(t, 0, t.length, forms)?.spans ?? null,
      );
      texts.push(spelled.text);
      parsed.push({
        row,
        analyzed,
        beside,
        text: spelled.text,
        surfaceList,
        placeBy: spelled.forms,
      });
    }
    if (!parsed.length) continue;

    const body = texts.join('\n');
    // One prebuilt converter for the whole document: the client's per-call
    // conversion spreads the entire prefix, which is quadratic across
    // thousands of tokens (see makeCpIndexer).
    const toCp = makeCpIndexer(body);
    const sentences = [];
    const words = [];
    let offset = 0;

    parsed.forEach(({ row, analyzed, beside, text, surfaceList, placeBy }, si) => {
      const beginU16 = offset;
      // The sentence layer partitions the text, so each sentence absorbs its
      // trailing newline and the last one runs to the end of the body.
      const isLast = si === parsed.length - 1;
      const endU16 = isLast ? body.length : offset + text.length + 1;
      offset = endU16;

      const fields = {};
      const translated = cell(examples, row, 'translatedText');
      if (translated && o.translationField) {
        fields[translationFieldFor(cell(examples, row, 'metaLanguageReference'))] = translated;
      }
      // Translations of this same line into other meta languages.
      for (const alt of alternativesFor.get(cell(examples, row, 'id')) || []) {
        const value = cell(examples, alt, 'translatedText');
        if (!value || !o.translationField) continue;
        const name = translationFieldFor(cell(examples, alt, 'metaLanguageReference'));
        fields[name] ??= value;
        if (fields[name] !== value) unkeptTranslations += 1;
      }
      const comment = cell(examples, row, 'comment');
      if (comment && o.commentField) fields[o.commentField] = comment;
      for (const c of custom) {
        if (c.scope !== 'Sentence') continue;
        const v = columnCell(examples, row, c.column).trim();
        if (!v) continue;
        fields[c.name] = v;
      }
      sentences.push({
        begin: toCp(beginU16),
        end: toCp(endU16),
        fields,
      });

      const glosses = beside(list(examples, row, 'gloss'), {
        pieces: o.glossScope === 'Morpheme',
      });
      const exact = surfaceList
        ? alignSurfaces(body, beginU16, beginU16 + text.length, placeBy)
        : null;
      const { spans, warnings: alignWarnings } =
        exact ?? alignWords(body, beginU16, beginU16 + text.length, analyzed);
      unalignedWords += spans.filter((span) => span === null).length;
      const exampleId = cell(examples, row, 'id') || si + 1;
      for (const w of alignWarnings) {
        docWarnings.push(message('Example {id}: {warning}', { id: exampleId, warning: w }));
      }

      // Each per-word column split once for the row, not once per word: a
      // 240-word line split its tags 240 times.
      const wordColumns = custom
        .filter((c) => c.scope !== 'Sentence')
        .map((c) => [
          c,
          beside(columnList(examples, row, c.column), { pieces: c.scope === 'Morpheme' }),
        ]);

      analyzed.forEach((word, wi) => {
        const span = spans[wi];
        if (!span) return;
        // A word the new project will skip as punctuation (it starts with the
        // default rule) is not analyzed, as it was not where it came from: "--"
        // read as Analyzed_Word would otherwise be three empty morphemes.
        const skipped = isTokenIgnored(
          body.slice(span.beginU16, span.endU16),
          DEFAULT_IGNORED_TOKENS,
        );
        const pieces = skipped ? [] : splitAnalyzed(word);
        // Our own export writes a morpheme's value as it is, joints and all,
        // so a word of one morpheme whose gloss holds a "-" ("fall-down")
        // takes the whole gloss on that morpheme. Another dataset's is split.
        const piecesOf = (value) =>
          ownExamples && pieces.length === 1
            ? [{ form: value, before: null }]
            : splitAnalyzed(value);
        const glossPieces = piecesOf(glosses[wi] ?? '');
        const aligned =
          o.glossScope === 'Morpheme' && !skipped && glossPieces.length === pieces.length;
        const wordFields = {};
        const morphemeLists = new Map();

        for (const [c, values] of wordColumns) {
          const value = values[wi] ?? '';
          if (c.scope === 'Word' && value) wordFields[c.name] = value;
          if (c.scope === 'Morpheme' && value && !skipped) {
            // Values that do not come to one per morpheme have no morphemes to
            // go on: placed by position, some would be on the wrong one.
            const each = piecesOf(value);
            if (each.length === pieces.length) morphemeLists.set(c.name, each);
            else undivided.set(c.column, (undivided.get(c.column) ?? 0) + 1);
          }
          if (c.scope === 'Orthography' && value) {
            wordFields[orthographyKey(c.name)] = value;
          }
        }

        // A gloss the morphemes cannot absorb still has to land somewhere, so
        // it goes on the word (or the single morpheme in word-scope mode),
        // unless the word's own gloss is already there: a column of its own
        // wrote that, and overwriting it lost what the word actually said.
        const wholeGloss = glosses[wi] ?? '';
        if (o.glossScope === 'Word' || !aligned) {
          const taken = hasValue(wordFields[o.glossField]);
          if (wholeGloss && !taken) wordFields[o.glossField] = wholeGloss;
          if (o.glossScope === 'Morpheme' && wholeGloss && pieces.length > 1) {
            docWarnings.push(
              taken
                ? message(
                    'Example {id}: gloss "{gloss}" does not segment like "{word}", so it is not imported. The word keeps its own gloss "{own}"',
                    { id: exampleId, gloss: wholeGloss, word, own: wordFields[o.glossField] },
                  )
                : message(
                    'Example {id}: gloss "{gloss}" does not segment like "{word}", so it is kept on the word',
                    { id: exampleId, gloss: wholeGloss, word },
                  ),
            );
          }
        }

        const morphemes = pieces.map((p, mi) => {
          const fields = {};
          if (aligned && o.glossScope === 'Morpheme') {
            const g = glossPieces[mi].form;
            if (g) fields[o.glossField] = g;
          }
          for (const [name, list_] of morphemeLists) {
            const v = list_[mi]?.form ?? '';
            if (v) fields[name] = v;
          }
          return { form: p.form, morphType: null, fields, before: p.before };
        });
        // One piece that is only the word again, with no values, is no
        // segmentation: Analyzed_Word gives an unsegmented word as itself, and
        // such a word has no morpheme of its own.
        // Our own export writes a word nobody segmented the same way, also when
        // its text holds a joint ("nak-kinkin", "o-"), and writes the word's
        // text beside it: an analysis that is the word's own text and holds no
        // value is that word. A joint at an edge makes an empty piece, which
        // is no morpheme unless it holds a value.
        const unvalued = morphemes.every((m) => !Object.keys(m.fields).length);
        const [only] = morphemes;
        const bare =
          (morphemes.length === 1 &&
            !only.morphType &&
            unvalued &&
            sameName(only.form, body.slice(span.beginU16, span.endU16))) ||
          (unvalued && surfaceList?.[wi] === word);
        words.push({
          begin: toCp(span.beginU16),
          end: toCp(span.endU16),
          sentenceIndex: si,
          fields: wordFields,
          morphemes: bare
            ? []
            : typeByJoints(morphemes.filter((m) => m.form !== '' || Object.keys(m.fields).length)),
        });
      });
    });

    // The text's recording is the one its contribution names, else the one all
    // its lines name.
    const lineMedia = mediaRowOf(
      mediaIndex,
      (o.groupBy === PER_EXAMPLE
        ? mediaIdsOf(examples, ordered[0])
        : sharedMedia(examples, ordered)) ?? [],
    );
    const mediaRow = mediaIndex.byContribution.get(contributionId) ?? lineMedia;
    unkeptMedia += ordered.filter((r) => {
      const own = mediaRowOf(mediaIndex, mediaIdsOf(examples, r));
      return own && own !== mediaRow;
    }).length;
    const media = resolveMedia(dataset, mediaIndex, mediaRow, docWarnings);
    // Composed as the server stores it with these tokens on it: a line read
    // decomposed keeps only the character a word edge falls inside so.
    const composed = composeOnEdges(
      body,
      [...sentences, ...words].flatMap((t) => [t.begin, t.end]),
    );
    const moved = (t) => ({ ...t, begin: composed.at(t.begin), end: composed.at(t.end) });
    // A ContributionTable names the text; a grouping column's value is the
    // next best name, since it is what the dataset itself calls the text.
    const name = contribution?.name || (o.groupBy && key) || dataset.title || 'Imported text'; // i18n-ignore: a document name, stored
    documents.push({
      id: key || 'cldf',
      name,
      // Only meaningful in PER_EXAMPLE mode, where a document IS one example.
      exampleId: o.groupBy === PER_EXAMPLE ? key : null,
      metadata: storable(contribution?.metadata || {}, (field) =>
        message(
          '"{field}" of the text "{name}" is longer than {max, number} characters and is not imported.',
          { field, name, max },
        ),
      ),
      body: composed.body,
      tokenEdges: composed.tokenEdges,
      sentences: sentences.map(moved),
      words: words.map(moved),
      mediaBytes: media?.bytes ?? null,
      mediaName: media?.name ?? null,
      warnings: docWarnings,
    });
  }

  // Documents with no ContributionTable name would all collide, so number them.
  if (documents.length > 1) {
    const counts = new Map();
    for (const d of documents) counts.set(d.name, (counts.get(d.name) ?? 0) + 1);
    const seen = new Map();
    for (const d of documents) {
      if (counts.get(d.name) === 1) continue;
      const n = (seen.get(d.name) ?? 0) + 1;
      seen.set(d.name, n);
      d.name = `${d.name} ${n}`;
    }
  }

  // Per-example media (APiCS gives most of its examples an .mp3) has no home:
  // Plaid attaches ONE media file per document, with timing inside it handled
  // by the alignment layer, so a file per sentence cannot be represented.
  const naming = (examples?.rows || [])
    .map((r) => mediaIdsOf(examples, r))
    .filter((ids) => ids.length);
  const unlisted = naming.filter((ids) => ids.some((id) => !mediaIndex.byId.has(id))).length;
  if (unlisted) {
    warnings.push(
      message(
        '{n, plural, one {# example names} other {# examples name}} media the dataset does not list.',
        { n: unlisted },
      ),
    );
  }
  if (unkeptMedia && o.groupBy !== PER_EXAMPLE) {
    warnings.push(
      message(
        '{n, plural, one {# example has} other {# examples have}} their own media file, which only "one document per example" can keep: a Plaid document holds one media file for the whole text.',
        { n: unkeptMedia },
      ),
    );
  }

  for (const [column, n] of undivided) {
    warnings.push(
      message(
        'Values in "{column}" that do not come to one per morpheme are not imported ({n, plural, one {# word} other {# words}}).',
        { column, n },
      ),
    );
  }

  if (unkeptTranslations) {
    warnings.push(
      message(
        '{n, plural, one {# alternative translation is} other {# alternative translations are}} not imported: the line already has a translation in the same field.',
        { n: unkeptTranslations },
      ),
    );
  }

  // A text's recording goes with the text, so another grouping leaves it out,
  // except where a line names it (counted above).
  if (o.groupBy !== BY_CONTRIBUTION) {
    const texts = new Set(
      (examples?.rows || []).map((r) => cell(examples, r, 'contributionReference')),
    );
    const named = new Set(naming.map((ids) => mediaRowOf(mediaIndex, ids)));
    const lost = [...mediaIndex.byContribution].filter(
      ([id, row]) => texts.has(id) && !named.has(row),
    ).length;
    if (lost) {
      warnings.push(
        message(
          '{n, plural, one {The media file of # text is} other {The media files of # texts are}} not imported. Only the grouping “By the dataset’s own text ids” keeps a text’s media file.',
          { n: lost },
        ),
      );
    }
  }

  if (synthesizedBodies) {
    warnings.push(
      message(
        '{n, plural, one {# example} other {# examples}} had no Primary_Text, so the baseline was rebuilt from the analyzed words. Original spacing and punctuation are not recoverable.',
        { n: synthesizedBodies },
      ),
    );
  }

  // --- lexicon (EntryTable + SenseTable) ---
  const entries = dataset.components?.EntryTable;
  const ownLexicon = isOwnExport(entries);
  const senses = dataset.components?.SenseTable;
  // The current export: Plaid_ID on the EntryTable AND on the SenseTable,
  // which the export writes, header and all, whenever it writes entries. An
  // export made before sense rows carried a Plaid_ID (with or without a
  // SenseTable), and a foreign dataset that only kept a Plaid_ID column on its
  // entries, are read the way any dataset is: Description, Definition and
  // Part_Of_Speech fill gloss, definition and pos.
  const ownSenses = ownLexicon && isOwnExport(senses);
  const sensesByEntry = new Map();
  // The field a column of the EntryTable fills.
  const entryField = (name) =>
    decodeColumnName(name.startsWith('Entry_') ? name.slice('Entry_'.length) : name, ownLexicon);
  // A sense row carries what the entry row cannot: its own part of speech,
  // its longer definition, and its columns CLDF has no place for, each a
  // field. A Sense_ prefix, as our own export writes, says the field is the
  // entry's one of that name. Any other column whose name an entry's column or
  // the sense's gloss, definition or part of speech has is a field of its own,
  // since an entry of one sense holds the values of both.
  const senseColumns = senses ? customColumnsOf(senses) : [];
  const senseFields = new Map();
  if (!ownSenses) {
    const taken = new Set(['gloss']);
    if (senses?.byTerm.partOfSpeech) taken.add('pos');
    if (senseColumns.includes('Definition')) taken.add('definition');
    const entryFields = entries ? customColumnsOf(entries).map(entryField) : [];
    for (const column of senseColumns) {
      if (column === 'Definition' || column === 'Plaid_ID') continue;
      const prefixed = column.startsWith('Sense_');
      const wanted = prefixed ? column.slice('Sense_'.length) : column;
      // A reserved name is structure, not a field. A column called
      // Sense_parent would otherwise write a string into the key the sense
      // tree is built from and make the item a child of nothing.
      if (isReservedFieldName(wanted)) continue;
      const name = freeName(new Set([...taken, ...(prefixed ? [] : entryFields)]), wanted, column);
      if (name !== wanted) nameClashes.push({ column, wanted, name });
      taken.add(name);
      senseFields.set(column, name);
    }
  }
  // Our own export writes every field of an item in a column of its own, on
  // the item's own row, and CLDF's Description and Part_Of_Speech only repeat
  // the fields chosen for them, so its lexicon is read from those columns
  // alone. A headword's own meaning row (its Plaid_ID is the headword's) holds
  // nothing the entry row does not, and every other row is a sense.
  const entryPlaidIds = new Map(
    ownSenses ? (entries?.rows || []).map((r) => [cell(entries, r, 'id'), r.Plaid_ID ?? '']) : [],
  );
  for (const row of senses?.rows || []) {
    const key = cell(senses, row, 'entryReference');
    if (ownSenses) {
      const plaidId = row.Plaid_ID ?? '';
      if (plaidId !== '' && plaidId === entryPlaidIds.get(key)) continue;
      const metadata = {};
      for (const name of senseColumns.filter((n) => n.startsWith('Sense_'))) {
        const v = columnCell(senses, row, name);
        const field = decodeColumnName(name.slice('Sense_'.length), true);
        if (v && !isReservedFieldName(field)) metadata[field] = v;
      }
      if (!sensesByEntry.has(key)) sensesByEntry.set(key, []);
      sensesByEntry.get(key).push({ id: cell(senses, row, 'id'), description: '', metadata });
      continue;
    }
    const description = cell(senses, row, 'description');
    if (!description) continue;
    const metadata = {};
    const pos = cell(senses, row, 'partOfSpeech');
    if (pos) metadata.pos = pos;
    const definition = columnCell(senses, row, 'Definition');
    if (definition) metadata.definition = definition;
    // A description that is the definition again is a sense with no gloss.
    const gloss = definition && definition === description ? '' : description;
    for (const [column, name] of senseFields) {
      const v = columnCell(senses, row, column);
      if (v) metadata[name] = v;
    }
    if (!sensesByEntry.has(key)) sensesByEntry.set(key, []);
    sensesByEntry.get(key).push({ id: cell(senses, row, 'id'), description: gloss, metadata });
  }
  const lexicon = [];
  for (const row of entries?.rows || []) {
    const id = cell(entries, row, 'id');
    const form = cell(entries, row, 'headword');
    if (!form) continue;
    const metadata = {};
    const pos = ownSenses ? '' : cell(entries, row, 'partOfSpeech');
    if (pos) metadata.pos = pos;
    // Our own exporter writes this as the ordinal telling entries spelled
    // alike apart. A foreign dataset may put anything under that name, so it
    // is only read as an ordinal when it is one, and otherwise falls through
    // to the custom-column sweep below and lands as a field of its own.
    const homograph = Number(row.Homograph ?? '');
    const ordinal = row.Homograph !== undefined && Number.isInteger(homograph) && homograph > 0;
    if (ordinal) metadata.homograph = homograph;
    const entrySenses = sensesByEntry.get(id) || [];
    const glosses = entrySenses.map((sn) => sn.description);
    // The entry's own gloss, which is what a ONE-sense entry carries. An entry
    // with several senses becomes a headword with one entry per sense, and
    // planLexiconItems clears this off the headword, so the further senses are
    // not folded into a definition here: that wrote a value no vocabulary
    // could ever receive.
    if (glosses.length && !ownSenses) metadata.gloss = glosses[0];
    for (const name of customColumnsOf(entries)) {
      if (name === 'Plaid_ID' || name === 'Vocabulary') continue;
      if (name === 'Homograph' && ordinal) continue;
      const v = columnCell(entries, row, name);
      if (!v) continue;
      const key = entryField(name);
      // As above: a reserved name never becomes a field, so it never reaches
      // an item's metadata from a data column either. That drops a foreign
      // Homograph column whose value is not an ordinal, which has nowhere to
      // go: the name is reserved, so no field of it can exist to hold it.
      if (isReservedFieldName(key)) continue;
      metadata[key] = v;
    }
    // Our own export names the vocabulary each entry came from, so a dataset
    // with several lexicons comes back as several.
    const vocabulary =
      typeof row.Vocabulary === 'string' && row.Vocabulary.trim() ? row.Vocabulary.trim() : null;
    // An entry form is stored without its affix or clitic markers, and markers
    // that name a type set it: a headword "-s" is the suffix "s".
    const read = entryForm(metadata.morphType ?? null, form);
    if (read.morphType) metadata.morphType = read.morphType;
    const kept = (values) =>
      storable(values, (field) =>
        message(
          '"{field}" of the entry "{name}" is longer than {max, number} characters and is not imported.',
          { field, name: read.form, max },
        ),
      );
    lexicon.push({
      id,
      form: read.form,
      metadata: kept(metadata),
      senses: entrySenses.map((sense) => ({ ...sense, metadata: kept(sense.metadata) })),
      vocabulary,
      // Each of its senses is a sense item under it, and it keeps its own
      // values (see planLexiconItems, cldf/plan.js).
      ...(ownSenses ? { ownSenses: true } : {}),
    });
  }

  // --- schema for the setup wizard ---
  // Read off the documents that were actually built rather than from the
  // option names: a translation field is named after its meta language when
  // the dataset has several, so the names are not known in advance, and a
  // field the setup never creates silently loses its annotations.
  const fieldSet = new Map();
  const addField = (name, scope) => {
    const lang = scope === 'Sentence' ? translationLangs.get(name) : null;
    const sentenceRole = scope === 'Sentence' ? sentenceRoles.get(name) : undefined;
    if (name) {
      fieldSet.set(`${scope}:${name}`, {
        name,
        scope,
        ...(lang ? { lang } : {}),
        ...(sentenceRole ? { sentenceRole } : {}),
        ...(boundFields.has(`${scope}:${name}`) ? { bound: true } : {}),
      });
    }
  };
  for (const d of documents) {
    for (const s of d.sentences)
      for (const name of Object.keys(s.fields)) addField(name, 'Sentence');
    for (const w of d.words) {
      // Orthographies ride in token metadata, not in a span layer.
      for (const name of Object.keys(w.fields)) {
        if (!isOrthographyKey(name)) addField(name, 'Word');
      }
      for (const m of w.morphemes)
        for (const name of Object.keys(m.fields)) addField(name, 'Morpheme');
    }
  }
  for (const clash of nameClashes) {
    warnings.push(
      message(
        'Two fields both arrive as "{wanted}". The one in the column "{column}" is imported as "{name}".',
        clash,
      ),
    );
  }
  const orthographies = custom.filter((c) => c.scope === 'Orthography').map((c) => c.name);
  const documentMetadata = [...new Set(documents.flatMap((d) => Object.keys(d.metadata)))].map(
    (name) => ({ name }),
  );

  // --- project language identity ---
  // Our own exporter has to put SOMETHING in a LanguageTable Name, so a project
  // that never named its languages goes out as "Unidentified object language".
  // Reading that back in as the project's language name turns a blank a curator
  // has not filled in yet into placeholder text they now have to notice and
  // clear. A round trip should leave a blank blank.
  // i18n-ignore: names our own export writes, matched against the file
  const PLACEHOLDER_NAMES = new Set(['Unidentified object language', 'Meta language']);
  const pick = (ids) => {
    const lang = ids.size === 1 ? languageById.get([...ids][0]) : null;
    if (lang && PLACEHOLDER_NAMES.has(lang.name)) return { ...lang, name: '' };
    return lang;
  };
  const languages = {
    object: pick(objectLanguageIds) || null,
    meta: pick(primaryMetaLanguageIds) || null,
  };
  if (objectLanguageIds.size > 1) {
    warnings.push(
      message(
        'This dataset covers {n} object languages. A Plaid project documents one, so no language identity was set. Set it under Settings → General → Languages.',
        { n: objectLanguageIds.size },
      ),
    );
  }

  const stats = {
    documents: documents.length,
    sentences: documents.reduce((n, d) => n + d.sentences.length, 0),
    words: documents.reduce((n, d) => n + d.words.length, 0),
    morphemes: documents.reduce(
      (n, d) => n + d.words.reduce((m, w) => m + w.morphemes.length, 0),
      0,
    ),
    unalignedWords,
    lexiconEntries: lexicon.length,
    warnings: warnings.length + documents.reduce((n, d) => n + d.warnings.length, 0),
  };

  return {
    documents,
    languages,
    lexicon,
    schema: { fields: [...fieldSet.values()], orthographies, documentMetadata },
    stats,
    warnings,
  };
}
