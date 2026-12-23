// What each setting of the ELAN import's menu is called on screen. Each
// label is a message: the place that shows it calls t().

import { listOf, msg, t, tc } from '@ui/lib/i18n.js';
import { BECOMES } from '@/import/elan/settings';

// The menu's choices under its two headings, in the owner's order and words.
const STRUCTURE = [
  [BECOMES.SENTENCES, msg('Sentences')],
  [BECOMES.WORDS, msg('Words')],
  [BECOMES.MORPHEMES, msg('Morphemes')],
];
const FIELDS = [
  [BECOMES.ON_DOCUMENT, msg('Document Field')],
  [BECOMES.ON_SENTENCE, msg('Sentence Field')],
  [BECOMES.ON_WORD, msg('Word Field')],
  [BECOMES.SPELLING, msg('Orthography')],
  [BECOMES.ON_MORPHEME, msg('Morpheme Field')],
  [BECOMES.GLOSSES, msg('Glosses')],
  [BECOMES.MORPH_TYPE, msg('Morpheme Type')],
  [BECOMES.ENTRY, msg('Vocabulary Field')],
];
const BECOMES_LABEL = Object.freeze(Object.fromEntries([...STRUCTURE, ...FIELDS]));

/**
 * A setting's label in the interface's language. "Leave out" is said of a
 * tier here, which a language may say otherwise than of an export's column.
 */
export const becomesLabel = (becomes) =>
  becomes === BECOMES.OUT ? tc('tier', 'Leave out') : t(BECOMES_LABEL[becomes]);

// One line on each setting, for More information.
const BECOMES_HELP = Object.freeze({
  [BECOMES.SENTENCES]: msg(
    'Each value is a sentence, or a sentence’s number where the words are under it.',
  ),
  [BECOMES.WORDS]: msg('Each value is a word of a sentence.'),
  [BECOMES.MORPHEMES]: msg('Each value is a part of a word.'),
  [BECOMES.ON_DOCUMENT]: msg(
    'A value for the whole file, such as its language. Several go on separate lines.',
  ),
  [BECOMES.ON_SENTENCE]: msg('A value on each sentence, such as a translation.'),
  [BECOMES.ON_WORD]: msg('A value on each word, such as a part of speech.'),
  [BECOMES.SPELLING]: msg('Another spelling of each word.'),
  [BECOMES.ON_MORPHEME]: msg('A value on each morpheme.'),
  [BECOMES.GLOSSES]: msg(
    'The gloss of each morpheme. At most one tier under each tier on Morphemes.',
  ),
  [BECOMES.MORPH_TYPE]: msg(
    'The type of each morpheme, such as prefix, stem or suffix. At most one tier under each tier on Morphemes.',
  ),
  [BECOMES.ENTRY]: msg(
    'A value on each morpheme, such as a part of speech, also on its vocabulary entry when a vocabulary is made.',
  ),
});

/**
 * A setting's line for More information, in the interface's language.
 * Leave out's line is the host's (hostWords.js leaveOutHelp).
 */
export const becomesHelp = (becomes) => t(BECOMES_HELP[becomes]);

/** The menu's headings, each a message and its settings in order. Leave out follows them. */
export const BECOMES_GROUPS = Object.freeze([
  { label: msg('Structure'), choices: STRUCTURE.map(([b]) => b) },
  { label: msg('Fields'), choices: FIELDS.map(([b]) => b) },
]);

/** Some files named: one or two in full, of three or more the first and how many more. */
export const filesText = (files) =>
  files.length > 2
    ? t('{file} and {n} more', { file: files[0], n: files.length - 1 })
    : listOf(files);

// The project's field names a field box offers, by the level it fills.
const SCOPE_OF = {
  [BECOMES.ON_SENTENCE]: 'Sentence',
  [BECOMES.ON_WORD]: 'Word',
  [BECOMES.ON_MORPHEME]: 'Morpheme',
};

/** The field names a setting's box offers: the project's at its level. */
export const fieldsFor = (setting, options) =>
  setting?.becomes === BECOMES.ENTRY
    ? (options.entryFields ?? [])
    : (options.fields?.[SCOPE_OF[setting?.becomes]] ?? []);

/**
 * The name a setting's box shows: the field its values fill. A Vocabulary
 * Field given an entry field a morpheme field of the project is tied to
 * shows that field's name, POS for `pos` (settings.js fieldOf).
 */
export const fieldShown = (setting, options) =>
  (setting?.becomes === BECOMES.ENTRY && options.entryTies?.[setting.field]) || setting?.field;
