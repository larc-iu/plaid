import { describe, it, expect } from 'vitest';
import { elanTally } from './tally.js';

// The toast and the finished panel both read this line.
describe('elanTally', () => {
  it('counts the documents added', () => {
    expect(elanTally({ imported: 1, done: 0 })).toBe('1 document added.');
    expect(elanTally({ imported: 0, done: 0 })).toBe('0 documents added.');
  });

  it('names the documents a failed run had already imported (REV-HFM-6)', () => {
    expect(elanTally({ imported: 2, done: 1 })).toBe(
      '2 documents added, 1 document already imported.',
    );
  });

  it('counts the vocabulary entries created', () => {
    expect(elanTally({ imported: 3, done: 0, entries: 40 })).toBe(
      '3 documents added, 40 vocabulary entries created.',
    );
  });
});
