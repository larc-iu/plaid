import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { SegmentedControl } from '@ui/components/shared/SegmentedControl.jsx';
import { TYPE } from '@ui/lib/typeScale.js';
import { dateTime, fullTimestamp } from '@ui/lib/formatTime.js';
import { notifyError, notifyInfo, notifySuccess } from '@ui/lib/notify.js';
import { detectDirection } from '@ui/domain/textDirection.js';
import { cn } from '@ui/lib/utils.js';
import { t, tc } from '@ui/lib/i18n.js';
import { APP_ROUTES } from '@/appRoutes';
import { SPEECH_TASK, TAG_TASK } from '@/domain/trainedModels';
import {
  alignedGlosses,
  characterDiff,
  isSpeechReport,
  isTagReport,
  isTranslationReport,
  reportMixUps,
  reportSentences,
  reportTsv,
  speechSegments,
  speechTsv,
  tagMixUps,
  tagSentences,
  tagTsv,
  translationSentences,
  translationTsv,
} from '@/domain/trainedModelReports';
import {
  failureLine,
  liveLine,
  outcomeLine,
  refusalLine,
  resultLabel,
  scoreName,
  scoreValue,
  startedBy,
  trainingTime,
  triggerLabel,
  wasAsked,
} from './labels.js';
import { ScoresTable } from './ScoresTable.jsx';
import { hasCaseScores, useIgnoreCase } from './ignoreCase.js';
import { TrainingDetails } from './TrainingDetails.jsx';

const PAGE_SIZE = 50;
// The largest page the service gives, for the copy, which reads them all.
const COPY_PAGE = 200;

/**
 * One training's page: what it trained on and its score, the comparison with
 * the model then in use, then its held-out report from the control service.
 * A gloss model's report gives the most frequent mix-ups and the held-out
 * sentences it got wrong (or all of them). A translation model's gives every
 * held-out sentence with the model's translation beside the checked one and
 * its chrF, with no filter, since no translation is simply right or wrong.
 * A speech-to-text model's gives every held-out segment with the model's
 * transcription under the checked one, the characters that differ marked,
 * and its CER. A tag model's gives the most frequent mix-ups of values and
 * the held-out sentences, each word or morpheme over its correct value and
 * the model's, as a gloss model's does.
 * Each comes fifty at a time, with a Copy of every one as tab-separated text.
 *
 * `found` is `{unit, entry}` from the status, `entry` null for the model in
 * use when its training is older than the unit's history, or null for a run
 * the status no longer lists (the report may still answer). `server` is
 * `{request}`: the tab shows this page only while the model server runs.
 * `live` is the training while it waits or runs (`readTrainings`) and the
 * status does not list it yet, with `liveUnit` its unit: the page then says
 * what is known so far, in place of scores that do not exist yet.
 */
export const TrainingPage = ({
  runId,
  found,
  live = null,
  liveUnit = null,
  server,
  projectId,
  documents,
  backHref,
  backLabel,
  canManage = false,
  enabled = false,
  busy = false,
  onUse,
}) => {
  const [ignoreCase, setIgnoreCase] = useIgnoreCase();
  const entry = found?.entry ?? null;
  const date = entry
    ? trainingTime(entry, found.unit.history)
    : dateTime(found?.unit.model?.trainedAt);
  const names = new Map((documents || []).map((d) => [d.id, d.name]));
  // The model's name the service gives is its current method's, so it names
  // this training's method only when the model in use was made the same way.
  const plugin = entry?.raw.plugin ?? null;
  const methodName =
    plugin && plugin === found?.unit.model?.plugin ? (found.unit.about?.name ?? null) : null;

  if (!found && live) {
    return (
      <div>
        <Link
          to={backHref}
          className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" /> {backLabel}
        </Link>
        <h3 className={TYPE.section}>{t('Training')}</h3>
        <LiveFacts live={live} task={liveUnit?.task ?? null} />
        {live.state === 'training' && (
          <TrainingDetails
            runId={runId}
            recorded
            server={server}
            names={names}
            task={liveUnit?.task ?? null}
            methodName={null}
          />
        )}
      </div>
    );
  }

  return (
    <div>
      <Link
        to={backHref}
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" /> {backLabel}
      </Link>
      <h3 className={TYPE.section}>{date ? t('Training of {date}', { date }) : t('Training')}</h3>
      {entry && (
        <TrainingFacts
          entry={entry}
          task={found.unit.task}
          level={found.unit.level}
          current={found.unit.model?.runId}
          ignoreCase={ignoreCase}
          onIgnoreCase={setIgnoreCase}
        />
      )}
      {canManage && entry?.canUse && <MakeCurrent enabled={enabled} busy={busy} onUse={onUse} />}
      <TrainingDetails
        runId={runId}
        recorded={entry ? entry.recipe : null}
        server={server}
        names={names}
        task={found?.unit.task ?? null}
        methodName={methodName}
      />
      {entry && !entry.report ? null : (
        <Report
          runId={runId}
          request={server.request}
          projectId={projectId}
          names={names}
          entry={entry}
          task={found?.unit.task ?? null}
          level={found?.unit.level ?? null}
          ignoreCase={ignoreCase}
          onIgnoreCase={setIgnoreCase}
        />
      )}
    </div>
  );
};

