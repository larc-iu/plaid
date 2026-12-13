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
import {
  alignedGlosses,
  isTranslationReport,
  reportMixUps,
  reportSentences,
  reportTsv,
  translationSentences,
  translationTsv,
} from '@/domain/trainedModels';
import { notRunningLine, resultLabel, scoreName, scoreValue, triggerLabel } from './labels.js';
import { ScoresTable } from './ScoresTable.jsx';
import { RecipeSection } from './RecipeSection.jsx';
import { packLines } from './packLines.js';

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
 * Both come fifty at a time, with a Copy of every one as tab-separated text.
 *
 * `found` is `{unit, entry}` from the status, `entry` null for the model in
 * use when its training is older than the unit's history, or null for a run
 * the status no longer lists (the report may still answer). `server` is
 * `{live, request}`.
 */
export const TrainingPage = ({
  runId,
  found,
  server,
  projectId,
  documents,
  backHref,
  backLabel,
}) => {
  const entry = found?.entry ?? null;
  const date = dateTime(
    entry ? (entry.finishedAt ?? entry.startedAt) : found?.unit.model?.trainedAt,
  );
  const names = new Map((documents || []).map((d) => [d.id, d.name]));

  return (
    <div>
      <Link
        to={backHref}
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" /> {backLabel}
      </Link>
      <h3 className={TYPE.section}>{date ? t('Training of {date}', { date }) : t('Training')}</h3>
      {entry && <TrainingFacts entry={entry} />}
      <RecipeSection
        key={runId}
        runId={runId}
        recorded={entry ? entry.recipe : null}
        server={server}
        names={names}
      />
      {entry && !entry.report ? null : server.live === false ? (
        <p className="mt-6 text-sm text-muted-foreground" data-testid="server-down">
          {notRunningLine()}
        </p>
      ) : server.live === true ? (
        <Report
          key={runId}
          runId={runId}
          request={server.request}
          projectId={projectId}
          names={names}
          entry={entry}
          translation={found?.unit.task === 'translation'}
        />
      ) : null}
    </div>
  );
};

const TrainingFacts = ({ entry }) => {
  const when = entry.finishedAt ?? entry.startedAt;
  const result = resultLabel(entry);
  const why = triggerLabel(entry);
  return (
    <div className="mt-2 flex flex-col gap-1 text-sm" data-testid="training-facts">
      <p className="text-muted-foreground">
        <span title={fullTimestamp(when)}>{[result, why].filter(Boolean).join(' · ')}</span>
      </p>
      {entry.trainSentences !== null && entry.heldOutSentences !== null && (
        <p>
          {t(
            'Trained on {n, plural, one {# sentence} other {# sentences}}, scored on {held, plural, one {# held-out sentence} other {# held-out sentences}}.',
            { n: entry.trainSentences, held: entry.heldOutSentences },
          )}
        </p>
      )}
      <ScoresTable entry={entry.raw} incumbent={entry.incumbent?.raw} />
    </div>
  );
};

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

