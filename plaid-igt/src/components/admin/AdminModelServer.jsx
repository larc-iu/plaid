import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { DataTable } from '@ui/components/shared/data-table';
import { EmptyState } from '@ui/components/shared/EmptyState.jsx';
import { Loading } from '@ui/components/shared/Loading.jsx';
import { LoadError } from '@ui/components/shared/LoadError.jsx';
import { discoverServices } from '@ui/lib/discoverServices.js';
import { dateTime } from '@ui/lib/formatTime.js';
import { listOf, t, tx } from '@ui/lib/i18n.js';
import {
  answersHost,
  controlService,
  controlServiceId,
  hostBusy,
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

// The model server as a whole, for whoever runs this instance: what trains,
// what waits, what ended lately, what is loaded. Read-only. A model server
// runs one control service on every IGT project it covers, which its status on
// each project names (before any status, the service says it answers `host`),
// so any project where it is live answers for the whole host. Another server live on other projects (a maintainer's
// own) is not asked: the page names the projects it serves. Nothing here
// names the service.

const TIMEOUT_MS = 30000;
// Asked again this often while something trains or waits and the page is in view.
const POLL_MS = 15000;
// The times gone by are drawn again this often, so they keep counting.
const TICK_MS = 60000;

// Every project, and each where its control service is live (the one its
// status names, else one that answers `host`), as `{project, serviceId,
// service}`, the service as discovery lists it.
const findServers = async (client) => {
  const projects = (await client.projects.list()) || [];
  const found = await Promise.all(
    projects.map((project) =>
      discoverServices(client, project.id).then(
        (services) =>
          controlService(services, controlServiceId(readTrainedModelsStatus(project.config))),
        () => null,
      ),
    ),
  );
  return {
    projects,
    live: projects
      .map((project, i) => ({ project, serviceId: found[i]?.serviceId, service: found[i] }))
      .filter((c) => c.service),
  };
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

export const AdminModelServer = ({ client }) => {
  // `loading`, `none` (no model server live), `outdated` (one live that
  // cannot answer this page), `failed` or `ready`.
  const [phase, setPhase] = useState('loading');
  const [host, setHost] = useState(null);
  const [error, setError] = useState(null);
  const [projects, setProjects] = useState(new Map());
  const [busy, setBusy] = useState(false);
  // The project and service last found live, asked again until it is not.
  const server = useRef(null);
  // The ids of every project where a model server was found live.
  const [liveIds, setLiveIds] = useState([]);

  const load = useCallback(
    async ({ again = false } = {}) => {
      setBusy(true);
      try {
        if (again || !server.current) {
          const found = await findServers(client);
          setProjects(new Map(found.projects.map((p) => [p.id, p])));
          setLiveIds(found.live.map((c) => c.project.id));
          // One that answers this page before one of older code.
          server.current = found.live.find((c) => answersHost(c.service)) || found.live[0] || null;
        }
        if (!server.current) {
          setHost(null);
          setPhase('none');
          return;
        }
        if (!answersHost(server.current.service)) {
          setHost(null);
          setPhase('outdated');
          return;
        }
        const { project, serviceId } = server.current;
        let answer;
        try {
          answer = await client.messages.requestService(
            project.id,
            serviceId,
            { action: 'host' },
            TIMEOUT_MS,
            undefined,
            undefined,
            { noOperation: true },
          );
        } catch (err) {
          // Gone from that project since: look for it again, once.
          if (err?.notLive && !again) {
            server.current = null;
            setBusy(false);
            return load({ again: true });
          }
          throw err;
        }
        setHost(readModelHost(answer));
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
    load({ again: true });
  }, [load]);

  // Back into view, ask again. While something trains or waits, now and then.
  const asking = phase === 'ready' && host && hostBusy(host);
  useEffect(() => {
    const ask = () => {
      if (document.visibilityState !== 'hidden') load();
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
    <Button variant="outline" size="sm" onClick={() => load({ again: true })} disabled={busy}>
      <RefreshCw className="h-4 w-4" /> {t('Refresh')}
    </Button>
  );

  if (phase === 'loading') return <Loading />;
  if (phase === 'failed')
    return (
      <LoadError onRetry={() => load({ again: true })}>
        {error || t('Failed to load the model server')}
      </LoadError>
    );
  if (phase === 'none') return <EmptyState title={notRunningLine()} action={refresh} />;
  if (phase === 'outdated')
    return (
      <EmptyState
        title={t('The model server needs an update to show its state here.')}
        action={refresh}
      />
    );

  const nameOf = (id) => projects.get(id)?.name || id;
  // Projects where a model server is live that this one does not serve.
  const elsewhere = liveIds.filter((id) => !host.projects.includes(id));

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
  const rowKey = (e) => e.runId || `${e.projectId}:${e.unitId}`;

  const cap = host.cap?.models
    ? t('Models loaded, at most {n, number} at once', { n: host.cap.models })
    : host.cap?.megabytes
      ? t('Models loaded, at most {n, number} MB of GPU memory', { n: host.cap.megabytes })
      : t('Models loaded');

  return (
    <div className="flex flex-col gap-6" data-testid="model-server">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex flex-col gap-1 text-sm">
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

      {elsewhere.length > 0 && (
        <p className="text-sm" data-elsewhere>
          {t(
            'This page shows the model server of {here}. Another model server serves {elsewhere}, and its trainings are not shown.',
            { here: listOf(host.projects.map(nameOf)), elsewhere: listOf(elsewhere.map(nameOf)) },
          )}
        </p>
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
