import { afterEach, describe, expect, it } from 'vitest';
import { __test } from '../lib/i18n.js';
import fr from '../locales/fr.js';
import { tokenizeNotice } from './tokenizeNotice.js';

afterEach(() => __test.switchLanguage('en'));

describe('tokenizeNotice', () => {
  it('says a tokenize that found no text or no words did nothing', () => {
    expect(tokenizeNotice({ tokensCreated: 0, reason: 'no-text' })).toEqual({
      level: 'warning',
      title: 'Nothing to tokenize',
      message: 'The document has no text.',
    });
    expect(tokenizeNotice({ tokensCreated: 0, reason: 'no-words' })).toEqual({
      level: 'warning',
      title: 'Nothing to tokenize',
      message: 'No words found in the text.',
    });
  });

  it('says so in French', async () => {
    await __test.switchLanguage('fr', fr);
    expect(tokenizeNotice({ reason: 'no-text' })).toEqual({
      level: 'warning',
      title: 'Rien à tokeniser',
      message: 'Le document n’a pas de texte.',
    });
    expect(tokenizeNotice({ reason: 'no-words' })).toEqual({
      level: 'warning',
      title: 'Rien à tokeniser',
      message: 'Aucun mot trouvé dans le texte.',
    });
  });

  it('leaves any other tokenize to the fixed copy', () => {
    expect(tokenizeNotice({ tokensCreated: 4 })).toBe(null);
    expect(tokenizeNotice(undefined)).toBe(null);
  });
});
