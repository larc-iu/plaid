import { language, listOf, msg, t } from '@ui/lib/i18n.js';

// The words the Models page puts on its codes, in one place so the unit block,
// the trainings table and a training's page say the same thing.

/** A task's tab. */
export const TASK_LABELS = {
  'speech-to-text': msg('Speech-to-text'),
  translation: msg('Translation'),
  gloss: msg('Morphological analysis'),
};

/** What a task's models do and what each is trained for, above its cards. */
export const TASK_INTROS = {
  'speech-to-text': msg(
    "A model transcribes each segment of a recording. One model is trained for the project's segments.",
  ),
  translation: msg(
    'A model translates each sentence from its words and glosses. One model is trained for the translation field.',
  ),
  gloss: msg(
    'A model segments each word into morphemes and glosses them. One model is trained for each gloss field.',
  ),
};

/** What a task's unit is, above its name on the card. */
export const UNIT_LABELS = {
  'speech-to-text': msg('Speech-to-text'),
  translation: msg('Translation field'),
  gloss: msg('Gloss field'),
};

/**
 * A unit's name on its card where the task gives it one: the speech-to-text
 * unit is the time-alignment layer, whose own name says nothing to a reader.
 * Every other unit is named by its field.
 */
const UNIT_NAMES = {
  'speech-to-text': msg('Transcription'),
};

/** A unit's name as its card and its switch give it. */
export const unitName = (unit) => (UNIT_NAMES[unit.task] ? t(UNIT_NAMES[unit.task]) : unit.name);

/**
 * The states a card shows as a badge, in a word or two: only those its lines
 * do not already say. A model ready says so in its Current model line, a field
 * off in its switch and its line, and too few sentences in its count.
 */
export const STATE_BADGES = {
  training: msg('Training now'),
  failed: msg('Last training failed'),
};

/** What became of a training. */
const RESULT_LABELS = {
  promoted: msg('Success'),
  'kept-incumbent': msg('No improvement'),
  failed: msg('Failed'),
};

/** Why a training ran. A speech-to-text unit counts segments (SEGMENT_TRIGGER_LABELS). */
const TRIGGER_LABELS = {
  'no-model': msg('First model'),
  grew: msg('More checked sentences'),
  'held-out-changed': msg('New held-out sentences'),
  'plugin-changed': msg('New kind of model'),
  'language-changed': msg('New language'),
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

const SEGMENT_TRIGGER_LABELS = {
  grew: msg('More checked segments'),
  'held-out-changed': msg('New held-out segments'),
};

/** A history entry's reason, or '', in the words of the unit's `task`. */
export const triggerLabel = (entry, task) => {
  const label =
    (task === 'speech-to-text' && SEGMENT_TRIGGER_LABELS[entry.trigger]) ||
    TRIGGER_LABELS[entry.trigger];
  return label ? t(label) : '';
};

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

/**
 * The scores of a task that gives a list of them (translation,
 * speech-to-text), by key: a name, a one-line definition, and for a score
 * given as a fraction (`percent`) its name spelled out, said once on its card.
 * A key not here is shown by the key itself, with no definition, to one
 * decimal place, so a new score needs no release of the app.
 */
const SCORE_LABELS = {
  chrf: {
    name: 'chrF', // i18n-ignore: the metric's own name
    definition: msg(
      'Character overlap with the checked translations, from 0 to 100. Higher is better.',
    ),
  },
  bleu: {
    name: 'BLEU', // i18n-ignore: the metric's own name
    definition: msg('Word overlap with the checked translations, from 0 to 100. Higher is better.'),
  },
  cer: {
    name: 'CER', // i18n-ignore: the metric's own name
    spelled: msg('character error rate'),
    definition: msg(
      'Character edits needed to reach the checked transcriptions, per checked character, spaces included. Lower is better.',
    ),
    percent: true,
  },
  wer: {
    name: 'WER', // i18n-ignore: the metric's own name
    spelled: msg('word error rate'),
    definition: msg(
      'Word edits needed to reach the checked transcriptions, per checked word. Lower is better.',
    ),
    percent: true,
  },
};

/** A score's name: the app's own for a key it knows, else the key. */
export const scoreName = (key) => SCORE_LABELS[key]?.name ?? key;

/** A score's one-line definition, or '' for a key the app does not know. */
export const scoreDefinition = (key) => (SCORE_LABELS[key] ? t(SCORE_LABELS[key].definition) : '');

/**
 * A score's value as shown, to one decimal place: a fraction (CER, WER) as a
 * percentage, any other as it comes (chrF and BLEU run 0 to 100).
 */
export const scoreValue = (value, key) =>
  new Intl.NumberFormat(language(), {
    style: SCORE_LABELS[key]?.percent ? 'percent' : 'decimal',
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(value);

/**
 * Scores as a running list, "chrF 41.4 and BLEU 17.0". `spelled` gives a
 * score with a spelled-out name that name first, "character error rate (CER)
 * 18.3%", as its first mention on a card does.
 */
export const scoresList = (scores, { spelled = false } = {}) =>
  listOf(
    scores.map((s) => {
      const label = SCORE_LABELS[s.key];
      const name =
        spelled && label?.spelled ? `${t(label.spelled)} (${label.name})` : scoreName(s.key);
      return `${name} ${scoreValue(s.value, s.key)}`;
    }),
  );

/** Which way a unit's main score is better, as a sentence, or null when the status does not say. */
export const directionLine = (better) =>
  better === 'lower' ? t('Lower is better.') : better === 'higher' ? t('Higher is better.') : null;

/** What a unit's reason says on its card, for the reasons with words of their own. */
export const REASON_LINES = {
  'no-language': msg("This field's language is not set."),
  'language-not-supported': msg("The model cannot translate into this field's language."),
};
