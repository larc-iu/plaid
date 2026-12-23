// CLDF (Cross-Linguistic Data Formats, https://cldf.clld.org) serialization.
//
// A CLDF dataset is a set of CSV files plus a CSVW/JSON-LD descriptor
// (`cldf-metadata.json`) that binds columns to an ontology by `propertyUrl`.
// We emit a TextCorpus: `examples.csv` (ExampleTable) is the heart, with
// ContributionTable (one row per document), LanguageTable, optional
// EntryTable/SenseTable from the project's vocabularies, and an optional
// MediaTable. A module declares only its MINIMUM components, so carrying the
// extra ones is conformant.
//
// The mapping is deliberately narrow because CLDF is narrow. One sentence
// becomes one example row:
//
//   Primary_Text    the baseline slice (or a chosen orthography)
//   Analyzed_Word   one tab-separated item per word token, morpheme-segmented
//                   with -/= joints exactly as the interlinear view shows them
//   Gloss           the parallel list, joined from the SAME morpheme array so
//                   the two lines cannot drift out of alignment
//   Translated_Text one chosen sentence field
//
// CLDF has one Gloss slot and one Translated_Text slot, so everything else a
// project annotates is either carried as a custom column (a column with no
// propertyUrl, which conformant readers ignore and humans can still read) or
// dropped. `cldfLossSummary` reports which is which BEFORE the export runs, so
// the lossiness is a stated property rather than a discovery.
//
// Nothing here touches the DOM or the client: `buildCldfDataset` takes loaded
// documents and returns file contents.

import { morphFormOf, joinMorphemeTexts } from '../domain/igtExport.js';
import { splitAnalyzed } from '../import/align.js';
import {
  buildHomographNumbers,
  buildItemNumbers,
  buildSenseTree,
  itemLabel,
  descendantsOf,
  exampleKey,
  exampleRefs,
} from '../domain/vocabDictionary.js';
import { userMetadata } from '../../ui/domain/textDirection.js';
import { SENTENCE_ROLES, readVocabFields } from '../domain/igtConfig.js';
import {
  ENTRY_ROLES,
  FIELD_TYPES,
  exportedVocabFields,
  fieldsWithRole,
} from '../domain/vocabFields.js';
import { phraseSpeakerFor } from '../domain/sentenceSegments.js';
import { writingSystemTag } from '../domain/fieldNames.js';
import { message, msg } from '../../messages.js';

const TERMS = 'http://cldf.clld.org/v1.0/terms.rdf#';
const term = (name) => `${TERMS}${name}`;

/** The baseline (rather than a named orthography) as a Primary_Text source. */
export const BASELINE = '__baseline__';

// ---- CSV (RFC 4180, the CSVW default dialect) ------------------------------

const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csvRow = (cells) => cells.map(csvCell).join(',');

/** Header + rows as CRLF-delimited CSV. */
export const toCsv = (header, rows) => `${[csvRow(header), ...rows.map(csvRow)].join('\r\n')}\r\n`;

// A list cell's items are joined by a separator (tab for the aligned lists), so
// an item may never contain it. Collapse any whitespace that would corrupt the
// list into a single space.
const listItem = (v) => String(v ?? '').replace(/[\t\r\n]+/g, ' ');

// ---- identifiers -----------------------------------------------------------

// CLDF ids are constrained to [a-zA-Z0-9_\-]+ by every module's ID column.
const cldfId = (value, fallback) => {
  const cleaned = String(value ?? '')
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
};

/**
 * A language's dataset id: the most stable identifier it has. Two languages
 * that resolve to the same id are the same language (a monolingual dictionary
 * legitimately glosses in the object language), and collapse to one row.
 */
export const languageId = (lang, fallback) =>
  cldfId(lang?.glottocode || lang?.iso639P3 || lang?.name, fallback);

// ---- column model ----------------------------------------------------------
//
// One description per column drives BOTH the CSV header and the table's schema
// in cldf-metadata.json, so a column can never be written to one and missing
// from the other. `propertyUrl` absent = a custom column (Plaid data with no
// CLDF equivalent). `get(row)` pulls the value out of a prepared row object.

