import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { SectionHeader } from '@ui/components/shared/SectionHeader.jsx';
import { Switch } from '@ui/components/ui/switch';
import { FORM_PAGE_WIDTH } from '@ui/lib/pageWidth.js';
import { TYPE } from '@ui/lib/typeScale.js';
import { fullDate, fullTimestamp } from '@ui/lib/formatTime.js';
import { notifyError } from '@ui/lib/notify.js';
import { humanizeError } from '@ui/lib/errors.js';
import { t, msg } from '@ui/lib/i18n.js';
import { IGT_NAMESPACE } from '@/domain/igtConfig';
import {
  TRAINED_MODELS_KEY,
  modelScore,
  trainedModelRows,
  trainingEnabled,
  trainingSwitchValue,
} from '@/domain/trainedModels';

// The reasons that say the latest training failed while a model is in use.
const FAILED_REASONS = new Set(['last-run-failed', 'training-failed']);

// The state of one field's model, in a word or two.
const STATE_LABELS = {
  'not-enough-data': msg('Not enough data'),
  training: msg('Training'),
  ready: msg('Ready'),
  failed: msg('Last training failed'),
  off: msg('Off'),
};

/**
 * The project's Models tab, for every member: one block per gloss field the
 * trainer reports on, with its state, its model's training and score, and the
 * documents it is scored on, and the project's switch for training (a
 * maintainer's to flip, the rest read it).
 *
 * Everything comes from project config already loaded with the project. The
 * switch is optimistic: it shows the new position at once, and the trainer
 * reads it at its next pass.
 */
export const ProjectModels = ({
  project,
  projectId,
  client,
  documents,
  canManage,
  onProjectUpdate,
}) => {
  const rows = trainedModelRows(project);
  const names = new Map((documents || []).map((d) => [d.id, d.name]));
  return (
    <div className={FORM_PAGE_WIDTH}>
      <SectionHeader
        title={t('Models')}
        description={t("Trained on this project's checked analyses. Used only in this project.")}
      />
      <TrainingSwitch
        project={project}
        projectId={projectId}
        client={client}
        canManage={canManage}
        onProjectUpdate={onProjectUpdate}
      />
      {rows.length ? (
        <ul className="mt-4 flex flex-col gap-3">
          {rows.map((row) => (
            <FieldModel key={row.fieldId} row={row} projectId={projectId} names={names} />
          ))}
        </ul>
      ) : (
        <p className="mt-4 text-sm text-muted-foreground">{t('No models yet.')}</p>
      )}
    </div>
  );
};

const TrainingSwitch = ({ project, projectId, client, canManage, onProjectUpdate }) => {
  const stored = trainingEnabled(project?.config);
  // The position last flipped to, until the project is read again with it.
  const [shown, setShown] = useState(null);
  const clicks = useRef(0);
  const tail = useRef(Promise.resolve());
  const on = shown ?? stored;

  if (!canManage) {
    return (
      <p className="rounded-md border bg-card px-4 py-3 text-sm" data-testid="training-state">
        {on ? t('Models are trained on this project.') : t('Model training is off.')}
      </p>
    );
  }

  // Flips go out one at a time, and only the last of a quick run is sent.
  const flip = (next) => {
    setShown(next);
    const mark = ++clicks.current;
    tail.current = tail.current.then(async () => {
      if (clicks.current !== mark) return;
      try {
        await client.projects.setConfig(
          projectId,
          IGT_NAMESPACE,
          TRAINED_MODELS_KEY,
          trainingSwitchValue(next),
        );
        await onProjectUpdate?.();
      } catch (err) {
        console.error('Failed to switch model training:', err);
        notifyError(humanizeError(err, t('Failed to switch model training.')));
      }
      if (clicks.current === mark) setShown(null);
    });
  };

  return (
    <label className="flex cursor-pointer items-center justify-between gap-4 rounded-md border bg-card px-4 py-3 text-sm">
      <span className="min-w-0">
        <span className="font-medium">{t('Train models on this project')}</span>
        <span className="block text-xs text-muted-foreground">
          {t('Takes effect at the next training.')}
        </span>
      </span>
      <Switch checked={on} onCheckedChange={flip} />
    </label>
  );
};

const FieldModel = ({ row, projectId, names }) => {
  const { fieldName, state, reason, eligibleSentences, minimumSentences, model } = row;
  const score = modelScore(model);
  const date = fullDate(model?.trainedAt);
  // A failed training leaves the model before it in use. The state word says
  // it already when the field's state is failed.
  const failedLine = !model
    ? null
    : state === 'failed'
      ? t('This model is still in use.')
      : FAILED_REASONS.has(reason)
        ? t('The latest training failed. This model is still in use.')
        : null;
  const heldOut =
    model?.split === 'document' && Array.isArray(model.heldOutDocuments)
      ? model.heldOutDocuments.filter((id) => names.has(id))
      : [];
  return (
    <li className="rounded-md border bg-card px-4 py-3 text-sm" data-field-id={row.fieldId}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h3 className={TYPE.card} dir="auto">
          {fieldName}
        </h3>
        {state && (
          <span className="text-muted-foreground" data-state={state}>
            {t(STATE_LABELS[state])}
          </span>
        )}
      </div>
      <div className="mt-1 flex flex-col gap-1">
        {!model && state === 'not-enough-data' && eligibleSentences !== null && (
          <p>
            {minimumSentences
              ? t(
                  '{n, number} of {min, plural, one {# checked sentence} other {# checked sentences}}.',
                  { n: eligibleSentences, min: minimumSentences },
                )
              : t(
                  '{n, plural, =0 {No checked sentences yet.} one {# checked sentence so far.} other {# checked sentences so far.}}',
                  { n: eligibleSentences },
                )}
          </p>
        )}
        {model && Number.isInteger(model.trainSentences) && (
          <p>
            {date ? (
              <span title={fullTimestamp(model.trainedAt)}>
                {t('Trained {date} on {n, plural, one {# sentence} other {# sentences}}.', {
                  date,
                  n: model.trainSentences,
                })}
              </span>
            ) : (
              t('Trained on {n, plural, one {# sentence} other {# sentences}}.', {
                n: model.trainSentences,
              })
            )}
          </p>
        )}
        {score && Number.isInteger(model.heldOutSentences) && model.heldOutSentences > 0 && (
          <p>
            {t(
              'On {held, plural, one {# held-out sentence} other {# held-out sentences}} it analyzes {right, number} of {words, plural, one {# word} other {# words}} correctly ({share, number, percent}).',
              {
                held: model.heldOutSentences,
                right: score.right,
                words: score.words,
                share: score.share,
              },
            )}
          </p>
        )}
        {model && reason === 'kept-incumbent' && (
          <p className="text-muted-foreground">
            {t('The latest training did not beat this model.')}
          </p>
        )}
        {failedLine && <p className="text-muted-foreground">{failedLine}</p>}
        {heldOut.length > 0 && (
          <div className="flex flex-wrap items-baseline gap-x-3">
            <span className="text-muted-foreground">{t('Held out from training:')}</span>
            <ul className="contents">
              {heldOut.map((id) => (
                <li key={id}>
                  <Link
                    to={`/projects/${projectId}/documents/${id}`}
                    className="font-text underline underline-offset-2"
                    dir="auto"
                  >
                    {names.get(id)}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}
        {model?.split === 'sentence' && (
          <p className="text-muted-foreground">
            {t('Held out from training: single sentences from across the project.')}
          </p>
        )}
      </div>
    </li>
  );
};
