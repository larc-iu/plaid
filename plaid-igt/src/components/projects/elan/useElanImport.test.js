import { describe, it, expect } from 'vitest';
import { doneForRetry } from '@/import/elan/plan';
import { readingsOf } from './useElanImport.js';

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
