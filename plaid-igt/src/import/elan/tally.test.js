import { describe, it, expect } from 'vitest';
import { elanTally } from './tally.js';

const zero = {
  imported: 0,
  redone: 0,
  copied: 0,
  skipped: 0,
  recordingsAdded: 0,
  recordingsUnused: 0,
};

// The toast said "Added 1 document." for a run that replaced one, while the
// panel said "0 added, 1 replaced". Both now read this line.
describe('elanTally', () => {
  it('counts a replaced document once, as replaced', () => {
    expect(elanTally({ ...zero, imported: 1, redone: 1 })).toBe('1 document replaced.');
  });

  it('says what was kept and where a recording went', () => {
    expect(elanTally({ ...zero, skipped: 1, recordingsAdded: 1 })).toBe(
      '1 document kept, a recording added to an existing document.',
    );
  });

  it('names the documents a failed run had already imported (REV-HFM-6)', () => {
    expect(elanTally({ ...zero, copied: 1, done: 1 })).toBe(
      '1 document added as a copy, 1 document already imported.',
    );
  });

  it('lists every kind of result in order', () => {
    expect(
      elanTally({
        imported: 3,
        redone: 1,
        copied: 2,
        skipped: 1,
        recordingsAdded: 2,
        recordingsUnused: 1,
      }),
    ).toBe(
      '2 documents added, 2 documents added as copies, 1 document kept, 1 document replaced, 2 recordings added to existing documents, a recording not used.',
    );
  });

  it('says "0 documents added" only when nothing else was done (RP11 L2)', () => {
    expect(elanTally({ ...zero, copied: 5 })).toBe('5 documents added as copies.');
    expect(elanTally({ ...zero })).toBe('0 documents added.');
  });

  it('counts the vocabulary entries made', () => {
    expect(elanTally({ ...zero, imported: 2, entries: 12 })).toBe(
      '2 documents added, 12 vocabulary entries made.',
    );
    expect(elanTally({ ...zero, imported: 1, entries: 1 })).toBe(
      '1 document added, 1 vocabulary entry made.',
    );
    expect(elanTally({ ...zero, imported: 1, entries: 0 })).toBe('1 document added.');
  });
});
