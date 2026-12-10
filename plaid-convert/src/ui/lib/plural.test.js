import { describe, expect, it } from 'vitest';
import { countOf, groupedNumber, plural } from './plural.js';

describe('plural', () => {
  it('adds s, or ies after a consonant and y', () => {
    expect(plural(2, 'project')).toBe('projects');
    expect(plural(2, 'entry')).toBe('entries');
    expect(plural(2, 'vocabulary')).toBe('vocabularies');
    expect(plural(2, 'day')).toBe('days');
    expect(plural(1, 'entry')).toBe('entry');
  });

  it('takes an irregular plural from the pair it is given', () => {
    expect(plural(1, ['person', 'people'])).toBe('person');
    expect(plural(0, ['person', 'people'])).toBe('people');
    expect(plural(3, ['address', 'addresses'])).toBe('addresses');
  });
});

// R2-DEBT-APPS-21: one count-and-noun helper for every app, localized.
describe('countOf', () => {
  it('writes the count as English writes it and the noun to agree', () => {
    expect(countOf(1, 'word')).toBe('1 word');
    expect(countOf(1204, 'word')).toBe('1,204 words');
    expect(countOf(1234567, 'word')).toBe('1,234,567 words');
    expect(countOf(2, 'entry')).toBe('2 entries');
    expect(countOf(2, 'person', 'people')).toBe('2 people');
    expect(countOf(1, 'person', 'people')).toBe('1 person');
  });
});

describe('groupedNumber', () => {
  it("writes what an English machine's toLocaleString wrote for a count", () => {
    // Every integer from -20,000 to 20,000, then every 997th to 2,000,000,
    // and the largest safe one. The first difference found fails.
    const counts = [Number.MAX_SAFE_INTEGER];
    for (let n = -20000; n <= 20000; n += 1) counts.push(n);
    for (let n = 20000; n <= 2000000; n += 997) counts.push(n);
    const off = counts.find((n) => groupedNumber(n) !== n.toLocaleString('en-US'));
    expect(off).toBeUndefined();
  });
});
