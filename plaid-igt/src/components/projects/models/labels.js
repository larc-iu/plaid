import { dateTime } from '@ui/lib/formatTime.js';
import { language, listOf, msg, t } from '@ui/lib/i18n.js';

// The words the Models page puts on its codes, in one place so the unit block,
// the trainings table and a training's page say the same thing.

/** A task's tab. */
export const TASK_LABELS = {
  'speech-to-text': msg('Speech-to-text'),
  translation: msg('Translation'),
  gloss: msg('Word analysis'),
  tag: msg('Tagging'),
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
  tag: msg(
    'A model gives each word or morpheme a value in one field. One model is trained for each word field and each morpheme field other than the gloss fields.',
  ),
};

/** What a task's unit is, above its name on the card. */
const UNIT_LABELS = {
  'speech-to-text': msg('Segments'),
  translation: msg('Translation field'),
  gloss: msg('Gloss field'),
};

/** A tag unit's, by its field's level, so two fields of one name read apart. */
const LEVEL_LABELS = {
  word: msg('Word field'),
  morpheme: msg('Morpheme field'),
};

/** What a unit is, above its name on its card, or null. */
export const unitLabel = (unit) => {
  const label = unit.task === 'tag' ? LEVEL_LABELS[unit.level] : UNIT_LABELS[unit.task];
  return label ? t(label) : null;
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
 * it. `entry` is a `readTrainings` entry.
 */
export const liveLine = (entry) => {
  if (entry.state === 'training')
    return entry.startedAt
      ? t('Training since {time} ({elapsed}).', {
          time: dateTime(entry.startedAt),
          elapsed: elapsed(entry.startedAt),
        })
      : t('Training now.');
  const time = entry.askedAt ? dateTime(entry.askedAt) : null;
  const n = entry.ahead;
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
 * That the server trains another project's model, and since when if known.
 * Only for a server of older code, which does not say how many are ahead.
 */
export const otherProjectLine = (other) =>
  other.since
    ? t("The model server is training another project's model, since {time}.", {
        time: dateTime(other.since),
      })
    : t("The model server is training another project's model.");

/**
 * What became of a training, by its outcome and why (`outcomeReason`). Success
 * only when it beat the model then in use or had none before it. Put in use
 * for any other reason, kept out without a comparison, or a reason the app
 * does not know, it says only what happened.
 */
const RESULT_LABELS = {
  promoted: msg('Put in use'),
  'kept-incumbent': msg('Not used'),
  failed: msg('Failed'),
};
const SUCCESS_REASONS = new Set(['better', 'first-model']);

/** Why a training's model went in or not, in a sentence, on its page. */
const OUTCOME_LINES = {
  promoted: {
    'language-changed': msg(
      'Put in use without a comparison: the model before it translates into another language.',
    ),
    'incumbent-trained-on-held-out': msg(
      'Put in use without a comparison: the model before it was trained on some of the test sentences.',
    ),
    'incumbent-cannot-load': msg(
      'Put in use without a comparison: the model before it could no longer be loaded.',
    ),
    'other-method-could-not-be-scored': msg(
      'Put in use without a comparison: the model before it was made by another method and could not be scored.',
    ),
    'plugin-changed': msg(
      'Put in use without a comparison: the model before it was made by another method.',
    ),
    'incumbent-could-not-be-scored': msg(
      'Put in use without a comparison: the model before it could not be scored.',
    ),
  },
  'kept-incumbent': {
    'not-better': msg(
      'It did not score better than the model then in use, so it will not be used.',
    ),
    'incumbent-could-not-be-scored': msg(
      'The model then in use could not be scored to compare with it.',
    ),
  },
};

/** The speech-to-text words of the lines that count test sentences. */
const SPEECH_OUTCOME_LINES = {
  'incumbent-trained-on-held-out': msg(
    'Put in use without a comparison: the model before it was trained on some of the test segments.',
  ),
};

/**
 * Why a training's model went in or not, in a sentence, or null where its
 * result says all (Success) or the app does not know the reason.
 */
export const outcomeLine = (entry, task) => {
  const reason = entry?.outcomeReason;
  if (entry?.outcome === 'promoted' && task === 'speech-to-text' && SPEECH_OUTCOME_LINES[reason])
    return t(SPEECH_OUTCOME_LINES[reason]);
  const line = OUTCOME_LINES[entry?.outcome]?.[reason];
  return line ? t(line) : null;
};

/**
 * Why a training ran, the same for every task. Who started it is under
 * "Initiated by" (`startedBy`).
 */
const TRIGGER_LABELS = {
  'no-model': msg('First training'),
  grew: msg('More training data'),
  'held-out-changed': msg('Test set changed'),
  'plugin-changed': msg('Method changed'),
  'language-changed': msg('Language changed'),
  'model-files-missing': msg('Model files missing'),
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
  'not-scored': msg('No score'),
  'not-started': msg('Did not start'),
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
  const result =
    entry.outcome === 'promoted' && SUCCESS_REASONS.has(entry.outcomeReason)
      ? t('Success')
      : entry.outcome === 'kept-incumbent' && entry.outcomeReason === 'not-better'
        ? t('No improvement')
        : RESULT_LABELS[entry.outcome]
          ? t(RESULT_LABELS[entry.outcome])
          : '';
  const why = entry.outcome === 'failed' ? failureLabel(entry) : '';
  return [result, why, entry.inUse ? t('Current model') : ''].filter(Boolean).join(' · ');
};

/** Why a failed training failed, in a sentence, by task where the words differ. */
export const failureLine = (failure, task) => {
  if (failure === 'predicts-nothing')
    return task === 'speech-to-text'
      ? t('Its model transcribed nothing, so it will not be used.')
      : task === 'translation'
        ? t('Its model translated nothing, so it will not be used.')
        : task === 'tag'
          ? t('Its model proposed no value, so it will not be used.')
          : t('Its model proposed no analysis, so it will not be used.');
  if (failure === 'out-of-memory') return t('Training ran out of GPU memory.');
  if (failure === 'interrupted') return t('It was stopped before it finished.');
  if (failure === 'not-scored')
    return task === 'speech-to-text'
      ? t('Its model got no score on the test segments, so it will not be used.')
      : t('Its model got no score on the test sentences, so it will not be used.');
  if (failure === 'not-started') return t('The model server could not start it.');
  if (failure === 'error') return t('It stopped on an error.');
  return t('No cause was recorded.');
};

/** A history entry's reason, or ''. */
export const triggerLabel = (entry) => {
  const label = TRIGGER_LABELS[entry.trigger];
  return label ? t(label) : '';
};

/**
 * Whether a person asked for a training, with Train now or a field switched
 * on. Its trigger alone does not say it: a pass that trains a field again
 * after a Train now keeps that training's reason.
 */
export const wasAsked = (entry) => entry.asked === true;

/**
 * What started a training: the person who asked for it, by name where the
 * model server knows it, else Train now, and for any other its reason, or ''.
 */
export const startedBy = (entry) =>
  wasAsked(entry) ? (entry.askedByName ?? t('Train now')) : triggerLabel(entry);

/**
 * What the model server refused, in the reader's language for a refusal the
 * app knows by its code, else the server's own sentence, else `fallback`.
 */
const REFUSALS = {
  'field-training': msg('This field has a training waiting or under way. Try again when it ends.'),
  'not-a-maintainer': msg('Only a maintainer of this project may do this.'),
  'not-an-admin': msg('Only an administrator may see this.'),
  'no-report': msg('This training has no test report.'),
  'no-recipe': msg('No details were recorded for this training.'),
  'not-trained-here': msg('This model server does not train this field.'),
  'no-unit': msg('No field was named.'),
  'no-such-field': msg('This project has no such field.'),
  'not-this-units': msg("That model is not one of this field's."),
  'already-in-use': msg('That model is already the current model.'),
  'not-kept': msg('That model is no longer kept.'),
  'no-model-in-use': msg('This field has no current model.'),
  'nothing-to-train': msg('This project has nothing to train.'),
  'training-off': msg('Training is off for this field.'),
  'cannot-train': msg('This model server cannot start a training.'),
};

export const refusalLine = (err, fallback) =>
  REFUSALS[err?.code] ? t(REFUSALS[err.code]) : err?.message || fallback;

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
  baselineCorrectWords: {
    name: msg('Most frequent analysis: whole words right'),
    definition: msg(
      'Words right when each word gets the analysis its form has most often in the training sentences, none when two tie or the form is new. Higher is better.',
    ),
  },
  correctOnBaselineUnansweredWords: {
    name: msg('Model right where there is no most frequent analysis'),
    definition: msg(
      'Of the words whose form is new or whose analyses tie in the training sentences, those the model analyzes right. Higher is better.',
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
 * A tag model's further scores, by key, for a word field (`word`) and a
 * morpheme field (`morpheme`): its keys are a gloss model's, its words the
 * field's words or morphemes.
 */
export const TAG_METRIC_LABELS = {
  word: {
    heldOutCorrectWords: {
      name: msg('Words right'),
      definition: msg(
        'Of the words with a correct value or a value from the model, those whose value matches the correct one. A word with neither is not counted. Higher is better.',
      ),
    },
    baselineCorrectWords: {
      name: msg('Most frequent value: words right'),
      definition: msg(
        'Words right when each word gets the value its form has most often in the training sentences, none when two tie or the form is new, counted the same way on these values. Higher is better.',
      ),
    },
    correctOnBaselineUnansweredWords: {
      name: msg('Model right where there is no most frequent value'),
      definition: msg(
        'Of the words whose form is new or whose values tie in the training sentences, counted as for the model, those the model gets right. Higher is better.',
      ),
    },
  },
  morpheme: {
    heldOutCorrectWords: {
      name: msg('Morphemes right'),
      definition: msg(
        'Of the morphemes with a correct value or a value from the model, those whose value matches the correct one. A morpheme with neither is not counted. Higher is better.',
      ),
    },
    baselineCorrectWords: {
      name: msg('Most frequent value: morphemes right'),
      definition: msg(
        'Morphemes right when each morpheme gets the value its form has most often in the training sentences, none when two tie or the form is new, counted the same way on these values. Higher is better.',
      ),
    },
    correctOnBaselineUnansweredWords: {
      name: msg('Model right where there is no most frequent value'),
      definition: msg(
        'Of the morphemes whose form is new or whose values tie in the training sentences, counted as for the model, those the model gets right. Higher is better.',
      ),
    },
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

/**
 * What a unit's state reason says on its card, beside its model and its count,
 * by task where the words differ: why the latest training did not put a model
 * in use, and when the field trains again. Where the next training trains it
 * whatever its count, the status gives no count, so no count line says otherwise. Too few sentences says itself in
 * its count, and a model kept after a comparison in its own line.
 */
const STATE_LINES = {
  'incumbent-could-not-be-scored': msg(
    'The latest training could not be compared with this model, which stays in use. The field trains again at the next training, and if this model still cannot be scored, the new one is put in use.',
  ),
  'last-run-interrupted': msg(
    'The latest training was stopped before it finished. The field trains again at the next training.',
  ),
  'training-interrupted': msg(
    'The latest training was stopped before it finished. The field trains again at the next training.',
  ),
  'training-failed': msg('The field trains again once its checked sentences change.'),
  'predicts-nothing': msg('The field trains again once its checked sentences change.'),
  'last-run-failed': msg('The field trains again once its checked sentences change.'),
  'nothing-to-score': msg('No checked sentences to test a model on, or none to train it on.'),
};
const SPEECH_STATE_LINES = {
  'incumbent-could-not-be-scored': msg(
    'The latest training could not be compared with this model, which stays in use. Speech-to-text trains again at the next training, and if this model still cannot be scored, the new one is put in use.',
  ),
  'last-run-interrupted': msg(
    'The latest training was stopped before it finished. Speech-to-text trains again at the next training.',
  ),
  'training-interrupted': msg(
    'The latest training was stopped before it finished. Speech-to-text trains again at the next training.',
  ),
  'training-failed': msg('Training starts again once the checked segments change.'),
  'predicts-nothing': msg('Training starts again once the checked segments change.'),
  'last-run-failed': msg('Training starts again once the checked segments change.'),
  'nothing-to-score': msg('No checked segments to test a model on, or none to train it on.'),
};

/** A unit's state reason as a sentence on its card, or null. */
export const stateLine = (reason, task) => {
  const line = (task === 'speech-to-text' && SPEECH_STATE_LINES[reason]) || STATE_LINES[reason];
  return line ? t(line) : null;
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
