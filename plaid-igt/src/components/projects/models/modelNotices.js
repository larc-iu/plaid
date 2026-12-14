import { registerNotificationKind } from '@ui/components/notifications/notificationKinds.js';
import { msg, t } from '@ui/lib/i18n.js';
import { failureLine, scoresList } from './labels.js';

// The notices the model host sends a project's maintainers when a training
// ends, in the reader's language, from the notice's `data` (plaid-models'
// notices.py): `{task, unitId, field, runId, metric, score, previousScore,
// failure, failureDetail}`. Registered once at the app's start, so every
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
    [FAILED]: msg('Word analysis model for {field} failed to train'),
    [FIRST_MODEL]: msg('First word analysis model for {field} in use'),
    [NEW_MODEL]: msg('New word analysis model for {field} in use'),
    [NOT_BETTER]: msg('New word analysis model for {field} not better'),
  },
  translation: {
    [FAILED]: msg('Translation model for {field} failed to train'),
    [FIRST_MODEL]: msg('First translation model for {field} in use'),
    [NEW_MODEL]: msg('New translation model for {field} in use'),
    [NOT_BETTER]: msg('New translation model for {field} not better'),
  },
  'speech-to-text': {
    [FAILED]: msg('Speech-to-text model failed to train'),
    [FIRST_MODEL]: msg('First speech-to-text model in use'),
    [NEW_MODEL]: msg('New speech-to-text model in use'),
    [NOT_BETTER]: msg('New speech-to-text model not better'),
  },
};

const number = (v) => typeof v === 'number' && Number.isFinite(v);

// A score as the Models tab shows it: a gloss unit's share of words right as
// a percentage, any other with its name, "chrF 41.4", "CER 18.3%".
const scoreText = (metric, value) =>
  metric === 'wordAccuracy'
    ? t('{share, number, percent}', { share: value })
    : scoresList([{ key: metric, value }]);

const scoreBody = (kind, data) => {
  if (!number(data.score) || typeof data.metric !== 'string') return null;
  const score = scoreText(data.metric, data.score);
  if (!number(data.previousScore)) return t('Score: {score}.', { score });
  const previous = scoreText(data.metric, data.previousScore);
  return kind === NEW_MODEL
    ? t('Score: {score}, previously {previous}.', { score, previous })
    : t('Score: {score}. Current model: {previous}.', { score, previous });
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
