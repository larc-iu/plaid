import { describe, it, expect } from 'vitest';
import { documentFields, listedDocumentFields } from './documentFields.js';

const config = (documentMetadata) => ({ igt: { documentMetadata } });

describe('a project’s document fields', () => {
  it('lists the chosen ones in the order they are declared, whatever their name', () => {
    const c = config([
      { name: 'Zone', inList: true },
      { name: 'Status', tagset: 'States' },
      { name: 'Date', inList: true },
    ]);
    expect(listedDocumentFields(c)).toEqual(['Zone', 'Date']);
    expect(documentFields(c)).toHaveLength(3);
  });

  it('lists none when none is chosen or declared, and never a key of Plaid’s own', () => {
    expect(listedDocumentFields(config([{ name: 'Status' }]))).toEqual([]);
    expect(listedDocumentFields({})).toEqual([]);
    expect(listedDocumentFields(config([{ name: 'plaid', inList: true }]))).toEqual([]);
  });
});
