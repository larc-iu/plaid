import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DYES } from '@ui/domain/dyes.js';
import { MARK_COLOURS, elementsOfWord, markColour, markFill, markingOf } from './marking.js';

const elements = [
  { mark: null, text: 's' },
  { mark: 0, text: 'w[pos="v"]' },
  { mark: 1, text: 'w[form=/a/]' },
];

describe('the colours of a search for several things', () => {
  it('are as many as the stylesheet has, and come round again', () => {
    const css = readFileSync(resolve(import.meta.dirname, '../../index.css'), 'utf8');
    const named = [...css.matchAll(/--search-mark-(\d+):/g)].map((m) => Number(m[1]));
    expect(named).toEqual(Array.from({ length: MARK_COLOURS }, (_, i) => i + 1));
    expect(markColour(0)).toBe('var(--search-mark-1)');
    expect(markColour(MARK_COLOURS)).toBe(markColour(0));
    expect(markColour(MARK_COLOURS + 1)).toBe('var(--search-mark-2)');
  });

  it('are light enough for the dimmest ink a pattern has on them', () => {
    const css = readFileSync(resolve(import.meta.dirname, '../../index.css'), 'utf8');
    const luminance = (rgb) =>
      rgb
        .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
        .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
    const parts = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const grounds = [...css.matchAll(/--search-mark-\d+: (#\w{6});/g)].map((m) => parts(m[1]));
    // Every colour but the yellow, which is the theme's own.
    expect(grounds).toHaveLength(MARK_COLOURS - 1);
    // The dyes and the muted ink, as .pattern-mark deepens them.
    const inks = { indigo: DYES.indigo, madder: DYES.madder, muted: '#6c6460' };
    for (const ground of grounds)
      for (const [name, ink] of Object.entries(inks)) {
        const deep = parts(ink).map((c) => c * 0.62);
        const contrast = (luminance(ground) + 0.05) / (luminance(deep) + 0.05);
        expect(contrast, name).toBeGreaterThan(4.5);
      }
  });

  it('are on a word for what it matched, else for what its morphemes did', () => {
    const word = { id: 'w', morphemes: [{ id: 'm1' }, { id: 'm2' }] };
    const matched = (of) => new Map(Object.entries(of).map(([id, at]) => [id, { elements: at }]));
    const inside = { m1: [1], m2: [2] };
    const marking = markingOf(elements);
    expect(elementsOfWord(word, matched(inside), marking)).toEqual([1, 2]);
    expect(elementsOfWord(word, matched({ w: [2], ...inside }), marking)).toEqual([2]);
    // A word that is only around them has no colour of its own.
    expect(elementsOfWord(word, matched({ w: [0], ...inside }), marking)).toEqual([1, 2]);
    expect(elementsOfWord(word, matched({ w: [0], ...inside }), null)).toEqual([0]);
    expect(elementsOfWord(word, matched({}), marking)).toBe(null);
    expect(elementsOfWord(word, undefined, null)).toBe(null);
  });

  it('stand in bands on what matched more than one', () => {
    expect(markFill([1])).toBe('var(--search-mark-2)');
    expect(markFill([0, 1])).toBe(
      'linear-gradient(to bottom, var(--search-mark-1) 0% 70%, var(--search-mark-2) 70% 100%)',
    );
    expect(markFill([0, 1, 2])).toContain(
      'var(--search-mark-2) 70% 85%, var(--search-mark-3) 85% 100%',
    );
  });

  it('go with what each matched', () => {
    const { look, marksAt } = markingOf(elements);
    expect(marksAt([0, 2, 1])).toEqual([0, 1]);
    expect(look([2], 'POS')).toEqual({
      style: { background: 'var(--search-mark-2)' },
      title: 'POS\nw[form=/a/]',
    });
    expect(look([1, 2]).title).toBe('w[pos="v"]\nw[form=/a/]');
    // Only what is around the others matched.
    expect(look([0])).toEqual({ style: { background: 'hsl(var(--muted))' }, title: undefined });
    expect(markingOf(elements, (i) => `Row ${i}`).look([2]).title).toBe('Row 2');
  });

  it('are none for a single thing', () => {
    expect(markingOf(elements.slice(0, 2))).toBe(null);
    expect(markingOf(undefined)).toBe(null);
  });
});