// What CSVW lets a column be called: ASCII letters and digits, a handful of
// punctuation marks, or a percent-encoded octet, and never a leading "_"
// (tabular-metadata §5.6, the `name` production). A Plaid field may be called
// "Free translation", which is none of those, so anything else is written as
// its percent-encoded UTF-8 bytes and the name a person reads goes in `titles`.
// csvw's own validator warns "Invalid column name" otherwise.
const CSVW_NAME_CHAR = /[A-Za-z0-9!$&'()*+,;=:@_~]/;
const utf8 = new TextEncoder();
const percentEncode = (ch) =>
  [...utf8.encode(ch)].map((b) => `%${b.toString(16).toUpperCase().padStart(2, '0')}`).join('');

/** A column name CSVW accepts, reversible with `decodeColumnName` on the way in. */
const columnName = (name) => {
  const out = [...String(name ?? '')]
    .map((ch) => (CSVW_NAME_CHAR.test(ch) ? ch : percentEncode(ch)))
    .join('');
  return out.startsWith('_') ? `%5F${out.slice(1)}` : out;
};

const col = (name, opts = {}) => ({ name: columnName(name), title: String(name), ...opts });

const columnSchema = (c) => {
  const out = { name: c.name };
  if (c.title && c.title !== c.name) out.titles = c.title;
  if (c.required) out.required = true;
  if (c.propertyUrl) out.propertyUrl = term(c.propertyUrl);
  if (c.description) out['dc:description'] = c.description;
  // The name of the field a CLDF column is filled from, so our own import
  // gives that field its own name back rather than the column's.
  if (c.field) out['dc:title'] = c.field;
  // The scope of the field the Gloss column is filled from, "Morpheme" or
  // "Word", so our own import puts every gloss back where it was, whatever
  // LGR_Conformance a sentence gets. CLDF has no term for it.
  if (c.scope) out['dc:type'] = c.scope;
  out.datatype = c.datatype || 'string';
  // A required column whose empty cell is a present, empty value: a sense
  // with nothing in the field chosen for its Description is still a sense.
  if (c.emptyIsValue) out.null = [];
  if (c.separator) {
    out.separator = c.separator;
    // A column's `null` defaults to "", so an empty item in a separated list
    // parses back as a missing value and breaks the alignment (pycldf's
    // Example.igt() raises on it). In an aligned list an empty item is a real,
    // present, empty slot — an unglossed word — so declare that no string in
    // these columns means null.
    out.null = [];
  }
  return out;
};

/**
 * Build one table: drop optional columns that are empty in every row (an
 * enabled-but-unused tier should not leave a dead column behind), except a
 * column marked `keep`, then render the CSV and the matching table schema.
 */
function buildTable({ url, conformsTo, columns, rows, foreignKeys = [] }) {
  const kept = columns.filter(
    (c) => c.required || c.keep || rows.some((r) => (r[c.name] ?? '') !== ''),
  );
  const names = kept.map((c) => c.name);
  const keptNames = new Set(names);
  const schema = { columns: kept.map(columnSchema) };
  const fks = foreignKeys.filter((fk) => keptNames.has(fk.columnReference));
  if (fks.length) schema.foreignKeys = fks;
  const table = { url, tableSchema: schema };
  if (conformsTo) table['dc:conformsTo'] = term(conformsTo);
  return {
    file: {
      path: url,
      data: toCsv(
        names,
        rows.map((r) => names.map((n) => r[n] ?? '')),
      ),
    },
    table,
  };
}

const foreignKey = (columnReference, resource) => ({
  columnReference,
  reference: { resource, columnReference: 'ID' },
});

// ---- interlinear lines -----------------------------------------------------

/** A word token's morpheme-segmented surface form, falling back to the token. */
const analyzedWordOf = (token) => {
  const morphemes = token.morphemes || [];
  const joined = morphemes.length ? joinMorphemeTexts(morphemes, morphemes.map(morphFormOf)) : '';
  return listItem(joined || token.content || '');
};

/** The gloss aligned to that word, built from the same morpheme array. */
const glossOf = (token, field, scope) => {
  if (!field) return '';
  if (scope === 'morpheme') {
    const morphemes = token.morphemes || [];
    if (!morphemes.length) return '';
    return listItem(
      joinMorphemeTexts(
        morphemes,
        morphemes.map((m) => m.annotations?.[field]?.value ?? ''),
      ),
    );
  }
  return listItem(token.annotations?.[field]?.value ?? '');
};

/**
 * The row's Leipzig conformance, which also says what the Gloss column holds:
 * the import believes it (deriveImportOptions). Both lines are built from the
 * same token array, so they are always equal-length: that IS word alignment.
 * A gloss of words is WORD_ALIGNED, whatever its values spell. A gloss of
 * morphemes is MORPHEME_ALIGNED when the gloss of every analyzed word splits
 * into as many pieces as its analysis, counted on the two lines as written, so
 * a word of one morpheme and an empty piece between two joints both count. A
 * word nobody analyzed has an empty slot and no analysis to align. A word of
 * two or more morphemes none of which is glossed also has an empty slot, and
 * leaves its row WORD_ALIGNED.
 */
function lgrConformance(tokens, analyzed, glosses, field, scope) {
  if (!tokens.length) return '';
  const aligned =
    scope === 'morpheme' &&
    !!field &&
    tokens.every(
      (t, i) =>
        !(t.morphemes || []).length ||
        splitAnalyzed(analyzed[i]).length === splitAnalyzed(glosses[i]).length,
    );
  return aligned ? 'MORPHEME_ALIGNED' : 'WORD_ALIGNED';
}

/**
 * The sentence's baseline text, gaps included, or a chosen orthography.
 *
 * Trimmed, because the sentence layer PARTITIONS the text: a sentence span
 * runs to the start of the next one, so it carries the newline that separates
 * them. That separator is not part of the sentence, and leaving it in puts a
 * trailing newline inside a CSV cell.
 */
function primaryTextOf(sentence, source) {
  const tokens = sentence.tokens || [];
  if (source && source !== BASELINE) {
    // A word with no value would be missing from the sentence, so there is no
    // text in this orthography then. Punctuation has a value seldom.
    const missing = (t) =>
      /[\p{L}\p{N}]/u.test(t.content ?? '') && !String(t.orthographies?.[source] ?? '').trim();
    if (tokens.some(missing)) return '';
    return tokens
      .map((t) => t.orthographies?.[source] ?? '')
      .filter((s) => s !== '')
      .join(' ')
      .trim();
  }
  const pieces = sentence.pieces || [];
  if (pieces.length)
    return pieces
      .map((p) => p.content ?? '')
      .join('')
      .trim();
  return tokens
    .map((t) => t.content ?? '')
    .join(' ')
    .trim();
}

// ---- options ---------------------------------------------------------------

export const DEFAULT_CLDF_OPTIONS = Object.freeze({
  glossField: null,
  glossScope: 'morpheme',
  translationField: null,
  commentField: null,
  primaryText: BASELINE,
  extras: { sentence: [], word: [], morpheme: [], orthographies: [] },
  speakers: true,
  dictionary: true,
  includeMedia: true,
});

const resolveOptions = (options) => ({
  ...DEFAULT_CLDF_OPTIONS,
  ...(options || {}),
  extras: { ...DEFAULT_CLDF_OPTIONS.extras, ...(options?.extras || {}) },
});

// Two codes for one language are one tag: `eng` is `en`.
const sameTag = (a, b) =>
  typeof a === 'string' &&
  typeof b === 'string' &&
  writingSystemTag(a).toLowerCase() === writingSystemTag(b).toLowerCase();

/**
 * Which of several fields holding one role fills the CLDF column for it: the
 * first whose recorded language (`lang`) is the meta language's writing-system
 * tag (`languages.meta.tag`), else the first of them. `names` are in the
 * project's or vocabulary's own field order, and `langOf(name)` is a field's
 * stored language. A field's name never decides it.
 */
function standardField(names, langOf, metaTag) {
  const list = names || [];
  return list.find((n) => metaTag && sameTag(langOf(n), metaTag)) ?? list[0] ?? null;
}

/**
 * Defaults from the fields' stored roles (`layers.fieldRoles`, see
 * exportLayers.js): the morpheme field whose Lexicon field holds the gloss
 * role becomes Gloss (else a word field that does), the sentence field whose
 * role is the translation becomes Translated_Text, and the one whose role is a
 * note becomes Comment. Never a field's name. Where several hold a role, the
 * one in the meta language (`languages.meta.tag`) wins, as in the lexicon
 * (`standardField`). Everything else rides along as a custom column, which is
 * the choice that loses nothing until the user narrows it.
 */
export function defaultCldfOptions(layers, languages = null) {
  const roles = layers?.fieldRoles || {};
  const langs = layers?.fieldLangs || {};
  const pick = (names, scope, role) =>
    standardField(
      (names || []).filter((n) => roles[`${scope}:${n}`] === role),
      (n) => langs[`${scope}:${n}`],
      languages?.meta?.tag,
    );
  const glossField = pick(layers?.morphFields, 'Morpheme', ENTRY_ROLES.GLOSS);
  const glossScope = glossField ? 'morpheme' : 'word';
  const wordGloss = glossField ? null : pick(layers?.wordFields, 'Word', ENTRY_ROLES.GLOSS);
  const translationField = pick(layers?.sentFields, 'Sentence', SENTENCE_ROLES.TRANSLATION);
  const commentField = pick(layers?.sentFields, 'Sentence', SENTENCE_ROLES.NOTE);
  // A field is identified by (scope, name), never by name alone. The setup
  // wizard gives a project a word `Gloss` AND a morpheme `Gloss` by default, so
  // a flat name set excluded the word one as "already bound" when only the
  // morpheme one was, and it then fell out of `extras.word` too: neither bound
  // nor carried, dropped from the export in silence. Exclude per scope instead.
  const boundSent = new Set([translationField, commentField]);
  const boundGloss = glossField ?? wordGloss;
  const notGloss = (scope) => (n) => !(glossScope === scope && n === boundGloss);
  return {
    ...DEFAULT_CLDF_OPTIONS,
    glossField: boundGloss,
    glossScope,
    translationField,
    commentField,
    primaryText: BASELINE,
    extras: {
      sentence: (layers?.sentFields || []).filter((n) => !boundSent.has(n)),
      word: (layers?.wordFields || []).filter(notGloss('word')),
      morpheme: (layers?.morphFields || []).filter(notGloss('morpheme')),
      orthographies: [...(layers?.orthographies || [])],
    },
  };
}

/**
 * Whether the preset fills one of CLDF's own columns from this tier. A tier is
 * its kind (sentence, word, morpheme or orthography) and its name, never the
 * name alone: a word `Gloss` is not the morpheme `Gloss`, and a field named
 * IPA is not the orthography IPA.
 */
export function cldfBinds(options, kind, name) {
  const o = resolveOptions(options);
  if (kind === 'sentence') return name === o.translationField || name === o.commentField;
  if (kind === 'orthography') return name === o.primaryText;
  return kind === o.glossScope && name === o.glossField;
}

/**
 * What this preset does with each tier of the project: bound to a CLDF term,
 * carried as a custom column, or dropped. Rendered in the preset editor so the
 * loss is visible before the export runs.
 */
export function cldfLossSummary(layers, options) {
  const o = resolveOptions(options);
  const mapped = [];
  const custom = [];
  const dropped = [];
  const label = (name, kind) => {
    switch (kind) {
      case 'sentence':
        return message('{name} (sentence)', { name });
      case 'word':
        return message('{name} (word)', { name });
      case 'morpheme':
        return message('{name} (morpheme)', { name });
      default:
        return message('{name} (orthography)', { name });
    }
  };

  if (o.glossField) mapped.push(`${o.glossField} → Gloss`);
  if (o.translationField) mapped.push(`${o.translationField} → Translated_Text`);
  if (o.commentField) mapped.push(`${o.commentField} → Comment`);
  if (o.primaryText !== BASELINE) mapped.push(`${o.primaryText} → Primary_Text`);

  const bucket = (names, kind, extras) => {
    for (const name of names || []) {
      if (cldfBinds(o, kind, name)) continue;
      (extras.includes(name) ? custom : dropped).push(label(name, kind));
    }
  };
  bucket(layers?.sentFields, 'sentence', o.extras.sentence);
  bucket(layers?.wordFields, 'word', o.extras.word);
  bucket(layers?.morphFields, 'morpheme', o.extras.morpheme);
  bucket(layers?.orthographies, 'orthography', o.extras.orthographies);
  return { mapped, custom, dropped, inherent: INHERENT_LOSSES };
}

// What the FORMAT cannot carry, whatever the preset is set to. CLDF aligns
// morphemes by their position in a tab-separated cell and has no column for any
// of this, so no option can turn it back on. It is listed because the panel
// beside it lists per-field losses and reads, otherwise, as the whole story: a
// round trip through CLDF came back with 1,062 vocabulary links and 1,062
// provenance marks gone and nothing on screen had said they would be. The
// place that shows them translates them.
const INHERENT_LOSSES = [
  msg('Vocabulary links from words and morphemes to their entries'),
  msg('Provenance marks: machine-made and confirmed values arrive looking hand-made'),
  msg('Morpheme types, except the clitics the joints in the aligned cell still carry'),
  msg(
    'Analyses with no values that only repeat the word, or split it at its own - or =: they come back unanalyzed',
  ),
];

// ---- the dataset ------------------------------------------------------------

/**
 * A lexicon column's description: its field, and the writing system the
 * field records (`lang`), so a reader can tell which language each column is
 * in and where the other languages' glosses went.
 */
const lexiconColumnDescription = (field, langs) => {
  const tags = [...langs];
  // i18n-ignore: written into the dataset
  const from = `Lexicon field "${field}" from the originating Plaid project`;
  // i18n-ignore: written into the dataset
  return tags.length ? `${from}, in the writing system ${tags.join(', ')}.` : `${from}.`;
};

const metadataColumnName = (raw, used) => {
  const base =
    String(raw ?? '')
      .replace(/[\r\n",]+/g, ' ')
      .trim() || 'Field';
  let name = base;
  for (let n = 2; used.has(name); n++) name = `${base} (${n})`;
  used.add(name);
  return name;
};

/**
 * documents: [{ igtDoc, mediaFile, mediaType }] in export order.
 * vocabularies: [{ id, name, config, items }] (empty to skip the dictionary).
 * Returns { files: [{path, data}], warnings: [string] }.
 */
export function buildCldfDataset({
  project,
  languages,
  documents = [],
  vocabularies = [],
  options,
  exportedAt = null,
}) {
  const o = resolveOptions(options);
  const warnings = [];

  // --- languages ---
  const objId = languageId(languages?.object, 'object');
  const metaId = languageId(languages?.meta, 'meta');
  // A language row needs a name or a code. A writing-system tag alone (what a
  // FLEx import records) is not a language identifier, so it writes no row.
  const hasMeta = !!(
    languages?.meta &&
    (languages.meta.name || languages.meta.glottocode || languages.meta.iso639P3)
  );
  const languageRows = [];
  const pushLanguage = (id, lang, fallbackName) => {
    languageRows.push({
      ID: id,
      Name: lang?.name || fallbackName,
      Glottocode: lang?.glottocode || '',
      ISO639P3code: lang?.iso639P3 || '',
      Latitude: lang?.latitude ?? '',
      Longitude: lang?.longitude ?? '',
    });
  };
  pushLanguage(objId, languages?.object, 'Unidentified object language');
  if (hasMeta && metaId !== objId) pushLanguage(metaId, languages?.meta, 'Meta language');
  if (!languages?.object?.glottocode && !languages?.object?.iso639P3) {
    warnings.push(
      message(
        'The object language has no Glottocode or ISO 639-3 code, so this dataset cannot be linked to other CLDF datasets.',
      ),
    );
  }
  // A translation with no stated meta language is a dangling claim, so say so.
  if (o.translationField && !hasMeta) {
    warnings.push(
      message(
        'The meta language has no name, Glottocode or ISO 639-3 code, so translations carry no Meta_Language_ID.',
      ),
    );
  }

  // --- contributions (one per document) + examples ---
  const contributionRows = [];
  // Sentences with words or values whose Primary_Text would be empty.
  let leftOut = 0;
  // Sentences with no text in the chosen orthography, written with the baseline's.
  let fellBack = 0;
  const exampleRows = [];
  const mediaRows = [];
  // Which example row a token sits in, so a sense's promoted examples can name
  // the rows their sentences became. Only the documents in this export are in
  // it: an example pointing outside the scope has no row to reference. Built
  // only when something actually points into a document, since it holds an
  // entry per token in the corpus.
  const exampleIdByToken = new Map();
  const wantExampleLinks =
    o.dictionary &&
    vocabularies.some((v) => (v.items || []).some((it) => exampleRefs(it).length > 0));
  const metadataNames = new Map();
  // Reserved because the ContributionTable always writes them.
  const usedMetadataColumns = new Set(['ID', 'Name', 'Plaid_ID']);
  // Document metadata the importer reads back off a CLDF term, so writing it
  // to that term's own column is what makes the round trip lossless. Renaming
  // "Description" out of the way instead turned it into "Description (2)".
  // Source stays untermed on purpose: CLDF's source is a list of BibTeX keys
  // resolved against sources.bib, and a Plaid metadata string is not that.
  const CONTRIBUTION_TERMS = {
    Description: 'description',
    Contributor: 'contributor',
    Citation: 'citation',
  };
  const termedMetadata = new Set();

  documents.forEach(({ igtDoc, mediaFile = null, mediaType = '' }, docIndex) => {
    const doc = igtDoc.document || {};
    const contributionId = String(docIndex + 1);
    const contribution = {
      ID: contributionId,
      Name: doc.name ?? '',
      Plaid_ID: doc.id ?? '',
    };
    for (const [key, value] of Object.entries(userMetadata(doc.metadata))) {
      if (value === null || value === undefined || value === '') continue;
      if (CONTRIBUTION_TERMS[key]) {
        termedMetadata.add(key);
        contribution[key] = String(value);
        continue;
      }
      if (!metadataNames.has(key)) {
        metadataNames.set(key, metadataColumnName(key, usedMetadataColumns));
      }
      // Keyed by the column's encoded name, which is what `col` declares and
      // what buildTable looks up. The raw name dropped "Recording date".
      contribution[columnName(metadataNames.get(key))] = String(value);
    }
    contributionRows.push(contribution);

    if (mediaFile) {
      mediaRows.push({
        ID: `m${docIndex + 1}`,
        Name: doc.name ?? '',
        Media_Type: mediaType || 'application/octet-stream',
        // The file rides in this same archive, so the URL is relative to the
        // metadata descriptor. Path_In_Zip is for a file inside a DIFFERENT
        // zip that Download_URL points at, which is not our situation. A
        // "#" or a "%" in a name is escaped, or a reader takes it for part of
        // the URL's own syntax.
        Download_URL: mediaFile.split('/').map(encodeURIComponent).join('/'),
        Contribution_ID: contributionId,
      });
    }

    const alignmentTokens = igtDoc.alignmentTokens || [];
    const surfaceWords = !o.primaryText || o.primaryText === BASELINE;
    (igtDoc.sortedSentences || []).forEach((sentence, i) => {
      const tokens = sentence.tokens || [];
      // Primary_Text is required. A sentence with a word that has no value in
      // the chosen orthography takes the baseline's text, and one that is only
      // whitespace is no example. Position and ID keep the sentence's place in
      // its text.
      let primaryText = primaryTextOf(sentence, o.primaryText);
      if (primaryText === '' && !surfaceWords) {
        primaryText = primaryTextOf(sentence, BASELINE);
        if (primaryText !== '') fellBack += 1;
      }
      if (primaryText === '') {
        const said = Object.values(sentence.annotations || {}).some(
          (a) => String(a?.value ?? '').trim() !== '',
        );
        if (tokens.length || said) leftOut += 1;
        return;
      }
      const analyzed = tokens.map(analyzedWordOf);
      const glosses = tokens.map((t) => glossOf(t, o.glossField, o.glossScope));
      const translated = o.translationField
        ? (sentence.annotations?.[o.translationField]?.value ?? '')
        : '';
      const row = {
        ID: `${contributionId}-${i + 1}`,
        Language_ID: objId,
        Primary_Text: primaryText,
        Analyzed_Word: analyzed.join('\t'),
        // Unbound, one empty slot per word, so the line still aligns.
        Gloss: glosses.join('\t'),
        Translated_Text: translated,
        Meta_Language_ID: hasMeta ? metaId : '',
        LGR_Conformance: lgrConformance(tokens, analyzed, glosses, o.glossField, o.glossScope),
        Comment: o.commentField ? (sentence.annotations?.[o.commentField]?.value ?? '') : '',
        Contribution_ID: contributionId,
        Position: String(i + 1),
        Plaid_ID: sentence.id ?? '',
        // Each word as it stands in Primary_Text, so our own import can place
        // words that share a whitespace run. Only when Primary_Text is the
        // baseline, since an orthography's text holds other words.
        Surface_Word: surfaceWords ? tokens.map((t) => listItem(t.content ?? '')).join('\t') : '',
      };
      if (o.speakers) row.Speaker = phraseSpeakerFor(sentence, alignmentTokens) || '';
      for (const name of o.extras.sentence) {
        row[columnName(`Sentence_${name}`)] = sentence.annotations?.[name]?.value ?? '';
      }
      for (const name of o.extras.word) {
        row[columnName(`Word_${name}`)] = tokens
          .map((t) => listItem(t.annotations?.[name]?.value ?? ''))
          .join('\t');
      }
      for (const name of o.extras.morpheme) {
        row[columnName(`Morpheme_${name}`)] = tokens
          .map((t) => {
            const morphemes = t.morphemes || [];
            return morphemes.length
              ? listItem(
                  joinMorphemeTexts(
                    morphemes,
                    morphemes.map((m) => m.annotations?.[name]?.value ?? ''),
                  ),
                )
              : '';
          })
          .join('\t');
      }
      for (const name of o.extras.orthographies) {
        row[columnName(`Orthography_${name}`)] = tokens
          .map((t) => listItem(t.orthographies?.[name] ?? ''))
          .join('\t');
      }
      if (wantExampleLinks) {
        for (const t of tokens) {
          exampleIdByToken.set(exampleKey(doc.id, t.id), row.ID);
          for (const m of t.morphemes || []) {
            exampleIdByToken.set(exampleKey(doc.id, m.id), row.ID);
          }
        }
      }
      exampleRows.push(row);
    });
  });

  if (fellBack) {
    warnings.push(
      message(
        '{n, plural, one {# sentence has a word with no text in the {orthography} orthography, and its Primary_Text is the baseline text.} other {# sentences have a word with no text in the {orthography} orthography, and their Primary_Text is the baseline text.}}',
        { n: fellBack, orthography: o.primaryText },
      ),
    );
  }
  if (leftOut) {
    warnings.push(
      message(
        '{n, plural, one {# sentence has no text in the Primary_Text line and was left out.} other {# sentences have no text in the Primary_Text line and were left out.}}',
        { n: leftOut },
      ),
    );
  }

  // --- dictionary (entries + senses) ---
  //
  // Every item's every field is written on the item's own row, in a column of
  // its own: a headword's on its entry row (Entry_<field>), a sense's on its
  // sense row (Sense_<field>). That is what our own import reads back. CLDF's
  // own columns (Part_Of_Speech, Description) repeat the field chosen for
  // each, for every other reader: of the fields holding the part-of-speech,
  // gloss and definition role, the one in the meta language, else the first
  // (`standardField`). Choosing the FIRST used to put a second language's
  // gloss in Description and drop every sense without one.
  const entryRows = [];
  const senseRows = [];
  const extraVocabColumns = new Map();
  const extraSenseColumns = new Map();
  let entriesWithoutSense = 0;
  if (o.dictionary) {
    let entryN = 0;
    let senseN = 0;
    const metaTag = languages?.meta?.tag || '';
    for (const vocab of vocabularies) {
      const specs = exportedVocabFields(readVocabFields(vocab.config));
      const fieldSpecs = Object.fromEntries(specs.map((f) => [f.name, f]));
      const fields = specs.map((f) => f.name);
      const chosen = (role) =>
        standardField(
          fieldsWithRole(specs, role).map((f) => f.name),
          (name) => fieldSpecs[name]?.lang,
          metaTag,
        );
      const glossKey = chosen(ENTRY_ROLES.GLOSS);
      const definitionKey = chosen(ENTRY_ROLES.DEFINITION);
      const posKey = chosen(ENTRY_ROLES.POS);
      const meanings = new Set(
        specs
          .filter((f) => f.role === ENTRY_ROLES.GLOSS || f.role === ENTRY_ROLES.DEFINITION)
          .map((f) => f.name),
      );
      const text = (v) => (v === null || v === undefined ? '' : String(v));
      // A reference field holds another entry's id, which means nothing
      // outside this project, so it is written the way the vocabulary shows
      // it: the entry's form and its number.
      const byId = new Map((vocab.items || []).map((it) => [it.id, it]));
      const numbers = buildItemNumbers(vocab.items || []);
      const homographs = buildHomographNumbers(vocab.items || []);
      const refLabel = (id) => itemLabel(byId.get(id), numbers);
      const writeFields = (row, m, prefix, columns) => {
        for (const field of fields) {
          const value = m[field];
          if (value === null || value === undefined || value === '') continue;
          const written =
            fieldSpecs[field]?.type === FIELD_TYPES.ITEM
              ? (Array.isArray(value) ? value : [value]).map(refLabel).filter(Boolean).join('; ')
              : String(value);
          if (written === '') continue;
          const name = columnName(`${prefix}${field}`);
          // The writing system each field records, from every vocabulary
          // writing the column, said in the column's description.
          if (!columns.has(name)) columns.set(name, { field, langs: new Set() });
          const lang = fieldSpecs[field]?.lang;
          if (lang) columns.get(name).langs.add(lang);
          row[name] = written;
        }
      };
      // The gloss, else the definition, for CLDF's Description. Empty when a
      // sense has neither, which a sense row still is.
      const describe = (m) => text(m[glossKey]) || text(m[definitionKey]);
      // The sentences the item's promoted examples point into, when this
      // export carries the documents they live in.
      const examplesOf = (item) =>
        [
          ...new Set(
            exampleRefs(item)
              .map((ref) => exampleIdByToken.get(exampleKey(ref.document, ref.token)))
              .filter(Boolean),
          ),
        ].join(' ');
      // Every headword is an entry; its senses (and theirs, flattened, since
      // CLDF has no deeper level) are its senses. A headword's own gloss or
      // definition is its first sense.
      const tree = buildSenseTree(vocab.items || []);
      for (const item of tree.roots) {
        entryN += 1;
        const entryId = `e${entryN}`;
        const meta = item.metadata || {};
        const entry = {
          ID: entryId,
          Language_ID: objId,
          Headword: item.form ?? '',
          Part_Of_Speech: text(posKey ? meta[posKey] : ''),
          // Which of the entries spelled alike this one is, the number igt
          // shows (as LIFT's order and the LaTeX book). Row order alone does
          // not survive a round trip through a tool that reorders.
          Homograph: String(homographs.get(item.id) ?? ''),
          Vocabulary: vocab.name ?? '',
          Plaid_ID: item.id ?? '',
        };
        writeFields(entry, meta, 'Entry_', extraVocabColumns);
        entryRows.push(entry);

        // The headword's own meaning, as CLDF readers expect it, when any of
        // its gloss or definition fields holds a value, in the chosen
        // language or not (an empty Description then). Its values are all on
        // the entry row, so the row carries nothing else, and our import
        // knows it by its Plaid_ID.
        let wrote = 0;
        if ([...meanings].some((f) => text(meta[f]) !== '')) {
          senseN += 1;
          wrote += 1;
          senseRows.push({
            ID: `s${senseN}`,
            Entry_ID: entryId,
            Description: describe(meta),
            Example_IDs: examplesOf(item),
            Plaid_ID: item.id ?? '',
          });
        }
        // Every sense below the headword is a sense row, whatever it holds.
        for (const sense of descendantsOf(tree, item.id)) {
          const m = sense.metadata || {};
          senseN += 1;
          wrote += 1;
          const row = {
            ID: `s${senseN}`,
            Entry_ID: entryId,
            Description: describe(m),
            Part_Of_Speech: text(posKey ? m[posKey] : ''),
            Example_IDs: examplesOf(sense),
            Plaid_ID: sense.id ?? '',
          };
          writeFields(row, m, 'Sense_', extraSenseColumns);
          senseRows.push(row);
        }
        if (!wrote) entriesWithoutSense += 1;
      }
    }
    if (entriesWithoutSense > 0) {
      warnings.push(
        message(
          '{n, plural, one {# lexicon entry has no gloss or definition, so it has no sense row.} other {# lexicon entries have no gloss or definition, so they have no sense row.}}',
          { n: entriesWithoutSense },
        ),
      );
    }
  }

  // --- tables ---
  const built = [];
  // A table with no rows is left out, except the one the module the dataset
  // claims to be requires: a TextCorpus without an ExampleTable is not a
  // TextCorpus, and pycldf says so. A corpus whose texts are not analyzed has
  // no examples and is still a corpus.
  const add = (spec) => {
    if (!spec.rows.length && !spec.keepEmpty) return;
    built.push(buildTable(spec));
  };

  add({
    url: 'languages.csv',
    conformsTo: 'LanguageTable',
    rows: languageRows,
    columns: [
      col('ID', { required: true, propertyUrl: 'id' }),
      col('Name', { propertyUrl: 'name' }),
      col('Glottocode', { propertyUrl: 'glottocode' }),
      col('ISO639P3code', { propertyUrl: 'iso639P3code' }),
      col('Latitude', { propertyUrl: 'latitude', datatype: 'decimal' }),
      col('Longitude', { propertyUrl: 'longitude', datatype: 'decimal' }),
    ],
  });

  add({
    url: 'contributions.csv',
    conformsTo: 'ContributionTable',
    rows: contributionRows,
    columns: [
      col('ID', { required: true, propertyUrl: 'id' }),
      col('Name', { propertyUrl: 'name' }),
      // i18n-ignore: written into the dataset
      col('Plaid_ID', { description: 'The document id in the originating Plaid project.' }),
      ...[...termedMetadata].map((key) => col(key, { propertyUrl: CONTRIBUTION_TERMS[key] })),
      ...[...metadataNames.values()].map((name) =>
        // i18n-ignore: written into the dataset
        col(name, { description: 'Document metadata from the originating Plaid project.' }),
      ),
    ],
  });

  add({
    url: 'examples.csv',
    keepEmpty: true,
    conformsTo: 'ExampleTable',
    rows: exampleRows,
    foreignKeys: [
      foreignKey('Language_ID', 'languages.csv'),
      foreignKey('Meta_Language_ID', 'languages.csv'),
      foreignKey('Contribution_ID', 'contributions.csv'),
    ],
    columns: [
      col('ID', { required: true, propertyUrl: 'id' }),
      col('Language_ID', { required: true, propertyUrl: 'languageReference' }),
      col('Primary_Text', { required: true, propertyUrl: 'primaryText' }),
      // The interlinear lines stay when every value in them is empty, bound or
      // not: pycldf's Example.igt reads each by name and fails when the column
      // is not there.
      col('Analyzed_Word', { propertyUrl: 'analyzedWord', separator: '\t', keep: true }),
      col('Gloss', {
        propertyUrl: 'gloss',
        separator: '\t',
        keep: true,
        field: o.glossField || null,
        scope: o.glossField ? (o.glossScope === 'morpheme' ? 'Morpheme' : 'Word') : null,
      }),
      col('Translated_Text', {
        propertyUrl: 'translatedText',
        keep: true,
        field: o.translationField || null,
      }),
      col('Meta_Language_ID', { propertyUrl: 'metaLanguageReference' }),
      col('LGR_Conformance', { propertyUrl: 'lgrConformance' }),
      col('Comment', { propertyUrl: 'comment', field: o.commentField || null }),
      col('Contribution_ID', { propertyUrl: 'contributionReference' }),
      col('Position', { propertyUrl: 'position', datatype: 'integer' }),
      // i18n-ignore: written into the dataset
      col('Plaid_ID', { description: 'The sentence token id in the originating Plaid project.' }),
      col('Surface_Word', {
        // i18n-ignore: written into the dataset
        description: 'Each word as it stands in Primary_Text, aligned with Analyzed_Word.',
        separator: '\t',
      }),
      // i18n-ignore: written into the dataset
      col('Speaker', { description: 'Speaker of this sentence, from the time-alignment layer.' }),
      ...o.extras.sentence.map((n) =>
        // i18n-ignore: written into the dataset
        col(`Sentence_${n}`, { description: `Sentence-scoped "${n}" annotation.` }),
      ),
      ...o.extras.word.map((n) =>
        col(`Word_${n}`, {
          // i18n-ignore: written into the dataset
          description: `Word-scoped "${n}" annotation, aligned with Analyzed_Word.`,
          separator: '\t',
        }),
      ),
      ...o.extras.morpheme.map((n) =>
        col(`Morpheme_${n}`, {
          // i18n-ignore: written into the dataset
          description: `Morpheme-scoped "${n}" annotation, aligned with Analyzed_Word.`,
          separator: '\t',
        }),
      ),
      ...o.extras.orthographies.map((n) =>
        col(`Orthography_${n}`, {
          // i18n-ignore: written into the dataset
          description: `The "${n}" orthography, aligned with Analyzed_Word.`,
          separator: '\t',
        }),
      ),
    ],
  });

  add({
    url: 'entries.csv',
    conformsTo: 'EntryTable',
    rows: entryRows,
    foreignKeys: [foreignKey('Language_ID', 'languages.csv')],
    columns: [
      col('ID', { required: true, propertyUrl: 'id' }),
      col('Language_ID', { required: true, propertyUrl: 'languageReference' }),
      col('Headword', { required: true, propertyUrl: 'headword' }),
      col('Part_Of_Speech', { propertyUrl: 'partOfSpeech' }),
      col('Homograph', {
        // i18n-ignore: written into the dataset
        description: 'Which of the entries spelled alike this one is, counting from 1.',
      }),
      // i18n-ignore: written into the dataset
      col('Vocabulary', { description: 'The Plaid vocabulary layer this entry came from.' }),
      // i18n-ignore: written into the dataset
      col('Plaid_ID', { description: 'The vocabulary item id in the originating Plaid project.' }),
      ...[...extraVocabColumns.values()].map(({ field, langs }) =>
        col(`Entry_${field}`, { description: lexiconColumnDescription(field, langs) }),
      ),
    ],
  });

  add({
    url: 'senses.csv',
    conformsTo: 'SenseTable',
    rows: senseRows,
    // Written with its Plaid_ID column whenever there are entries, even with
    // no sense rows: the two tables both holding Plaid_ID is what tells our
    // import this is the current export (see buildCldfDocuments).
    keepEmpty: entryRows.length > 0,
    foreignKeys: [foreignKey('Entry_ID', 'entries.csv'), foreignKey('Example_IDs', 'examples.csv')],
    columns: [
      col('ID', { required: true, propertyUrl: 'id' }),
      col('Entry_ID', { required: true, propertyUrl: 'entryReference' }),
      col('Description', { required: true, propertyUrl: 'description', emptyIsValue: true }),
      col('Part_Of_Speech', { propertyUrl: 'partOfSpeech' }),
      col('Example_IDs', { propertyUrl: 'exampleReference', separator: ' ' }),
      col('Plaid_ID', {
        // i18n-ignore: written into the dataset
        description: 'The vocabulary item id in the originating Plaid project.',
        keep: true,
      }),
      ...[...extraSenseColumns.values()].map(({ field, langs }) =>
        col(`Sense_${field}`, { description: lexiconColumnDescription(field, langs) }),
      ),
    ],
  });

  add({
    url: 'media.csv',
    conformsTo: 'MediaTable',
    rows: mediaRows,
    foreignKeys: [foreignKey('Contribution_ID', 'contributions.csv')],
    columns: [
      col('ID', { required: true, propertyUrl: 'id' }),
      col('Name', { propertyUrl: 'name' }),
      col('Media_Type', { required: true, propertyUrl: 'mediaType' }),
      col('Download_URL', { propertyUrl: 'downloadUrl', datatype: 'anyURI' }),
      col('Contribution_ID', { propertyUrl: 'contributionReference' }),
    ],
  });

  const metadata = {
    '@context': ['http://www.w3.org/ns/csvw', { '@language': 'en' }],
    'dc:conformsTo': term('TextCorpus'),
    'dc:title': project?.name || 'Plaid export',
    'dc:description':
      'Interlinear glossed text exported from Plaid. Columns without a propertyUrl carry ' +
      'project-specific annotation that has no CLDF equivalent.',
    ...(exportedAt ? { 'dc:created': exportedAt } : {}),
    dialect: { commentPrefix: null },
    tables: built.map((b) => b.table),
  };

  return {
    files: [
      { path: 'cldf-metadata.json', data: `${JSON.stringify(metadata, null, 2)}\n` },
      ...built.map((b) => b.file),
    ],
    warnings,
  };
}