// A maintainer's way to put this training's kept model in use. Held while the
// field is off, saying so.
const MakeCurrent = ({ enabled, busy, onUse }) => {
  const why = !enabled ? t('Training is off for this field.') : null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant="outline"
        disabled={!!why || busy}
        onClick={onUse}
        aria-describedby={why ? 'make-current-why' : undefined}
      >
        {t('Make this the current model')}
      </Button>
      {why && (
        <span className="text-sm text-muted-foreground" id="make-current-why">
          {why}
        </span>
      )}
    </div>
  );
};

const TrainingFacts = ({ entry, task, level, current, ignoreCase, onIgnoreCase }) => {
  const when = entry.finishedAt ?? entry.startedAt;
  const result = resultLabel(entry);
  const why = triggerLabel(entry);
  const outcome = outcomeLine(entry, task);
  return (
    <div className="mt-2 flex flex-col gap-1 text-sm" data-testid="training-facts">
      <p className="text-muted-foreground">
        <span title={fullTimestamp(when)}>{[result, why].filter(Boolean).join(' · ')}</span>
      </p>
      {/* Its reason is in the line above, and who asked for it here. */}
      {wasAsked(entry) && (
        <p className="text-muted-foreground" data-testid="started-by">
          {t('Initiated by: {trigger}', { trigger: startedBy(entry) })}
        </p>
      )}
      {outcome && <p data-testid="training-outcome">{outcome}</p>}
      {entry.outcome === 'failed' ? (
        <FailedFacts entry={entry} task={task} />
      ) : (
        entry.trainSentences !== null &&
        entry.heldOutSentences !== null && (
          <p>
            {task === SPEECH_TASK
              ? t(
                  'Trained on {n, plural, one {# segment} other {# segments}}, scored on {held, plural, one {# test segment} other {# test segments}}.',
                  { n: entry.trainSentences, held: entry.heldOutSentences },
                )
              : t(
                  'Trained on {n, plural, one {# sentence} other {# sentences}}, scored on {held, plural, one {# test sentence} other {# test sentences}}.',
                  { n: entry.trainSentences, held: entry.heldOutSentences },
                )}
          </p>
        )
      )}
      {entry.outcome !== 'failed' && (
        <ScoresTable
          entry={entry.raw}
          incumbent={entry.incumbent?.raw}
          task={task}
          level={level}
          outcome={entry.outcome}
          current={current}
          ignoreCase={ignoreCase}
          onIgnoreCase={task === SPEECH_TASK ? onIgnoreCase : null}
        />
      )}
    </div>
  );
};

// A training waiting or under way: what is known of it so far.
const LiveFacts = ({ live, task }) => {
  const who = startedBy(live);
  const sizes = live.trainSentences !== null && live.heldOutSentences !== null;
  return (
    <div className="mt-2 flex flex-col gap-1 text-sm" data-testid="training-live">
      <p>{liveLine(live)}</p>
      {live.state === 'training' && live.askedAt && (
        <p className="text-muted-foreground">
          {t('Initiated on: {time}', { time: dateTime(live.askedAt) })}
        </p>
      )}
      {who && (
        <p className="text-muted-foreground" data-testid="started-by">
          {t('Initiated by: {trigger}', { trigger: who })}
        </p>
      )}
      {sizes && (
        <p>
          {task === SPEECH_TASK
            ? t(
                'It trains on {n, plural, one {# segment} other {# segments}} and is tested on {held, plural, one {# test segment} other {# test segments}}.',
                { n: live.trainSentences, held: live.heldOutSentences },
              )
            : t(
                'It trains on {n, plural, one {# sentence} other {# sentences}} and is tested on {held, plural, one {# test sentence} other {# test sentences}}.',
                { n: live.trainSentences, held: live.heldOutSentences },
              )}
        </p>
      )}
      <p className="text-muted-foreground">{t('No scores yet.')}</p>
    </div>
  );
};

