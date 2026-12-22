import { describe, expect, it } from 'vitest';
import { formOf, simplePattern } from './index.js';

const words = { kind: 'token' };
const gloss = { kind: 'span', scope: 'morpheme', field: 'Gloss (en)' };
const lexicon = { kind: 'lexicon', units: ['w', 'm'] };
const write = (text, matchType, domain, values) =>
  simplePattern({ text, matchType, domain, values });

describe('the simple form', () => {
  it('writes each way to match', () => {
    expect(write('a.b', 'contains', words)).toBe('w[form=/a\\.b/i]');
    expect(write('a "b"', 'exact', words)).toBe('w[form="a \\"b\\""]');
    expect(write('^a/b', 'regex', words)).toBe('w[form=/^a\\/b/]');
  });

  it('writes each place to look', () => {
    expect(write('x', 'exact', { kind: 'morpheme' })).toBe('m[form="x"]');
    expect(write('x', 'exact', gloss)).toBe('m[`Gloss (en)`="x"]');
    expect(write('x', 'exact', { kind: 'span', scope: 'word', field: 'POS' })).toBe('w[POS="x"]');
    expect(write('x', 'exact', { kind: 'span', scope: 'sentence', field: 'Translation' })).toBe(
      's[Translation="x"]',
    );
    expect(write('x', 'exact', lexicon)).toBe('( w[entry="x"] | m[entry="x"] )');
    expect(write('x', 'exact', { ...lexicon, units: ['w'] })).toBe('w[entry="x"]');
  });

  it('writes the frequencies', () => {
    expect(write('x', 'exact', words, true)).toBe('w[form="x"]@a count by a.form');
    expect(write('x', 'exact', gloss, true)).toBe('m[`Gloss (en)`="x"]@a count by a.`Gloss (en)`');
    expect(write('x', 'exact', lexicon, true)).toBe(
      '( w[entry="x"]@a | m[entry="x"]@a ) count by a.entry',
    );
  });

  it('is known again by its text', () => {
    const domains = [words, { kind: 'morpheme' }, gloss, lexicon];
    for (const domain of domains)
      for (const matchType of ['contains', 'exact', 'regex'])
        for (const values of [false, true]) {
          const form = { text: 'a.b', matchType, domain, values };
          expect(formOf(simplePattern(form), 'a.b', domains)).toEqual(form);
        }
    expect(formOf('w[form="a.b"] count', 'a.b', domains)).toBeNull();
    expect(formOf('w[form="a.b"]', 'a', domains)).toBeNull();
  });
});
