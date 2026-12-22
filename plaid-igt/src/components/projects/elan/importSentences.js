// The sentences that say what an import does with a tier's values: why
// some are not imported, which are joined, which sentences are rebuilt from
// their words. One place for them, so a tier's line (ElanSetting.jsx) and
// Changes on import (ElanChanges.jsx) say the same facts in the same words.
// Each is a full sentence with no final stop, its count first.

import { msg, t } from '@ui/lib/i18n.js';
import { METADATA_STRING_LENGTH } from '@/import/elan/changes';

// By the reason (outcomes.js REASONS) and the level of the unit the value
// needed. Changes on import says each level on a line of its own
// (screenState.js useImportChanges), so the level is always known.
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
  },
  over: {
    sentence: msg(
      '{n, plural, one {# value is in more than one sentence} other {# values are in more than one sentence}}',
    ),
    word: msg(
      '{n, plural, one {# value is in more than one word} other {# values are in more than one word}}',
    ),
    morpheme: msg(
      '{n, plural, one {# value is in more than one morpheme} other {# values are in more than one morpheme}}',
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
  },
};

/**
 * Why `n` values are not imported, `why` a reason of counts.js ROW_REASONS
 * or `empty` (the blank values), `level` the unit they needed ('sentence', 'word', 'morpheme').
 */
export const notImportedSentence = (why, n, level) => {
  if (why === 'empty')
    return t('{n, plural, one {# value is blank} other {# values are blank}}', { n });
  if (why === 'tooLong')
    return t(
      '{n, plural, one {# value does not fit in its field ({max, number} characters)} other {# values do not fit in their fields ({max, number} characters)}}',
      { n, max: METADATA_STRING_LENGTH },
    );
  if (why === 'notAType')
    return t(
      '{n, plural, one {# value is not a morpheme type} other {# values are not a morpheme type}}',
      { n },
    );
  if (why === 'sameAsWord')
    return t(
      '{n, plural, one {# value is the same as its word} other {# values are the same as their words}}',
      { n },
    );
  return t(REASON[why][level ?? 'sentence'], { n });
};

// The same reasons for one value, after "not imported," in its tooltip.
const ONE = {
  noUnit: {
    sentence: msg('not inside any sentence'),
    word: msg('not inside any word'),
    morpheme: msg('not inside any morpheme'),
  },
  over: {
    sentence: msg('in more than one sentence'),
    word: msg('in more than one word'),
    morpheme: msg('in more than one morpheme'),
  },
  otherSpeaker: {
    sentence: msg('inside another speaker’s sentence only'),
    word: msg('inside another speaker’s word only'),
    morpheme: msg('inside another speaker’s morpheme only'),
  },
};
const ONE_PLAIN = {
  tooLong: msg('does not fit in its field'),
  notAType: msg('not a morpheme type'),
  sameAsWord: msg('same as its word'),
};

/** Why one value is not imported, a reason of outcomes.js LOST or `sameAsWord`. */
export const notImportedReason = (why, level) =>
  t(ONE_PLAIN[why] ?? ONE[why]?.[level ?? 'sentence'] ?? why);

/**
 * The tooltip of one gray value of the drawing: why it is not imported, by
 * its outcome's reason `why` and the `level` its tier's setting needs.
 * `blank` is the blank unit over it, `{level, tier}`, where the drawing
 * shows one (ElanDrawing's lookup), `words` the host's (hostWords.js).
 * `parentOff` is the tier left out or unassigned it is linked under,
 * `{tier, why}` (outcomes.js), where it is in no unit for that.
 */
export const valueTip = (why, level, blank, words, parentOff = null) => {
  if (why === 'empty') return t(words.blank);
  if (why === 'notChosen') return t('Tier unassigned.');
  if (why === 'leftOut') return t('Tier left out.');
  if (why === 'noUnit' && blank) return t(words.blankUnit[blank.level], { tier: blank.tier });
  if (why === 'noUnit' && parentOff)
    return t(words.parentOff[parentOff.why], { tier: parentOff.tier });
  return t(words.why, { why: notImportedReason(why, level) });
};

/** The longest stretch of a value a tooltip or a title shows, in characters. */
const SHOWN_CHARS = 80;

/**
 * A value as a tooltip or a title shows it: its first SHOWN_CHARS
 * characters (code points), and an ellipsis where it is longer.
 */
export const shortValue = (value) => {
  const chars = [...String(value ?? '')];
  return chars.length > SHOWN_CHARS ? `${chars.slice(0, SHOWN_CHARS).join('')}…` : chars.join('');
};

/** `n` sentences rebuilt from their words, each typed line kept as a field. */
export const fromWordsSentence = (n) =>
  t(
    '{n, plural, one {# sentence is rebuilt from its words, with its typed line kept in a sentence field} other {# sentences are rebuilt from their words, with the typed lines kept in a sentence field}}',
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

// The same for one of them, by the level of the unit they share.
const JOINED_ONE = {
  sentence: msg(
    '{n, plural, one {Joined with # other value of its sentence.} other {Joined with # other values of its sentence.}}',
  ),
  word: msg(
    '{n, plural, one {Joined with # other value of its word.} other {Joined with # other values of its word.}}',
  ),
  morpheme: msg(
    '{n, plural, one {Joined with # other value of its morpheme.} other {Joined with # other values of its morpheme.}}',
  ),
};

/** Of one value of the `joined` that fill one field of one `level` unit. */
export const joinedNote = (joined, level) => t(JOINED_ONE[level ?? 'sentence'], { n: joined - 1 });