// A failed training: it was never scored, so it says so and why, then the
// data it had.
const FailedFacts = ({ entry, task }) => (
  <>
    <p data-testid="training-failed">{t('This training failed and produced no scores.')}</p>
    <p data-testid="training-failure">{failureLine(entry.failure, task)}</p>
    {entry.failureDetail && (
      <p className="break-words font-mono text-xs" data-testid="training-failure-detail" dir="ltr">
        {entry.failureDetail}
      </p>
    )}
    {entry.trainSentences !== null && entry.heldOutSentences !== null && (
      <p className="text-muted-foreground">
        {task === SPEECH_TASK
          ? t(
              'It had {n, plural, one {# segment} other {# segments}} to train on and {held, plural, one {# test segment} other {# test segments}}.',
              { n: entry.trainSentences, held: entry.heldOutSentences },
            )
          : t(
              'It had {n, plural, one {# sentence} other {# sentences}} to train on and {held, plural, one {# test sentence} other {# test sentences}}.',
              { n: entry.trainSentences, held: entry.heldOutSentences },
            )}
      </p>
    )}
  </>
);

// What the model proposed, or "No analysis" in italic where it proposed
// nothing: gray, or red on a wrong word like the rest of its model lines.
const Analysis = ({ a, part, wrong = false }) =>
  a ? (
    <span dir="auto">{a[part]}</span>
  ) : part === 'morphemes' ? (
    <span className={cn('italic', wrong ? 'text-destructive' : 'text-muted-foreground')}>
      {t('No analysis')}
    </span>
  ) : null;

// One mix-up: the correct segmentation and gloss, the model's segmentation
// and gloss, each in a column of its own, and how often.
const MixUp = ({ m }) => (
  <tr className="border-b last:border-b-0">
    <td className="px-3 py-1.5 font-text">
      <Analysis a={m.expected} part="morphemes" />
    </td>
    <td className="px-3 py-1.5 font-text">
      <Analysis a={m.expected} part="glosses" />
    </td>
    <td className="px-3 py-1.5 font-text" data-testid="mix-up-split">
      <Analysis a={m.predicted} part="morphemes" />
    </td>
    <td className="px-3 py-1.5 font-text">
      <Analysis a={m.predicted} part="glosses" />
    </td>
    <td className="px-3 py-1.5 text-right tabular-nums">{m.count}</td>
  </tr>
);

// The report's rows as they came: a speech-to-text page's segments, any
// other's sentences.
const pageRows = (page) =>
  Array.isArray(page?.segments)
    ? page.segments
    : Array.isArray(page?.sentences)
      ? page.sentences
      : [];

