import { useCallback } from 'react';
import { DataTable } from '@ui/components/shared/data-table';
import { LoadError } from '@ui/components/shared/LoadError.jsx';
import { SectionHeader } from '@ui/components/shared/SectionHeader.jsx';
import { JOB_ACTIVE_POLL_MS } from '@ui/domain/jobs.js';
import { t } from '@ui/lib/i18n.js';
import { jobColumns } from './jobColumns.jsx';
import { useJobsList } from './useJobsList.js';

/**
 * The project's Jobs tab: every job of the project, newest first, each row a
 * link to the job's page. Read again every JOB_POLL_MS while one of them is
 * active, so a job's row moves as its worker does, and every
 * JOB_ACTIVE_POLL_MS while none is, as one can be started in the assistant's
 * panel beside the list. `actions` are the
 * Assistant button and the "⋯" menu with Start without the assistant, for a
 * writer, who is also told how a job is set up where an assistant can be
 * asked (`assistant`, `useAssistantAvailable`'s answer), and that none is
 * online where none is.
 */
const setUpLine = (assistant) =>
  assistant === true
    ? t('A job is set up by asking the assistant.')
    : assistant === false
      ? t('No assistant is online.')
      : null;

export const ProjectJobs = ({ projectId, client, actions = null, assistant = null }) => {
  const read = useCallback(
    async () => ({ jobs: await client.jobs.list(projectId) }),
    [client, projectId],
  );
  const { answer, error, retry } = useJobsList(read, { idleMs: JOB_ACTIVE_POLL_MS });
  const jobs = answer?.jobs ?? null;

  const { state, instructions, documents, startedBy, createdAt, finishedAt } = jobColumns({
    projectOf: () => projectId,
  });
  const columns = [state, instructions, documents, startedBy, createdAt, finishedAt];

  return (
    <div>
      <SectionHeader
        title={t('Jobs')}
        description={actions ? setUpLine(assistant) : null}
        actions={actions}
      />
      {error ? (
        <LoadError onRetry={retry}>{t('Failed to list the jobs')}</LoadError>
      ) : (
        <DataTable
          id="project-jobs"
          scope={projectId}
          rows={jobs || []}
          loading={jobs === null}
          rowKey={(j) => j.id}
          columns={columns}
          defaultSort={{ key: 'createdAt', dir: 'desc' }}
          countLabel={(v) => t('{total} {n, plural, one {job} other {jobs}}', v)}
          empty={t('No jobs.')}
        />
      )}
    </div>
  );
};
