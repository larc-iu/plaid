// What each setting of the ELAN import's table is called on screen. Each
// label is a message: the place that shows it calls t().

import { listOf, msg, t, tc } from '@ui/lib/i18n.js';
import { BECOMES } from '@/import/elan/settings';

const BECOMES_LABEL = Object.freeze({
  [BECOMES.SENTENCES]: msg('Sentences'),
  [BECOMES.WORDS]: msg('Words'),
  [BECOMES.MORPHEMES]: msg('Morphemes'),
  [BECOMES.GLOSSES]: msg('Glosses'),
  [BECOMES.ENTRY]: msg('Once per vocabulary entry'),
  [BECOMES.ON_MORPHEME]: msg('On every morpheme'),
  [BECOMES.ON_WORD]: msg('On every word'),
  [BECOMES.ON_SENTENCE]: msg('On every sentence'),
  [BECOMES.SPELLING]: msg('Orthography'),
  [BECOMES.MORPH_TYPE]: msg('Morpheme type'),
  [BECOMES.ON_DOCUMENT]: msg('On the document'),
});

/**
 * A setting's label in the interface's language. "Leave out" is said of a
 * tier here, which a language may say otherwise than of an export's column.
 */
export const becomesLabel = (becomes) =>
  becomes === BECOMES.OUT ? tc('tier', 'Leave out') : t(BECOMES_LABEL[becomes]);

/** Every setting, in the order a row's menu lists them. */
export const ALL_BECOMES = Object.freeze([...Object.keys(BECOMES_LABEL), BECOMES.OUT]);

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
