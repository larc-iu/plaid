// The two orders of view/order.js, and that they are the same under another
// language and time zone, where a collator is not.

import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { byCodePoint, byFolded, foldedKey } from './order.js';

const WORDS = ['zapa', 'Äbu', 'ana', 'øl', 'oz', 'B', 'b', 'é', 'e', '\u{1F600}', '�', 'a'];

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
  });
});

it('sorts the same under another language and time zone', () => {
  const here = join(dirname(fileURLToPath(import.meta.url)), 'order.js');
  const script = `import(${JSON.stringify(here)}).then((m) => {
    const w = ${JSON.stringify(WORDS)};
    process.stdout.write(JSON.stringify([[...w].sort(m.byCodePoint), [...w].sort(m.byFolded)]));
  });`;
  const run = (env) =>
    execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, ...env },
      encoding: 'utf8',
    });
  const english = run({ LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', TZ: 'UTC' });
  const swedish = run({ LANG: 'sv_SE.UTF-8', LC_ALL: 'sv_SE.UTF-8', TZ: 'Asia/Tokyo' });
  expect(swedish).toBe(english);
  expect(JSON.parse(english)[1].slice(0, 3)).toEqual(['a', 'Äbu', 'ana']);
});
