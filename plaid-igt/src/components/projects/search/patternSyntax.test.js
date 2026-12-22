import { describe, expect, it } from 'vitest';
import { patternMarks } from '@/search/index.js';
import { highlightPattern } from './patternSyntax.js';

const kinds = (code) => {
  const el = document.createElement('div');
  el.innerHTML = highlightPattern(code);
  expect(el.textContent).toBe(code);
  return Object.fromEntries(
    [...el.querySelectorAll('span')].map((s) => [
      s.textContent,
      /--pattern-(\w+)/.exec(s.getAttribute('style'))[1],
    ]),
  );
};

describe('the colors of a pattern', () => {
  it('tell its parts apart', () => {
    expect(kinds('w[pos="v<b>"]{ !m[]+@a } count by a.form # why')).toMatchObject({
      w: 'unit',
      '"v<b>"': 'value',
      '!': 'operator',
      m: 'unit',
      '@': 'operator',
      count: 'word',
      '# why': 'quiet',
    });
    // A field or a name that begins as a word of the language does.
    expect(kinds('m[state=/a\\/b/i]')).toEqual(
      expect.objectContaining({ m: 'unit', '/a\\/b/i': 'value' }),
    );
    expect(kinds('m[county]')).not.toHaveProperty('count');
  });

  it('keep every character of a half-typed pattern', () => {
    for (const half of ['m[gloss="', 'm[`Gloss (', 'w{ m[gloss=/x', '“', 'm @', '\n\n', '𐀀'])
      kinds(half);
  });
});

describe('the grounds of a pattern’s elements', () => {
  const grounds = (code) => {
    const el = document.createElement('div');
    el.innerHTML = highlightPattern(`${code}\n`, patternMarks(code));
    expect(el.textContent).toBe(`${code}\n`);
    return [...el.querySelectorAll('.pattern-mark')].map((x) => [
      x.textContent,
      x.style.background,
    ]);
  };
  it('are under the elements alone, in the colours of their hits', () => {
    expect(grounds('s{ w[pos="v<b>"]{ m[gloss="x"]{2} }@a, !w[] }')).toEqual([
      ['w[pos="v<b>"]', 'var(--search-mark-1)'],
      ['m[gloss="x"]', 'var(--search-mark-2)'],
    ]);
    // One that ends the text.
    expect(grounds('m[form="𐀀"] m')).toEqual([
      ['m[form="𐀀"]', 'var(--search-mark-1)'],
      ['m', 'var(--search-mark-2)'],
    ]);
  });
  it('are none for one element', () => expect(grounds('m[gloss="x"]')).toEqual([]));
});
