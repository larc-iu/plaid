import { Link } from 'react-router-dom';
import { Button } from '@ui/components/ui/button';
import { DataTable } from '@ui/components/shared/data-table';
import { TALL_LIST_PAGE_SIZE } from '@ui/hooks/usePagedList.js';
import { dateTime, dateTimeSeconds } from '@ui/lib/formatTime.js';
import { listOf, msg, t, tx } from '@ui/lib/i18n.js';
import { HOST_ACTIVITY } from '@/domain/trainedModels';
import {
  TASK_LABELS,
  elapsed,
  resultLabel,
  triggerLabel,
  unitName,
} from '../projects/models/labels.js';
import { ProjectLink } from './ProjectLink';
import { passState, sectionId } from './modelServerHealth.js';
import { formatNumber } from '@ui/lib/formatNumber.js';

// One model server as the Model server tab shows it, from its `host` answer:
// since when it runs, its problems, its last training pass, the requests its
// models answered, what trains, waits, ended lately and is loaded. Read-only.

// A commit as the Server tab gives the build's: its first nine characters, the
// whole on hover. A package version as it is.
const CommitText = ({ version }) =>
  /^[0-9a-f]{40}$/.test(version) ? (
    <span title={version} className="font-mono">
      {version.slice(0, 9)}
    </span>
  ) : (
    version
  );

const taskLabel = (e) => (TASK_LABELS[e.task] ? t(TASK_LABELS[e.task]) : '');
const fieldLabel = (e) =>
  (e.task ? unitName({ task: e.task, name: e.fieldName }) : e.fieldName) || '';
const timeOf = (iso) => (iso ? dateTime(iso) : '');
const sortTime = (iso) => (iso ? Date.parse(iso) : null);
const n = (v) => (v === null ? '' : formatNumber(v));

/** The tasks a request may be for, in the order of the Models tab. */
const REQUEST_TASKS = ['speech-to-text', 'translation', 'gloss', 'tag'];

/** How a request ended. */
const REQUEST_RESULTS = {
  done: msg('Done'),
  failed: msg('Failed'),
  stopped: msg('Stopped'),
  gone: msg('Not delivered'),
};

/** How a training pass was started. */
const PASS_KINDS = {
  nightly: msg('Nightly pass'),
  asked: msg('Train now'),
  now: msg('Command line'),
};

/** What went wrong with the server itself. A kind without words is null. */
const PROBLEMS = {
  plugin: msg('A plug-in could not load'),
  'not-offered': msg('A model could not be offered'),
  refused: msg('Refused by Plaid'),
  disconnected: msg('Lost the connection to Plaid'),
  reconnected: msg('Connected to Plaid again'),
  'cannot-connect': msg('Could not connect to Plaid'),
  ended: msg('Plaid ended the connection'),
  'no-projects': msg('Could not read the projects'),
  'check-failed': msg('Error while checking the projects'),
  'pass-ended': msg('A training pass ended early'),
  'not-published': msg('Could not update a Models tab'),
};

const problemLabel = (e) =>
  e.kind === 'plugin' && e.plugin
    ? t('The plug-in {plugin} could not load', { plugin: e.plugin })
    : PROBLEMS[e.kind]
      ? t(PROBLEMS[e.kind])
      : t('Something went wrong');

// A request's time, which is seconds more often than minutes.
const requestTime = (ms) => {
  if (ms === null) return '';
  if (ms < 100) return t('{ms, number} ms', { ms });
  if (ms < 10000) return t('{s, number} s', { s: Math.round(ms / 100) / 10 });
  if (ms < 60000) return t('{s, number} s', { s: Math.round(ms / 1000) });
  const s = Math.round(ms / 1000);
  return t('{m, number} min {s, number} s', { m: Math.floor(s / 60), s: s % 60 });
};

const PASS_STATES = {
  running: msg('Under way'),
  finished: msg('Finished'),
  failed: msg('Failed'),
  stopped: msg('Stopped before it finished'),
};

// A titled box with label and value lines, beside the tables.
const Facts = ({ title, rows, testId, id, note }) => (
  <div className="scroll-mt-20 rounded-md border" data-testid={testId} id={id}>
    <div className="border-b px-3 py-2">
      <h3 className="text-sm font-semibold">{title}</h3>
    </div>
    <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1 px-3 py-2 text-sm">
      {rows
        .filter(([, value]) => value !== '')
        .map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="tabular-nums">{value}</dd>
          </div>
        ))}
    </dl>
    {note && (
      <p className="border-t px-3 py-2 text-sm text-muted-foreground" data-note>
        {note}
      </p>
    )}
  </div>
);

