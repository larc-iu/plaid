// Search hits as a spreadsheet: one row per hit token, the columns a person
// reads (document, sentence, context, the fields at the hit's level), and the
// three a spreadsheet brings back to Bulk Edit's "Update from a spreadsheet"
// (sheetPlan.js): the token's id, its document's id, and a check of the row as
// it was downloaded. Pure: no client, no React.
//
// The file is CSV as Excel reads it (utils/csv.js). A cell Excel would read as
// a formula gets one more apostrophe in front, and the upload takes exactly
// one off again (unguardCell), so every value survives the trip, one that
// really starts with an apostrophe included.

import { cpSlicer } from '@larc-iu/plaid-client';
import { morphFormOf } from '@/domain/igtExport.js';
import { BOM, csvLine } from '@/utils/csv.js';
import { translationFieldOf, translationFieldsOf } from '@/domain/sentenceRole.js';

/** The most rows a download writes or an upload reads. */
export const CSV_ROW_CAP = 20000;

// The columns the file always has (those of the hit's level), by their exact
// headers. The upload finds the ids by these and offers every other column
// as a field to write. Stored in the file, so English.
export const COLUMNS = Object.freeze({
  document: 'Document',
  sentence: 'Sentence',
  left: 'Left context',
  word: 'Word',
  morpheme: 'Morpheme',
  right: 'Right context',
  text: 'Text',
  translation: 'Translation',
  link: 'Link',
  id: 'Plaid ID',
  docId: 'Document ID',
  check: 'Check',
});
export const FIXED_HEADERS = Object.freeze(Object.values(COLUMNS));

// A field's column header: its name, with " (field)" after one that is
// already a fixed column's, as the vocabulary TSV handles a field named Number.
export const fieldHeader = (name) => (FIXED_HEADERS.includes(name) ? `${name} (field)` : name);

// ---- the check ---------------------------------------------------------------

const UNIT = String.fromCharCode(31);
const RECORD = String.fromCharCode(30);
const nfc = (s) => String(s ?? '').normalize('NFC');

// FNV-1a, 32 bits, over the string's UTF-16 code units.
const fnv1a = (s) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
};

// What a value's provenance says about who stands behind it: whether it has
// any origin mark (`prov`), and whether it is confirmed.
const provMark = (metadata) =>
  `${metadata?.prov != null ? 'p' : ''}${metadata?.provConfirmed ? 'c' : ''}`;

/**
 * The check of a hit as it reads now: `k` and eight hex digits of a hash of
 * its form and the value of every field at its level that holds one, by the
 * field's layer id, each with its provenance mark. So a value confirmed or
 * taken over since the download changes the check, as an edit does. Every
 * string is read in NFC, so a value stored in
 * another Unicode form checks the same. An empty field is left out, so a
 * field added to the project later changes no check. `layers` is the
 * level's span layers ([{id, name}]) and `annotations` the entity's, keyed by
 * field name.
 */
export const rowCheck = (form, annotations, layers) => {
  const parts = [nfc(form)];
  const byId = [...(layers || [])].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const l of byId) {
    const span = annotations?.[l.name];
    const value = span?.value;
    if (value == null || String(value) === '') continue;
    parts.push(`${l.id}${UNIT}${nfc(value)}${UNIT}${provMark(span.metadata)}`);
  }
  return `k${fnv1a(parts.join(RECORD)).toString(16).padStart(8, '0')}`;
};

// ---- where the hits are ----------------------------------------------------------

/**
 * Every stored token of a derived document by id, at its level: Map id ->
 * { level, sentence, sentenceIndex, word, morpheme, entity, form }, in reading
 * order. `entity` is the token itself (a sentence, a word or a stored
 * morpheme), `form` what it reads as, and `slice` the document's cpSlicer. A
 * virtual morpheme is not stored and has no id a file could hold.
 */
export function tokensById(doc, slice = cpSlicer(doc.body || '')) {
  const out = new Map();
  (doc.sentences || []).forEach((sentence, sentenceIndex) => {
    const form = slice(sentence.begin, sentence.end);
    out.set(sentence.id, { level: 'sentence', sentence, sentenceIndex, entity: sentence, form });
    for (const word of sentence.tokens || []) {
      out.set(word.id, {
        level: 'word',
        sentence,
        sentenceIndex,
        word,
        entity: word,
        form: word.content,
      });
      for (const morpheme of word.morphemes || []) {
        if (morpheme.virtual) continue;
        out.set(morpheme.id, {
          level: 'morpheme',
          sentence,
          sentenceIndex,
          word,
          morpheme,
          entity: morpheme,
          form: morphFormOf(morpheme),
        });
      }
    }
  });
  return out;
}