// `task` is the unit's, when the status knows the run. A run it does not
// know shows as its report's `task` says.
const Report = ({
  runId,
  request,
  projectId,
  names,
  entry,
  task,
  level = null,
  ignoreCase,
  onIgnoreCase,
}) => {
  // No filter for a translation or a transcription: the service gives every
  // sentence or segment anyway.
  const [wrongOnly, setWrongOnly] = useState(task !== 'translation' && task !== SPEECH_TASK);
  // `{head, sentences, nextOffset}`: `head` is the counts and mix-ups every
  // page carries, from the latest page read. `sentences` are the pages' rows
  // as they came, read at render by the report's kind.
  const [state, setState] = useState(null);
  const [failed, setFailed] = useState(null);
  const [loading, setLoading] = useState(false);
  const [copying, setCopying] = useState(false);
  const asked = useRef(0);

  const load = useCallback(
    async (offset, keep) => {
      const mine = ++asked.current;
      setLoading(true);
      try {
        const page = await request({
          action: 'report',
          runId,
          offset,
          limit: PAGE_SIZE,
          wrongOnly,
        });
        if (mine !== asked.current) return;
        setFailed(null);
        setState((prev) => ({
          head: page,
          sentences: [...(keep ? prev?.sentences || [] : []), ...pageRows(page)],
          nextOffset: Number.isInteger(page?.nextOffset) ? page.nextOffset : null,
        }));
      } catch (err) {
        if (mine !== asked.current) return;
        // A first page that fails leaves no list, so the line stands alone.
        if (!keep) setState(null);
        // Not running, the tab shows that in place of this page.
        setFailed(refusalLine(err, t('Failed to read the report.')));
      } finally {
        if (mine === asked.current) setLoading(false);
      }
    },
    [request, runId, wrongOnly],
  );

  // The list shown stays until the other one lands: clearing it would take the
  // toggle away under the keyboard's focus.
  useEffect(() => {
    load(0, false);
  }, [load]);

  // With no sentence that differs there is nothing to filter: the list is all
  // of them, and the toggle goes.
  const noneDiffer = state?.head?.wrongSentences === 0;
  useEffect(() => {
    if (noneDiffer && wrongOnly) setWrongOnly(false);
  }, [noneDiffer, wrongOnly]);

  const docName = (id) => names.get(id) ?? '';

  // Every page of the list shown, then the clipboard.
  const copy = async () => {
    setCopying(true);
    const all = [];
    let kind = task;
    // As on screen: the CER with case ignored when ticked and the report has it.
    let folded = false;
    try {
      let offset = 0;
      while (offset !== null) {
        const page = await request({
          action: 'report',
          runId,
          offset,
          limit: COPY_PAGE,
          wrongOnly,
        });
        if (!kind && isTranslationReport(page)) kind = 'translation';
        if (!kind && isSpeechReport(page)) kind = SPEECH_TASK;
        if (!kind && isTagReport(page)) kind = TAG_TASK;
        all.push(...pageRows(page));
        folded = ignoreCase && hasCaseScores(page);
        offset =
          Number.isInteger(page?.nextOffset) && page.nextOffset > offset ? page.nextOffset : null;
      }
    } catch (err) {
      // A refusal is the service's own sentence, never red. A server found
      // gone needs no toast: the page says so in place of everything.
      if (!err?.notLive) notifyInfo(refusalLine(err, t('Failed to read the report.')));
      setCopying(false);
      return;
    }
    try {
      if (kind === SPEECH_TASK) {
        const rows = speechSegments({ segments: all });
        await navigator.clipboard.writeText(speechTsv(rows, docName, folded));
        notifySuccess(
          t('Copied {n, plural, one {# segment} other {# segments}}.', { n: rows.length }),
        );
      } else if (kind === TAG_TASK) {
        const rows = tagSentences({ sentences: all });
        await navigator.clipboard.writeText(tagTsv(rows, docName));
        const n = rows.reduce((sum, s) => sum + s.words.length, 0);
        notifySuccess(
          level === 'morpheme'
            ? t('Copied {n, plural, one {# morpheme} other {# morphemes}}.', { n })
            : t('Copied {n, plural, one {# word} other {# words}}.', { n }),
        );
      } else if (kind === 'translation') {
        const rows = translationSentences({ sentences: all });
        await navigator.clipboard.writeText(translationTsv(rows, docName));
        notifySuccess(
          t('Copied {n, plural, one {# sentence} other {# sentences}}.', { n: rows.length }),
        );
      } else {
        const rows = reportSentences({ sentences: all });
        await navigator.clipboard.writeText(reportTsv(rows, docName));
        const words = rows.reduce((n, s) => n + s.words.length, 0);
        notifySuccess(t('Copied {n, plural, one {# word} other {# words}}.', { n: words }));
      }
    } catch (err) {
      notifyError(err, t('Failed to copy'));
    } finally {
      setCopying(false);
    }
  };

  if (failed && !state) {
    return (
      <p className="mt-6 text-sm text-muted-foreground" data-testid="report-refused">
        {failed}
      </p>
    );
  }
  if (!state) return null;
  const { head, nextOffset } = state;
  const speech = task ? task === SPEECH_TASK : isSpeechReport(head);
  const translation = task ? task === 'translation' : isTranslationReport(head);
  const tagged = task ? task === TAG_TASK : isTagReport(head);
  if (speech)
    return (
      <SpeechReport
        head={head}
        segments={speechSegments({ segments: state.sentences })}
        entry={entry}
        failed={failed}
        loading={loading}
        copying={copying}
        onCopy={copy}
        onMore={nextOffset === null ? null : () => load(nextOffset, true)}
        projectId={projectId}
        docName={docName}
        ignoreCase={ignoreCase}
        onIgnoreCase={onIgnoreCase}
      />
    );
  const sentences = translation
    ? translationSentences({ sentences: state.sentences })
    : tagged
      ? tagSentences({ sentences: state.sentences })
      : reportSentences({ sentences: state.sentences });
  const mixUps = translation ? [] : tagged ? tagMixUps(head) : reportMixUps(head);
  const held = Number.isInteger(head?.heldOutSentences) ? head.heldOutSentences : null;
  const wrong = Number.isInteger(head?.wrongSentences) ? head.wrongSentences : null;

  return (
    <div className="mt-6 flex flex-col gap-6">
      {!entry && (
        <ScoresTable entry={head} task={tagged ? TAG_TASK : null} level={tagged ? level : null} />
      )}
      {mixUps.length > 0 && tagged && (
        <section>
          <h4 className="mb-2 text-sm font-semibold">{t('Most frequent mix-ups')}</h4>
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-sm" data-testid="mix-ups">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="px-3 py-2 font-medium">{t('Correct value')}</th>
                  <th className="px-3 py-2 font-medium">{t("Model's value")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('Count')}</th>
                </tr>
              </thead>
              <tbody>
                {mixUps.map((m, i) => (
                  <tr key={i} className="border-b last:border-b-0">
                    <td className="px-3 py-1.5 font-text">
                      <Value v={m.expected} />
                    </td>
                    <td className="px-3 py-1.5 font-text">
                      <Value v={m.predicted} />
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{m.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {mixUps.length > 0 && !tagged && (
        <section>
          <h4 className="mb-2 text-sm font-semibold">{t('Most frequent mix-ups')}</h4>
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-sm" data-testid="mix-ups">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="px-3 py-2 font-medium">{t('Correct segmentation')}</th>
                  <th className="px-3 py-2 font-medium">{t('Correct gloss')}</th>
                  <th className="px-3 py-2 font-medium">{t("Model's segmentation")}</th>
                  <th className="px-3 py-2 font-medium">{t("Model's gloss")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('Count')}</th>
                </tr>
              </thead>
              <tbody>
                {mixUps.map((m, i) => (
                  <MixUp key={i} m={m} />
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <section>
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <h4 className="text-sm font-semibold">{t('Test sentences')}</h4>
          {!translation && wrong !== 0 && (
            <SegmentedControl
              label={t('Test sentences')}
              value={wrongOnly ? 'wrong' : 'all'}
              onChange={(v) => setWrongOnly(v === 'wrong')}
              options={[
                { value: 'wrong', label: t('With a difference'), count: wrong ?? undefined },
                { value: 'all', label: tc('sentences', 'All'), count: held ?? undefined },
              ]}
            />
          )}
          <Button
            size="sm"
            variant="outline"
            className="ml-auto"
            disabled={copying || !sentences.length}
            onClick={copy}
          >
            {t('Copy sentences')}
          </Button>
        </div>
        {!translation && wrong === 0 && (
          <p className="mb-2 text-sm text-muted-foreground" data-testid="all-match">
            {tagged
              ? t("In every test sentence, the model's values match the correct ones.")
              : t("In every test sentence, the model's analysis matches the correct one.")}
          </p>
        )}
        {failed && <p className="mb-2 text-sm text-muted-foreground">{failed}</p>}
        {sentences.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {wrongOnly && !translation
              ? t('No sentence has a difference.')
              : t('No test sentences.')}
          </p>
        ) : tagged ? (
          <ol className="flex flex-col gap-3" data-testid="report-sentences">
            {sentences.map((s, i) => (
              <TagSentence
                key={`${s.sentenceId ?? ''}:${i}`}
                n={i + 1}
                sentence={s}
                projectId={projectId}
                docName={docName(s.documentId)}
              />
            ))}
          </ol>
        ) : translation ? (
          <ol className="flex flex-col gap-3" data-testid="report-sentences">
            {sentences.map((s, i) => (
              <TranslationSentence
                key={`${s.sentenceId ?? ''}:${i}`}
                n={i + 1}
                sentence={s}
                projectId={projectId}
                docName={docName(s.documentId)}
              />
            ))}
          </ol>
        ) : (
          <ol className="flex flex-col gap-3" data-testid="report-sentences">
            {sentences.map((s, i) => (
              <ReportSentence
                key={`${s.sentenceId ?? ''}:${i}`}
                n={i + 1}
                sentence={s}
                projectId={projectId}
                docName={docName(s.documentId)}
              />
            ))}
          </ol>
        )}
        {nextOffset !== null && (
          <Button
            size="sm"
            variant="outline"
            className="mt-3"
            disabled={loading}
            onClick={() => load(nextOffset, true)}
          >
            {t('Show more')}
          </Button>
        )}
      </section>
    </div>
  );
};

// A speech-to-text report: every held-out segment, its document and times (a
// link to the document's Media tab), the checked transcription over the
// model's with the characters that differ marked as a diff (Marked), and the
// segment's CER. With case ignored (the Ignore case checkbox by the scores,
// where the training has those scores), each segment's CER is the one with
// case ignored and a difference of case alone is not marked.
const SpeechReport = ({
  head,
  segments,
  entry,
  failed,
  loading,
  copying,
  onCopy,
  onMore,
  projectId,
  docName,
  ignoreCase,
  onIgnoreCase,
}) => {
  const folded = ignoreCase && hasCaseScores(head);
  return (
    <div className="mt-6 flex flex-col gap-6">
      {!entry && <ReportScore head={head} ignoreCase={ignoreCase} onIgnoreCase={onIgnoreCase} />}
      <section>
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <h4 className="text-sm font-semibold">{t('Test segments')}</h4>
          <Button
            size="sm"
            variant="outline"
            className="ml-auto"
            disabled={copying || !segments.length}
            onClick={onCopy}
          >
            {t('Copy segments')}
          </Button>
        </div>
        {failed && <p className="mb-2 text-sm text-muted-foreground">{failed}</p>}
        {segments.some((s) => s.prediction) && (
          <p className="mb-2 text-xs text-muted-foreground" data-testid="diff-legend">
            {t('Red: left out by the model. Green: added by the model.')}
          </p>
        )}
        {segments.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('No test segments.')}</p>
        ) : (
          <ol className="flex flex-col gap-3" data-testid="report-segments">
            {segments.map((s, i) => (
              <SpeechSegment
                key={`${s.segmentId ?? ''}:${i}`}
                n={i + 1}
                segment={s}
                projectId={projectId}
                docName={docName(s.documentId)}
                ignoreCase={folded}
              />
            ))}
          </ol>
        )}
        {onMore && (
          <Button size="sm" variant="outline" className="mt-3" disabled={loading} onClick={onMore}>
            {t('Show more')}
          </Button>
        )}
      </section>
    </div>
  );
};

// A time in a recording as the Media tab shows a segment's: minutes and
// seconds to a tenth.
const clock = (seconds) => {
  const m = Math.floor(seconds / 60);
  const s = (seconds - m * 60).toFixed(1).padStart(4, '0');
  return `${m}:${s}`;
};

// How a changed run reads, as a diff does: on the correct line, what the
// model left out, red; on the model's line, what it added, green. A replaced
// character is both. Each has its own underline and words for a screen
// reader, so colour is never the only cue, and a background, so a space
// shows. Red text on its tint takes the strong red, as every diff in the app
// does: the plain one falls near 4.5:1 there.
const CHANGES = {
  'left-out': {
    className:
      'rounded-[2px] bg-destructive/15 text-destructive-strong underline decoration-dotted underline-offset-2',
    label: () => t('left out'),
  },
  added: {
    className:
      'rounded-[2px] bg-success/15 text-success-foreground underline decoration-solid underline-offset-2',
    label: () => t('added'),
  },
};

// A text with the runs that differ from the other text marked as `kind`.
const Marked = ({ runs, kind }) =>
  runs.map((r, i) =>
    r.changed ? (
      <mark
        key={i}
        className={CHANGES[kind].className}
        title={CHANGES[kind].label()}
        data-changed={kind}
      >
        {r.text}
        <span className="sr-only"> ({CHANGES[kind].label()})</span>
      </mark>
    ) : (
      <span key={i}>{r.text}</span>
    ),
  );

const SpeechSegment = ({ n, segment, projectId, docName, ignoreCase }) => {
  const diff = segment.prediction
    ? characterDiff(segment.reference, segment.prediction, ignoreCase)
    : null;
  const cer = ignoreCase ? segment.cerIgnoringCase : segment.cer;
  const times =
    segment.start !== null && segment.end !== null
      ? `${clock(segment.start)}–${clock(segment.end)}`
      : null;
  return (
    <li className="rounded-md border bg-card px-3 py-2 text-sm" data-segment={n}>
      <div className="mb-1 flex items-baseline gap-2 text-xs">
        <span className="tabular-nums text-muted-foreground">{n}</span>
        {segment.documentId && (
          <Link
            to={APP_ROUTES.media(projectId, segment.documentId)}
            className="underline underline-offset-2"
            dir="auto"
          >
            {times
              ? t('{document}, {times}', { document: docName || t('Document'), times })
              : docName || t('Document')}
          </Link>
        )}
        {cer !== null && (
          <span className="ms-auto tabular-nums text-muted-foreground" data-testid="segment-cer">
            {scoreName('cer')} {scoreValue(cer, 'cer')}
          </span>
        )}
      </div>
      <dl className="grid grid-cols-[5rem_1fr] gap-x-3 gap-y-0.5">
        <div className="contents" data-part="reference">
          <dt className="text-xs leading-5 text-muted-foreground">{t('Correct')}</dt>
          <dd className="font-text" dir="auto">
            {diff ? <Marked runs={diff.reference} kind="left-out" /> : segment.reference}
          </dd>
        </div>
        <div className="contents" data-part="prediction">
          <dt className="text-xs leading-5 text-muted-foreground">{t('Model')}</dt>
          <dd className="font-text" dir="auto">
            {segment.prediction ? (
              diff ? (
                <Marked runs={diff.prediction} kind="added" />
              ) : (
                segment.prediction
              )
            ) : (
              <span className="italic text-muted-foreground">{t('No transcription')}</span>
            )}
          </dd>
        </div>
      </dl>
    </li>
  );
};

// Without the training's history entry, its scores from the report itself.
const ReportScore = ({ head, ignoreCase = false, onIgnoreCase = null }) => (
  <ScoresTable entry={head} ignoreCase={ignoreCase} onIgnoreCase={onIgnoreCase} />
);

// One held-out sentence of a translation report: its place in the list, its
// document and number there (a link to the sentence), then the sentence as
// the model read it, each word over its gloss where the two pair up, the
// checked translation, the model's and the sentence's chrF. No colour: a
// translation is not simply right or wrong.
const TranslationSentence = ({ n, sentence, projectId, docName }) => {
  const columns = alignedGlosses(sentence.source, sentence.glosses);
  const rows = [
    ...(columns ? [] : [[t('Sentence'), sentence.source, 'source']]),
    // In French a bare "correct" reads oddly over a translation.
    [tc('translation', 'Correct'), sentence.reference, 'reference'],
  ];
  return (
    <li className="rounded-md border bg-card px-3 py-2 text-sm" data-sentence={n}>
      <div className="mb-1 flex items-baseline gap-2 text-xs">
        <span className="tabular-nums text-muted-foreground">{n}</span>
        {sentence.documentId && (
          <Link
            to={APP_ROUTES.sentence(projectId, sentence.documentId, sentence.sentenceId)}
            className="underline underline-offset-2"
            dir="auto"
          >
            {sentence.position
              ? t('{document}, sentence {n, number}', {
                  document: docName || t('Document'),
                  n: sentence.position,
                })
              : docName || t('Document')}
          </Link>
        )}
        {sentence.chrf !== null && (
          <span className="ms-auto tabular-nums text-muted-foreground" data-testid="sentence-chrf">
            {scoreName('chrf')} {scoreValue(sentence.chrf, 'chrf')}
          </span>
        )}
      </div>
      <dl className="grid grid-cols-[5rem_1fr] gap-x-3 gap-y-0.5">
        {columns && <GlossedWords columns={columns} />}
        {rows.map(([label, value, part]) => (
          <div key={part} className="contents" data-part={part}>
            <dt className="text-xs leading-5 text-muted-foreground">{label}</dt>
            <dd className="font-text" dir="auto">
              {value}
            </dd>
          </div>
        ))}
        <div className="contents" data-part="prediction">
          <dt className="text-xs leading-5 text-muted-foreground">{t('Model')}</dt>
          <dd className="font-text" dir="auto">
            {sentence.prediction || (
              <span className="italic text-muted-foreground">{t('No translation')}</span>
            )}
          </dd>
        </div>
      </dl>
    </li>
  );
};

const ROW = 'block h-5 whitespace-nowrap leading-5';
// A sentence's word columns wrap as the Analyze tab's do: the labels are the
// first column of one wrapping row, so they show once, beside the first line,
// and the row's start padding, which the labels take back, indents every
// line after it. Logical sides, so a right-to-left sentence indents on the
// right.
const COLUMNS = 'flex flex-wrap ps-3.5';
const LABELS = '-ms-3.5 shrink-0 text-xs text-muted-foreground';

// A sentence's words, each over its gloss, in the gloss report's columns,
// wrapping in the sentence's own direction. It spans the sentence's whole
// list, its label column as wide as the list's.
const GlossedWords = ({ columns }) => (
  <div
    className={cn(COLUMNS, 'col-span-2 gap-x-3 gap-y-2 font-text')}
    dir={detectDirection(columns.map((c) => c.word).join(' '))}
    data-part="source"
    data-testid="glossed-words"
  >
    <div className={cn(LABELS, 'w-20')}>
      <span className={ROW}>{t('Sentence')}</span>
    </div>
    {columns.map((c, i) => (
      <div key={i}>
        <span className={ROW} dir="auto">
          {c.word}
        </span>
        <span className={cn(ROW, 'text-muted-foreground')} dir="auto">
          {c.gloss}
        </span>
      </div>
    ))}
  </div>
);

// A value as a tag report shows it, or "No value" in italic: gray, or red
// on a wrong word like the rest of its model line.
const Value = ({ v, wrong = false }) =>
  v ? (
    <span dir="auto">{v}</span>
  ) : (
    <span className={cn('italic', wrong ? 'text-destructive' : 'text-muted-foreground')}>
      {t('No value')}
    </span>
  );

// One held-out sentence of a tag report: as a gloss report's, each word or
// morpheme over its correct value and the model's, the model's marked where
// it differs.
const TagSentence = ({ n, sentence, projectId, docName }) => {
  const dir = detectDirection(sentence.words.map((w) => w.form).join(' '));
  return (
    <li className="rounded-md border bg-card px-3 py-2 text-sm" data-sentence={n}>
      <div className="mb-1 flex items-baseline gap-2 text-xs">
        <span className="tabular-nums text-muted-foreground">{n}</span>
        {sentence.documentId && (
          <Link
            to={APP_ROUTES.sentence(projectId, sentence.documentId, sentence.sentenceId)}
            className="underline underline-offset-2"
            dir="auto"
          >
            {sentence.position
              ? t('{document}, sentence {n, number}', {
                  document: docName || t('Document'),
                  n: sentence.position,
                })
              : docName || t('Document')}
          </Link>
        )}
      </div>
      <div className={cn(COLUMNS, 'gap-x-4 gap-y-3')} dir={dir} data-line>
        <div className={LABELS} aria-hidden>
          <span className={ROW} />
          <span className={ROW}>{t('Correct')}</span>
          <span className={ROW}>{t('Model')}</span>
        </div>
        {sentence.words.map((w, i) => {
          const wrong = !w.correct;
          return (
            <div key={i} className="font-text" data-wrong={wrong ? '' : undefined}>
              <span className={cn(ROW, 'font-semibold')} dir="auto">
                {w.form}
                {wrong && <span className="sr-only"> {t('wrong')}</span>}
              </span>
              <span className={ROW}>
                <Value v={w.expected} />
              </span>
              <span
                className={cn(
                  ROW,
                  wrong
                    ? 'text-destructive underline decoration-dotted underline-offset-2'
                    : 'text-muted-foreground',
                )}
                data-differs={wrong ? '' : undefined}
              >
                <Value v={w.predicted} wrong={wrong} />
              </span>
            </div>
          );
        })}
      </div>
    </li>
  );
};

// One held-out sentence: its place in the list, its document (a link to the
// sentence there), and its words in columns, the correct analysis over the
// model's, labelled once (COLUMNS). Of a wrong word's model lines, the one
// that differs from the correct line is marked, the one mark on the grid.
const ReportSentence = ({ n, sentence, projectId, docName }) => {
  const dir = detectDirection(sentence.words.map((w) => w.form).join(' '));
  return (
    <li className="rounded-md border bg-card px-3 py-2 text-sm" data-sentence={n}>
      <div className="mb-1 flex items-baseline gap-2 text-xs">
        <span className="tabular-nums text-muted-foreground">{n}</span>
        {sentence.documentId && (
          <Link
            to={APP_ROUTES.sentence(projectId, sentence.documentId, sentence.sentenceId)}
            className="underline underline-offset-2"
            dir="auto"
          >
            {sentence.position
              ? t('{document}, sentence {n, number}', {
                  document: docName || t('Document'),
                  n: sentence.position,
                })
              : docName || t('Document')}
          </Link>
        )}
      </div>
      <div className={cn(COLUMNS, 'gap-x-4 gap-y-3')} dir={dir} data-line>
        <div className={LABELS} aria-hidden>
          <span className={ROW} />
          <span className={ROW}>{t('Correct')}</span>
          <span className={ROW} />
          <span className={ROW}>{t('Model')}</span>
          <span className={ROW} />
        </div>
        {sentence.words.map((w, i) => {
          const wrong = !w.correct;
          // Only the tier that differs from the correct one is marked: red,
          // dotted underline and words for a screen reader.
          const differs = (part) =>
            wrong && (!w.predicted || w.predicted[part] !== w.expected?.[part]);
          const model = (part) =>
            differs(part)
              ? 'text-destructive underline decoration-dotted underline-offset-2'
              : 'text-muted-foreground';
          return (
            <div key={i} className="font-text" data-wrong={wrong ? '' : undefined}>
              <span className={cn(ROW, 'font-semibold')} dir="auto">
                {w.form}
                {wrong && <span className="sr-only"> {t('wrong')}</span>}
              </span>
              <span className={ROW}>
                <Analysis a={w.expected} part="morphemes" />
              </span>
              <span className={cn(ROW, 'text-muted-foreground')}>
                <Analysis a={w.expected} part="glosses" />
              </span>
              {['morphemes', 'glosses'].map((part) => (
                <span
                  key={part}
                  className={cn(ROW, model(part))}
                  data-differs={differs(part) ? '' : undefined}
                  title={differs(part) ? t('Differs from the correct analysis') : undefined}
                >
                  <Analysis a={w.predicted} part={part} wrong={differs(part)} />
                  {differs(part) && (
                    <span className="sr-only"> ({t('Differs from the correct analysis')})</span>
                  )}
                </span>
              ))}
            </div>
          );
        })}
      </div>
    </li>
  );
};
