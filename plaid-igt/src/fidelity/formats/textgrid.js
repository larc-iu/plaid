// Praat TextGrid, checked by `bb convert-losses`, which converts every fixture to it
// and reads the file back (the converter's e2e/losses.mjs).

// Kept, changed and lost as `bb convert-losses` and the real files measured
// them (CONV4, 2026-12-08): the fixtures of every timed format and two real
// files, DoReCo Bora and a Kukufia TextGrid. Data a file of this kind has no place for
// at all (a vocabulary, links, comments, settings) is lost. A feature none of
// those held and that the format might keep is undecided until one does.

import { timedList } from '../timedList.js';

const UNDECIDED = [
  'layers.fieldWord',
  'layers.fieldLang',
  'layers.fieldSameNameTwoScopes',
  'layers.fieldEmpty',
  'layers.orthography',
  'document.noText',
  'document.untokenized',
  'document.partlyAligned',
  'document.sameFileName',
  'document.nameSpecialChars',
  'document.differentFilledFields',
  'text.blankLine',
  'text.combining',
  'text.rtlScript',
  'text.zeroMorph',
  'token.ignoredWord',
  'token.orthographyValue',
  'token.wordEdgePunctuation',
  'token.wordExtraMetadata',
  'token.sentenceExtraMetadata',
  'alignment.straddlesSentences',
  'alignment.mixedSpeakersInSentence',
  'alignment.textAcrossLineBreak',
  'alignment.extraMetadata',
  'alignment.overlappingTimes',
  'span.wordValue',
  'span.multiToken',
  'span.multilineValue',
  'span.emptyValue',
  'span.valueWhitespace',
  'span.onAlignment',
  'span.extraMetadata',
  'span.offTagset',
  'span.delimitedValue',
];

export default timedList({
  id: 'textgrid',
  name: 'Praat TextGrid',
  why: 'A TextGrid holds tiers of timed text: sentences, their words, sentence fields, and segments with their speakers. It has no place for this.',
  undecided: UNDECIDED,
  kept: {
    'alignment.notSentenceExtent': true,
    'alignment.severalInSentence': true,
    'alignment.speaker': true,
    'alignment.times': true,
    'document.media': true,
    'layers.fieldOrder': true,
    'layers.fieldSentenceRole': true,
    'span.markupChars': true,
    'text.astral': true,
    'text.markupChars': true,
    'text.multiline': true,
    'token.sentence': true,
    'token.unanalyzedWord': true,
    'token.untokenizedText': true,
    'token.word': true,
    'token.wordsInOneRun': true,
    'layers.fieldSentence': {
      carried: 'changed',
      how: 'Comes back, with more fields than went out: other tiers of the TextGrid come back as sentence fields too, as measured on the fixtures and two real files.',
    },
    'span.sentenceValue': {
      carried: 'changed',
      how: 'Comes back, with the values of the other tiers that come back as sentence fields (layers.fieldSentence).',
    },
  },
});
