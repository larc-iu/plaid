// What each setting of the ELAN import's table is called on screen. Each
// label is a message: the place that shows it calls t().

import { listOf, msg, t, tc } from '@ui/lib/i18n.js';
import { BECOMES, LEFT_OUT } from '@/import/elan/table';

const BECOMES_LABEL = Object.freeze({
  [BECOMES.SENTENCES]: msg('Sentences'),
  [BECOMES.WORDS]: msg('Words'),
  [BECOMES.MORPHEMES]: msg('Morphemes'),
  [BECOMES.GLOSSES]: msg('Glosses'),
  [BECOMES.ENTRY]: msg('Once per vocabulary entry'),
  [BECOMES.ON_MORPHEME]: msg('On every morpheme'),
  [BECOMES.ON_WORD]: msg('On every word'),
  [BECOMES.ON_SENTENCE]: msg('On every sentence'),
  [BECOMES.TIMES]: msg('Times only'),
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

/** Why a tier is left out, in the line of tiers left out. */
export const LEFT_OUT_LABEL = Object.freeze({
  [LEFT_OUT.EMPTY]: msg('empty'),
  [LEFT_OUT.NOT_UNDER]: msg('nothing imported above'),
  [LEFT_OUT.UNDER_FIELD]: msg('under a field'),
  [LEFT_OUT.SEVERAL]: msg('several values under one annotation'),
  [LEFT_OUT.ABOVE]: msg('above the sentences, not one per sentence'),
  [LEFT_OUT.NO_PARENT]: msg('its parent tier is not in the file'),
  [LEFT_OUT.POINTS]: msg('points, with no Sentences tier yet'),
  [LEFT_OUT.POINTS_ALONE]: msg('points, in no sentence of their speaker'),
});

/** Some files named: one or two in full, of three or more the first and how many more. */
export const filesText = (files) =>
  files.length > 2
    ? t('{file} and {n} more', { file: files[0], n: files.length - 1 })
    : listOf(files);
