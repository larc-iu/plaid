// The sentences that say what an import does with a tier's values: why
// some are not imported, which were joined, which sentences were made from
// their words. One place for them, so a tier's line (ElanSetting.jsx) and
// Changes on import (ElanChanges.jsx) say the same facts in the same words.
// Each is a full sentence with no final stop, its count first.

import { msg, t } from '@ui/lib/i18n.js';
import { METADATA_STRING_LENGTH } from '@/import/elan/changes';

// By the reason (outcomes.js REASONS) and the level of the unit the value
// needed, `any` where the level is not one (Changes on import sums tiers
// of every level).
const REASON = {
  noUnit: {
    sentence: msg(
      '{n, plural, one {# value is not inside any sentence} other {# values are not inside any sentence}}',
    ),
    word: msg(
      '{n, plural, one {# value is not inside any word} other {# values are not inside any word}}',
    ),
    morpheme: msg(
      '{n, plural, one {# value is not inside any morpheme} other {# values are not inside any morpheme}}',
    ),
    any: msg(
      '{n, plural, one {# value is not inside any sentence, word or morpheme} other {# values are not inside any sentence, word or morpheme}}',
    ),
  },
  over: {
    sentence: msg(
      '{n, plural, one {# value spans more than one sentence} other {# values span more than one sentence}}',
    ),
    word: msg(
      '{n, plural, one {# value spans more than one word} other {# values span more than one word}}',
    ),
    morpheme: msg(
      '{n, plural, one {# value spans more than one morpheme} other {# values span more than one morpheme}}',
    ),
    any: msg(
      '{n, plural, one {# value spans more than one sentence, word or morpheme} other {# values span more than one sentence, word or morpheme}}',
    ),
  },
  otherSpeaker: {
    sentence: msg(
      '{n, plural, one {# value is inside another speaker’s sentence only} other {# values are inside another speaker’s sentences only}}',
    ),
    word: msg(
      '{n, plural, one {# value is inside another speaker’s word only} other {# values are inside another speaker’s words only}}',
    ),
    morpheme: msg(
      '{n, plural, one {# value is inside another speaker’s morpheme only} other {# values are inside another speaker’s morphemes only}}',
    ),
    any: msg(
      '{n, plural, one {# value is inside another speaker’s sentence, word or morpheme only} other {# values are inside another speaker’s sentences, words or morphemes only}}',
    ),
  },
};

/**
 * Why `n` values are not imported, `why` a reason of counts.js ROW_REASONS,
 * `level` the unit they needed ('sentence', 'word', 'morpheme') or null.
 */
export const notImportedSentence = (why, n, level = null) => {
  if (why === 'tooLong')
    return t(
      '{n, plural, one {# value is longer than a field can hold ({max, number} characters)} other {# values are longer than a field can hold ({max, number} characters)}}',
      { n, max: METADATA_STRING_LENGTH },
    );
  if (why === 'sameAsWord')
    return t(
      '{n, plural, one {# value is the same as its word, not imported as a morpheme} other {# values are the same as their words, not imported as morphemes}}',
      { n },
    );
  return t(REASON[why][level ?? 'any'], { n });
};

/** `n` sentences made from their words, the typed line kept as a field. */
export const fromWordsSentence = (n) =>
  t(
    '{n, plural, one {# sentence does not match its words: its text is made from the words, the typed line kept as a sentence field} other {# sentences do not match their words: their text is made from the words, the typed lines kept as a sentence field}}',
    { n },
  );

// Values joined in one field, by the level of the unit they share.
const JOINED = {
  sentence: msg(
    '{n, plural, one {# value is} other {# values are}} joined into {m, plural, one {# field} other {# fields}}, two or more to a sentence',
  ),
  word: msg(
    '{n, plural, one {# value is} other {# values are}} joined into {m, plural, one {# field} other {# fields}}, two or more to a word',
  ),
  morpheme: msg(
    '{n, plural, one {# value is} other {# values are}} joined into {m, plural, one {# field} other {# fields}}, two or more to a morpheme',
  ),
};

/** `n` values joined into `m` fields, two or more in one `level` unit. */
export const joinedSentence = (n, m, level) => t(JOINED[level ?? 'sentence'], { n, m });
