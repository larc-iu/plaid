// Glottolog's languages, for the inputs that take a language code: search by
// name, ISO 639-3 code or Glottocode, and the name of a stored code. The
// table itself (glottologLanguages.data.js) is loaded on its own the first
// time it is asked for, so it stays out of the main bundle.
//
// Pure apart from the one load.

import { ISO639_1_OF } from '../../../plaid-convert/src/igt/domain/iso639.js';
import { LANGUAGE_SEARCH_NAMES } from './languageSearchNames.js';

// Case and diacritics ignored: "Tsez", "tsez" and "Tséz" are one key.
export const foldText = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim();

const WORD_BREAK = /[\s\-'(),]+/;

/**
 * The table's text, one `name<TAB>iso<TAB>glottocode` per line, as rows
 * `{name, iso, iso1, glottocode, key, names}`: `iso1` the two-letter ISO
 * 639-1 code of the ISO 639-3 code (plaid-convert's iso639.js), `key` the
 * folded name, and `names` the folded names it is searched by, its own first
 * and then its extra names (languageSearchNames.js), each with its words
 * after the first.
 */
export const parseLanguageTable = (text) =>
  String(text)
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name, iso = '', glottocode = ''] = line.split('\t');
      const key = foldText(name);
      const names = [key, ...(LANGUAGE_SEARCH_NAMES[iso] ?? []).map(foldText)].map((n) => ({
        text: n,
        laterWords: n.split(WORD_BREAK).slice(1),
      }));
      return { name, iso, iso1: ISO639_1_OF[iso] ?? '', glottocode, key, names };
    });

/** What picking a language writes: its ISO 639-3 code, else its Glottocode. */
export const languageCode = (row) => row.iso || row.glottocode;

/** A row as a list shows it: `Tsez · ddo · dido1241`. */
export const languageRowLabel = (row) =>
  [row.name, row.iso, row.glottocode].filter(Boolean).join(' · ');

// The groups a row can fall in for a folded query, best first. A row is in the
// best group any of its names puts it in.
const CODE = 0; // the query is its ISO 639-3 code, its ISO 639-1 code or its Glottocode
const EQUAL = 1; // a name is the query
const STARTS = 2; // a name starts with the query
const WORD = 3; // a later word of a name starts with the query
const HOLDS = 4; // a name holds the query
const CODE_START = 5; // its ISO 639-3 code or Glottocode starts with the query

// [group, length of the name that put it there] of a row, or null.
const match = (row, q) => {
  if (row.iso === q || row.iso1 === q || row.glottocode === q) return [CODE, row.key.length];
  let best = null;
  for (const n of row.names) {
    let group = null;
    if (n.text === q) group = EQUAL;
    else if (n.text.startsWith(q)) group = STARTS;
    else if (n.laterWords.some((word) => word.startsWith(q))) group = WORD;
    else if (n.text.includes(q)) group = HOLDS;
    if (group !== null && (!best || group < best[0])) best = [group, n.text.length];
  }
  if (best) return best;
  if (row.iso.startsWith(q) || row.glottocode.startsWith(q)) return [CODE_START, row.key.length];
  return null;
};

/**
 * The rows that answer `query`, best first, at most `limit`. The order is
 * fixed: the groups above, then within a group the languages with an ISO
 * 639-3 code before those without, then the shorter name (the name that
 * matched) first, then by folded name. So "Turkish" leads "Turkish Sign
 * Language", and `chinese` gives Mandarin Chinese first through its extra
 * name. No query, no rows.
 */
export const searchLanguages = (rows, query, limit = 50) => {
  const q = foldText(query);
  if (!q || !rows) return [];
  const hits = [];
  for (const row of rows) {
    const m = match(row, q);
    if (m) hits.push({ group: m[0], noIso: row.iso ? 0 : 1, length: m[1], row });
  }
  hits.sort(
    (a, b) =>
      a.group - b.group ||
      a.noIso - b.noIso ||
      a.length - b.length ||
      (a.row.key < b.row.key ? -1 : a.row.key > b.row.key ? 1 : 0),
  );
  return hits.slice(0, limit).map((hit) => hit.row);
};

/**
 * The language a stored code names (an ISO 639-3 code, a two-letter ISO
 * 639-1 code or a Glottocode, case ignored), or null when the table has no
 * such code. Only reads: a stored `en` stays `en`.
 */
export const findLanguageByCode = (rows, code) => {
  const c = foldText(code);
  if (!c || !rows) return null;
  return rows.find((row) => row.iso === c || row.iso1 === c || row.glottocode === c) ?? null;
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