/**
 * The hits at `level` ('word', 'morpheme' or 'sentence') in one derived
 * document, in reading order, as tokensById gives a token. `hitIds` holds the
 * ids of the tokens the queries answered, as strings.
 */
export const hitEntities = (doc, level, hitIds) =>
  [...tokensById(doc)]
    .filter(([id, h]) => h.level === level && hitIds.has(String(id)))
    .map(([, h]) => h);

// ---- the table -------------------------------------------------------------------

// The span layers at `level`, [{id, name}], in the project's order.
export const levelLayers = (layerInfo, level) => layerInfo?.spanLayers?.[level] || [];

/**
 * The header of a hits file at `level`. `translation` says whether the
 * project has a translation field, which word and morpheme rows show.
 */
export function hitsHeader(layerInfo, level, translation) {
  const c = COLUMNS;
  const fields = levelLayers(layerInfo, level).map((l) => fieldHeader(l.name));
  const lead =
    level === 'sentence'
      ? [c.document, c.sentence, c.text]
      : [
          c.document,
          c.sentence,
          c.left,
          c.word,
          ...(level === 'morpheme' ? [c.morpheme] : []),
          c.right,
          ...(translation ? [c.translation] : []),
        ];
  return [...lead, ...fields, c.link, c.id, c.docId, c.check];
}

/** Whether a project's hits files carry a Translation column. */
export const hasTranslation = (layerInfo) =>
  translationFieldsOf(layerInfo?.spanLayers?.sentence).length > 0;

/**
 * The rows of one document's hits at `level`, cells in hitsHeader's order. `linkOf(docId,
 * sentenceId)` is the absolute address that opens the sentence in Analyze.
 */
export function hitsRows(doc, level, hitIds, { layerInfo, translation, linkOf }) {
  const layers = levelLayers(layerInfo, level);
  const translationNames = translationFieldsOf(doc.layerInfo?.spanLayers?.sentence);
  const slice = cpSlicer(doc.body || '');
  const docName = doc.document?.name || '(untitled)';
  return hitEntities(doc, level, hitIds).map((h) => {
    const s = h.sentence;
    const lead =
      level === 'sentence'
        ? [docName, h.sentenceIndex + 1, h.form]
        : [
            docName,
            h.sentenceIndex + 1,
            slice(s.begin, h.word.begin).trim(),
            h.word.content,
            ...(level === 'morpheme' ? [h.form] : []),
            slice(h.word.end, s.end).trim(),
            ...(translation
              ? [s.annotations?.[translationFieldOf(translationNames, s.annotations)]?.value ?? '']
              : []),
          ];
    const values = layers.map((l) => h.entity.annotations?.[l.name]?.value ?? '');
    return [
      ...lead,
      ...values,
      linkOf(doc.id, s.id),
      h.entity.id,
      doc.id,
      rowCheck(h.form, h.entity.annotations, layers),
    ];
  });
}

// ---- the file ----------------------------------------------------------------------

/** A header and rows as the text of a CSV file, byte order mark first. */
export const toSpreadsheetCsv = (header, rows) =>
  `${BOM}${[header, ...rows].map(csvLine).join('')}`;

// A place of the form (searchDomains) as the form names it, in English like the
// rest of a file.
const PLACES = {
  token: 'Words',
  morpheme: 'Morphemes',
  lexicon: 'Lexicon (linked entries)',
};
const placeName = ({ kind, field, scope }) => PLACES[kind] ?? `${field} (${scope})`;

/** A `count by` table as a file: Value, Count, or a column for each of
 * several keys by its name ("a.form"), or by its place when the form asked. */
export const countCsv = (keys, rows, places = null) =>
  toSpreadsheetCsv(
    [
      ...(keys.length > 1
        ? keys.map((k, i) => (places ? placeName(places[i]) : k.label))
        : ['Value']),
      'Count',
    ],
    rows.map((r) => [...r.values, r.count]),
  );