// `translation` says the run is a translation model's, when the status knows
// the run. A run it does not know shows as its report's `task` says.
const Report = ({ runId, request, projectId, names, entry, translation: known }) => {
  // No filter for a translation: the service gives every sentence anyway.
  const [wrongOnly, setWrongOnly] = useState(!known);
  // `{head, sentences, nextOffset}`: `head` is the counts and mix-ups every
  // page carries, from the latest page read. `sentences` are the pages' rows
  // as they came, read at render by the report's kind.
  const [state, setState] = useState(null);
  const [failed, setFailed] = useState(null);
  const [loading, setLoading] = useState(false);
  const [copying, setCopying] = useState(false);
  const asked = useRef(0);
  const [listRef, width] = useWidth();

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
          sentences: [
            ...(keep ? prev?.sentences || [] : []),
            ...(Array.isArray(page?.sentences) ? page.sentences : []),
          ],
          nextOffset: Number.isInteger(page?.nextOffset) ? page.nextOffset : null,
        }));
      } catch (err) {
        if (mine !== asked.current) return;
        // A first page that fails leaves no list, so the line stands alone.
        if (!keep) setState(null);
        setFailed(
          err?.notLive ? notRunningLine() : err?.message || t('Failed to read the report.'),
        );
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

  const docName = (id) => names.get(id) ?? '';

  // Every page of the list shown, then the clipboard.
  const copy = async () => {
    setCopying(true);
    const all = [];
    let translated = known;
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
        translated = translated || isTranslationReport(page);
        if (Array.isArray(page?.sentences)) all.push(...page.sentences);
        offset =
          Number.isInteger(page?.nextOffset) && page.nextOffset > offset ? page.nextOffset : null;
      }
    } catch (err) {
      // A refusal is the service's own sentence, never red.
      notifyInfo(err?.notLive ? notRunningLine() : err?.message || t('Failed to read the report.'));
      setCopying(false);
      return;
    }
    try {
      if (translated) {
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
  const translation = known || isTranslationReport(head);
  const sentences = translation
    ? translationSentences({ sentences: state.sentences })
    : reportSentences({ sentences: state.sentences });
  const mixUps = translation ? [] : reportMixUps(head);
  const held = Number.isInteger(head?.heldOutSentences) ? head.heldOutSentences : null;
  const wrong = Number.isInteger(head?.wrongSentences) ? head.wrongSentences : null;

  return (
    <div className="mt-6 flex flex-col gap-6">
      {!entry && <ReportScore head={head} />}
      {mixUps.length > 0 && (
        <section>
          <h4 className="mb-2 text-sm font-semibold">{t('Most frequent mix-ups')}</h4>
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-sm" data-testid="mix-ups">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="px-3 py-2 font-medium">{t('Checked')}</th>
                  <th className="px-3 py-2 font-medium">{t('Model')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('Words')}</th>
                </tr>
              </thead>
              <tbody>
                {mixUps.map((m, i) => (
                  <tr key={i} className="border-b last:border-b-0">
                    <td className="px-3 py-1.5 font-text">
                      <span className="block">
                        <Analysis a={m.expected} part="morphemes" />
                      </span>
                      <span className="block text-muted-foreground">
                        <Analysis a={m.expected} part="glosses" />
                      </span>
                    </td>
                    <td className="px-3 py-1.5 font-text">
                      <span className="block">
                        <Analysis a={m.predicted} part="morphemes" />
                      </span>
                      <span className="block text-muted-foreground">
                        <Analysis a={m.predicted} part="glosses" />
                      </span>
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{m.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <section>
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <h4 className="text-sm font-semibold">{t('Held-out sentences')}</h4>
          {!translation && (
            <SegmentedControl
              label={t('Held-out sentences')}
              value={wrongOnly ? 'wrong' : 'all'}
              onChange={(v) => setWrongOnly(v === 'wrong')}
              options={[
                { value: 'wrong', label: t('With a wrong word'), count: wrong ?? undefined },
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
            {t('Copy')}
          </Button>
        </div>
        {failed && <p className="mb-2 text-sm text-muted-foreground">{failed}</p>}
        {sentences.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {wrongOnly && !translation
              ? t('No sentence has a wrong word.')
              : t('No held-out sentences.')}
          </p>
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
          <ol ref={listRef} className="flex flex-col gap-3" data-testid="report-sentences">
            {sentences.map((s, i) => (
              <ReportSentence
                key={`${s.sentenceId ?? ''}:${i}`}
                n={i + 1}
                sentence={s}
                projectId={projectId}
                docName={docName(s.documentId)}
                width={width}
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

// Without the training's history entry, its scores from the report itself.
const ReportScore = ({ head }) => <ScoresTable entry={head} />;

// One held-out sentence of a translation report: its place in the list, its
// document and number there (a link to the sentence), then the sentence as
// the model read it, each word over its gloss where the two pair up, the
// checked translation, the model's and the sentence's chrF. No colour: a
// translation is not simply right or wrong.
const TranslationSentence = ({ n, sentence, projectId, docName }) => {
  const columns = alignedGlosses(sentence.source, sentence.glosses);
  const rows = [
    [t('Sentence'), columns ? <GlossedWords columns={columns} /> : sentence.source, 'source'],
    [t('Checked'), sentence.reference, 'reference'],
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
            {scoreName('chrf')} {scoreValue(sentence.chrf)}
          </span>
        )}
      </div>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5">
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

// A sentence's words, each over its gloss, in the gloss report's columns,
// wrapping in the sentence's own direction.
const GlossedWords = ({ columns }) => (
  <div
    className="flex flex-wrap gap-x-4 gap-y-1"
    dir={detectDirection(columns.map((c) => c.word).join(' '))}
    data-testid="glossed-words"
  >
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

// The width of the list, read again as it changes, for packing a sentence's
// words into lines. Null where the browser cannot say (one line then).
const useWidth = () => {
  const [width, setWidth] = useState(null);
  const ref = useCallback((el) => {
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
  }, []);
  return [ref, width];
};

// One held-out sentence: its place in the list, its document (a link to the
// sentence there), and its words in columns, the checked analysis over the
// model's, in lines that each start with the labels. A wrong word's model
// lines are red, the one mark on the grid.
const ReportSentence = ({ n, sentence, projectId, docName, width }) => {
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
            {docName || t('Document')}
          </Link>
        )}
      </div>
      <div className="flex flex-col gap-2" dir={dir}>
        {packLines(sentence.words, width).map((line, l) => (
          <div key={l} className="flex flex-wrap gap-x-4 gap-y-2" data-line>
            <div className="text-xs text-muted-foreground" aria-hidden>
              <span className={ROW} />
              <span className={ROW}>{t('Checked')}</span>
              <span className={ROW} />
              <span className={ROW}>{t('Model')}</span>
              <span className={ROW} />
            </div>
            {line.map((w, i) => {
              const wrong = !w.correct;
              const model = wrong ? 'text-destructive' : 'text-muted-foreground';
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
                  <span className={cn(ROW, model)}>
                    <Analysis a={w.predicted} part="morphemes" wrong={wrong} />
                  </span>
                  <span className={cn(ROW, model)}>
                    <Analysis a={w.predicted} part="glosses" wrong={wrong} />
                  </span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </li>
  );
};
