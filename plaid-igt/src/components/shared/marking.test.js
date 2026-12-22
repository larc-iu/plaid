import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MARK_COLOURS, markColour, markFill, markingOf } from './marking.js';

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
