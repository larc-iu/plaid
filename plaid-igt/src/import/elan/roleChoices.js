// What a tier can become on the review screen of an ELAN import, grouped the
// way the document is built: first the text and the pieces it divides into,
// then the values that hang off those pieces. The names are the project's own
// (a sentence, a word, a morpheme, an annotation field), not ELAN's. Each
// label is a message: the place that shows it calls t().
//
// The tier table draws its menu from this list, and the mapping the
// assistant suggests is held to it (suggestMapping.js), so the two cannot
// offer different choices.

import { ROLES } from './schema';
import { msg } from '@ui/lib/i18n.js';

export const OFF_LABEL = msg('Don’t import');

export const ROLE_GROUPS = [
  [
    msg('Text'),
    [
      [ROLES.UTTERANCE, msg('Sentences')],
      [ROLES.WORD, msg('Words')],
      [ROLES.MORPHEME, msg('Morphemes')],
      [ROLES.MORPH_TYPE, msg('Morpheme type')],
      [ROLES.ALIGNMENT, msg('Time alignment')],
      [ROLES.ORTHOGRAPHY, msg('Orthography')],
    ],
  ],
  [
    msg('Annotation fields'),
    [
      [ROLES.SENTENCE_FIELD, msg('Sentence field')],
      [ROLES.WORD_FIELD, msg('Word field')],
      [ROLES.MORPH_FIELD, msg('Morpheme field')],
    ],
  ],
];

/** Every choice of the menu, in its order, as [role, label]. */
export const ROLE_CHOICES = [
  [ROLES.OFF, OFF_LABEL],
  ...ROLE_GROUPS.flatMap(([, options]) => options),
];
