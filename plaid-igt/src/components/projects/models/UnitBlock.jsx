import { Link } from 'react-router-dom';
import { Badge } from '@ui/components/ui/badge';
import { Button } from '@ui/components/ui/button';
import { Switch } from '@ui/components/ui/switch';
import { TYPE } from '@ui/lib/typeScale.js';
import { fullDate, fullTimestamp } from '@ui/lib/formatTime.js';
import { language as uiLanguage, t } from '@ui/lib/i18n.js';
import { translationLanguageName } from '@/domain/translationLanguages';
import {
  SPEECH_TASK,
  TAG_TASK,
  baselineScore,
  entryScores,
  modelScore,
  nextTraining,
  scoredOnCurrentTest,
} from '@/domain/trainedModels';
import {
  REASON_LINES,
  STATE_BADGES,
  liveLine,
  otherProjectLine,
  scaleLine,
  scoresList,
  stateLine,
  unitLabel,
  unitName,
} from './labels.js';
import { TrainingsTable } from './TrainingsTable.jsx';

// The reasons that say the latest training failed while a model is in use.
const FAILED_REASONS = new Set(['last-run-failed', 'training-failed']);
// The reasons of a training that failed on its data.
const FAILED_FAMILY = new Set(['last-run-failed', 'training-failed', 'predicts-nothing']);

/**
 * One unit (one gloss field, the translation field, the project's segments
 * for speech-to-text, or one word or morpheme field for tagging) in its
 * task's section:
 * its switch, its state, the model in use and its score, what the next
 * training waits for, a maintainer's Train now, and the unit's trainings,
 * where a maintainer puts a kept model in use. A gloss model's score is its
 * words analyzed right, a tag model's its words or morphemes given the right
 * value. A translation or speech-to-text model's is its list
 * of scores, the main one first, with the way they are better. A
 * speech-to-text unit counts segments where the others count sentences.
 *
 * `enabled` is the field's switch, a maintainer's to flip with `onFlip(on)`.
 * A field that is off shows that line and its past trainings only, since its
 * model is not served. A translation field with no language cannot be
 * switched on, and links to `settingsHref`, where the language is set.
 * `fieldLanguage` is the field's confirmed language now, or null.
 * The model server is running: the tab shows none of this otherwise.
 * `onTrain` asks for this unit's training alone. `busy` holds every button while a request is out.
 * `trainingHref(runId)` is a training's page.
 * `live` is its training waiting or under way as the model server says now
 * (`readTrainings`), or null, and
 * `otherProject` whether the server trains another project's model, said
 * only where the server does not say how many trainings are ahead. Only `live` says a unit trains: the status's
 * `training` alone may be a pass that was stopped.
 */
