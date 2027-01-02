// Praat TextGrid, checked by `bb convert-losses`, which converts every fixture to it
// and reads the file back (the converter's e2e/losses.mjs).

// Kept, changed and lost as `bb convert-losses` and the real files measured
// them (CONV4, 2026-12-08): the fixtures of every timed format and two real
// files, DoReCo Bora and a Kukufia TextGrid. Data a file of this kind has no place for
// at all (a vocabulary, links, comments, settings) is lost. A feature none of
// those held and that the format might keep is undecided until one does.

import { timedList } from '../timedList.js';

// What a TextGrid keeps of a sentence, as the kitchen sink measured it
// (TIERGATE, 2026-12-11): a sentence is written only where a time-aligned
// segment lies wholly inside it, so a document with no times comes back with
// no sentences and nothing in them.
const TIMED_ONLY = (what) => ({
  carried: 'changed',
  how: `Comes back for every sentence with a time-aligned segment wholly inside it. A sentence with none is left out with ${what}, so a document with no times comes back empty.`,
});

const UNDECIDED = [
  'layers.fieldWord',
  'layers.fieldLang',
  'layers.fieldSameNameTwoScopes',
  'layers.fieldEmpty',
  'layers.orthography',
  'document.noText',
  'document.untokenized',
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
    'alignment.times': {
      carried: 'changed',
      how: 'Comes back for every segment wholly inside a sentence. A segment across a sentence boundary is left out (alignment.straddlesSentences).',
    },
    'document.media': true,
    'layers.fieldOrder': true,
    'layers.fieldSentenceRole': {
      carried: 'changed',
      how: 'Comes back for a field with a value in some sentence written. A field with none is an empty tier, which the import leaves out, and its role with it.',
    },
    'span.markupChars': true,
    'text.astral': true,
    'text.markupChars': true,
    'text.multiline': TIMED_ONLY('its lines'),
    'token.sentence': TIMED_ONLY('its text'),
    'token.unanalyzedWord': true,
    'token.untokenizedText': TIMED_ONLY('its text'),
    'token.word': TIMED_ONLY('its words'),
    'token.wordsInOneRun': true,
    'token.wordTime': {
      carried: 'changed',
      drops: true,
      how: 'Comes back from the Word time tier, to the microsecond, on the word its text names: inside a sentence, each interval goes to the next word not yet passed with the same text. A time is written where it lies inside its sentence’s time and meets no other word’s on the same tier. A time that rule would put on another word of the same text, such as that of the second "pa" where the first has none, is not written and the export counts it. A word respelled in Praat loses its time, since a TextGrid has no ids to find it by, and so does a word the tokenizer does not make again from the sentence’s text ("d\'a").',
    },
    'layers.fieldSentence': {
      carried: 'changed',
      how: 'Comes back, with more fields than went out: other tiers of the TextGrid come back as sentence fields too, as measured on the fixtures and two real files. A field name\'s "@" is written as brackets, so "Gloss@en" comes back as "Gloss [en]": a TextGrid tier named "name@x" is read as the tier name of speaker x.',
    },
    'document.partlyAligned': {
      carried: false,
      kind: 'inherent',
      why: 'A sentence with no time-aligned segment inside it is left out, so a partly aligned document comes back with its timed sentences only, and is no longer partly aligned.',
    },
    'alignment.straddlesSentences': {
      carried: false,
      kind: 'inherent',
      why: 'A segment across a sentence boundary lies inside no sentence, and a TextGrid writes segments only inside their sentences, so it is left out.',
    },
    'span.sentenceValue': {
      carried: 'changed',
      how: 'Comes back for every sentence with a time-aligned segment wholly inside it, with the values of the other tiers that come back as sentence fields (layers.fieldSentence). A sentence with none is left out with its field values.',
    },
  },
});
