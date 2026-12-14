import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MODEL_LANGUAGE_OF,
  isExactMatch,
  findLanguageByCode,
  languageNameOfCode,
  foldText,
  languageCode,
  languageRowLabel,
  loadLanguageTable,
  parseLanguageTable,
  searchLanguages,
} from './languageTable.js';
import { LANGUAGE_SEARCH_NAMES } from './languageSearchNames.js';

const rows = parseLanguageTable(
  [
    'Turkish\ttur\tnucl1301',
    'Turkish Sign Language\ttsm\tturk1270',
    'Tsez\tddo\tdido1241',
    'Ottoman Turkish\tota\totto1234',
    'Kati\t\tkati1270',
    'Émérillon\teme\temer1243',
    'Southern Turu\ttur0\tsout1234',
  ].join('\n'),
);
const names = (query, limit) => searchLanguages(rows, query, limit).map((r) => r.name);

describe('searchLanguages', () => {
  it('puts a code typed whole first, then names that start with it, then later words, then codes', () => {
    expect(names('tur')).toEqual([
      'Turkish',
      'Turkish Sign Language',
      'Southern Turu',
      'Ottoman Turkish',
    ]);
    expect(names('tur0')).toEqual(['Southern Turu']);
    expect(names('turk')).toEqual(['Turkish', 'Turkish Sign Language', 'Ottoman Turkish']);
  });

  it('finds by ISO 639-3 code and by Glottocode', () => {
    expect(names('ddo')).toEqual(['Tsez']);
    expect(names('dido1241')).toEqual(['Tsez']);
    expect(names('DIDO')).toEqual(['Tsez']);
  });

  it('ignores case and diacritics', () => {
    expect(names('emerillon')).toEqual(['Émérillon']);
    expect(names('ÉMÉR')).toEqual(['Émérillon']);
    expect(foldText(' Émérillon ')).toBe('emerillon');
  });

  it('caps the list and finds nothing for no query or a value outside the table', () => {
    expect(names('t', 2)).toHaveLength(2);
    expect(names('')).toEqual([]);
    expect(names('qaa-x-abc')).toEqual([]);
  });
});

describe('a language row', () => {
  it('reads as name, ISO code and Glottocode, and picks its ISO code', () => {
    const [tsez] = searchLanguages(rows, 'tsez');
    expect(languageRowLabel(tsez)).toBe('Tsez · ddo · dido1241');
    expect(languageCode(tsez)).toBe('ddo');
  });

  it('picks the Glottocode of a language with no ISO code', () => {
    const [kati] = searchLanguages(rows, 'kati');
    expect(languageRowLabel(kati)).toBe('Kati · kati1270');
    expect(languageCode(kati)).toBe('kati1270');
  });
});

describe('findLanguageByCode', () => {
  it('names a stored ISO code or Glottocode, and nothing else', () => {
    expect(findLanguageByCode(rows, 'ddo').name).toBe('Tsez');
    expect(findLanguageByCode(rows, 'Kati1270').name).toBe('Kati');
    expect(findLanguageByCode(rows, 'tsez')).toBe(null);
    expect(findLanguageByCode(rows, 'tr').name).toBe('Turkish');
    expect(findLanguageByCode(rows, 'en')).toBe(null);
    expect(findLanguageByCode(null, 'ddo')).toBe(null);
  });
});

describe('the ranking rules', () => {
  const table = parseLanguageTable(
    [
      'Xa Language\txal\txala1234',
      'Xa\t\txaxa1234',
      'Xa Sign\txas\txasi1234',
      'Big Xa\txab\tbigx1234',
      'Bixan\txbi\tbixa1234',
      'Other\txa0\tothe1234',
      'Abc\tcxa\txanu1234',
    ].join('\n'),
  );
  it('orders code, equal name, name start, later word, inside a name, code start', () => {
    expect(searchLanguages(table, 'xa').map((r) => r.name)).toEqual([
      'Xa', // the name is the query
      'Xa Sign', // names that start with it, ISO first, then shorter
      'Xa Language',
      'Big Xa', // a later word
      'Bixan', // inside the name
      'Abc', // a code starts with it, shorter name first
      'Other',
    ]);
    expect(searchLanguages(table, 'xal').map((r) => r.name)).toEqual(['Xa Language']);
    expect(searchLanguages(table, 'xa', 3)).toHaveLength(3);
  });
});