export const UnitBlock = ({
  unit,
  scope,
  enabled,
  onFlip,
  fieldLanguage,
  settingsHref,
  canManage,
  busy,
  onTrain,
  trainingHref,
  live = null,
  otherProject = null,
}) => {
  const { reason, model } = unit;
  // Training only as the server says now, and waiting likewise.
  const state =
    live?.state === 'training' ? 'training' : unit.state === 'training' ? null : unit.state;
  const waiting = live?.state === 'waiting';
  const name = unitName(unit);
  const speech = unit.task === SPEECH_TASK;
  // A tag unit counts its field's words, or its morphemes.
  const tagWords = unit.task === TAG_TASK && unit.level !== 'morpheme';
  const tagMorphemes = unit.task === TAG_TASK && unit.level === 'morpheme';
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
  // Its scores are on today's test set, or, after an older model was put
  // back in use, on its own test set when it was trained.
  const current = scoredOnCurrentTest(unit);
  // The test set changed since the score was taken, with no training since.
  const earlier = model?.testSetChanged === true;
  // A listed score line, then the way the main score is better.
  const listedLine =
    !scores.length || held <= 0
      ? null
      : speech
        ? !current
          ? t(
              'On its {held, plural, one {# test segment} other {# test segments}} when it was trained: {scores}.',
              { scores: scoresList(scores, { spelled: true }), held },
            )
          : earlier
            ? t(
                'On {held, plural, one {# earlier test segment} other {# earlier test segments}}: {scores}.',
                { scores: scoresList(scores, { spelled: true }), held },
              )
            : t(
                'On the current {held, plural, one {# test segment} other {# test segments}}: {scores}.',
                { scores: scoresList(scores, { spelled: true }), held },
              )
        : !current
          ? t(
              'On its {held, plural, one {# test sentence} other {# test sentences}} when it was trained: {scores}.',
              { scores: scoresList(scores), held },
            )
          : earlier
            ? t(
                'On {held, plural, one {# earlier test sentence} other {# earlier test sentences}}: {scores}.',
                { scores: scoresList(scores), held },
              )
            : t(
                'On the current {held, plural, one {# test sentence} other {# test sentences}}: {scores}.',
                { scores: scoresList(scores), held },
              );
  const scale = scaleLine(
    unit,
    scores.map((s) => s.key),
  );
  const withScale = (line) => line && (scale ? `${line} ${scale}` : line);
  const counts = score && { held, right: score?.right, words: score?.words, share: score?.share };
  const tagLine =
    !score || held <= 0
      ? null
      : tagMorphemes
        ? !current
          ? t(
              'On its {held, plural, one {# test sentence} other {# test sentences}} when it was trained, it tagged {right, number} of {words, plural, one {# morpheme} other {# morphemes}} correctly ({share, number, percent}).',
              counts,
            )
          : earlier
            ? t(
                'On {held, plural, one {# earlier test sentence} other {# earlier test sentences}} it tags {right, number} of {words, plural, one {# morpheme} other {# morphemes}} correctly ({share, number, percent}).',
                counts,
              )
            : t(
                'On the current {held, plural, one {# test sentence} other {# test sentences}} it tags {right, number} of {words, plural, one {# morpheme} other {# morphemes}} correctly ({share, number, percent}).',
                counts,
              )
        : !current
          ? t(
              'On its {held, plural, one {# test sentence} other {# test sentences}} when it was trained, it tagged {right, number} of {words, plural, one {# word} other {# words}} correctly ({share, number, percent}).',
              counts,
            )
          : earlier
            ? t(
                'On {held, plural, one {# earlier test sentence} other {# earlier test sentences}} it tags {right, number} of {words, plural, one {# word} other {# words}} correctly ({share, number, percent}).',
                counts,
              )
            : t(
                'On the current {held, plural, one {# test sentence} other {# test sentences}} it tags {right, number} of {words, plural, one {# word} other {# words}} correctly ({share, number, percent}).',
                counts,
              );
  const scoreLine = unit.mainScore
    ? withScale(listedLine)
    : unit.task === TAG_TASK
      ? withScale(tagLine)
      : score && held > 0
        ? withScale(
            !current
              ? t(
                  'On its {held, plural, one {# test sentence} other {# test sentences}} when it was trained, it analyzed {right, number} of {words, plural, one {# word} other {# words}} correctly ({share, number, percent}).',
                  { held, right: score.right, words: score.words, share: score.share },
                )
              : earlier
                ? t(
                    'On {held, plural, one {# earlier test sentence} other {# earlier test sentences}} it analyzes {right, number} of {words, plural, one {# word} other {# words}} correctly ({share, number, percent}).',
                    { held, right: score.right, words: score.words, share: score.share },
                  )
                : t(
                    'On the current {held, plural, one {# test sentence} other {# test sentences}} it analyzes {right, number} of {words, plural, one {# word} other {# words}} correctly ({share, number, percent}).',
                    { held, right: score.right, words: score.words, share: score.share },
                  ),
          )
        : null;
  // A gloss model's baseline (the most frequent analysis of each form), on
  // the same test sentences, beside its score.
  const baseline = !unit.mainScore && score && held > 0 ? baselineScore(model) : null;
  const tagBaselineLine =
    baseline && tagMorphemes
      ? [
          t(
            'Most frequent value: {right, number} of {words, plural, one {# morpheme} other {# morphemes}} correct ({share, number, percent}).',
            { right: baseline.right, words: baseline.words, share: baseline.share },
          ),
          baseline.unanswered &&
            t(
              'On the {words, plural, one {# morpheme} other {# morphemes}} with no most frequent value, this model has {right, number} correct ({share, number, percent}).',
              baseline.unanswered,
            ),
        ]
      : baseline && tagWords
        ? [
            t(
              'Most frequent value: {right, number} of {words, plural, one {# word} other {# words}} correct ({share, number, percent}).',
              { right: baseline.right, words: baseline.words, share: baseline.share },
            ),
            baseline.unanswered &&
              t(
                'On the {words, plural, one {# word} other {# words}} with no most frequent value, this model has {right, number} correct ({share, number, percent}).',
                baseline.unanswered,
              ),
          ]
        : null;
  const baselineLine = tagBaselineLine
    ? tagBaselineLine.filter(Boolean).join(' ')
    : baseline
      ? [
          t(
            'Most frequent analysis: {right, number} of {words, plural, one {# word} other {# words}} correct ({share, number, percent}).',
            { right: baseline.right, words: baseline.words, share: baseline.share },
          ),
          baseline.unanswered &&
            t(
              'On the {words, plural, one {# word} other {# words}} with no most frequent analysis, this model has {right, number} correct ({share, number, percent}).',
              baseline.unanswered,
            ),
        ]
          .filter(Boolean)
          .join(' ')
      : null;
  // How many more checked ones it waits for: to reach the minimum, or the
  // next growth.
  const more = next ? (next.kind === 'minimum' ? next.min - next.n : next.n) : 0;
  // A translation model for another language than the field's: the next
  // training trains the field whatever the count.
  const modelLanguage =
    typeof model?.language === 'string' && model.language ? model.language : null;
  // Two tags of one language (`eng` and `en`) are one language, as the model
  // server reads them: its word stands while the field's language is the one
  // it read, and after a change only the same tag is the same language.
  const sameLanguage = typeof model?.sameLanguage === 'boolean' ? model.sameLanguage : null;
  const languageChanged =
    unit.task === 'translation' &&
    !!modelLanguage &&
    (fieldLanguage === unit.language && sameLanguage !== null
      ? !sameLanguage
      : fieldLanguage !== modelLanguage);
  const translation = unit.task === 'translation';
  // Nothing to wait for while it trains or while training is off. No count
  // where growth is not what the next training waits for: a changed language
  // trains anyway, and after an older model was put back in use the count is
  // from another test set.
  const nextLine =
    !next || live || state === 'off'
      ? null
      : next.kind !== 'minimum' && languageChanged
        ? // After a training for the new language failed, it waits for new data.
          FAILED_REASONS.has(reason)
          ? null
          : t("A model for the field's language is trained at the next training.")
        : next.kind !== 'minimum' && model && !current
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
            : translation
              ? next.kind === 'minimum' && !model
                ? t(
                    '{n, plural, one {# more sentence with a checked translation} other {# more sentences with a checked translation}} before the first training.',
                    { n: more },
                  )
                : more > 0
                  ? t(
                      '{n, plural, one {# more sentence with a checked translation} other {# more sentences with a checked translation}} until the next training.',
                      { n: more },
                    )
                  : t('Enough sentences with a checked translation for the next training.')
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
  // Switched on, and no pass has reached it yet.
  const notYet = !live && !model && (state === 'off' || state === null);
  // Its trainings, a training waiting or under way first.
  const rows =
    live && !unit.history.some((e) => e.runId === live.runId)
      ? [
          {
            runId: live.runId,
            startedAt: live.startedAt ?? live.askedAt,
            finishedAt: null,
            outcome: null,
            live: live.state,
            trigger: live.trigger,
            asked: live.asked,
            askedByName: live.askedByName,
            trainSentences: live.trainSentences,
            heldOutSentences: live.heldOutSentences,
            score: null,
            raw: {},
          },
          ...unit.history,
        ]
      : unit.history;
  // A reason with words of its own: a translation field's missing language.
  const reasonLine = REASON_LINES[reason] ? t(REASON_LINES[reason]) : null;
  // Why the latest training put no model in use, and when the field trains
  // again. A failed training's data is not tried again until it changes,
  // which is said only where no count is: a training asked for that never
  // began failed on no data, so it is not said for that one either.
  const notStarted =
    unit.history[0]?.outcome === 'failed' && unit.history[0].failure === 'not-started';
  const whyLine =
    live || (FAILED_FAMILY.has(reason) && (notStarted || next))
      ? null
      : stateLine(reason, unit.task);
  // A language the model's base has not seen, as of the last pass, while it
  // is still the field's. It names the code and its name where the browser
  // knows one.
  const newLanguage =
    unit.task === 'translation' && fieldLanguage && unit.about?.newLanguage === fieldLanguage
      ? fieldLanguage
      : null;
  const newLanguageName = newLanguage ? translationLanguageName(newLanguage, uiLanguage()) : '';
  const newLanguageLine = newLanguage
    ? t("The translation model learns {language} from this project's translations alone.", {
        language:
          newLanguageName && newLanguageName !== newLanguage
            ? t('{name} ({tag})', { name: newLanguageName, tag: newLanguage })
            : newLanguage,
      })
    : null;
  // The model block names the language its model was trained for, which the
  // unit's own `language` (the field's, as read at the last publish) need not
  // be. A translation model is served only while it is the field's language
  // now, so after a person changes or removes it, or after a training for
  // the new language failed, the model in use waits.
  const otherLanguageLine = languageChanged
    ? t(
        "This model translates into {language}, which is no longer the field's language. It is not used until a model is trained for the field's language.",
        { language: translationLanguageName(modelLanguage, uiLanguage()) },
      )
    : null;

  const noLanguage = unit.task === 'translation' && !fieldLanguage;
  const showNext = !!nextLine && !reasonLine && !noLanguage;
  // A field with no language cannot train: its line says why.
  const disabled = !enabled || busy || !!live || noLanguage;
  const whyId = `${scope}:why`;

  return (
    <section
      className="rounded-md border bg-card px-4 py-3 text-sm"
      data-unit-id={unit.unitId}
      data-field={unit.layerId}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <div className="min-w-0">
          {unitLabel(unit) && (
            <div className="text-xs text-muted-foreground" data-testid="unit-label">
              {unitLabel(unit)}
            </div>
          )}
          <h3 className={TYPE.card} dir="auto">
            {name}
          </h3>
        </div>
        <div className="flex items-center gap-3">
          {enabled && STATE_BADGES[state] && (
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
          {/* That its model is not offered while training is off. With no
              model, being off says all there is. */}
          {model && (
            <p className="text-muted-foreground" data-testid="off-model">
              {speech
                ? t('Its model is not offered in the Media tab while training is off.')
                : t('Its model is not offered in Auto-analyze while training is off.')}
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
            {live && (
              <p data-testid="unit-live">
                <Link to={trainingHref(live.runId)} className="underline-offset-2 hover:underline">
                  {liveLine(live)}
                </Link>
              </p>
            )}
            {waiting && !Number.isInteger(live.ahead) && otherProject && (
              <p className="text-muted-foreground" data-testid="other-project">
                {otherProjectLine(otherProject)}
              </p>
            )}
            {notYet && (
              <p className="text-muted-foreground" data-testid="not-trained-yet">
                {speech
                  ? t('No model has been trained yet.')
                  : t('No model has been trained for this field.')}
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
            {baselineLine && <p data-testid="baseline">{baselineLine}</p>}
            {model && reason === 'kept-incumbent' && (
              <p className="text-muted-foreground">
                {t('The latest training did not beat this model.')}
              </p>
            )}
            {failedLine && <p className="text-muted-foreground">{failedLine}</p>}
            {whyLine && (
              <p className="text-muted-foreground" data-testid="state-reason">
                {whyLine}
              </p>
            )}
            {otherLanguageLine && <p data-testid="other-language">{otherLanguageLine}</p>}
            {newLanguageLine && (
              <p className="text-muted-foreground" data-testid="new-language">
                {newLanguageLine}
              </p>
            )}
            {reasonLine && (
              <p data-testid="unit-reason" id={reason === 'no-language' ? whyId : undefined}>
                {reasonLine}
                {reason === 'no-language' && canManage && (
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
              <p data-testid="unit-reason" id={whyId}>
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
            {showNext && <p data-testid="next-training">{nextLine}</p>}
          </div>
          {canManage && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={onTrain}
                aria-describedby={noLanguage ? whyId : undefined}
              >
                {t('Train now')}
              </Button>
            </div>
          )}
        </>
      )}
      {rows.length > 0 && (
        <div className="mt-4">
          <h4 className="mb-2 text-sm font-semibold">{t('Trainings')}</h4>
          <TrainingsTable unit={unit} rows={rows} scope={scope} href={trainingHref} />
        </div>
      )}
    </section>
  );
};
