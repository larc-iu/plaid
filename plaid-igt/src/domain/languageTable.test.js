import { describe, it, expect } from 'vitest';
import {
  findLanguageByCode,
  foldText,
  languageCode,
  languageRowLabel,
  loadLanguageTable,
  parseLanguageTable,
  searchLanguages,
} from './languageTable.js';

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
  it('puts a code typed whole first, then names that start with it, then codes, then words', () => {
    expect(names('tur')).toEqual([
      'Turkish',
      'Turkish Sign Language',
      'Southern Turu',
      'Ottoman Turkish',
    ]);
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
    expect(findLanguageByCode(rows, 'en')).toBe(null);
    expect(findLanguageByCode(null, 'ddo')).toBe(null);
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
});
