import { useCallback } from 'react';
import { Link } from 'react-router-dom';
import { DataTable } from '@ui/components/shared/data-table';
import { LoadError } from '@ui/components/shared/LoadError.jsx';
import { textIncludes } from '@ui/domain/collation.js';
import { timeAgo } from '@ui/lib/formatTime.js';
import { workerSeen } from '@ui/domain/jobs.js';
import { jobColumns } from '../projects/jobs/jobColumns.jsx';
import { jobsTabPath } from '../projects/jobs/jobText.js';
import { useJobsList } from '../projects/jobs/useJobsList.js';
import { t, msg } from '@ui/lib/i18n.js';

// Every project's assistant jobs in one list, newest first, and whether a
// job worker is running. A project shows only its own jobs, so which job the
// one worker holds and what waits behind it is invisible from inside any of
// them. A row leads to the job's own page, where it is read, stopped and
// undone. Read again every JOB_POLL_MS while a job is active.

// Whether a worker is asking for work (`worker` is `jobs.worker()`'s answer),
// and the model it runs. Core remembers the last one only since it started.
const workerLine = (worker) => {
  if (!worker) return null;
  if (workerSeen(worker)) return t('A job worker is running ({model}).', { model: worker.model });
  if (!worker.seenAt) return t('No job worker has asked for work since the server started.');
  return t('No job worker is running. The last one asked for work {when}.', {
    when: timeAgo(worker.seenAt),
  });
};

const tokens = (n) => (typeof n === 'number' ? t('{n, number} tokens', { n }) : null);

// What the running worker's last claim said it runs, each only when sent.
const SETTINGS = [
  [msg('Version'), (s) => s.version],
  [msg('Model key'), (s) => s.modelPool],
  [msg('Context window'), (s) => tokens(s.contextWindow)],
  [msg('Output limit'), (s) => tokens(s.maxOutputTokens)],
  [msg('Piece output limit'), (s) => tokens(s.pieceOutputTokens)],
  [msg('Reasoning effort'), (s) => s.reasoningEffort],
  [msg('Apps'), (s) => (Array.isArray(s.apps) ? s.apps.join(', ') : null)],
];

const workerSettings = (worker) =>
  worker && workerSeen(worker) && worker.settings
    ? SETTINGS.map(([label, read]) => [label, read(worker.settings)]).filter(([, v]) => v)
    : [];

export const AdminJobs = ({ client }) => {
  const read = useCallback(async () => {
    const [jobs, worker] = await Promise.all([client.admin.jobs(), client.jobs.worker()]);
    return { jobs, worker };
  }, [client]);
  const { answer, error, retry } = useJobsList(read);
  const { jobs = null, worker = null } = answer ?? {};

  // A job whose worker has gone silent says so beside its state.
  const { cell, state, instructions, documents, startedBy, createdAt, finishedAt } = jobColumns({
    projectOf: (j) => j.project,
    silent: true,
  });
  const columns = [
    state,
    {
      key: 'project',
      label: t('Project'),
      render: (j) => (
        <Link to={jobsTabPath(j.project)} dir="auto" className="hover:underline">
          {j.projectName}
        </Link>
      ),
      sort: (j) => (j.projectName || '').toLowerCase(),
    },
    instructions,
    documents,
    startedBy,
    {
      key: 'model',
      label: t('Model'),
      render: (j) => cell(j, j.model ?? ''),
      sort: (j) => j.model || '',
    },
    createdAt,
    finishedAt,
  ];

  if (error) return <LoadError onRetry={retry}>{t('Failed to list the jobs')}</LoadError>;

  const line = workerLine(worker);
  const settings = workerSettings(worker);
  return (
    <div>
      {line && (
        <div className="pb-3 text-sm text-muted-foreground">
          <p data-worker>{line}</p>
          {settings.length > 0 && (
            <p data-worker-settings className="flex flex-wrap gap-x-3 text-xs">
              {settings.map(([label, value]) => (
                <span key={label} data-fact>
                  {t(label)} {value}
                </span>
              ))}
            </p>
          )}
        </div>
      )}
      <DataTable
        id="admin-jobs"
        rows={jobs || []}
        loading={jobs === null}
        rowKey={(j) => j.id}
        columns={columns}
        defaultSort={{ key: 'createdAt', dir: 'desc' }}
        search={{
          placeholder: t('Search jobs…'),
          match: (j, q) =>
            textIncludes(j.projectName || '', q) ||
            textIncludes(j.instructions || '', q) ||
            textIncludes(j.startedByName || '', q),
        }}
        countLabel={(v) => t('{total} {n, plural, one {job} other {jobs}}', v)}
        empty={t('No jobs.')}
        noMatch={t('No jobs match.')}
      />
    </div>
  );
};
