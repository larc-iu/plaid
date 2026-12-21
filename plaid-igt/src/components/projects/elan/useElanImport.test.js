import { describe, it, expect } from 'vitest';
import { doneForRetry } from '@/import/elan/plan';
import { RENAMES } from '@/import/elan/settings';
import { BY } from '@/import/elan/tableTurn';
import { personsKept, readingsOf } from './useElanImport.js';

describe('the files a retry compares', () => {
  it('never skips a file read again under the same name (H16)', () => {
    const a = { fileName: 'A.eaf' };
    const b = { fileName: 'B.eaf' };
    const corrected = { fileName: 'A.eaf' };
    const mapping = (files) => ({ files: readingsOf(files), settings: [] });
    const finished = { mapping: mapping([a, b]), sources: ['A.eaf'] };
    expect(doneForRetry(finished, mapping([a, b]))).toEqual(['A.eaf']);
    expect(doneForRetry(finished, mapping([corrected, b]))).toEqual([]);
  });
});

describe('what a new round keeps of the speakers', () => {
  it('keeps a rename a person cleared as theirs, with the assistant asked again (H-SETTINGS-5)', () => {
    // The assistant renamed SPK1 and SPK2. The person emptied SPK1's box.
    const chosen = new Map([[RENAMES, { SPK2: 'Ben' }]]);
    const by = new Map([[RENAMES, { SPK1: BY.PERSON, SPK2: BY.ASSISTANT }]]);
    const kept = personsKept([], chosen, by, true);
    expect(kept.by.get(RENAMES)).toEqual({ SPK1: BY.PERSON });
    expect(kept.chosen.get(RENAMES)).toBeUndefined();
  });
});
