import { describe, expect, it } from 'vitest';
import { fromTextValue, readFromText, withFromText } from './fromText.js';

describe('the text a lexicon was opened from', () => {
  it('is read back as it was written, with and without a sentence', () => {
    const place = { projectId: 'p-1', documentId: 'd-1', sentenceId: 's-1' };
    expect(readFromText(fromTextValue(place))).toEqual(place);
    expect(readFromText(fromTextValue({ ...place, sentenceId: null }))).toEqual({
      ...place,
      sentenceId: null,
    });
  });

  it('is nothing for a value that names no document', () => {
    for (const bad of [null, '', 'p', 'p.', '.d', 'p.d.s.x', 'p/../x.d', 'p.d?x=1'])
      expect(readFromText(bad)).toBeNull();
    expect(fromTextValue({ projectId: 'p' })).toBeNull();
  });

  it('goes on an address with or without a query', () => {
    expect(withFromText('#/vocabularies/v', 'p.d')).toBe('#/vocabularies/v?from=p.d');
    expect(withFromText('#/vocabularies/v?item=i', 'p.d')).toBe('#/vocabularies/v?item=i&from=p.d');
    expect(withFromText('#/vocabularies/v', null)).toBe('#/vocabularies/v');
  });
});
