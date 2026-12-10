import { describe, it, expect } from 'vitest';
import { languagesToRecord } from './projectLanguages.js';

// One writer for the project's language identity. It had two: CLDF wrote the
// record itself, with its own empty literal that had no `tag` in it and no
// check that the project had not already named a language.

describe('languagesToRecord', () => {
  it('records a bare tag, and reads a 3-letter one as the code too', () => {
    const next = languagesToRecord({}, { object: 'pmy' });
    expect(next.object).toEqual({
      name: '',
      glottocode: '',
      iso639P3: 'pmy',
      tag: 'pmy',
      latitude: null,
      longitude: null,
    });
    expect(next.meta).toEqual({
      name: '',
      glottocode: '',
      iso639P3: '',
      tag: '',
      latitude: null,
      longitude: null,
    });
  });

  it('keeps a tag that is not a code out of the code', () => {
    const next = languagesToRecord({}, { object: 'qaa-x-abc' });
    expect(next.object).toMatchObject({ tag: 'qaa-x-abc', iso639P3: '' });
  });

  it('takes a whole record, and its code as the tag', () => {
    const next = languagesToRecord(
      {},
      {
        object: {
          name: 'Spanish',
          glottocode: 'stan1288',
          iso639P3: 'spa',
          latitude: 40.1,
          longitude: -4.2,
        },
        meta: { name: 'English', iso639P3: 'eng' },
      },
    );
    expect(next.object).toEqual({
      name: 'Spanish',
      glottocode: 'stan1288',
      iso639P3: 'spa',
      tag: 'spa',
      latitude: 40.1,
      longitude: -4.2,
    });
    expect(next.meta).toMatchObject({ name: 'English', tag: 'eng' });
  });

  it('is a first record, never a correction', () => {
    const config = { igt: { languages: { object: { tag: 'pmy' } } } };
    expect(languagesToRecord(config, { object: 'spa' })).toBe(null);
  });

  it('records nothing when the source named nothing', () => {
    expect(languagesToRecord({}, { object: null, meta: null })).toBe(null);
    // A record whose every field is blank is nothing named, not a language.
    expect(languagesToRecord({}, { object: { name: '', glottocode: '' } })).toBe(null);
  });
});
