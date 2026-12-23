// Pure planning for Bulk Edit's "Update from a spreadsheet": a hits file
// downloaded from Search (search/hitsCsv.js), edited, and read back. Rows are
// found by their ids alone (`Plaid ID` in the document `Document ID`), never
// by position, sentence number or text. A row whose word, morpheme or
// sentence reads otherwise than when it was downloaded (its `Check`) is
// skipped whole, and only the columns the person maps to a field write. No
// client, no React.

import { cpSlicer, sameStoredValue } from '@larc-iu/plaid-client';
import { parseDelimited } from '@ui/lib/delimited.js';
import { msg } from '@ui/lib/i18n.js';
import { morphFormOf } from '@/domain/igtExport.js';
import {
  isValueAllowed,
  morphemeGlossReading,
  readingTagset,
  tagsetEnforces,
} from '@/domain/tagsets.js';
import { COLUMNS, CSV_ROW_CAP, FIXED_HEADERS, levelLayers, rowCheck } from '../search/hitsCsv.js';
import { unguardCell } from '@/utils/csv.js';
import { fieldNameIn } from './bulkPlan.js';

// ---- reading the file -----------------------------------------------------------

/** Why a whole file is refused: the message for each kind. */
export const SHEET_REFUSALS = {
  'no-id': msg('No Plaid ID column.'),
  'no-doc': msg('No Document ID column.'),
  over: msg('Over 20,000 rows. Split the file.'),
};

// The separators a spreadsheet saves CSV or text with.
const SEPARATORS = [',', ';', '\t'];

const firstValues = (rows, index, n = 3) => {
  const out = [];
  for (const r of rows) {
    const v = (r.cells[index] ?? '').trim();
    if (v) out.push(v);
    if (out.length === n) break;
  }
  return out;
};

/**
 * A file's text read as a hits spreadsheet: { delimiter, columns, rows }, or
 * { refusal } (a key of SHEET_REFUSALS). The first row is the header, and the
 * id columns are found by their exact headers. The separator is the one of
 * comma, semicolon and tab whose split of the first line holds `Plaid ID`,
 * never a guess from counting characters. `columns` are the others, the
 * ones a person may map to a field: [{ index, header, first }], `first` the
 * column's first few values. `rows` are [{ line, id, docId, check, cells }],
 * `line` the row's line as a spreadsheet numbers it.
 */
export function readSheet(text) {
  const firstLine = String(text ?? '').split(/\r\n|\n|\r/, 1)[0];
  const delimiter = SEPARATORS.find((d) =>
    (parseDelimited(firstLine, d)[0]?.cells || []).some((h) => h.trim() === COLUMNS.id),
  );
  if (!delimiter) return { refusal: 'no-id' };
  const [head, ...body] = parseDelimited(text, delimiter);
  const header = (head?.cells || []).map((h) => h.trim());
  const at = (h) => header.indexOf(h);
  if (at(COLUMNS.id) < 0) return { refusal: 'no-id' };
  if (at(COLUMNS.docId) < 0) return { refusal: 'no-doc' };
  if (body.length > CSV_ROW_CAP) return { refusal: 'over' };
  const cell = (r, i) => (i < 0 ? '' : (r.cells[i] ?? '').trim());
  const rows = body.map((r) => ({
    line: r.line,
    id: cell(r, at(COLUMNS.id)),
    docId: cell(r, at(COLUMNS.docId)),
    check: cell(r, at(COLUMNS.check)),
    cells: r.cells,
  }));
  const columns = header
    .map((h, index) => ({ index, header: h }))
    .filter((c) => !FIXED_HEADERS.includes(c.header))
    .map((c) => ({ ...c, first: firstValues(body, c.index) }));
  return { delimiter, columns, rows };
}

// ---- the plan -----------------------------------------------------------------------

/** What Excel writes in a cell a formula failed in. Such a cell is skipped. */
const SPREADSHEET_ERRORS = Object.freeze([
  '#NAME?',
  '#VALUE!',
  '#REF!',
  '#DIV/0!',
  '#N/A',
  '#NUM!',
  '#NULL!',
]);

// Why a row or a cell is skipped. `level` and `tagset` take a value.
export const SKIP_REASONS = {
  document: msg('Document not found'),
  missing: msg('Not found'),
  twice: msg('Listed twice'),
  changed: msg('Changed since download'),
  level: msg(
    '{level, select, word {Not a word field} morpheme {Not a morpheme field} other {Not a sentence field}}',
  ),
  tagset: msg('Not in the {name} tagset'),
  error: msg('Spreadsheet error'),
};

/**
 * Whether a file's row has any mapped cell that is not blank. A row with none
 * writes nothing, so it is never planned, and never listed as skipped.
 */
export const wouldWrite = (row, targets) =>
  targets.some((t) => (row.cells[t.column] ?? '').trim() !== '');

/**
 * The ids listed on more than one row of `rows`. Every such row is skipped:
 * which of two values was meant is not for the plan to guess.
 */
export const repeatedIds = (rows) => {
  const seen = new Set();
  const twice = new Set();
  for (const r of rows) {
    if (!r.id) continue;
    if (seen.has(r.id)) twice.add(r.id);
    seen.add(r.id);
  }
  return twice;
};

