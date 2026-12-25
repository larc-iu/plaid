import { Link } from 'react-router-dom';
import { formatNumber } from '@ui/lib/formatNumber.js';
import { fullTimestamp, timeAgo } from '@ui/lib/formatTime.js';
import { jobSilentText, jobStateText } from '@ui/domain/jobs.js';
import { t } from '@ui/lib/i18n.js';
import { jobPath } from './jobText.js';

/**
 * The columns a list of jobs is drawn from, by key: the project's Jobs tab
 * and Admin > Jobs each take theirs in their own order. `projectOf(job)` is
 * the project whose page of the job a row leads to. `silent` says beside its
 * state that a job's worker has gone silent. `cell(job, children)` makes a
 * cell of a column of the caller's own.
 */
export const jobColumns = ({ projectOf, silent = false }) => {
  // Each cell is the link, since an anchor cannot wrap a table row.
  const cell = (job, children) => (
    <Link to={jobPath(projectOf(job), job.id)} className="block">
      {children}
    </Link>
  );
  const when = (job, at) =>
    cell(job, at ? <span title={fullTimestamp(at)}>{timeAgo(at)}</span> : '');

  return {
    cell,
    state: {
      key: 'state',
      label: t('State'),
      // A job that stands undone says so beside its state, muted, as is a
      // worker gone silent.
      render: (j) => {
        const lapsed = silent && j.lapsed;
        return cell(
          j,
          <>
            {jobStateText(j.state) ?? j.state}
            {(lapsed || j.undone) && ' '}
            {lapsed && (
              <span data-silent className="text-muted-foreground">
                {jobSilentText(j)}
              </span>
            )}
            {j.undone && (
              <span data-undone className="text-muted-foreground">
                {t('Undone')}
              </span>
            )}
          </>,
        );
      },
      sort: (j) => jobStateText(j.state) ?? j.state,
    },
    instructions: {
      key: 'instructions',
      label: t('Instructions'),
      render: (j) => cell(j, <span className="line-clamp-1">{j.instructions}</span>),
      sort: (j) => j.instructions || '',
    },
    documents: {
      key: 'documents',
      label: t('Documents'),
      align: 'right',
      render: (j) => cell(j, formatNumber(j.documentCount)),
      sort: (j) => j.documentCount,
    },
    startedBy: {
      key: 'startedBy',
      label: t('Initiated by'),
      render: (j) => cell(j, j.startedByName),
      sort: (j) => j.startedByName,
    },
    // When the job joined the queue: a waiting job has not started (RPF-P5).
    createdAt: {
      key: 'createdAt',
      label: t('Initiated on'),
      render: (j) => when(j, j.createdAt),
      sort: (j) => j.createdAt,
    },
    finishedAt: {
      key: 'finishedAt',
      label: t('Ended'),
      render: (j) => when(j, j.finishedAt),
      sort: (j) => j.finishedAt,
    },
  };
};
