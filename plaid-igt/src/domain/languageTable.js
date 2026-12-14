// Glottolog's languages, for the inputs that take a language code: search by
// name, ISO 639-3 code or Glottocode, and the name of a stored code. The
// table itself (glottologLanguages.data.js) is loaded on its own the first
// time it is asked for, so it stays out of the main bundle.
//
// Pure apart from the one load.

// Case and diacritics ignored: "Tsez", "tsez" and "Tséz" are one key.
export const foldText = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim();

/**
 * The table's text, one `name<TAB>iso<TAB>glottocode` per line, as rows
 * `{name, iso, glottocode, key}`, `key` the folded name.
 */
export const parseLanguageTable = (text) =>
  String(text)
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name, iso, glottocode] = line.split('\t');
      return { name, iso: iso || '', glottocode: glottocode || '', key: foldText(name) };
    });

/** What picking a language writes: its ISO 639-3 code, else its Glottocode. */
export const languageCode = (row) => row.iso || row.glottocode;

/** A row as a list shows it: `Tsez · ddo · dido1241`. */
export const languageRowLabel = (row) =>
  [row.name, row.iso, row.glottocode].filter(Boolean).join(' · ');

// How well a row answers the folded query, lower first, or -1 for not at all:
// a code typed whole, then a name that starts with it, then a code that
// starts with it, then a word of the name that starts with it, then a name
// that holds it.
const rank = (row, q) => {
  if (row.iso === q || row.glottocode === q) return 0;
  if (row.key.startsWith(q)) return 1;
  if (row.iso.startsWith(q) || row.glottocode.startsWith(q)) return 2;
  if (row.key.split(/[\s\-'(),]+/).some((word) => word.startsWith(q))) return 3;
  if (row.key.includes(q)) return 4;
  return -1;
};

/**
 * The rows that answer `query`, best first, at most `limit`. Within one rank
 * shorter names come first, then by name, so "Turkish" leads "Turkish Sign
 * Language". No query, no rows.
 */
export const searchLanguages = (rows, query, limit = 8) => {
  const q = foldText(query);
  if (!q || !rows) return [];
  const hits = [];
  for (const row of rows) {
    const r = rank(row, q);
    if (r >= 0) hits.push([r, row]);
  }
  hits.sort(
    ([ra, a], [rb, b]) => ra - rb || a.name.length - b.name.length || a.key.localeCompare(b.key),
  );
  return hits.slice(0, limit).map(([, row]) => row);
};

/**
 * The language a stored code names (an ISO 639-3 code or a Glottocode, case
 * ignored), or null when the table has no such code.
 */
export const findLanguageByCode = (rows, code) => {
  const c = foldText(code);
  if (!c || !rows) return null;
  return rows.find((row) => row.iso === c || row.glottocode === c) ?? null;
};

let loading = null;

/** The table's rows, loaded once on first call. */
export const loadLanguageTable = () => {
  loading ??= import('./glottologLanguages.data.js').then(
    (m) => parseLanguageTable(m.default),
    (err) => {
      loading = null;
      throw err;
    },
  );
  return loading;
};
