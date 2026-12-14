import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { DataTable } from '@ui/components/shared/data-table';
import { EmptyState } from '@ui/components/shared/EmptyState.jsx';
import { Loading } from '@ui/components/shared/Loading.jsx';
import { LoadError } from '@ui/components/shared/LoadError.jsx';
import { discoverServices } from '@ui/lib/discoverServices.js';
import { dateTime } from '@ui/lib/formatTime.js';
import { language, listOf, msg, t, tx } from '@ui/lib/i18n.js';
import { readInitialized } from '@/domain/igtConfig';
import {
  HOST_ACTIVITY,
  answersHost,
  controlServiceId,
  hostBusy,
  hostVersion,
  knownControlService,
  readModelHost,
  readTrainedModelsStatus,
} from '@/domain/trainedModels';
import {
  TASK_LABELS,
  elapsed,
  notRunningLine,
  resultLabel,
  triggerLabel,
  unitName,
} from '../projects/models/labels.js';
import { ProjectLink } from './ProjectLink';

// The model server as a whole, for whoever runs this instance: whether it
// runs, what its models answered and what went wrong since it started, its
// last training pass, what trains, waits, ended lately and is loaded.
// Read-only. A model server runs one control service on every IGT project it
// covers, which its status on each project names (before any status, the
// service says it answers `host`), so any one project where it is live answers
// for the whole server. Nothing here names the service.
//
// One project is asked, not every one: the project that answered last is
// remembered in this browser and asked again, and only the first look, or
// Refresh, looks through the projects, a few at a time, those with a status
// first, until one has the service.

const TIMEOUT_MS = 30000;
// Asked again this often while something trains or waits and the page is in view.
const POLL_MS = 15000;
// The times gone by are drawn again this often, so they keep counting.
const TICK_MS = 60000;
// How many projects are asked at once while looking for the server.
const CHUNK = 8;
// Where this browser remembers the project that answered.
const REMEMBERED = 'plaid.admin.modelServerProject';
// The manual's section on starting the model server.
const MANUAL = 'https://larc-iu.github.io/plaid/manual.html#_serving';

const remembered = () => {
  try {
    return localStorage.getItem(REMEMBERED);
  } catch {
    return null;
  }
};
const remember = (projectId) => {
  try {
    if (projectId) localStorage.setItem(REMEMBERED, projectId);
    else localStorage.removeItem(REMEMBERED);
  } catch {
    // Not kept: the next look goes through the projects again.
  }
};

// One project's control service as its discovery lists it, live or not, or null.
const lookAt = (client, project) =>
  discoverServices(client, project.id).then(
    (services) =>
      knownControlService(services, controlServiceId(readTrainedModelsStatus(project.config))),
    () => null,
  );

// A project and its control service, `{project, service}`: the first live one
// that answers this page, else the first live one, else one listed offline,
// else null. Projects with a status first, then the other IGT projects.
const lookThrough = async (client, projects) => {
  const status = projects.filter((p) => readTrainedModelsStatus(p.config));
  const rest = projects.filter(
    (p) => !readTrainedModelsStatus(p.config) && readInitialized(p.config),
  );
  const order = [...status, ...rest];
  let offline = null;
  for (let i = 0; i < order.length; i += CHUNK) {
    const chunk = order.slice(i, i + CHUNK);
    const found = (await Promise.all(chunk.map((p) => lookAt(client, p))))
      .map((service, k) => ({ project: chunk[k], service }))
      .filter((c) => c.service);
    const live = found.filter((c) => c.service.online !== false);
    const pick = live.find((c) => answersHost(c.service)) || live[0];
    if (pick) return pick;
    offline ??= found[0] || null;
  }
  return offline;
};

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

/** The tasks a request may be for, in the order of the Models tab. */
const REQUEST_TASKS = ['speech-to-text', 'translation', 'gloss'];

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

/** What went wrong with the server itself. */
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

// A request's time, which is seconds more often than minutes.
const requestTime = (ms) => {
  if (ms === null) return '';
  if (ms < 10000) return t('{s, number} s', { s: Math.round(ms / 100) / 10 });
  if (ms < 60000) return t('{s, number} s', { s: Math.round(ms / 1000) });
  const s = Math.round(ms / 1000);
  return t('{m, number} min {s, number} s', { m: Math.floor(s / 60), s: s % 60 });
};

// A titled box with label and value lines, beside the tables.
const Facts = ({ title, rows, testId }) => (
  <div className="rounded-md border" data-testid={testId}>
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
  </div>
);