/**
 * Every stored token of a derived document by id, at its level: Map id ->
 * { level, sentence, sentenceIndex, word, morpheme, entity, form }, as
 * hitEntities gives a hit. A virtual morpheme is not stored and has no id a
 * file could hold.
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

// A preview row's sentence, as Bulk Edit's other rows carry it. `slice` is
// the document's cpSlicer.
const sentenceContext = (doc, found, slice) => {
  const s = found.sentence;
  const marked = found.word ? [{ begin: found.word.begin, end: found.word.end }] : [];
  return {
    docId: doc.id,
    docName: doc.document?.name || '(untitled)',
    sentenceId: s.id,
    sentenceIndex: found.sentenceIndex,
    text: slice(s.begin, s.end),
    marks: marked.map((m) => ({ begin: m.begin - s.begin, end: m.end - s.begin })),
    hitBegin: marked.length ? marked[0].begin : null,
  };
};

// How a morpheme's new gloss is read under a tagset, its word's other glosses
// as they are.
const morphemeReading = (found, field, value) => {
  const ms = found.word?.morphemes || [];
  return morphemeGlossReading(
    ms.map((m) => ({
      morphType: m.morphType,
      form: morphFormOf(m),
      gloss: m === found.morpheme ? value : (m.annotations?.[field]?.value ?? ''),
    })),
    ms.indexOf(found.morpheme),
  );
};

/** A preview row's id: one token and one field. */
const changeId = (tokenId, layerId) => `${tokenId}|${layerId}`;

/**
 * One document's part of a spreadsheet: its rows (`sheetRows`, readSheet's,
 * whose `docId` is this document's) against `targets`, the mapped columns
 * [{ column, layerId, scope, field, tagset }], `tagset` the field's resolved
 * tagset with its `name`, or null. `twice` is repeatedIds of the whole file.
 *
 * Returns { rows, skips, blanks, unchanged }. `rows` are the changes, one per
 * token and field: { id, kind: 'update' | 'create', tokenId, spanId,
 * layerId, field, scope, old, new, metadata, line, ...sentence context }.
 * `skips` are [{ reason, line, id, level?, name? }], a row's or one cell's.
 * A blank cell changes nothing and is counted in `blanks`, and a cell equal
 * to what is stored (sameStoredValue) writes nothing and is counted in
 * `unchanged`.
 */
export function planSheetDoc(doc, sheetRows, targets, twice = new Set()) {
  const slice = cpSlicer(doc.body || '');
  const byId = tokensById(doc, slice);
  const rows = [];
  const skips = [];
  let blanks = 0;
  let unchanged = 0;
  for (const r of sheetRows) {
    // A row that would write nothing is never a skip, whatever its state.
    if (!wouldWrite(r, targets)) {
      blanks += targets.length;
      continue;
    }
    const skipRow = (reason) => skips.push({ reason, line: r.line, id: r.id });
    if (twice.has(r.id)) {
      skipRow('twice');
      continue;
    }
    const found = byId.get(r.id);
    if (!found) {
      skipRow('missing');
      continue;
    }
    const layers = levelLayers(doc.layerInfo, found.level);
    if (rowCheck(found.form, found.entity.annotations, layers) !== r.check) {
      skipRow('changed');
      continue;
    }
    for (const target of targets) {
      const raw = (r.cells[target.column] ?? '').trim();
      if (!raw) {
        blanks += 1;
        continue;
      }
      const skipCell = (reason, extra = {}) =>
        skips.push({ reason, line: r.line, id: r.id, ...extra });
      if (target.scope !== found.level) {
        skipCell('level', { level: found.level });
        continue;
      }
      if (SPREADSHEET_ERRORS.includes(raw)) {
        skipCell('error');
        continue;
      }
      const value = unguardCell(raw);
      const span = found.entity.annotations?.[fieldNameIn(doc, target)] ?? null;
      const old = span?.value == null ? '' : String(span.value);
      // Both sides trimmed, as the cell is, so an untouched cell over a value
      // with outer spaces is no change.
      if (sameStoredValue(old.trim(), value.trim())) {
        unchanged += 1;
        continue;
      }
      if (tagsetEnforces(target.tagset)) {
        const reading =
          found.level === 'morpheme'
            ? morphemeReading(found, fieldNameIn(doc, target), value)
            : undefined;
        if (!isValueAllowed(value, readingTagset(target.tagset, reading))) {
          skipCell('tagset', { name: target.tagset.name ?? '' });
          continue;
        }
      }
      rows.push({
        id: changeId(found.entity.id, target.layerId),
        kind: span?.id ? 'update' : 'create',
        tokenId: found.entity.id,
        spanId: span?.id ?? null,
        layerId: target.layerId,
        field: target.field,
        scope: target.scope,
        old,
        new: value,
        metadata: span?.metadata ?? null,
        line: r.line,
        word: found.word?.content ?? null,
        morpheme: found.morpheme ? found.form : null,
        ...sentenceContext(doc, found, slice),
      });
    }
  }
  return { rows, skips, blanks, unchanged };
}

/**
 * What each of a document's (token, field) pairs in `sheetRows` holds now:
 * Map changeId -> { old }, for an apply that asks whether its own earlier
 * write already landed.
 */
export function valuesNow(doc, sheetRows, targets) {
  const byId = tokensById(doc);
  const now = new Map();
  for (const r of sheetRows) {
    const found = byId.get(r.id);
    if (!found) continue;
    for (const target of targets) {
      const v = found.entity.annotations?.[fieldNameIn(doc, target)]?.value;
      now.set(changeId(found.entity.id, target.layerId), { old: v == null ? '' : String(v) });
    }
  }
  return now;
}

/**
 * The stored English label of one apply, for History:
 * "Update Coding from hits dog.csv (380 values)".
 */
export const sheetApplyLabel = (fields, fileName, n) =>
  `Update ${fields.join(', ')} from ${fileName} (${n} ${n === 1 ? 'value' : 'values'})`; // i18n-ignore: an audit label, stored on the server
