import { Link } from 'react-router-dom';
import { DataTable } from '@ui/components/shared/data-table.jsx';
import { fullTimestamp } from '@ui/lib/formatTime.js';
import { t, tc } from '@ui/lib/i18n.js';
import { SPEECH_TASK, scoreOf } from '@/domain/trainedModels';
import { resultLabel, scoreName, scoreValue, startedBy, trainingTime } from './labels.js';
import { formatNumber } from '@ui/lib/formatNumber.js';

const sentences = (n) => (n == null ? '' : formatNumber(n));

const when = (e) => e.finishedAt ?? e.startedAt;

// A failed training's score cell: it was never scored.
const noScore = () => <span className="text-muted-foreground">{t('No score')}</span>;

/**
 * A unit's last trainings, newest first: when, on how many sentences (a
 * speech-to-text unit's segments), how many tested on, the score at training,
 * what became of it and what started it. A gloss unit's score is its share of
 * words right, any other unit's its main score (`unit.mainScore`), under that
 * score's name. A training opens its page from every cell of its row
 * (`href(runId)`), and its date is drawn as a link. Putting a kept model in
 * use is on that page. A failed training's score says it has none. "Started
 * by" names the person who asked for it, or the nightly training.
 * `rows` are the unit's history, a training waiting or under way first.
 */
export const TrainingsTable = ({ unit, rows = unit.history, scope, href }) => {
  // Each cell is the link, since an anchor cannot wrap a table row. Only the
  // date's takes a Tab stop, so a row is one stop and not six.
  const linked =
    (render, { tabStop = false } = {}) =>
    (e) =>
      e.runId ? (
        <Link
          to={href(e.runId)}
          tabIndex={tabStop ? undefined : -1}
          className="block px-3 py-2 no-underline hover:underline"
        >
          {render(e)}
        </Link>
      ) : (
        <span className="block px-3 py-2">{render(e)}</span>
      );
  const columns = [
    {
      key: 'date',
      label: t('Date'),
      sort: when,
      className: 'p-0 whitespace-nowrap',
      // With the time: two trainings on one day would read alike, and with
      // the seconds where two share a minute (a failed one and the one asked
      // for right after it).
      render: linked(
        (e) => (
          <span title={fullTimestamp(when(e))} className="underline underline-offset-2">
            {trainingTime(e, unit.history)}
          </span>
        ),
        { tabStop: true },
      ),
    },
    {
      key: 'sentences',
      label: unit.task === SPEECH_TASK ? t('Segments') : t('Sentences'),
      sort: (e) => e.trainSentences,
      align: 'right',
      className: 'p-0 tabular-nums',
      render: linked((e) => sentences(e.trainSentences)),
    },
    {
      key: 'heldOut',
      label: t('Test'),
      sort: (e) => e.heldOutSentences,
      align: 'right',
      className: 'p-0 tabular-nums',
      render: linked((e) => sentences(e.heldOutSentences)),
    },
    unit.mainScore
      ? {
          key: 'score',
          // As scored when it trained: the card's line is on the test
          // sentences of now, which may since have changed.
          label: t('{score} at training', { score: scoreName(unit.mainScore) }),
          sort: (e) => scoreOf(e.raw, unit.mainScore)?.value,
          align: 'right',
          className: 'p-0 tabular-nums',
          render: linked((e) => {
            if (e.live) return '';
            if (e.outcome === 'failed') return noScore();
            const main = scoreOf(e.raw, unit.mainScore);
            return main ? scoreValue(main.value, main.key) : '';
          }),
        }
      : {
          key: 'score',
          label: t('Score at training'),
          sort: (e) => e.score?.share,
          align: 'right',
          className: 'p-0 tabular-nums',
          render: linked((e) =>
            e.outcome === 'failed'
              ? noScore()
              : e.score
                ? t('{share, number, percent}', { share: e.score.share })
                : '',
          ),
        },
    {
      key: 'result',
      label: t('Result'),
      sort: resultLabel,
      className: 'p-0',
      // An error's own line is on the training's page, and here on hover.
      render: linked((e) =>
        e.failureDetail ? <span title={e.failureDetail}>{resultLabel(e)}</span> : resultLabel(e),
      ),
    },
    {
      key: 'reason',
      label: tc('training', 'Initiated by'),
      sort: startedBy,
      className: 'p-0 text-muted-foreground',
      render: linked(startedBy),
    },
  ];
  return (
    <DataTable
      id="model-trainings"
      scope={scope}
      rows={rows}
      rowKey={(e) => e.runId}
      columns={columns}
      defaultSort={{ key: 'date', dir: 'desc' }}
      showCount={false}
    />
  );
};
