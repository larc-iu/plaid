// The times of words in a TextGrid that Plaid wrote. A word line is one
// interval per sentence, so the times stand on a tier of their own, right
// after the Sentence tier of the same speaker: one interval, at its time, for
// each word that has one, holding the word's text.
//
// A TextGrid has no ids and no header, so the PLACE of the tier says what it
// is: a tier of this name anywhere else is an ordinary tier. A field named
// "Word time" never stands there, since the export writes the Segment tier and
// the word lines before any field.
//
// Which word a time belongs to is read from the text, by one fixed rule:
// inside one sentence, the intervals in the order of their times each go to
// the next word not yet passed with the same text. An interval that finds none
// belongs to no word. Pure.

import { sameStoredValue } from '../../client/provenance.js';

export const TEXTGRID_SENTENCE = 'Sentence';
export const TEXTGRID_WORD_TIME = 'Word time';

/** The index in `texts`, from `from` on, of the word an interval `value` goes to, or -1. */
export const nextWordOf = (texts, from, value) =>
  texts.findIndex((text, i) => i >= from && sameStoredValue(text, value));