describe("Glottolog's table", () => {
  it('loads once, with every language row, and answers the common codes', async () => {
    const table = await loadLanguageTable();
    expect(await loadLanguageTable()).toBe(table);
    expect(table.length).toBeGreaterThan(8000);
    expect(findLanguageByCode(table, 'eng').name).toBe('English');
    expect(findLanguageByCode(table, 'ddo').glottocode).toBe('dido1241');
    expect(searchLanguages(table, 'eng')[0].name).toBe('English');
    expect(table.every((r) => r.name && r.glottocode)).toBe(true);
  });

  it('puts the language a plain English name means first', async () => {
    const table = await loadLanguageTable();
    const first = (q) => searchLanguages(table, q)[0]?.name;
    expect(first('chinese')).toBe('Mandarin Chinese');
    expect(first('arabic')).toBe('Standard Arabic');
    expect(first('malay')).toBe('Standard Malay');
    expect(first('greek')).toBe('Modern Greek');
    expect(first('persian')).toBe('Iranian Persian');
    expect(first('farsi')).toBe('Iranian Persian');
    expect(first('Chinese')).toBe('Mandarin Chinese');
    // Every extra name finds its language first, and every key is a row.
    for (const [iso, extra] of Object.entries(LANGUAGE_SEARCH_NAMES)) {
      const row = findLanguageByCode(table, iso);
      expect(row?.iso, iso).toBe(iso);
      for (const n of extra) expect(searchLanguages(table, n)[0], n).toBe(row);
    }
    // Names Glottolog already uses still lead.
    expect(first('english')).toBe('English');
    expect(first('french')).toBe('French');
    expect(first('turkish')).toBe('Turkish');
    expect(first('nepali')).toBe('Nepali');
  });

  it('answers codes: ISO 639-3, ISO 639-1 and Glottocode first', async () => {
    const table = await loadLanguageTable();
    const first = (q) => searchLanguages(table, q)[0]?.name;
    expect(first('cmn')).toBe('Mandarin Chinese');
    expect(first('tur')).toBe('Turkish');
    expect(first('stan1293')).toBe('English');
    expect(first('en')).toBe('English');
    expect(first('es')).toBe('Spanish');
    expect(first('de')).toBe('German');
  });

  it('names two-letter codes through ISO 639-1', async () => {
    const table = await loadLanguageTable();
    expect(findLanguageByCode(table, 'en').name).toBe('English');
    expect(findLanguageByCode(table, 'es').name).toBe('Spanish');
    expect(findLanguageByCode(table, 'EN').iso).toBe('eng');
    expect(findLanguageByCode(table, 'tr').name).toBe('Turkish');
    // A macrolanguage's code names nothing: Glottolog has no row for zho.
    expect(findLanguageByCode(table, 'zh')).toBe(null);
  });

  it("suggests the translation model's language first for a macrolanguage's code", async () => {
    const table = await loadLanguageTable();
    const first = (q) => searchLanguages(table, q)[0]?.name;
    expect(first('zh')).toBe('Mandarin Chinese');
    expect(first('zho')).toBe('Mandarin Chinese');
    expect(first('ar')).toBe('Standard Arabic');
    expect(first('ara')).toBe('Standard Arabic');
    expect(first('fa')).toBe('Iranian Persian');
    expect(first('ms')).toBe('Standard Malay');
    expect(first('et')).toBe('Estonian');
    // Every pair names a row, and no macrolanguage has a row of its own.
    for (const [macro, member] of Object.entries(MODEL_LANGUAGE_OF)) {
      expect(findLanguageByCode(table, member)?.iso, member).toBe(member);
      expect(findLanguageByCode(table, macro), macro).toBe(null);
    }
  });

  it('takes as exact only a whole code, name or extra name', async () => {
    const table = await loadLanguageTable();
    const cmn = findLanguageByCode(table, 'cmn');
    const tsez = findLanguageByCode(table, 'ddo');
    expect(isExactMatch(tsez, 'Tsez')).toBe(true);
    expect(isExactMatch(tsez, 'ddo')).toBe(true);
    expect(isExactMatch(tsez, 'DIDO1241')).toBe(true);
    expect(isExactMatch(cmn, 'chinese')).toBe(true);
    expect(isExactMatch(cmn, 'Mandarin Chinese')).toBe(true);
    expect(isExactMatch(findLanguageByCode(table, 'eng'), 'en')).toBe(true);
    expect(isExactMatch(tsez, 'tse')).toBe(false);
    expect(isExactMatch(cmn, 'zh')).toBe(false);
    expect(isExactMatch(cmn, 'mandarin')).toBe(false);
    expect(isExactMatch(cmn, '')).toBe(false);
  });

  it('names a stored code the table lacks by the browser, and nothing else', async () => {
    const table = await loadLanguageTable();
    expect(languageNameOfCode(table, 'zh')).toBe('Chinese');
    expect(languageNameOfCode(table, 'ar')).toBe('Arabic');
    expect(languageNameOfCode(table, 'fa')).toBe('Persian');
    expect(languageNameOfCode(table, 'ms')).toBe('Malay');
    expect(languageNameOfCode(table, 'et')).toBe('Estonian');
    expect(languageNameOfCode(table, 'ara')).toBe('Arabic');
    expect(languageNameOfCode(table, 'zh', 'fr')).toBe('chinois');
    // The table's name wins where it has one.
    expect(languageNameOfCode(table, 'en')).toBe('English');
    expect(languageNameOfCode(table, 'cmn')).toBe('Mandarin Chinese');
    // A code the browser hands back, a longer tag or nothing: no name.
    expect(languageNameOfCode(table, 'qaa')).toBe('');
    expect(languageNameOfCode(table, 'qaa-x-abc')).toBe('');
    expect(languageNameOfCode(table, 'zh-Hant')).toBe('');
    expect(languageNameOfCode(table, '')).toBe('');
  });

  it('searches the whole table in a few milliseconds a query', async () => {
    const table = await loadLanguageTable();
    const queries = ['a', 'e', 'ch', 'chinese', 'arab', 'standard', 'dido1241', 'en', 'xyzzy'];
    for (const q of queries) searchLanguages(table, q); // warm up
    const t0 = performance.now();
    const rounds = 20;
    for (let i = 0; i < rounds; i += 1) for (const q of queries) searchLanguages(table, q);
    const perQuery = (performance.now() - t0) / (rounds * queries.length);
    expect(perQuery).toBeLessThan(25);
  });
});

