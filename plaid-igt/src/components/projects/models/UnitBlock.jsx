import { Link } from 'react-router-dom';
import { Badge } from '@ui/components/ui/badge';
import { Button } from '@ui/components/ui/button';
import { TYPE } from '@ui/lib/typeScale.js';
import { fullDate, fullTimestamp } from '@ui/lib/formatTime.js';
import { t } from '@ui/lib/i18n.js';
import { modelScore, nextTraining } from '@/domain/trainedModels';
import { STATE_LABELS, UNIT_LABELS, notRunningLine } from './labels.js';
import { TrainingsTable } from './TrainingsTable.jsx';

// The reasons that say the latest training failed while a model is in use.
const FAILED_REASONS = new Set(['last-run-failed', 'training-failed']);

/**
 * One unit (one gloss field) on its task's tab: its state, the model in use
 * and its score, what the next training waits for, a maintainer's Train now,
 * and the unit's trainings, where a maintainer puts a kept model in use.
 *
 * `enabled` is the project's switch: with training off both buttons wait
 * with one line saying so, since the service is closed then anyway.
 * `server` is `{live}` (null while unknown). `onTrain` and `onUse(unit,
 * entry)` do the asking. `busy` holds every button while a request is out.
 * `trainingHref(runId)` is a training's page.
 */
export const UnitBlock = ({
  unit,
  scope,
  enabled,
  canManage,
  server,
  busy,
  onTrain,
  onUse,
  trainingHref,
}) => {
  const { name, state, reason, model } = unit;
  const score = modelScore(model);
  const date = fullDate(model?.trainedAt);
  const next = nextTraining(unit);
  // A failed training leaves the model before it in use. The state word says
  // it already when the unit's state is failed.
  const failedLine = !model
    ? null
    : state === 'failed'
      ? t('This model is still in use.')
      : FAILED_REASONS.has(reason)
        ? t('The latest training failed. This model is still in use.')
        : null;
  const inUse =
    model && Number.isInteger(model.trainSentences)
      ? date
        ? t('Current model: trained {date} on {n, plural, one {# sentence} other {# sentences}}.', {
            date,
            n: model.trainSentences,
          })
        : t('Current model: trained on {n, plural, one {# sentence} other {# sentences}}.', {
            n: model.trainSentences,
          })
      : null;
  const scoreLine =
    score && Number.isInteger(model.heldOutSentences) && model.heldOutSentences > 0
      ? t(
          'On {held, plural, one {# held-out sentence} other {# held-out sentences}} it analyzes {right, number} of {words, plural, one {# word} other {# words}} correctly ({share, number, percent}).',
          {
            held: model.heldOutSentences,
            right: score.right,
            words: score.words,
            share: score.share,
          },
        )
      : null;
  // Nothing to wait for while it trains or while training is off.
  const nextLine =
    !next || state === 'training' || state === 'off'
      ? null
      : next.kind === 'minimum'
        ? t('{n, number} of {min, plural, one {# checked sentence} other {# checked sentences}}.', {
            n: next.n,
            min: next.min,
          })
        : next.n > 0
          ? t(
              '{n, plural, one {# more checked sentence} other {# more checked sentences}} until the next training.',
              { n: next.n },
            )
          : t('Enough checked sentences for the next training.');
  const disabled = !enabled || server.live !== true || busy;

  return (
    <section className="rounded-md border bg-card px-4 py-3 text-sm" data-unit-id={unit.unitId}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <div className="min-w-0">
          {UNIT_LABELS[unit.task] && (
            <div className="text-xs text-muted-foreground">{t(UNIT_LABELS[unit.task])}</div>
          )}
          <h3 className={TYPE.card} dir="auto">
            {name}
          </h3>
        </div>
        {state && (
          <Badge variant="outline" className="font-normal" data-state={state}>
            {t(STATE_LABELS[state])}
          </Badge>
        )}
      </div>
      <div className="mt-1 flex flex-col gap-1">
        {(inUse || scoreLine) && (
          <p data-testid="model-in-use">
            {/* Its training's page, which the trainings may no longer list. */}
            {inUse &&
              (typeof model.runId === 'string' && model.runId ? (
                <Link
                  to={trainingHref(model.runId)}
                  title={fullTimestamp(model.trainedAt)}
                  className="underline-offset-2 hover:underline"
                >
                  {inUse}
                </Link>
              ) : (
                <span title={fullTimestamp(model.trainedAt)}>{inUse}</span>
              ))}
            {inUse && scoreLine && ' '}
            {scoreLine}
          </p>
        )}
        {model && reason === 'kept-incumbent' && (
          <p className="text-muted-foreground">
            {t('The latest training did not beat this model.')}
          </p>
        )}
        {failedLine && <p className="text-muted-foreground">{failedLine}</p>}
        {nextLine && <p data-testid="next-training">{nextLine}</p>}
      </div>
      {canManage && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={disabled} onClick={onTrain}>
            {t('Train now')}
          </Button>
          {!enabled ? (
            <span className="text-muted-foreground" data-testid="training-off">
              {t('Model training is off.')}
            </span>
          ) : (
            server.live === false && (
              <span className="text-muted-foreground" data-testid="server-down">
                {notRunningLine()}
              </span>
            )
          )}
        </div>
      )}
      {unit.history.length > 0 && (
        <div className="mt-4">
          <h4 className="mb-2 text-sm font-semibold">{t('Trainings')}</h4>
          <TrainingsTable
            unit={unit}
            scope={scope}
            href={trainingHref}
            onUse={canManage ? (entry) => onUse(unit, entry) : null}
            disabled={disabled}
          />
        </div>
      )}
    </section>
  );
};
