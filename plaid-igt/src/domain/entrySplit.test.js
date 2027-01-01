import { describe, it, expect } from 'vitest';
import { entrySplit } from './entrySplit.js';
import { pickerLexicon } from './pairRows.js';

// Entries as `form` or `form:type`, one vocabulary per list.
const lexicons = (...lists) =>
  lists.map((list, v) =>
    pickerLexicon({
      id: `v${v}`,
      name: `Lexicon ${v}`,
      items: list.map((spec, i) => {
        const [form, morphType] = spec.split(':');
        return { id: `i-${v}-${i}`, form, metadata: morphType ? { morphType } : {} };
      }),
    }),
  );
const split = (form, list, more = {}) => {
  const got = entrySplit({ form, lexicons: lexicons(list), ...more });
  return got && got.forms.join(got.joiner);
};

describe('entrySplit', () => {
  it('cuts a word that is two entries, one of them spelled by several entries', () => {
    expect(split('rukfreg', ['ruk:proclitic', 'freg:stem', 'freg:stem', 'freg:stem', 'freg'])).toBe(
      'ruk=freg',
    );
  });

  it.each([
    ['prefix', 'stem', '-'],
    ['stem', 'suffix', '-'],
    ['stem', 'enclitic', '='],
    ['stem', 'stem', '-'],
  ])('marks %s and %s with the mark the app draws', (left, right, joiner) => {
    expect(split('kamo', [`ka:${left}`, `mo:${right}`])).toBe(`ka${joiner}mo`);
  });

  it('offers nothing where two cuts work, though the mark of one is open', () => {
    expect(split('abc', ['a', 'bc', 'ab', 'c'])).toBeNull();
    expect(split('abc', ['a:proclitic', 'a:stem', 'bc', 'ab', 'c'])).toBeNull();
  });

  it('offers nothing where no cut works, or only a cut in three', () => {
    expect(split('rukfreg', ['ruk'])).toBeNull();
    expect(split('abc', ['a', 'b', 'c'])).toBeNull();
  });

  it('offers nothing where the entries of a part call for different marks', () => {
    expect(split('amo', ['a:proclitic', 'a:stem', 'mo'])).toBeNull();
    // Types that differ and call for one mark do.
    expect(split('amo', ['a:prefix', 'a:stem', 'mo'])).toBe('a-mo');
  });

  it('reads a sense without a type by its headword’s', () => {
    const [lx] = [
      pickerLexicon({
        id: 'v',
        items: [
          { id: 'h', form: 'ni', metadata: { morphType: 'enclitic' } },
          { id: 's', form: 'ni', metadata: { parent: 'h', senseOrder: 1 } },
          { id: 'd', form: 'da', metadata: {} },
        ],
      }),
    ];
    expect(entrySplit({ form: 'dani', lexicons: [lx] })).toEqual({
      forms: ['da', 'ni'],
      joiner: '=',
    });
  });

  it('matches as the list does, capitals aside, and keeps the word’s letters', () => {
    expect(split('Rukfreg', ['ruk', 'FREG'])).toBe('Ruk-freg');
  });

  it('offers nothing on a word with an entry of its own, or one letter', () => {
    expect(split('rukfreg', ['ruk', 'freg', 'Rukfreg'])).toBeNull();
    expect(split('a', ['a'])).toBeNull();
    expect(split('b', ['a'])).toBeNull();
    expect(split('', ['a'])).toBeNull();
  });

  it('finds the parts in two vocabularies', () => {
    expect(entrySplit({ form: 'rukfreg', lexicons: lexicons(['ruk'], ['freg']) })?.forms).toEqual([
      'ruk',
      'freg',
    ]);
  });

  it('keeps edge punctuation, which the match leaves out', () => {
    expect(split('“rukfreg.', ['ruk', 'freg'], { lexiconForm: 'rukfreg' })).toBe('“ruk-freg.');
    expect(split('rukfreg.', ['ruk', 'freg', 'rukfreg'], { lexiconForm: 'rukfreg' })).toBeNull();
  });

  it('cuts between characters, never inside one', () => {
    expect(split('𐐨𐐩', ['𐐨', '𐐩'])).toBe('𐐨-𐐩');
    // A letter with its own mark, which no composed letter stands for, and an
    // entry that is the tone mark alone.
    const open = '\u0254';
    const high = '\u0301';
    expect(split(`k${open}${high}`, [`k${open}`, high])).toBeNull();
    expect(split(`k${open}${high}`, ['k', `${open}${high}`])).toBe(`k-${open}${high}`);
  });

  it.each([
    ['suffix', 'stem'],
    ['enclitic', 'stem'],
    ['stem', 'prefix'],
    ['stem', 'proclitic'],
    ['infix', 'stem'],
    ['stem', 'infix'],
    ['circumfix', 'stem'],
    ['prefixing interfix', 'stem'],
    ['phrase', 'stem'],
  ])('offers nothing for %s and %s, which make no word', (left, right) => {
    expect(split('kamo', [`ka:${left}`, `mo:${right}`])).toBeNull();
  });

  it('takes a part that one of its entries fits, and counts a cut that none fits', () => {
    expect(split('kamo', ['ka:suffix', 'ka:stem', 'mo:stem'])).toBe('ka-mo');
    expect(split('abc', ['a:suffix', 'bc', 'ab', 'c'])).toBeNull();
  });
});
