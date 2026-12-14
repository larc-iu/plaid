import { Link } from 'react-router-dom';
import { Badge } from '@ui/components/ui/badge';
import { Button } from '@ui/components/ui/button';
import { Switch } from '@ui/components/ui/switch';
import { TYPE } from '@ui/lib/typeScale.js';
import { dateTime, fullDate, fullTimestamp } from '@ui/lib/formatTime.js';
import { language as uiLanguage, t } from '@ui/lib/i18n.js';
import { translationLanguageName } from '@/domain/translationLanguages';
import { SPEECH_TASK, entryScores, modelScore, nextTraining } from '@/domain/trainedModels';
import {
  REASON_LINES,
  STATE_BADGES,
  UNIT_LABELS,
  scaleLine,
  notRunningLine,
  scoresList,
  unitName,
} from './labels.js';
import { TrainingsTable } from './TrainingsTable.jsx';

/** The id of the section's one line that the model server is not running. */
export const SERVER_DOWN_ID = 'models-server-down';

// The reasons that say the latest training failed while a model is in use.
const FAILED_REASONS = new Set(['last-run-failed', 'training-failed']);

/**
 * One unit (one gloss field, the translation field, or the project's
 * segments for speech-to-text) in its task's section:
 * its switch, its state, the model in use and its score, what the next
 * training waits for, a maintainer's Train now, and the unit's trainings,
 * where a maintainer puts a kept model in use. A gloss model's score is its
 * words analyzed right. A translation or speech-to-text model's is its list
 * of scores, the main one first, with the way they are better. A
 * speech-to-text unit counts segments where the others count sentences.
 *
 * `enabled` is the field's switch, a maintainer's to flip with `onFlip(on)`.
 * A field that is off shows that line and its past trainings only, since its
 * model is not served. A translation field with no language cannot be
 * switched on, and links to `settingsHref`, where the language is set.
 * `fieldLanguage` is the field's confirmed language now, or null.
 * `server` is `{live}` (null while unknown). `onTrain` does the asking. `busy` holds every button while a request is out.
 * `trainingHref(runId)` is a training's page. `checkedAt` is when the status
 * was last published.
 */
