import { describe, it, expect } from 'vitest';
import {
  fromWordsSentence,
  joinedNote,
  joinedSentence,
  notImportedReason,
  notImportedSentence,
  shortValue,
  valueTip,
} from './importSentences.js';
import { CONVERT_WORDS, IMPORT_WORDS } from './hostWords.js';

describe('importSentences', () => {
  it('says each reason in a full sentence, by the level needed, one or many', () => {
    expect(notImportedSentence('noUnit', 1, 'word')).toBe('1 value is not inside any word');
    expect(notImportedSentence('noUnit', 45, 'word')).toBe('45 values are not inside any word');
    expect(notImportedSentence('over', 2, 'sentence')).toBe(
      '2 values are in more than one sentence',
    );
    expect(notImportedSentence('otherSpeaker', 1, 'morpheme')).toBe(
      '1 value is inside another speaker’s morpheme only',
    );
    expect(notImportedSentence('tooLong', 3, 'word')).toBe(
      '3 values do not fit in their fields (10,240 characters)',
    );
    expect(notImportedSentence('sameAsWord', 1, 'word')).toBe('1 value is the same as its word');
    expect(notImportedSentence('empty', 1, 'word')).toBe('1 value is blank');
    expect(notImportedSentence('empty', 7, 'word')).toBe('7 values are blank');
  });

  it('says one value’s reason by its level, for its tooltip', () => {
    expect(notImportedReason('noUnit', 'morpheme')).toBe('not inside any morpheme');
    expect(notImportedReason('over', 'word')).toBe('in more than one word');
    expect(notImportedReason('tooLong', 'word')).toBe('does not fit in its field');
  });

  it('says why one gray value is not imported, in the host’s words', () => {
    expect(valueTip('empty', 'word', null, IMPORT_WORDS)).toBe('Blank. Not imported.');
    expect(valueTip('empty', 'word', null, CONVERT_WORDS)).toBe('Blank. Not converted.');
    expect(valueTip('notChosen', null, null, IMPORT_WORDS)).toBe('Tier unassigned.');
    expect(valueTip('leftOut', null, null, CONVERT_WORDS)).toBe('Tier left out.');
    expect(valueTip('noUnit', 'word', null, IMPORT_WORDS)).toBe(
      'Not imported: not inside any word.',
    );
    expect(valueTip('noUnit', 'word', { level: 'word', tier: 'WORD' }, IMPORT_WORDS)).toBe(
      'Not imported: the word here is blank (WORD).',
    );
    expect(valueTip('noUnit', 'morpheme', { level: 'word', tier: 'wd' }, CONVERT_WORDS)).toBe(
      'Not converted: the word here is blank (wd).',
    );
    expect(valueTip('noUnit', 'sentence', { level: 'sentence', tier: 'tx' }, IMPORT_WORDS)).toBe(
      'Not imported: the sentence here is blank (tx).',
    );
    expect(valueTip('over', 'sentence', null, IMPORT_WORDS)).toBe(
      'Not imported: in more than one sentence.',
    );
  });

  it('says the joined values and the sentences rebuilt from their words', () => {
    expect(joinedSentence(11, 3, 'word')).toBe(
      '11 values are joined into 3 fields, two or more to a word',
    );
    expect(fromWordsSentence(1)).toBe(
      '1 sentence is rebuilt from its words, with its typed line kept in a sentence field',
    );
  });

  it('says of one value how many others it is joined with', () => {
    expect(joinedNote(2, 'sentence')).toBe('Joined with 1 other value of its sentence.');
    expect(joinedNote(3, 'word')).toBe('Joined with 2 other values of its word.');
    expect(joinedNote(3, 'morpheme')).toBe('Joined with 2 other values of its morpheme.');
  });

  it('shows at most the first 80 characters of a value, then an ellipsis', () => {
    expect(shortValue('eh')).toBe('eh');
    expect(shortValue('a'.repeat(80))).toBe('a'.repeat(80));
    expect(shortValue('a'.repeat(10300))).toBe(`${'a'.repeat(80)}…`);
    // By character, never splitting one written with two code units.
    expect(shortValue('𐌰'.repeat(81))).toBe(`${'𐌰'.repeat(80)}…`);
    expect(shortValue(null)).toBe('');
  });
});
