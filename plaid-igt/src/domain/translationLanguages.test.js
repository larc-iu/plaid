import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { translationLanguageName } from './translationLanguages.js';

// The NLLB plug-in in plaid-models reads an ISO 639-3 code through its own
// table of two-letter keys and their ISO 639-3 codes. Read that file by path
// and hold the table to the browser's alias data, so a wrong pair fails here.
const NLLB = readFileSync(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../plaid-models/src/plaid_models/plugins/nllb.py',
  ),
  'utf8',
);

const dictBody = (name) => {
  const m = NLLB.match(new RegExp(`^${name} = \\{\n([\\s\\S]*?)^\\}`, 'm'));
  if (!m) throw new Error(`no ${name} in nllb.py`);
  return m[1];
};

describe('the NLLB plug-in’s ISO 639-3 table', () => {
  it('pairs each two-letter key of its languages with that language’s ISO 639-3 code', () => {
    const pairs = [...dictBody('ISO639_3').matchAll(/'([a-z]{2})':\s*'([a-z]{3})'/g)].map((m) => [
      m[1],
      m[2],
    ]);
    const keys = [...dictBody('LANGUAGES').matchAll(/'([a-z]{2})':\s*'[a-z]{3}_[A-Za-z]{4}'/g)].map(
      (m) => m[1],
    );
    expect(pairs.map(([k]) => k).sort()).toEqual([...keys].sort());
    // CLDR reads Tagalog's `tgl` as Filipino (`fil`), which the plug-in maps
    // to the same NLLB code as `tl`, and Twi's `twi` as Akan (`ak`), its
    // macrolanguage, where NLLB has a code for each.
    const differ = pairs.filter(([two, three]) => Intl.getCanonicalLocales(three)[0] !== two);
    expect(differ).toEqual([
      ['tl', 'tgl'],
      ['tw', 'twi'],
    ]);
  });
});

describe('translationLanguageName', () => {
  it('names a three-letter code as it names a two-letter one', () => {
    expect(translationLanguageName('eng', 'en')).toBe('English');
    expect(translationLanguageName('en', 'en')).toBe('English');
    expect(translationLanguageName('tur', 'fr')).toBe('turc');
    expect(translationLanguageName('zho-Hant', 'en')).toBe('Traditional Chinese');
  });

  it('shows a code it cannot name as it is, and nothing for none', () => {
    expect(translationLanguageName('lezg1247', 'en')).toBe('lezg1247');
    expect(translationLanguageName('', 'en')).toBe('');
  });
});
