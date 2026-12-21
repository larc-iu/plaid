import { describe, it, expect } from 'vitest';
import { fromWordsSentence, joinedSentence, notImportedSentence } from './importSentences.js';

describe('importSentences', () => {
  it('says each reason in a full sentence, by the level needed, one or many', () => {
    expect(notImportedSentence('noUnit', 1, 'word')).toBe('1 value is not inside any word');
    expect(notImportedSentence('noUnit', 45, 'word')).toBe('45 values are not inside any word');
    expect(notImportedSentence('over', 2, 'sentence')).toBe('2 values span more than one sentence');
    expect(notImportedSentence('otherSpeaker', 1, 'morpheme')).toBe(
      '1 value is inside another speaker’s morpheme only',
    );
    expect(notImportedSentence('tooLong', 3, 'word')).toBe(
      '3 values are longer than a field can hold (10,240 characters)',
    );
    expect(notImportedSentence('sameAsWord', 1, 'word')).toBe(
      '1 value is the same as its word, not imported as a morpheme',
    );
  });

  it('names every level where none is given, as Changes on import does', () => {
    expect(notImportedSentence('noUnit', 7)).toBe(
      '7 values are not inside any sentence, word or morpheme',
    );
  });

  it('says the joined values and the sentences made from their words', () => {
    expect(joinedSentence(11, 3, 'word')).toBe(
      '11 values are joined into 3 fields, two or more to a word',
    );
    expect(fromWordsSentence(1)).toBe(
      '1 sentence does not match its words: its text is made from the words, the typed line kept as a sentence field',
    );
  });
});
