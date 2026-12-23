// Read a CLDF dataset from a .zip: bytes in, resolved tables out. Pure.
//
// The one rule that matters: CLDF binds meaning to columns through
// `propertyUrl`, NOT through column names. A dataset may call its gloss column
// anything at all as long as it points at
// http://cldf.clld.org/v1.0/terms.rdf#gloss, and a column NAMED "Gloss" with
// no propertyUrl is a custom column that means nothing to the format. So every
// lookup here goes through `byTerm`, and anything left over is reported as a
// custom column for the user to map by hand.
//
// Tables are likewise identified by their `dc:conformsTo` component URL, not
// by filename. Metadata-free datasets (a bare examples.csv with the spec's
// default column names and no descriptor) are also accepted, since the spec
// allows them.

import { unzipSync } from 'fflate';
import { byFolded } from '../../view/order.js';
import { decodeText, NotUtf8FileError } from '../../../ui/lib/textFile.js';
import { parseDelimited } from '../../../ui/lib/delimited.js';
import { FormatError, message } from '../../../messages.js';

const TERMS = 'http://cldf.clld.org/v1.0/terms.rdf#';

export class CldfError extends FormatError {
  constructor(m) {
    super(m);
    this.name = 'CldfError';
  }
}

/** "http://…#gloss" → "gloss"; anything else → null. */
const termOf = (url) =>
  typeof url === 'string' && url.startsWith(TERMS) ? url.slice(TERMS.length) : null;

// ---- CSV (RFC 4180, the CSVW default dialect) -------------------------------

/**
 * Parse delimited text into rows of cells, each composed, as the server
 * stores text, so a body built of cells and the tokens measured on it are the
 * text that is stored. A blank line is a row here (`toObjects` decides).
 */
export const parseCsv = (text, delimiter = ',') =>
  parseDelimited(text, delimiter, { keepBlank: true }).map(({ cells }) =>
    cells.map((c) => c.normalize('NFC')),
  );

/** Rows of cells → row objects keyed by the header, ragged rows tolerated. */
function toObjects(rows) {
  if (!rows.length) return { header: [], objects: [] };
  const header = rows[0];
  const objects = rows
    .slice(1)
    // A blank final line is not a row.
    .filter((r) => r.length > 1 || (r[0] ?? '') !== '')
    .map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
  return { header, objects };
}

// ---- component access -------------------------------------------------------

/** A column's declared null values (CSVW default: the empty string). */
const nullsOf = (col) => {
  if (col.null === undefined) return [''];
  return Array.isArray(col.null) ? col.null : [col.null];
};

const normalize = (value, nulls) => (nulls.includes(value) ? '' : value);

/** The scalar value of `term` in `row`, or '' when the term is not present. */
export function cell(component, row, term) {
  const col = component?.byTerm?.[term];
  if (!col) return '';
  return normalize(row[col.name] ?? '', col.nulls);
}

/**
 * The list value of `term` in `row`. A column with no declared separator is
 * still readable as a one-item list, which is what a metadata-free dataset's
 * Analyzed_Word would be.
 */
export function list(component, row, term) {
  const col = component?.byTerm?.[term];
  if (!col) return [];
  const raw = row[col.name] ?? '';
  if (raw === '' && col.nulls.includes('')) return [];
  if (!col.separator) return [normalize(raw, col.nulls)];
  return raw.split(col.separator).map((v) => normalize(v, col.nulls));
}

/** The value of the column called `name` in `row`, for a column with no term. */
export function columnCell(component, row, name) {
  const col = component?.columns?.find((c) => c.name === name);
  return normalize(row[name] ?? '', col?.nulls ?? ['']);
}

/**
 * The value of the column called `name` split into its items, on the
 * separator the column declares, a tab when it declares none.
 */
export function columnList(component, row, name) {
  const col = component?.columns?.find((c) => c.name === name);
  return (row[name] ?? '')
    .split(col?.separator || '\t')
    .map((v) => normalize(v, col?.nulls ?? ['']));
}

