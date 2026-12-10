// The two orders of view/order.js, and that they are the same under another
// language and time zone, where a collator is not.

import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { byCodePoint, byFolded, foldedKey } from './order.js';

const WORDS = [
  'zapa',
  'Äbu',
  'ana',
  'øl',
  'oz',
  'B',
  'b',
  'é',
  'e',
  '\u{1F600}',
  '�',
  'a',
  'e\u{301}',
  '',
  'CL10',
  'CL2',
  'Text 9',
  'text 10',
  '\u{10330}',
];

// Every order of `list` sorts to one result: a comparator that is not a
// total order gives a result that depends on where the items started.
const sortsAlike = (list, compare) => {
  const want = [...list].sort(compare);
  for (let k = 0; k < 20; k += 1) {
    const shuffled = [...list];
    for (let i = shuffled.length - 1; i > 0; i -= 1) {
      const j = (i * 7 + k * 13) % (i + 1);
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    expect(shuffled.sort(compare)).toEqual(want);
  }
};

describe('rule 1, by code point', () => {
  it('orders by code point, an astral character after one from U+E000 up', () => {
    // UTF-16 units would put the surrogate pair (0xD83D...) before U+FFFD.
    expect(['\u{1F600}', '�'].sort(byCodePoint)).toEqual(['�', '\u{1F600}']);
    expect(['b', 'B', 'a', 'Ä', 'ab', ''].sort(byCodePoint)).toEqual([
      '',
      'B',
      'a',
      'ab',
      'b',
      'Ä',
    ]);
  });

  it('keeps two spellings of one letter apart, and reads digits as characters', () => {
    // é precomposed is U+00E9, decomposed it is e (U+0065) then U+0301.
    expect(['é', 'f', 'e\u{301}'].sort(byCodePoint)).toEqual(['e\u{301}', 'f', 'é']);
    expect(byCodePoint('é', 'e\u{301}')).toBeGreaterThan(0);
    expect(['CL2', 'CL10', 'CL1'].sort(byCodePoint)).toEqual(['CL1', 'CL10', 'CL2']);
  });

  it('gives 0 for equal strings alone, and the empty string first', () => {
    expect(byCodePoint('', '')).toBe(0);
    expect(byCodePoint('abc', 'abc')).toBe(0);
    expect(byCodePoint('', 'a')).toBeLessThan(0);
    expect(byCodePoint('a', 'ab')).toBeLessThan(0);
    expect(byCodePoint('\u{10330}', '\u{10330}\u{10331}')).toBeLessThan(0);
    sortsAlike(WORDS, byCodePoint);
  });
});

describe('rule 2, by folded key', () => {
  it('files a letter with its marks beside the plain one, case aside, ties by code point', () => {
    expect(foldedKey('Äbu')).toBe('abu');
    expect(['zapa', 'ana', 'Äbu', 'øl', 'oz'].sort(byFolded)).toEqual([
      'Äbu',
      'ana',
      'oz',
      'zapa',
      'øl',
    ]);
    expect(['b', 'B', 'é', 'e'].sort(byFolded)).toEqual(['B', 'b', 'e', 'é']);
  });

  it('keeps every mark that is a letter of the word: vowel signs and viramas', () => {
    // Devanagari and Bengali in dictionary order. Folding every mark filed
    // these by their consonants alone.
    expect(
      [
        '\u{915}\u{941}\u{91b}',
        '\u{915}\u{93f}\u{924}\u{93e}\u{92c}',
        '\u{915}\u{92e}',
        '\u{915}\u{93e}\u{92e}',
      ].sort(byFolded),
    ).toEqual([
      '\u{915}\u{92e}',
      '\u{915}\u{93e}\u{92e}',
      '\u{915}\u{93f}\u{924}\u{93e}\u{92c}',
      '\u{915}\u{941}\u{91b}',
    ]);
    expect(
      [
        '\u{995}\u{9bf}\u{99b}\u{9c1}',
        '\u{995}\u{9ae}',
        '\u{995}\u{9be}\u{9ae}',
        '\u{995}\u{9c1}\u{9b2}',
      ].sort(byFolded),
    ).toEqual([
      '\u{995}\u{9ae}',
      '\u{995}\u{9be}\u{9ae}',
      '\u{995}\u{9bf}\u{99b}\u{9c1}',
      '\u{995}\u{9c1}\u{9b2}',
    ]);
    // Meitei Mayek, which a real project writes in: the vowel sign decides
    // before the consonant after it.
    expect(['\u{abc0}\u{abe4}\u{abc0}', '\u{abc0}\u{abe3}\u{abc1}'].sort(byFolded)).toEqual([
      '\u{abc0}\u{abe3}\u{abc1}',
      '\u{abc0}\u{abe4}\u{abc0}',
    ]);
    expect(foldedKey('\u{abc0}\u{abe4}')).toBe('\u{abc0}\u{abe4}');
  });

  it('reads a run of ASCII digits as its number, and other digits as characters', () => {
    expect(['CL10', 'CL2', 'CL1', 'CL02', 'CL11'].sort(byFolded)).toEqual([
      'CL1',
      'CL02',
      'CL2',
      'CL10',
      'CL11',
    ]);
    expect(['NC10a', 'NC9b', 'NC9a'].sort(byFolded)).toEqual(['NC9a', 'NC9b', 'NC10a']);
    // Devanagari digits two and ten: characters, by code point.
    expect(['\u{967}\u{966}', '\u{968}'].sort(byFolded)).toEqual(['\u{967}\u{966}', '\u{968}']);
    // Numbers within names, as an import's file and document names have them.
    expect(['Text 10', 'text 9', 'Text 9', '(10) a', '(2) b'].sort(byFolded)).toEqual([
      '(2) b',
      '(10) a',
      'Text 9',
      'text 9',
      'Text 10',
    ]);
  });

  it('files the two spellings of one letter together, the decomposed one first', () => {
    // Both fold to e. The tie goes to code point, and e (U+0065) is below é
    // (U+00E9).
    expect(foldedKey('é')).toBe('e');
    expect(foldedKey('e\u{301}')).toBe('e');
    expect(['f', 'é', 'e\u{301}', 'e'].sort(byFolded)).toEqual(['e', 'e\u{301}', 'é', 'f']);
    // Yoruba's dot below folds too, so ẹja files among the e words, not
    // after z.
    expect(['zo', 'ẹja', 'eko', 'fa', 'dé'].sort(byFolded)).toEqual([
      'dé',
      'ẹja',
      'eko',
      'fa',
      'zo',
    ]);
  });

  it('puts the empty string first, an astral letter by its code point, and gives 0 for equal strings alone', () => {
    expect(['b', '', 'a'].sort(byFolded)).toEqual(['', 'a', 'b']);
    expect(byFolded('', '')).toBe(0);
    expect(byFolded('Ab', 'Ab')).toBe(0);
    expect(byFolded('Ab', 'ab')).not.toBe(0);
    // Gothic AHSA (U+10330) after every letter of the BMP, and after U+FFFD.
    expect(['\u{10330}', '�', 'z', 'ж'].sort(byFolded)).toEqual(['z', 'ж', '�', '\u{10330}']);
    sortsAlike(WORDS, byFolded);
  });
});

it('sorts the same under another language and time zone, where a collator does not', () => {
  const here = join(dirname(fileURLToPath(import.meta.url)), 'order.js');
  const script = `import(${JSON.stringify(here)}).then((m) => {
    const w = ${JSON.stringify(WORDS)};
    const collated = [...w].sort(new Intl.Collator().compare);
    process.stdout.write(JSON.stringify([[...w].sort(m.byCodePoint), [...w].sort(m.byFolded), collated]));
  });`;
  const run = (env) =>
    JSON.parse(
      execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        env: { ...process.env, ...env },
        encoding: 'utf8',
      }),
    );
  const english = run({ LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', TZ: 'UTC' });
  const swedish = run({ LANG: 'sv_SE.UTF-8', LC_ALL: 'sv_SE.UTF-8', TZ: 'Asia/Tokyo' });
  const turkish = run({ LANG: 'tr_TR.UTF-8', LC_ALL: 'tr_TR.UTF-8', TZ: 'Europe/Istanbul' });
  // The setting reaches the child: a collator there files Ä and ø after z in
  // Swedish and among the letters in English.
  expect(swedish[2]).not.toEqual(english[2]);
  for (const other of [swedish, turkish]) {
    expect(other[0]).toEqual(english[0]);
    expect(other[1]).toEqual(english[1]);
  }
  expect(english[1].slice(0, 4)).toEqual(['', 'a', 'Äbu', 'ana']);
});