export const AdminModelServer = ({ client }) => {
  // `loading`, `none` (no model server live), `outdated` (one live that
  // cannot answer this page), `failed` or `ready`.
  const [phase, setPhase] = useState('loading');
  const [host, setHost] = useState(null);
  // When the last answer came, and the version of the answer the server gives.
  const [answeredAt, setAnsweredAt] = useState(null);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState(null);
  const [projects, setProjects] = useState(new Map());
  const [busy, setBusy] = useState(false);
  // What the last answer said, kept while the page is open, for when the
  // server stops: when it answered and since when it ran.
  const last = useRef(null);

  // `look`: go through the projects even when one is remembered (Refresh).
  // `quiet`: an automatic ask, which never goes through the projects.
  const load = useCallback(
    async ({ look = false, quiet = false } = {}) => {
      setBusy(true);
      try {
        const listed = (await client.projects.list()) || [];
        const byId = new Map(listed.map((p) => [p.id, p]));
        setProjects(byId);
        const known = !look && byId.get(remembered());
        let found = null;
        if (known) {
          const service = await lookAt(client, known);
          found = service ? { project: known, service } : null;
        }
        if (!found) {
          if (quiet) return;
          found = await lookThrough(client, listed);
        }
        remember(found?.project.id);
        if (!found || found.service.online === false) {
          setHost(null);
          setPhase('none');
          return;
        }
        if (!answersHost(found.service)) {
          setHost(null);
          setPhase('outdated');
          return;
        }
        let answer;
        try {
          answer = await client.messages.requestService(
            found.project.id,
            found.service.serviceId,
            { action: 'host' },
            TIMEOUT_MS,
            undefined,
            undefined,
            { noOperation: true },
          );
        } catch (err) {
          // Gone since discovery: not running, until Refresh looks again.
          if (err?.notLive) {
            setHost(null);
            setPhase('none');
            return;
          }
          throw err;
        }
        const read = readModelHost(answer);
        const at = new Date().toISOString();
        last.current = { answeredAt: at, startedAt: read.startedAt };
        setHost(read);
        setAnsweredAt(at);
        setVersion(hostVersion(found.service));
        setError(null);
        setPhase('ready');
      } catch (err) {
        console.error('Error loading the model server:', err);
        setError(err?.message || null);
        setPhase('failed');
      } finally {
        setBusy(false);
      }
    },
    [client],
  );

  useEffect(() => {
    load();
  }, [load]);

  // Back into view, ask again. While something trains or waits, now and then.
  const asking = phase === 'ready' && host && (hostBusy(host) || host.passRunning);
  useEffect(() => {
    const ask = () => {
      if (document.visibilityState !== 'hidden') load({ quiet: true });
    };
    document.addEventListener('visibilitychange', ask);
    const timer = asking ? setInterval(ask, POLL_MS) : null;
    return () => {
      document.removeEventListener('visibilitychange', ask);
      if (timer) clearInterval(timer);
    };
  }, [load, asking]);

  // Redrawn every minute, so "Running since" and each training's time go on
  // counting while nothing is asked.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (phase !== 'ready') return undefined;
    const timer = setInterval(() => setTick((n) => n + 1), TICK_MS);
    return () => clearInterval(timer);
  }, [phase]);

  const refresh = (
    <Button variant="outline" size="sm" onClick={() => load({ look: true })} disabled={busy}>
      <RefreshCw className="h-4 w-4" /> {t('Refresh')}
    </Button>
  );

  if (phase === 'loading') return <Loading />;
  if (phase === 'failed')
    return (
      <LoadError onRetry={() => load({ look: true })}>
        {error || t('Failed to load the model server')}
      </LoadError>
    );
  if (phase === 'none')
    return (
      <EmptyState
        title={notRunningLine()}
        hint={
          <span className="flex flex-col gap-1" data-not-running>
            {last.current && (
              <span>
                {t('Last answered {time}.', { time: dateTime(last.current.answeredAt) })}{' '}
                {last.current.startedAt &&
                  t('It had been running since {time}.', {
                    time: dateTime(last.current.startedAt),
                  })}
              </span>
            )}
            <span>
              {tx('The <a>manual</a> says how to start it.', {
                a: (c) => (
                  <a className="underline" href={MANUAL} target="_blank" rel="noreferrer">
                    {c}
                  </a>
                ),
              })}
            </span>
          </span>
        }
        action={refresh}
      />
    );
  if (phase === 'outdated')
    return (
      <EmptyState
        title={t('The model server needs an update to show its state here.')}
        action={refresh}
      />
    );

  const full = version >= HOST_ACTIVITY;
  const nameOf = (id) => projects.get(id)?.name || id;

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
    label: t('Started by'),
    sort: triggerLabel,
    render: triggerLabel,
  };
  const when = {
    key: 'at',
    label: t('Time'),
    sort: (e) => sortTime(e.at),
    render: (e) => timeOf(e.at),
  };
  const rowKey = (e) => e.runId || `${e.projectId}:${e.unitId}`;
  // A request has no id of its own: its time, project, field and place in the list.
  const requestKey = (e) => `${e.at}:${e.projectId}:${e.unitId}:${e.index}`;
  const numbered = (rows) => rows.map((e, index) => ({ ...e, index }));

  const cap = host.cap?.models
    ? t('Models loaded, at most {n, number} at once', { n: host.cap.models })
    : host.cap?.megabytes
      ? t('Models loaded, at most {n, number} MB of GPU memory', { n: host.cap.megabytes })
      : t('Models loaded');

  const counts = REQUEST_TASKS.map(
    (code) => host.tasks.find((e) => e.task === code) || { task: code, requests: 0, failed: 0 },
  );
  const failures = numbered(
    host.tasks.flatMap((e) => e.failures).sort((a, b) => sortTime(b.at) - sortTime(a.at)),
  );
  const pass = host.lastPass;
  const passEnd = !pass
    ? ''
    : pass.finishedAt
      ? dateTime(pass.finishedAt)
      : host.passRunning
        ? t('Under way')
        : t('Stopped before it finished');
  const passTook = !pass
    ? ''
    : pass.finishedAt
      ? elapsed(pass.startedAt, Date.parse(pass.finishedAt))
      : host.passRunning
        ? elapsed(pass.startedAt)
        : '';
  const n = (v) => (v === null ? '' : new Intl.NumberFormat(language()).format(v));

  return (
    <div className="flex flex-col gap-6" data-testid="model-server">
      <div className="flex flex-wrap items-start gap-3">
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
          <p className="text-muted-foreground" data-answered>
            {t('Last answered {time}.', { time: dateTime(answeredAt) })}
          </p>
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
        <div className="ml-auto">{refresh}</div>
      </div>

      {full && host.held.length > 0 && (
        <div className="flex flex-col gap-1 text-sm" data-held>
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
              'Release their services on the <a>Services</a> tab, then restart this model server.',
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
        <>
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
            id="admin-model-request-failures"
            title={t('Recent failures')}
            rows={failures}
            rowKey={requestKey}
            showCount={false}
            empty={t('No request has failed.')}
            defaultSort={{ key: 'at', dir: 'desc' }}
            columns={[
              when,
              project,
              field,
              task,
              {
                key: 'reason',
                label: t('Reason'),
                sort: (e) => e.reason || '',
                render: (e) => e.reason || '',
              },
            ]}
          />

          <DataTable
            id="admin-model-requests"
            title={t('Recent requests')}
            rows={numbered(host.requests)}
            rowKey={requestKey}
            showCount={false}
            empty={t('No request since the server started.')}
            defaultSort={{ key: 'at', dir: 'desc' }}
            columns={[
              when,
              project,
              field,
              task,
              {
                key: 'requester',
                label: t('Asked by'),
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

          {pass ? (
            <Facts
              title={t('Last training pass')}
              testId="last-pass"
              rows={[
                [t('Started by'), PASS_KINDS[pass.kind] ? t(PASS_KINDS[pass.kind]) : ''],
                [t('Began'), dateTime(pass.startedAt)],
                [t('End'), passEnd],
                [t('Duration'), passTook],
                // Counted when it ends: none for a pass under way or stopped.
                ...(pass.finishedAt
                  ? [
                      [t('New model in use'), n(pass.trained)],
                      [t('No improvement'), n(pass.kept)],
                      [t('Failures'), n(pass.failed)],
                      [t('Fields not trained'), n(pass.skipped)],
                    ]
                  : []),
              ]}
            />
          ) : (
            <p className="text-sm text-muted-foreground" data-testid="last-pass">
              {t('No training pass is recorded.')}
            </p>
          )}
        </>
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
            label: t('Asked for'),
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

      {full && (
        <DataTable
          id="admin-model-problems"
          title={t('Problems since the server started')}
          rows={host.problems.map((e, index) => ({ ...e, index }))}
          rowKey={(e) => `${e.at}:${e.kind}:${e.index}`}
          showCount={false}
          empty={t('No problem since the server started.')}
          defaultSort={{ key: 'last', dir: 'desc' }}
          columns={[
            {
              key: 'last',
              label: t('Time'),
              sort: (e) => sortTime(e.lastAt),
              render: (e) => timeOf(e.lastAt),
            },
            {
              key: 'kind',
              label: t('Problem'),
              sort: (e) => t(PROBLEMS[e.kind]),
              render: (e) => t(PROBLEMS[e.kind]),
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
              sort: (e) => listOf(e.projectIds.map(nameOf)),
              render: (e) => listOf(e.projectIds.map(nameOf)),
            },
            {
              key: 'detail',
              label: t('Details'),
              className: 'font-mono text-xs text-muted-foreground',
              sort: (e) => e.detail || '',
              render: (e) => e.detail || '',
            },
          ]}
        />
      )}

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