// The terms the build reads of each table. A term that names a row of another
// table ("exampleReference") is structure, never a value to show.
const READ_TERMS = {
  ExampleTable: [
    'id',
    'primaryText',
    'analyzedWord',
    'gloss',
    'translatedText',
    'comment',
    'lgrConformance',
    'position',
  ],
  ContributionTable: ['id', 'name', 'description', 'contributor', 'citation', 'source'],
  EntryTable: ['id', 'headword', 'partOfSpeech'],
  SenseTable: ['id', 'description', 'partOfSpeech'],
};

/**
 * The columns of this table the build does not read by their CLDF term: those
 * with none, those whose term it does not read (a line's Source), and a second
 * column with a term another one has.
 */
export const customColumnsOf = (component) =>
  (component?.columns || [])
    .filter((c) => {
      if (!c.term) return true;
      if (c.term.endsWith('Reference')) return false;
      return !READ_TERMS[component.component]?.includes(c.term) || component.byTerm[c.term] !== c;
    })
    .map((c) => c.name);

// ---- metadata-free fallback -------------------------------------------------
//
// The spec allows a dataset to be a bare CSV with the module's default column
// names and no descriptor. Only the columns the default modules declare are
// recognized, which is exactly what "metadata-free conformance" means.

const METADATA_FREE = {
  'examples.csv': {
    component: 'ExampleTable',
    columns: {
      ID: 'id',
      Language_ID: 'languageReference',
      Primary_Text: 'primaryText',
      Analyzed_Word: 'analyzedWord',
      Gloss: 'gloss',
      Translated_Text: 'translatedText',
      Meta_Language_ID: 'metaLanguageReference',
      LGR_Conformance: 'lgrConformance',
      Comment: 'comment',
    },
    separators: { Analyzed_Word: '\t', Gloss: '\t' },
  },
  'languages.csv': {
    component: 'LanguageTable',
    columns: {
      ID: 'id',
      Name: 'name',
      Glottocode: 'glottocode',
      ISO639P3code: 'iso639P3code',
      Latitude: 'latitude',
      Longitude: 'longitude',
    },
    separators: {},
  },
  'entries.csv': {
    component: 'EntryTable',
    columns: {
      ID: 'id',
      Language_ID: 'languageReference',
      Headword: 'headword',
      Part_Of_Speech: 'partOfSpeech',
    },
    separators: {},
  },
  'senses.csv': {
    component: 'SenseTable',
    columns: { ID: 'id', Description: 'description', Entry_ID: 'entryReference' },
    separators: {},
  },
  'contributions.csv': {
    component: 'ContributionTable',
    columns: {
      ID: 'id',
      Name: 'name',
      Description: 'description',
      Contributor: 'contributor',
      Citation: 'citation',
    },
    separators: {},
  },
};

// ---- the reader -------------------------------------------------------------

// UTF-8, or UTF-16 with a byte order mark (Excel's "Unicode text"). A file
// holding a NUL is refused by name.
const decode = (bytes, name) => decodeText(bytes, basename(name));
const basename = (path) => path.split('/').at(-1);
const dirname = (path) => {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i + 1);
};

/**
 * Find the dataset descriptor: any *-metadata.json whose dc:conformsTo names a
 * CLDF module. Shallowest wins, since a release commonly nests the dataset
 * under a versioned directory (`mydata-1.0/cldf/cldf-metadata.json`).
 */
function findDescriptor(entries) {
  const candidates = Object.keys(entries)
    .filter((p) => !p.endsWith('/') && basename(p).endsWith('-metadata.json'))
    .sort((a, b) => a.split('/').length - b.split('/').length || byFolded(a, b));
  for (const path of candidates) {
    try {
      const json = JSON.parse(decode(entries[path], path));
      const module = termOf(json['dc:conformsTo']);
      if (module) return { path, json, module };
    } catch (e) {
      if (e instanceof NotUtf8FileError) throw e;
      // Not JSON, or not a descriptor: keep looking.
    }
  }
  return null;
}

// The name a person reads, a column's CSVW `titles`: a string, or a list
// whose first is taken. Null when it has none.
const titleOf = (titles) => {
  const first = Array.isArray(titles) ? titles[0] : titles;
  return typeof first === 'string' && first ? first : null;
};

