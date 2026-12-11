// SubRip subtitles, checked by `bb convert-losses`, which converts every fixture to it
// and reads the file back (the converter's e2e/losses.mjs).

// Kept, changed and lost as `bb convert-losses` and the real files measured
// them (CONV4, 2026-12-08): the fixtures of every timed format and two real
// files, DoReCo Bora and a Kukufia TextGrid. Data a file of this kind has no place for
// at all (a vocabulary, links, comments, settings) is lost. A feature none of
// those held and that the format might keep is undecided until one does.
// Measured with a new preset's options, so with no speaker written
// (subtitles.js): the cue text is the segment's text alone.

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
  id: 'srt',
  name: 'SubRip subtitles',
  why: 'A SubRip file holds cues: a time span and a line of text. It has no place for this.',
  undecided: UNDECIDED,
  kept: {
    'alignment.notSentenceExtent': true,
    'alignment.times': {
      carried: 'changed',
      drops: true,
      how: 'Each segment comes back with its cue’s times, unless it overlaps an earlier one. SubRip keeps no speaker (alignment.speaker), and two segments with no speaker may not overlap, so the later one comes back as text with no time (alignment.overlappingTimes).',
    },
    'alignment.speaker': {
      carried: false,
      kind: 'inherent',
      why: 'SubRip has no place for a speaker. The export writes none unless Speaker is on, and then the name before the text comes back as part of the text.',
    },
    'alignment.overlappingTimes': {
      carried: false,
      kind: 'inherent',
      why: 'SubRip keeps no speaker, and two segments with no speaker may not overlap, so of two that overlap the later comes back with no time.',
    },
    'document.media': true,
    'text.astral': true,
    'text.multiline': true,
    'token.untokenizedText': true,
    'token.sentence': {
      carried: 'changed',
      how: 'Each cue comes back as a sentence of its own, so a sentence holding several segments comes back as several sentences.',
    },
    'token.word': {
      carried: 'changed',
      drops: true,
      how: 'The words come back made again from the cue text, split as a new text is split, so a word that was not a run of text between spaces comes back as the runs its text makes.',
    },
    'token.unanalyzedWord': {
      carried: 'changed',
      drops: true,
      how: 'The words come back made again from the cue text, split as a new text is split, so a word that was not a run of text between spaces comes back as the runs its text makes.',
    },
    'token.wordsInOneRun': {
      carried: 'changed',
      drops: true,
      how: 'The words come back made again from the cue text, split as a new text is split, so a word that was not a run of text between spaces comes back as the runs its text makes.',
    },
    'text.markupChars': {
      carried: 'changed',
      drops: true,
      how: 'SubRip has no escapes, and the reader takes a "<" followed by a letter, up to the next ">", for a tag: such text comes back without it ("<<fs>>" comes back "<>"). The other characters come back.',
    },
  },
});
