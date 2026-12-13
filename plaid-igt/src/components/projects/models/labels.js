import { t, msg } from '@ui/lib/i18n.js';

// The words the Models page puts on its codes, in one place so the unit block,
// the trainings table and a training's page say the same thing.

/** A task's tab. */
export const TASK_LABELS = {
  gloss: msg('Morphological analysis'),
};

/** What a task's models do and what each is trained for, above its cards. */
export const TASK_INTROS = {
  gloss: msg(
    'A model segments each word into morphemes and glosses them. One model is trained for each gloss field.',
  ),
};

/** What a task's unit is, above its name on the card. */
export const UNIT_LABELS = {
  gloss: msg('Gloss field'),
};

/** A unit's state, in a word or two. */
export const STATE_LABELS = {
  'not-enough-data': msg('Not enough data'),
  training: msg('Training now'),
  ready: msg('Ready'),
  failed: msg('Last training failed'),
  off: msg('Off'),
};

/** What became of a training. */
const RESULT_LABELS = {
  promoted: msg('Success'),
  'kept-incumbent': msg('No improvement'),
  failed: msg('Failed'),
};

/** Why a training ran. */
export const TRIGGER_LABELS = {
  'no-model': msg('First model'),
  grew: msg('More checked sentences'),
  'held-out-changed': msg('New held-out sentences'),
  'plugin-changed': msg('New kind of model'),
  asked: msg('Started by hand'),
};

/** A history entry's result, or '' for an outcome the app does not know. */
export const resultLabel = (entry) => {
  // Success when it beat the model then in use, and the project's current
  // model is marked beside its result, whichever training made it.
  const result = RESULT_LABELS[entry.outcome] ? t(RESULT_LABELS[entry.outcome]) : '';
  if (!entry.inUse) return result;
  return result ? `${result} · ${t('Current model')}` : t('Current model');
};

/** A history entry's reason, or ''. */
export const triggerLabel = (entry) =>
  TRIGGER_LABELS[entry.trigger] ? t(TRIGGER_LABELS[entry.trigger]) : '';

/** The one line for every control and view that needs the control service. */
export const notRunningLine = () => t('The model server is not running.');

/** The further scores' names and one-line definitions, by key. */
export const METRIC_LABELS = {
  heldOutCorrectWords: {
    name: msg('Whole words right'),
    definition: msg('Words whose morphemes and glosses both match the checked ones.'),
  },
  segmentationCorrectWords: {
    name: msg('Words segmented right'),
    definition: msg('Words whose morphemes match the checked ones exactly.'),
  },
  glossCorrectAmongSegmentedWords: {
    name: msg('Also glossed right'),
    definition: msg('Of the words segmented right, those whose glosses match too.'),
  },
  glossMer: {
    name: msg('Gloss morpheme error rate'),
    definition: msg(
      'Gloss edits needed to reach the checked glosses, per checked gloss. Lower is better.',
    ),
  },
  segmentationF1: {
    name: msg('Segmentation F1'),
    definition: msg(
      'How well the morphemes match the checked ones, from 0 to 1. Higher is better.',
    ),
  },
};