function buildComponent({ url, conformsTo, columnSpecs, rows, delimiter }) {
  const text = decode(rows, url);
  const { header, objects } = toObjects(parseCsv(text, delimiter));
  // Columns the descriptor declares, restricted to those the CSV actually has,
  // plus any extra CSV columns the descriptor never mentioned.
  const declared = new Map(columnSpecs.map((c) => [c.name, c]));
  const columns = header.map((name) => {
    const spec = declared.get(name);
    return {
      name,
      title: titleOf(spec?.titles),
      term: spec ? termOf(spec.propertyUrl) : null,
      separator: spec?.separator ?? null,
      nulls: spec ? nullsOf(spec) : [''],
      // The field our own export filled a CLDF column from (its dc:title).
      field: typeof spec?.['dc:title'] === 'string' ? spec['dc:title'] : null,
      // The scope of that field, "Morpheme" or "Word" (its dc:type).
      scope: typeof spec?.['dc:type'] === 'string' ? spec['dc:type'] : null,
    };
  });
  const byTerm = {};
  for (const c of columns) if (c.term && !byTerm[c.term]) byTerm[c.term] = c;
  return { url, component: conformsTo, columns, byTerm, rows: objects };
}

/**
 * @param {Uint8Array} bytes - a .zip holding a CLDF dataset
 * @returns {{module, title, baseDir, components, entries, warnings}}
 *   components: { [componentName]: {url, columns, byTerm, rows} }
 */
export function readCldfDataset(bytes) {
  let entries;
  try {
    entries = unzipSync(bytes);
  } catch {
    throw new CldfError(message('Not a zip archive'));
  }

  const warnings = [];
  const components = {};
  const found = findDescriptor(entries);

  if (found) {
    const baseDir = dirname(found.path);
    const delimiter = found.json.dialect?.delimiter ?? ',';
    for (const table of found.json.tables || []) {
      const conformsTo = termOf(table['dc:conformsTo']);
      const path = `${baseDir}${table.url}`;
      if (!entries[path]) {
        warnings.push(message('Table file missing from the archive: {file}', { file: table.url }));
        continue;
      }
      if (!conformsTo) continue; // A table bound to no component carries nothing we can read.
      if (components[conformsTo]) {
        warnings.push(
          message('More than one {table}; using {file}', {
            table: conformsTo,
            file: components[conformsTo].url,
          }),
        );
        continue;
      }
      components[conformsTo] = buildComponent({
        url: table.url,
        conformsTo,
        columnSpecs: table.tableSchema?.columns || [],
        rows: entries[path],
        delimiter: table.dialect?.delimiter ?? delimiter,
      });
    }
    if (!Object.keys(components).length) {
      throw new CldfError(
        message('The dataset descriptor ({file}) declares no readable tables.', {
          file: basename(found.path),
        }),
      );
    }
    return {
      module: found.module,
      title: found.json['dc:title'] || '',
      baseDir,
      components,
      entries,
      warnings,
    };
  }

  // No descriptor: metadata-free conformance, by the spec's default filenames.
  for (const [path, data] of Object.entries(entries)) {
    if (path.endsWith('/')) continue;
    const spec = METADATA_FREE[basename(path).toLowerCase()];
    if (!spec || components[spec.component]) continue;
    components[spec.component] = buildComponent({
      url: basename(path),
      conformsTo: spec.component,
      columnSpecs: Object.entries(spec.columns).map(([name, term]) => ({
        name,
        propertyUrl: `${TERMS}${term}`,
        ...(spec.separators[name] ? { separator: spec.separators[name] } : {}),
      })),
      rows: data,
      delimiter: ',',
    });
  }
  if (!components.ExampleTable && !components.EntryTable) {
    throw new CldfError(
      message(
        'No CLDF dataset found in this archive. Expected a cldf-metadata.json descriptor, or an examples.csv / entries.csv using the standard CLDF column names.',
      ),
    );
  }
  warnings.push(
    message(
      'This archive has no cldf-metadata.json, so it was read as a metadata-free dataset using the standard CLDF column names. Custom columns cannot be recognized this way.',
    ),
  );
  return { module: 'Generic', title: '', baseDir: '', components, entries, warnings };
}