export const UnitBlock = ({
  unit,
  scope,
  enabled,
  onFlip,
  fieldLanguage,
  settingsHref,
  canManage,
  server,
  busy,
  onTrain,
  trainingHref,
  checkedAt,
}) => {
  const { state, reason, model } = unit;
  const name = unitName(unit);
  const speech = unit.task === SPEECH_TASK;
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
  const trained = model && Number.isInteger(model.trainSentences) ? model.trainSentences : null;
  const inUse =
    trained === null
      ? null
      : speech
        ? date
          ? t('Current model: trained {date} on {n, plural, one {# segment} other {# segments}}.', {
              date,
              n: trained,
            })
          : t('Current model: trained on {n, plural, one {# segment} other {# segments}}.', {
              n: trained,
            })
        : date
          ? t(
              'Current model: trained {date} on {n, plural, one {# sentence} other {# sentences}}.',
              { date, n: trained },
            )
          : t('Current model: trained on {n, plural, one {# sentence} other {# sentences}}.', {
              n: trained,
            });
  const scores = unit.mainScore ? entryScores(model) : [];
  const held = model && Number.isInteger(model.heldOutSentences) ? model.heldOutSentences : 0;
  // A listed score line, then the way the main score is better.
  const listedLine =
    !scores.length || held <= 0
      ? null
      : speech
        ? t(
            'On the current {held, plural, one {# test segment} other {# test segments}}: {scores}.',
            {
              scores: scoresList(scores, { spelled: true }),
              held,
            },
          )
        : t(
            'On the current {held, plural, one {# test sentence} other {# test sentences}}: {scores}.',
            {
              scores: scoresList(scores),
              held,
            },
          );
  const scale = scaleLine(
    unit,
    scores.map((s) => s.key),
  );
  const withScale = (line) => line && (scale ? `${line} ${scale}` : line);
  const scoreLine = unit.mainScore
    ? withScale(listedLine)
    : score && held > 0
      ? withScale(
          t(
            'On the current {held, plural, one {# test sentence} other {# test sentences}} it analyzes {right, number} of {words, plural, one {# word} other {# words}} correctly ({share, number, percent}).',
            {
              held: model.heldOutSentences,
              right: score.right,
              words: score.words,
              share: score.share,
            },
          ),
        )
      : null;
  // How many more checked ones it waits for: to reach the minimum, or the
  // next growth.
  const more = next ? (next.kind === 'minimum' ? next.min - next.n : next.n) : 0;
  // Nothing to wait for while it trains or while training is off.
  const nextLine =
    !next || state === 'training' || state === 'off'
      ? null
      : speech
        ? next.kind === 'minimum' && !model
          ? t(
              '{n, plural, one {# more checked segment} other {# more checked segments}} before the first training.',
              { n: more },
            )
          : more > 0
            ? t(
                '{n, plural, one {# more checked segment} other {# more checked segments}} until the next training.',
                { n: more },
              )
            : t('Enough checked segments for the next training.')
        : next.kind === 'minimum' && !model
          ? t(
              '{n, plural, one {# more checked sentence} other {# more checked sentences}} before the first training.',
              { n: more },
            )
          : more > 0
            ? t(
                '{n, plural, one {# more checked sentence} other {# more checked sentences}} until the next training.',
                { n: more },
              )
            : t('Enough checked sentences for the next training.');
  const disabled = !enabled || server.live !== true || busy;
  // A reason with words of its own: a translation field's missing or
  // unsupported language.
  // An unsupported language names the code the trainer read, and its name
  // where the browser knows one.
  const unsupported = reason === 'language-not-supported' && unit.language;
  const unsupportedName = unsupported ? translationLanguageName(unit.language, uiLanguage()) : '';
  const reasonLine = unsupported
    ? t('The translation model cannot train for {language}.', {
        language:
          unsupportedName && unsupportedName !== unit.language
            ? t('{name} ({tag})', { name: unsupportedName, tag: unit.language })
            : unit.language,
      })
    : REASON_LINES[reason]
      ? t(REASON_LINES[reason])
      : null;
  // The model block names the language its model was trained for, which the
  // unit's own `language` (the field's, as read at the last publish) need not
  // be. A translation model is served only while it is the field's language
  // now, so after a person changes or removes it, or after a training for
  // the new language failed, the model in use waits.
  const modelLanguage =
    typeof model?.language === 'string' && model.language ? model.language : null;
  const otherLanguageLine =
    unit.task === 'translation' && modelLanguage && fieldLanguage !== modelLanguage
      ? t(
          "This model translates into {language}, which is no longer the field's language. It is not used until a model is trained for the field's language.",
          { language: translationLanguageName(modelLanguage, uiLanguage()) },
        )
      : null;

  const noLanguage = unit.task === 'translation' && !fieldLanguage;

  return (
    <section
      className="rounded-md border bg-card px-4 py-3 text-sm"
      data-unit-id={unit.unitId}
      data-field={unit.layerId}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <div className="min-w-0">
          {UNIT_LABELS[unit.task] && (
            <div className="text-xs text-muted-foreground">{t(UNIT_LABELS[unit.task])}</div>
          )}
          <h3 className={TYPE.card} dir="auto">
            {name}
          </h3>
        </div>
        <div className="flex items-center gap-3">
          {enabled && STATE_BADGES[state] && !(state === 'training' && server.live === false) && (
            <Badge variant="outline" className="font-normal" data-unit-state={state}>
              {t(STATE_BADGES[state])}
            </Badge>
          )}
          {canManage && (
            <Switch
              checked={enabled}
              disabled={noLanguage && !enabled}
              onCheckedChange={onFlip}
              aria-label={t('Train a model for {field}', { field: name ?? '' })}
            />
          )}
        </div>
      </div>
      {!enabled ? (
        <div className="mt-1 flex flex-col gap-1">
          <p className="text-muted-foreground" data-testid="training-off">
            {speech ? t('Training is off.') : t('Training is off for this field.')}
          </p>
          {/* Whether it has a model, and that the model is not offered while
              training is off. Trainings with no model in use (each failed)
              say nothing here: the table below lists them. */}
          {(model || !unit.history.length) && (
            <p className="text-muted-foreground" data-testid="off-model">
              {model
                ? speech
                  ? t('Its model is not offered in the Media tab while training is off.')
                  : t('Its model is not offered in Auto-analyze while training is off.')
                : speech
                  ? t('No model has been trained yet.')
                  : t('No model has been trained for this field.')}
            </p>
          )}
          {noLanguage &&
            (canManage ? (
              <Link
                to={settingsHref}
                className="text-muted-foreground underline underline-offset-2"
                data-testid="set-language"
              >
                {t("Set this field's language to train a model")}
              </Link>
            ) : (
              <p className="text-muted-foreground" data-testid="set-language">
                {t("This field's language is not set.")}
              </p>
            ))}
        </div>
      ) : (
        <>
          <div className="mt-1 flex flex-col gap-1">
            {/* Training as the status last said, with the server out of
                reach: the status's own time, never a badge that says it is
                training now. The trainer, not the server, writes the status,
                so nothing more is known (the section says the server is not
                running). */}
            {state === 'training' && server.live === false && (
              <p data-testid="training-unknown">
                {dateTime(checkedAt)
                  ? t('As of {time}, the status says a training is under way.', {
                      time: dateTime(checkedAt),
                    })
                  : t('The status says a training is under way.')}
              </p>
            )}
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
            {otherLanguageLine && <p data-testid="other-language">{otherLanguageLine}</p>}
            {reasonLine && (
              <p data-testid="unit-reason">
                {reasonLine}
                {(reason === 'no-language' || reason === 'language-not-supported') && canManage && (
                  <>
                    {' '}
                    <Link to={settingsHref} className="underline underline-offset-2">
                      {t('Set language')}
                    </Link>
                  </>
                )}
              </p>
            )}
            {/* On, with its language removed since the last pass: the status
                does not say so yet, the field does. */}
            {noLanguage && reason !== 'no-language' && (
              <p data-testid="unit-reason">
                {t("This field's language is not set.")}
                {canManage && (
                  <>
                    {' '}
                    <Link to={settingsHref} className="underline underline-offset-2">
                      {t('Set language')}
                    </Link>
                  </>
                )}
              </p>
            )}
            {nextLine && !reasonLine && !noLanguage && (
              <p data-testid="next-training">{nextLine}</p>
            )}
          </div>
          {canManage && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {/* Out of reach, the section says so once, and the button
                  points at that line. */}
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={onTrain}
                aria-describedby={server.live === false ? SERVER_DOWN_ID : undefined}
                title={server.live === false ? notRunningLine() : undefined}
              >
                {t('Train now')}
              </Button>
            </div>
          )}
        </>
      )}
      {unit.history.length > 0 && (
        <div className="mt-4">
          <h4 className="mb-2 text-sm font-semibold">{t('Trainings')}</h4>
          <TrainingsTable unit={unit} scope={scope} href={trainingHref} />
        </div>
      )}
    </section>
  );
};
