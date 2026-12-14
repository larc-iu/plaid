import { dateTime } from '@ui/lib/formatTime.js';
import { language, listOf, msg, t } from '@ui/lib/i18n.js';
import { trainingAhead } from '@/domain/trainedModels';

// The words the Models page puts on its codes, in one place so the unit block,
// the trainings table and a training's page say the same thing.

/** A task's tab. */
export const TASK_LABELS = {
  'speech-to-text': msg('Speech-to-text'),
  translation: msg('Translation'),
  gloss: msg('Word analysis'),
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
    'A model segments each word into morphemes and glosses them. One model is trained for each morpheme field whose Lexicon field holds glosses.',
  ),
};

/** What a task's unit is, above its name on the card. */
export const UNIT_LABELS = {
  'speech-to-text': msg('Segments'),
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

/**
 * How long since `iso`, in whole minutes, then hours and minutes, as of
 * `now` (ms). Nothing is estimated: it is the time gone by.
 */
export const elapsed = (iso, now = Date.now()) => {
  const ms = iso ? now - new Date(iso).getTime() : NaN;
  if (Number.isNaN(ms)) return '';
  const minutes = Math.max(0, Math.floor(ms / 60000));
  if (minutes < 1) return t('under a minute');
  if (minutes < 60) return t('{n, plural, one {# minute} other {# minutes}}', { n: minutes });
  return t(
    '{h, plural, one {# hour} other {# hours}} {m, plural, one {# minute} other {# minutes}}',
    {
      h: Math.floor(minutes / 60),
      m: minutes % 60,
    },
  );
};

/**
 * A training waiting or under way, in one line: since when it trains, and
 * for how long, or since when it waits and how many trainings are ahead of
 * it. `entry` is a `readTrainings` entry. `after` names this project's
 * training under way when it is the one ahead (`trainingAhead`).
 */
export const liveLine = (entry, after = null) => {
  if (entry.state === 'training')
    return entry.startedAt
      ? t('Training since {time} ({elapsed}).', {
          time: dateTime(entry.startedAt),
          elapsed: elapsed(entry.startedAt),
        })
      : t('Training now.');
  const time = entry.askedAt ? dateTime(entry.askedAt) : null;
  const n = entry.ahead;
  if (after && n === 1)
    return time
      ? t('Waiting to train since {time}, after {field}.', { time, field: after })
      : t('Waiting to train after {field}.', { field: after });
  if (n > 0)
    return time
      ? t(
          'Waiting to train since {time}. {n, plural, one {# training ahead.} other {# trainings ahead.}}',
          { time, n },
        )
      : t('Waiting to train. {n, plural, one {# training ahead.} other {# trainings ahead.}}', {
          n,
        });
  return time ? t('Waiting to train since {time}.', { time }) : t('Waiting to train.');
};

/**
 * The name of this project's training under way when it is the one ahead of
 * the waiting `entry`, or null. `units` are the page's units.
 */
export const afterName = (entry, trainings, units) => {
  const id = trainingAhead(trainings, entry);
  const unit = id ? units.find((u) => u.unitId === id) : null;
  return unit ? unitName(unit) : null;
};

/**
 * That the server trains another project's model, and since when if known.
 * Only for a server of older code, which does not say how many are ahead.
 */
export const otherProjectLine = (other) =>
  other.since
    ? t("The model server is training another project's model, since {time}.", {
        time: dateTime(other.since),
      })
    : t("The model server is training another project's model.");

/** What became of a training. */
const RESULT_LABELS = {
  promoted: msg('Success'),
  'kept-incumbent': msg('No improvement'),
  failed: msg('Failed'),
};

/** What started a training, under "Started by", the same for every task. */
const TRIGGER_LABELS = {
  'no-model': msg('First training'),
  grew: msg('More training data'),
  'held-out-changed': msg('Test set changed'),
  'plugin-changed': msg('Method changed'),
  'language-changed': msg('Language changed'),
  asked: msg('Request'),
};

/**
 * Why a training failed, in a few words, beside "Failed". An error's own
 * line (`failureDetail`) is on the training's page.
 */
const FAILURE_LABELS = {
  'predicts-nothing': msg('No output'),
  'out-of-memory': msg('Out of GPU memory'),
  interrupted: msg('Interrupted'),
  error: msg('Error'),
};

/** A failed entry's short reason, or '' where none was recorded. */
const failureLabel = (entry) =>
  FAILURE_LABELS[entry.failure] ? t(FAILURE_LABELS[entry.failure]) : '';

/**
 * A history entry's result, or '' for an outcome the app does not know. A
 * failed one says why in a few words after it.
 */
export const resultLabel = (entry) => {
  // A training waiting or under way has no result yet.
  if (entry.live === 'training') return t('Training now');
  if (entry.live === 'waiting') return t('Waiting');
  // Success when it beat the model then in use, and the project's current
  // model is marked beside its result, whichever training made it.
  const result = RESULT_LABELS[entry.outcome] ? t(RESULT_LABELS[entry.outcome]) : '';
  const why = entry.outcome === 'failed' ? failureLabel(entry) : '';
  return [result, why, entry.inUse ? t('Current model') : ''].filter(Boolean).join(' · ');
};

/** Why a failed training failed, in a sentence, by task where the words differ. */
export const failureLine = (failure, task) => {
  if (failure === 'predicts-nothing')
    return task === 'speech-to-text'
      ? t('Its model transcribed nothing, so it was not used.')
      : task === 'translation'
        ? t('Its model translated nothing, so it was not used.')
        : t('Its model proposed no analysis, so it was not used.');
  if (failure === 'out-of-memory') return t('Training ran out of GPU memory.');
  if (failure === 'interrupted') return t('It was stopped before it finished.');
  if (failure === 'error') return t('It stopped on an error.');
  return t('No cause was recorded.');
};

/** A history entry's reason, or ''. */
export const triggerLabel = (entry) => {
  const label = TRIGGER_LABELS[entry.trigger];
  return label ? t(label) : '';
};

/** The one line for every control and view that needs the control service. */
export const notRunningLine = () => t('The model server is not running.');

/** The further scores' names and one-line definitions, by key. */
export const METRIC_LABELS = {
  heldOutCorrectWords: {
    name: msg('Whole words right'),
    definition: msg(
      'Words whose morphemes and glosses both match the correct ones. Higher is better.',
    ),
  },
  segmentationCorrectWords: {
    name: msg('Words segmented right'),
    definition: msg('Words whose morphemes match the correct ones exactly. Higher is better.'),
  },
  glossCorrectAmongSegmentedWords: {
    name: msg('Also glossed right'),
    definition: msg(
      'Of the words segmented right, those whose glosses match too. Higher is better.',
    ),
  },
  glossMer: {
    name: msg('Gloss morpheme error rate'),
    // As PolyGloss computes it: averaged over sentences, each at most 1, but
    // a sentence with no gloss at all counts its correct glosses.
    definition: msg(
      'For each test sentence, the gloss edits needed to reach the correct glosses, per correct gloss and at most 1, averaged over the sentences. A sentence the model gives no gloss for counts as many gloss errors as it has correct glosses, so the rate can pass 1. Lower is better.',
    ),
  },
  segmentationF1: {
    name: msg('Segmentation F1'),
    // As PolyGloss computes it: words paired in order, a blank word dropped.
    definition: msg(
      'How well the morphemes match the correct ones, from 0 to 1, for each test sentence, averaged over the sentences. Words are compared in order, and a word the model leaves blank is skipped, so each word after it is compared with the correct word one place earlier. Higher is better.',
    ),
  },
};

/**
 * The scores of a task that gives a list of them (translation,
 * speech-to-text), by key: a name, a one-line definition, and for a score
 * given as a fraction (`percent`) its name spelled out, said once on its card,
 * which way it is better (`better`) and for a score out of 100 `of100`.
 * A key not here is shown by the key itself, with no definition, to one
 * decimal place, so a new score needs no release of the app.
 */
const SCORE_LABELS = {
  chrf: {
    name: 'chrF', // i18n-ignore: the metric's own name
    definition: msg(
      'Character overlap with the correct translations, from 0 to 100. Higher is better.',
    ),
    better: 'higher',
    of100: true,
  },
  bleu: {
    name: 'BLEU', // i18n-ignore: the metric's own name
    definition: msg('Word overlap with the correct translations, from 0 to 100. Higher is better.'),
    better: 'higher',
    of100: true,
  },
  cer: {
    name: 'CER', // i18n-ignore: the metric's own name
    spelled: msg('character error rate'),
    definition: msg(
      'Character edits needed to reach the correct transcriptions, per correct character, spaces included. Lower is better.',
    ),
    better: 'lower',
    percent: true,
  },
  wer: {
    name: 'WER', // i18n-ignore: the metric's own name
    spelled: msg('word error rate'),
    definition: msg(
      'Word edits needed to reach the correct transcriptions, per correct word. Lower is better.',
    ),
    better: 'lower',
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

/**
 * The scale and direction of a card's first score, as one or two short
 * sentences, or null where neither is known. A gloss unit's share of words
 * right is higher-better. A unit with a main score takes the way the status
 * says, else the app's own for a score it knows, and says "0 to 100" when
 * all of `keys` run so.
 */
export const scaleLine = (unit, keys = []) => {
  const better = unit.mainScore
    ? (unit.mainScoreBetter ?? SCORE_LABELS[unit.mainScore]?.better ?? null)
    : 'higher';
  const direction =
    better === 'lower'
      ? t('Lower is better.')
      : better === 'higher'
        ? t('Higher is better.')
        : null;
  const of100 = keys.length > 0 && keys.every((k) => SCORE_LABELS[k]?.of100);
  return (
    [of100 ? t('Scores run from 0 to 100.') : null, direction].filter(Boolean).join(' ') || null
  );
};

/** What a unit's reason says on its card, for the reasons with words of their own. */
export const REASON_LINES = {
  'no-language': msg("This field's language is not set."),
};

// The minute a time falls in, or null for none.
const minuteOf = (iso) => {
  const ms = iso ? new Date(iso).getTime() : NaN;
  return Number.isNaN(ms) ? null : Math.floor(ms / 60000);
};

/**
 * When a training ended (else began), as a date and time of day, with the
 * seconds where another of `history` falls in the same minute (a failed one
 * and the one asked for right after it), so the two never read alike.
 */
export const trainingTime = (entry, history = []) => {
  const iso = entry?.finishedAt ?? entry?.startedAt;
  const minute = minuteOf(iso);
  const shared =
    minute !== null &&
    history.some((e) => e !== entry && minuteOf(e.finishedAt ?? e.startedAt) === minute);
  return shared
    ? new Date(iso).toLocaleString(language(), { dateStyle: 'medium', timeStyle: 'medium' })
    : dateTime(iso);
};
