import { Link } from 'react-router-dom';
import { DataTable } from '@ui/components/shared/data-table.jsx';
import { dateTime, fullTimestamp } from '@ui/lib/formatTime.js';
import { t } from '@ui/lib/i18n.js';
import { resultLabel, triggerLabel } from './labels.js';

const when = (e) => e.finishedAt ?? e.startedAt;

/**
 * A unit's last trainings, newest first: when, on how many sentences, how
 * many held out, the score, what became of it and why it ran. A training with
 * a report opens its page from every cell of its row (`href(runId)`).
 */
export const TrainingsTable = ({ unit, scope, href }) => {
  // Each cell is the link, since an anchor cannot wrap a table row.
  const linked = (render) => (e) =>
    e.report ? (
      <Link to={href(e.runId)} className="block px-3 py-2 no-underline hover:underline">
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
      // With the time: two trainings on one day would read alike.
      render: linked((e) => <span title={fullTimestamp(when(e))}>{dateTime(when(e))}</span>),
    },
    {
      key: 'sentences',
      label: t('Sentences'),
      sort: (e) => e.trainSentences,
      align: 'right',
      className: 'p-0 tabular-nums',
      render: linked((e) => e.trainSentences?.toLocaleString() ?? ''),
    },
    {
      key: 'heldOut',
      label: t('Held out'),
      sort: (e) => e.heldOutSentences,
      align: 'right',
      className: 'p-0 tabular-nums',
      render: linked((e) => e.heldOutSentences?.toLocaleString() ?? ''),
    },
    {
      key: 'score',
      label: t('Score'),
      sort: (e) => e.score?.share,
      align: 'right',
      className: 'p-0 tabular-nums',
      render: linked((e) =>
        e.score ? t('{share, number, percent}', { share: e.score.share }) : '',
      ),
    },
    {
      key: 'result',
      label: t('Result'),
      sort: resultLabel,
      className: 'p-0',
      render: linked(resultLabel),
    },
    {
      key: 'reason',
      label: t('Reason'),
      sort: triggerLabel,
      className: 'p-0 text-muted-foreground',
      render: linked(triggerLabel),
    },
  ];
  return (
    <DataTable
      id="model-trainings"
      scope={scope}
      rows={unit.history}
      rowKey={(e) => e.runId}
      columns={columns}
      defaultSort={{ key: 'date', dir: 'desc' }}
      showCount={false}
    />
  );
};
