import { registerNotificationKind } from '@ui/components/notifications/notificationKinds.js';
import { msg, t } from '@ui/lib/i18n.js';
import { failureLine, scoresList } from './labels.js';

// The notices the model host sends a project's maintainers when a training
// ends, in the reader's language, from the notice's `data` (plaid-models'
// notices.py): `{task, unitId, field, runId, metric, score, previousScore,
// testCount, testSentences, failure, failureDetail}`. Registered once at the app's start, so every
// page's bell has them. A notice whose data this does not read is shown as
// sent.

const FAILED = 'models.training-failed';
const FIRST_MODEL = 'models.first-model';
const NEW_MODEL = 'models.new-model';
const NOT_BETTER = 'models.not-better';

/**
 * The title of each kind by task. The speech-to-text unit is the
 * time-alignment layer, whose own name says nothing, so its titles name no
 * field.
 */
const TITLES = {
  gloss: {
    [FAILED]: msg('The word analysis model for {field} failed to train'),
    [FIRST_MODEL]: msg('The first word analysis model for {field} is in use'),
    [NEW_MODEL]: msg('A new word analysis model for {field} is in use'),
    [NOT_BETTER]: msg('The word analysis model for {field} was trained again'),
  },
  translation: {
    [FAILED]: msg('The translation model for {field} failed to train'),
    [FIRST_MODEL]: msg('The first translation model for {field} is in use'),
    [NEW_MODEL]: msg('A new translation model for {field} is in use'),
    [NOT_BETTER]: msg('The translation model for {field} was trained again'),
  },
  tag: {
    [FAILED]: msg('The tagging model for {field} failed to train'),
    [FIRST_MODEL]: msg('The first tagging model for {field} is in use'),
    [NEW_MODEL]: msg('A new tagging model for {field} is in use'),
    [NOT_BETTER]: msg('The tagging model for {field} was trained again'),
  },
  'speech-to-text': {
    [FAILED]: msg('The speech-to-text model failed to train'),
    [FIRST_MODEL]: msg('The first speech-to-text model is in use'),
    [NEW_MODEL]: msg('A new speech-to-text model is in use'),
    [NOT_BETTER]: msg('The speech-to-text model was trained again'),
  },
};

const number = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * What the scores are over, by task, said last: test sentences and their
 * words for word analysis (`testSentences` and `testCount`), as the Models tab
 * counts the test set, sentences for translation, segments for
 * speech-to-text. `both` when the model in use was scored on them too. A tag
 * notice's count is words or morphemes by its field's level, which its data
 * does not say, so it says nothing of what it is over.
 */
const TESTED = {
  gloss: {
    one: msg(
      'Tested on {n, plural, one {# sentence} other {# sentences}} ({words, plural, one {# word} other {# words}}).',
    ),
    both: msg(
      'Both tested on {n, plural, one {# sentence} other {# sentences}} ({words, plural, one {# word} other {# words}}).',
    ),
  },
  translation: {
    one: msg('Tested on {n, plural, one {# sentence} other {# sentences}}.'),
    both: msg('Both tested on {n, plural, one {# sentence} other {# sentences}}.'),
  },
  'speech-to-text': {
    one: msg('Tested on {n, plural, one {# segment} other {# segments}}.'),
    both: msg('Both tested on {n, plural, one {# segment} other {# segments}}.'),
  },
};

// A score as the Models tab shows it: a gloss unit's share of words right as
// a percentage, any other with its name, "chrF 41.4", "CER 18.3%".
const scoreText = (metric, value) =>
  metric === 'wordAccuracy'
    ? t('{share, number, percent}', { share: value })
    : scoresList([{ key: metric, value }]);

// The scores' sentences, as the Models tab names its columns: a model kept
// says first that the current model stays.
const scoreBody = (kind, data) => {
  const scored = number(data.score) && typeof data.metric === 'string';
  const score = scored ? scoreText(data.metric, data.score) : null;
  const previous =
    scored && number(data.previousScore) ? scoreText(data.metric, data.previousScore) : null;
  const body = scoreSentences(kind, score, previous);
  // A gloss notice counts test sentences, with their words.
  const gloss = data.task === 'gloss';
  const n = gloss ? data.testSentences : data.testCount;
  const words = gloss ? data.testCount : null;
  const tested = TESTED[data.task];
  const whole = (v) => Number.isInteger(v) && v > 0;
  if (!body || !score || !tested || !whole(n) || (gloss && !whole(words))) return body;
  return `${body} ${t(previous ? tested.both : tested.one, { n, words })}`;
};

const scoreSentences = (kind, score, previous) => {
  if (kind === NOT_BETTER) {
    if (previous)
      return t('The current model stays. New model: {score}. Current model: {previous}.', {
        score,
        previous,
      });
    if (score) return t('The current model stays. New model: {score}.', { score });
    return t('The current model stays.');
  }
  if (!score) return null;
  if (!previous) return t('Score: {score}.', { score });
  return t('Score: {score}. Previous model: {previous}.', { score, previous });
};

const failureBody = (data) =>
  data.failure === 'error' && typeof data.failureDetail === 'string' && data.failureDetail
    ? t('It stopped on an error: {detail}', { detail: data.failureDetail })
    : failureLine(data.failure, data.task);

/** A model notice's `{title, body}`, or null where its data is not one this reads. */
export const modelNoticeText = (notification) => {
  const { kind, data } = notification;
  const title = data && TITLES[data.task]?.[kind];
  if (!title) return null;
  const field = typeof data.field === 'string' ? data.field : '';
  if (!field && data.task !== 'speech-to-text') return null;
  return {
    title: t(title, { field }),
    body: kind === FAILED ? failureBody(data) : scoreBody(kind, data),
  };
};

/** Show the model host's notices in the bell in the reader's language. */
export const registerModelNotices = () => {
  for (const kind of [FAILED, FIRST_MODEL, NEW_MODEL, NOT_BETTER]) {
    registerNotificationKind(kind, modelNoticeText);
  }
};