export const ModelServerView = ({ index, host, version, projects, failedOnly, onFailedOnly }) => {
  const full = version >= HOST_ACTIVITY;
  const nameOf = (id) => projects.get(id)?.name || id;
  // A problem's projects, the ones it names and how many more it had.
  const projectsOf = (e) => {
    const more = (e.projectCount ?? 0) - e.projectIds.length;
    const names = e.projectIds.map(nameOf);
    return listOf(more > 0 ? [...names, t('{n, number} more', { n: more })] : names);
  };

  const projectCell = (e) => {
    const project = projects.get(e.projectId);
    return project ? (
      <ProjectLink project={project} className="hover:underline">
        {project.name}
      </ProjectLink>
    ) : (
      <span className="font-mono text-xs">{e.projectId}</span>
    );
  };
  const projectSort = (e) => projects.get(e.projectId)?.name || e.projectId;

  const project = { key: 'project', label: t('Project'), sort: projectSort, render: projectCell };
  const field = { key: 'field', label: t('Field'), sort: fieldLabel, render: fieldLabel };
  const task = { key: 'task', label: t('Task'), sort: taskLabel, render: taskLabel };
  const plugin = {
    key: 'plugin',
    label: t('Plug-in'),
    sort: (e) => e.plugin || '',
    className: 'font-mono text-xs',
    render: (e) => e.plugin || '',
  };
  const startedBy = {
    key: 'startedBy',
    label: t('Initiated by'),
    sort: triggerLabel,
    render: triggerLabel,
  };
  const rowKey = (e) => e.runId || `${e.projectId}:${e.unitId}`;

  const cap = host.cap?.models
    ? t('Models loaded, at most {n, number} at once', { n: host.cap.models })
    : host.cap?.megabytes
      ? t('Models loaded, at most {n, number} MB of GPU memory', { n: host.cap.megabytes })
      : t('Models loaded');

  const counts = REQUEST_TASKS.map(
    (code) => host.tasks.find((e) => e.task === code) || { task: code, requests: 0, failed: 0 },
  );
  const requests = host.requests
    .map((e, i) => ({ ...e, key: e.id ?? `i${i}` }))
    .filter((e) => !failedOnly || e.result === 'failed');
  const pass = host.lastPass;
  const state = passState(host);
  const passTook = !pass
    ? ''
    : pass.finishedAt
      ? elapsed(pass.startedAt, Date.parse(pass.finishedAt))
      : host.passRunning
        ? elapsed(pass.startedAt)
        : '';

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1 text-sm" data-health>
        {host.startedAt && (
          <p>
            {t('Running since {time} ({elapsed}).', {
              time: dateTime(host.startedAt),
              elapsed: elapsed(host.startedAt),
            })}
          </p>
        )}
        {host.code.version && (
          <p className="text-muted-foreground">
            {host.code.changed
              ? tx('Code <v>{version}</v>, with local changes', {
                  version: host.code.version,
                  v: () => <CommitText version={host.code.version} />,
                })
              : tx('Code <v>{version}</v>', {
                  version: host.code.version,
                  v: () => <CommitText version={host.code.version} />,
                })}
          </p>
        )}
        <p data-covers>
          {t('Covers {n, plural, one {# project} other {# projects}}.', {
            n: host.projects.length,
          })}
        </p>
        {host.gpu && (
          <p data-gpu>
            {t('GPU memory: {used, number} of {total, number} MB in use.', {
              used: host.gpu.usedMb,
              total: host.gpu.totalMb,
            })}
          </p>
        )}
      </div>

      {full && host.held.length > 0 && (
        <div
          className="flex scroll-mt-20 flex-col gap-1 text-sm"
          data-held
          id={sectionId(index, 'held')}
        >
          <p>
            {t("Held by another account's model server: {projects}.", {
              projects: listOf(
                host.held.map((h) =>
                  h.holder
                    ? t('{project} ({holder})', { project: nameOf(h.projectId), holder: h.holder })
                    : nameOf(h.projectId),
                ),
              ),
            })}
          </p>
          <p>
            {tx(
              'To serve them here, stop that server, release them on the <a>Services</a> tab, then restart this one.',
              {
                a: (c) => (
                  <Link className="underline" to="/admin?tab=services">
                    {c}
                  </Link>
                ),
              },
            )}
          </p>
        </div>
      )}

      {!full && (
        <p className="text-sm text-muted-foreground" data-older>
          {t(
            'The model server needs an update to show its requests, problems and training passes here.',
          )}
        </p>
      )}

      {full && (
        <div id={sectionId(index, 'problems')} className="flex scroll-mt-20 flex-col gap-1">
          <DataTable
            id="admin-model-problems"
            title={t('Problems since the server started')}
            rows={host.problems.map((e, i) => ({ ...e, i }))}
            rowKey={(e) => `${e.kind}:${e.plugin}:${e.i}`}
            showCount={false}
            empty={t('No problem since the server started.')}
            defaultSort={{ key: 'last', dir: 'desc' }}
            columns={[
              {
                key: 'kind',
                label: t('Problem'),
                sort: problemLabel,
                render: (e) => (
                  <>
                    {problemLabel(e)}
                    {e.overAt && (
                      <span className="block text-xs text-muted-foreground" data-over>
                        {t('Over since {time}', { time: timeOf(e.overAt) })}
                      </span>
                    )}
                  </>
                ),
              },
              {
                key: 'first',
                label: t('First seen'),
                sort: (e) => sortTime(e.at),
                render: (e) => timeOf(e.at),
              },
              {
                key: 'last',
                label: t('Last seen'),
                sort: (e) => sortTime(e.lastAt),
                render: (e) => timeOf(e.lastAt),
              },
              {
                key: 'count',
                label: t('Count'),
                align: 'right',
                className: 'tabular-nums',
                sort: (e) => e.count,
                render: (e) => n(e.count),
              },
              {
                key: 'projects',
                label: t('Projects'),
                sort: projectsOf,
                render: projectsOf,
              },
            ]}
          />
          {host.problems.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {t("The server's log says more about each.")}
            </p>
          )}
        </div>
      )}

      {full &&
        (pass ? (
          <Facts
            title={t('Last training pass')}
            testId="last-pass"
            id={sectionId(index, 'pass')}
            note={
              state === 'failed'
                ? t(
                    'The cause is in the model server’s log for a Train now, and in the output of the nightly training for the others.',
                  )
                : state === 'finished' && pass.failed
                  ? t('Recent trainings gives each failure’s cause.')
                  : null
            }
            rows={[
              [t('Initiated by'), PASS_KINDS[pass.kind] ? t(PASS_KINDS[pass.kind]) : ''],
              [t('State'), t(PASS_STATES[state])],
              [t('Began'), dateTime(pass.startedAt)],
              [t('End'), timeOf(pass.finishedAt)],
              [t('Duration'), passTook],
              // Counted when it ends: none for a pass under way or killed.
              ...(pass.finishedAt
                ? [
                    [t('New model in use'), n(pass.trained)],
                    [t('No improvement'), n(pass.kept)],
                    [t('Failures'), n(pass.failed)],
                    [t('Fields not trained'), n(pass.skipped)],
                    [t('Projects that failed'), pass.projectsFailed ? n(pass.projectsFailed) : ''],
                  ]
                : []),
            ]}
          />
        ) : (
          <p
            className="scroll-mt-20 text-sm text-muted-foreground"
            data-testid="last-pass"
            id={sectionId(index, 'pass')}
          >
            {t('No training pass is recorded.')}
          </p>
        ))}

      {full && (
        <div id={sectionId(index, 'requests')} className="flex scroll-mt-20 flex-col gap-6">
          <DataTable
            id="admin-model-request-counts"
            title={t('Requests since the server started')}
            rows={counts}
            rowKey={(e) => e.task}
            showCount={false}
            columns={[
              task,
              {
                key: 'requests',
                label: t('Requests'),
                align: 'right',
                className: 'tabular-nums',
                sort: (e) => e.requests,
                render: (e) => n(e.requests),
              },
              {
                key: 'failed',
                label: t('Failures'),
                align: 'right',
                className: 'tabular-nums',
                sort: (e) => e.failed,
                render: (e) => n(e.failed),
              },
            ]}
          />

          <DataTable
            id="admin-model-requests"
            title={t('Recent requests')}
            rows={requests}
            rowKey={(e) => e.key}
            showCount={false}
            pageSize={TALL_LIST_PAGE_SIZE}
            empty={
              failedOnly ? t('No request has failed.') : t('No request since the server started.')
            }
            defaultSort={{ key: 'at', dir: 'desc' }}
            actions={
              <Button
                variant={failedOnly ? 'secondary' : 'outline'}
                size="sm"
                aria-pressed={failedOnly}
                onClick={() => onFailedOnly(!failedOnly)}
              >
                {t('Failed only')}
              </Button>
            }
            columns={[
              {
                key: 'at',
                label: t('Time'),
                // In the order they came, which the time to the second may not tell.
                sort: (e) => e.id ?? sortTime(e.at),
                render: (e) => (e.at ? dateTimeSeconds(e.at) : ''),
              },
              project,
              field,
              task,
              {
                key: 'requester',
                label: t('Initiated by'),
                sort: (e) => e.requester || '',
                render: (e) => e.requester || '',
              },
              {
                key: 'took',
                label: t('Duration'),
                align: 'right',
                className: 'tabular-nums',
                sort: (e) => e.ms,
                render: (e) => requestTime(e.ms),
              },
              {
                key: 'result',
                label: t('Result'),
                sort: (e) => (REQUEST_RESULTS[e.result] ? t(REQUEST_RESULTS[e.result]) : ''),
                render: (e) => (
                  <>
                    {REQUEST_RESULTS[e.result] ? t(REQUEST_RESULTS[e.result]) : ''}
                    {e.reason && (
                      <span className="block text-xs text-muted-foreground">{e.reason}</span>
                    )}
                  </>
                ),
              },
            ]}
          />
        </div>
      )}

      <DataTable
        id="admin-model-training"
        title={t('Training now')}
        rows={host.training}
        rowKey={rowKey}
        showCount={false}
        empty={t('Nothing is training.')}
        defaultSort={{ key: 'since', dir: 'asc' }}
        columns={[
          project,
          field,
          task,
          plugin,
          {
            key: 'since',
            label: t('Since'),
            sort: (e) => sortTime(e.startedAt),
            render: (e) =>
              e.startedAt
                ? t('{time} ({elapsed})', {
                    time: dateTime(e.startedAt),
                    elapsed: elapsed(e.startedAt),
                  })
                : '',
          },
          startedBy,
        ]}
      />

      <DataTable
        id="admin-model-waiting"
        title={t('Waiting')}
        rows={host.waiting}
        rowKey={rowKey}
        showCount={false}
        empty={t('Nothing is waiting.')}
        defaultSort={{ key: 'asked', dir: 'asc' }}
        columns={[
          project,
          field,
          task,
          {
            key: 'asked',
            label: t('Initiated on'),
            sort: (e) => sortTime(e.askedAt),
            render: (e) => timeOf(e.askedAt),
          },
          startedBy,
        ]}
      />

      <DataTable
        id="admin-model-recent"
        title={t('Recent trainings')}
        rows={host.recent}
        rowKey={rowKey}
        showCount={false}
        empty={t('No training has ended.')}
        defaultSort={{ key: 'ended', dir: 'desc' }}
        columns={[
          project,
          field,
          task,
          {
            key: 'result',
            label: t('Result'),
            sort: resultLabel,
            render: resultLabel,
          },
          {
            key: 'ended',
            label: t('End'),
            sort: (e) => sortTime(e.finishedAt),
            render: (e) => timeOf(e.finishedAt),
          },
          {
            key: 'took',
            label: t('Duration'),
            sort: (e) =>
              e.startedAt && e.finishedAt
                ? Date.parse(e.finishedAt) - Date.parse(e.startedAt)
                : null,
            render: (e) =>
              e.startedAt && e.finishedAt ? elapsed(e.startedAt, Date.parse(e.finishedAt)) : '',
          },
          startedBy,
        ]}
      />

      <DataTable
        id="admin-model-loaded"
        title={cap}
        rows={host.loaded}
        rowKey={rowKey}
        showCount={false}
        empty={t('No model is loaded.')}
        columns={[
          project,
          field,
          task,
          plugin,
          {
            key: 'memory',
            label: t('Memory'),
            align: 'right',
            className: 'tabular-nums',
            sort: (e) => e.megabytes,
            render: (e) => (e.megabytes ? t('{n, number} MB', { n: e.megabytes }) : ''),
          },
        ]}
      />
    </div>
  );
};