// MODEL_LANGUAGE_OF is the app's copy of how the NLLB plug-in reads a
// macrolanguage's code. Read nllb.py by path and derive the pairs again.
describe('MODEL_LANGUAGE_OF against nllb.py', () => {
  const NLLB = readFileSync(
    path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../../plaid-models/src/plaid_models/plugins/nllb.py',
    ),
    'utf8',
  );
  const dict = (name) => {
    const m = NLLB.match(new RegExp(`^${name} = \\{\n?([\\s\\S]*?)\\}`, 'm'));
    if (!m) throw new Error(`no ${name} in nllb.py`);
    return Object.fromEntries(
      [...m[1].matchAll(/'([a-z]+)':\s*'([A-Za-z_]+)'/g)].map((x) => [x[1], x[2]]),
    );
  };

  it('holds every pair the plug-in reads, where Glottolog has the language', async () => {
    const table = await loadLanguageTable();
    const languages = dict('LANGUAGES');
    const iso3 = dict('ISO639_3');
    const memberOf = Object.fromEntries(Object.entries(dict('MEMBERS')).map(([m, k]) => [k, m]));
    expect(Object.keys(memberOf).sort()).toEqual(['et', 'gn', 'zh']);
    const expected = {};
    for (const [two, macro] of Object.entries(iso3)) {
      const member = memberOf[two] ?? languages[two].split('_')[0];
      if (member !== macro && findLanguageByCode(table, member)?.iso === member) {
        expected[macro] = member;
      }
    }
    expect({ ...MODEL_LANGUAGE_OF }).toEqual(expected);
  });
});
