import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { EmptyState } from '@ui/components/shared/EmptyState.jsx';
import { Loading } from '@ui/components/shared/Loading.jsx';
import { LoadError } from '@ui/components/shared/LoadError.jsx';
import { discoverServices } from '@ui/lib/discoverServices.js';
import { dateTime } from '@ui/lib/formatTime.js';
import { compareNames } from '@ui/domain/collation.js';
import { t, tx } from '@ui/lib/i18n.js';
import {
  answersHost,
  controlServiceId,
  hostBusy,
  hostVersion,
  readModelHost,
  readTrainedModelsStatus,
} from '@/domain/trainedModels';
import { notRunningLine } from '../projects/models/labels.js';
import { ModelServerView } from './ModelServerView';
import { passFailures, passState, recentProblems, sectionId } from './modelServerHealth.js';

// Every model server that runs for this instance, one after the other, the
// signed-in admin's own first, under one status line that says at a glance
// whether each runs and what is wrong. Read-only.
//
// A model server runs one control service on every IGT project it covers,
// which its status on each project names (before any status, the service
// says it answers `host`). The servers are found as the Services tab finds
// its list: every project's services, once on opening, on Refresh, and on
// coming back to the page, never on a timer. The online control services
// are grouped by the account that runs them, and each such server is asked
// once, on one of its projects. An offline registration says only when a
// server was last seen.

const TIMEOUT_MS = 30000;
// Asked again this often while something trains or waits and the page is in view.
const POLL_MS = 15000;
// The times gone by are drawn again this often, so they keep counting.
const TICK_MS = 60000;
// The manual's section on starting the model server.
const MANUAL = 'https://larc-iu.github.io/plaid/manual.html#_serving';

// Whether a service is the model server's control service on its project.
const isControl = (service, project) =>
  answersHost(service) ||
  (!!service.serviceId &&
    service.serviceId === controlServiceId(readTrainedModelsStatus(project.config)));

// Every project's services as discovery lists them, each with its project.
const everyService = async (client, projects) =>
  (
    await Promise.all(
      projects.map((p) =>
        discoverServices(client, p.id).then(
          (services) => (services || []).map((s) => ({ ...s, project: p })),
          () => [],
        ),
      ),
    )
  ).flat();

// The model servers online, one per account that runs one, the caller's own
// first: `{key, name, mine, service, project}`, with the control service and
// project to ask, one that answers `host` where there is one.
const serversOf = (services) => {
  const byAccount = new Map();
  services
    .filter((s) => s.online && isControl(s, s.project))
    .forEach((s) => {
      const key = s.claimedBy || s.runnerName || '';
      if (!byAccount.has(key)) byAccount.set(key, []);
      byAccount.get(key).push(s);
    });
  return [...byAccount.entries()]
    .map(([key, list]) => {
      const sorted = [...list].sort((a, b) => compareNames(a.project.name, b.project.name));
      const ask = sorted.find(answersHost) || sorted[0];
      return {
        key,
        name: ask.runnerName || ask.claimedByName || ask.claimedBy || '',
        mine: list.some((s) => s.runByYou === true),
        service: ask,
        project: ask.project,
      };
    })
    .sort((a, b) => (a.mine !== b.mine ? (a.mine ? -1 : 1) : compareNames(a.name, b.name)));
};

// When each account's model server was last seen, from the offline
// registrations: `{key, name, mine, at}`, the caller's own first, then the
// newest.
const seenOf = (services) => {
  const byAccount = new Map();
  services
    .filter((s) => !s.online && s.seen !== false && s.lastSeenAt && isControl(s, s.project))
    .forEach((s) => {
      const key = s.claimedBy || s.claimedByName || '';
      const was = byAccount.get(key);
      if (!was || s.lastSeenAt > was.at)
        byAccount.set(key, {
          key,
          name: s.claimedByName || s.claimedBy || '',
          mine: s.claimedByYou === true,
          at: s.lastSeenAt,
        });
    });
  return [...byAccount.values()].sort((a, b) =>
    a.mine !== b.mine ? (a.mine ? -1 : 1) : b.at.localeCompare(a.at),
  );
};

// One server asked: `{state, host}`, `state` one of `ready`, `outdated`
// (answers no `host`), `gone` (stopped since it was found) or `failed`.
const ask = async (client, server) => {
  if (!answersHost(server.service)) return { state: 'outdated', host: null };
  try {
    const answer = await client.messages.requestService(
      server.project.id,
      server.service.serviceId,
      { action: 'host' },
      TIMEOUT_MS,
      undefined,
      undefined,
      { noOperation: true },
    );
    return { state: 'ready', host: readModelHost(answer) };
  } catch (err) {
    if (err?.notLive) return { state: 'gone', host: null };
    console.error('Error asking a model server:', err);
    return { state: 'failed', host: null, error: err?.message || null };
  }
};

// Scroll to a section of a server's view: an action on this page, not a link
// to another, so a button (the address is the router's).
const Jump = ({ to, onJump, children }) => (
  <button
    type="button"
    className="underline"
    onClick={() => {
      onJump?.();
      document.getElementById(to)?.scrollIntoView({ block: 'start' });
    }}
  >
    {children}
  </button>
);

// One server's line: whose it is, whether it runs, and what to look at in
// the last hour, the last pass, and the projects another account holds.
const StatusLine = ({ server, index, now, onFailedOnly }) => {
  const { host } = server;
  const wrong = [];
  if (server.state === 'ready') {
    if (host.failedLastHour)
      wrong.push(
        <Jump key="requests" to={sectionId(index, 'requests')} onJump={onFailedOnly}>
          {t('{n, plural, one {# request failed} other {# requests failed}} in the last hour.', {
            n: host.failedLastHour,
          })}
        </Jump>,
      );
    const pass = passState(host);
    const failures = passFailures(host);
    if (pass === 'failed' || pass === 'stopped' || failures)
      wrong.push(
        <Jump key="pass" to={sectionId(index, 'pass')}>
          {pass === 'failed'
            ? t('The last training pass failed.')
            : pass === 'stopped'
              ? t('The last training pass stopped before it finished.')
              : t(
                  '{n, plural, one {# training failed} other {# trainings failed}} in the last pass.',
                  { n: failures },
                )}
        </Jump>,
      );
    const problems = recentProblems(host, now).length;
    if (problems)
      wrong.push(
        <Jump key="problems" to={sectionId(index, 'problems')}>
          {t('{n, plural, one {# problem} other {# problems}} in the last hour.', { n: problems })}
        </Jump>,
      );
    if (host.held.length)
      wrong.push(
        <Jump key="held" to={sectionId(index, 'held')}>
          {t(
            "{n, plural, one {# project is held} other {# projects are held}} by another account's model server.",
            { n: host.held.length },
          )}
        </Jump>,
      );
  }
  const said = {
    ready: wrong.length ? t('Running.') : t('Running. Nothing is wrong.'),
    outdated: t('Running. It needs an update to show its state here.'),
    gone: t('Stopped answering. Refresh to look again.'),
    failed: t('Running, but it did not answer.'),
  }[server.state];
  return (
    <p data-status-line data-wrong={wrong.length > 0 || undefined}>
      {tx('<b>Run by {name}</b>: {state}', {
        name: server.name,
        state: said,
        b: (c) => <span className="font-semibold">{c}</span>,
      })}
      {wrong.map((w) => (
        <span key={w.key}> {w}</span>
      ))}
    </p>
  );
};

// When another account's server runs and none of the caller's does.
const OwnNotRunning = ({ seen }) => (
  <p data-status-line data-own-down>
    <span className="font-semibold">{t('Your model server is not running.')}</span>
    {seen && <> {t('It was last seen {time}.', { time: dateTime(seen.at) })}</>}
  </p>
);

export const AdminModelServer = ({ client }) => {
  // `loading`, `failed` (the projects could not be read) or `ready`.
  const [phase, setPhase] = useState('loading');
  const [error, setError] = useState(null);
  const [projects, setProjects] = useState(new Map());
  // The servers online, each with its answer: `{...server, state, host, version}`.
  const [servers, setServers] = useState([]);
  const [seen, setSeen] = useState([]);
  const [busy, setBusy] = useState(false);
  // The servers whose requests show the failed ones only, by key.
  const [failedOnly, setFailedOnly] = useState(() => new Set());
  // The time the status line's hour ends at: when the last answer came, then
  // every minute.
  const [now, setNow] = useState(() => Date.now());
  const current = useRef([]);

  // Look for every server, then ask each.
  const look = useCallback(async () => {
    setBusy(true);
    try {
      const listed = (await client.projects.list()) || [];
      setProjects(new Map(listed.map((p) => [p.id, p])));
      const services = await everyService(client, listed);
      const found = serversOf(services);
      const asked = await Promise.all(
        found.map(async (s) => ({
          ...s,
          version: hostVersion(s.service),
          ...(await ask(client, s)),
        })),
      );
      current.current = asked;
      setServers(asked);
      setNow(Date.now());
      setSeen(seenOf(services));
      setError(null);
      setPhase('ready');
    } catch (err) {
      console.error('Error loading the model servers:', err);
      setError(err?.message || null);
      setPhase('failed');
    } finally {
      setBusy(false);
    }
  }, [client]);

  // Ask the servers found again, without looking for others.
  const askAgain = useCallback(async () => {
    const asked = await Promise.all(
      current.current.map(async (s) =>
        s.state === 'ready' ? { ...s, ...(await ask(client, s)) } : s,
      ),
    );
    current.current = asked;
    setServers(asked);
    setNow(Date.now());
  }, [client]);

  useEffect(() => {
    look();
  }, [look]);

  // Back into view, look again. While something trains or waits, ask the
  // servers found now and then.
  const asking = servers.some(
    (s) => s.state === 'ready' && (hostBusy(s.host) || s.host.passRunning),
  );
  useEffect(() => {
    const back = () => {
      if (document.visibilityState !== 'hidden') look();
    };
    document.addEventListener('visibilitychange', back);
    const timer = asking
      ? setInterval(() => {
          if (document.visibilityState !== 'hidden') askAgain();
        }, POLL_MS)
      : null;
    return () => {
      document.removeEventListener('visibilitychange', back);
      if (timer) clearInterval(timer);
    };
  }, [look, askAgain, asking]);

  // Redrawn every minute, so "Running since" and each training's time go on
  // counting while nothing is asked, and the status line's hour moves on.
  useEffect(() => {
    if (phase !== 'ready') return undefined;
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [phase]);

  const refresh = (
    <Button variant="outline" size="sm" onClick={look} disabled={busy}>
      <RefreshCw className="h-4 w-4" /> {t('Refresh')}
    </Button>
  );

  if (phase === 'loading') return <Loading />;
  if (phase === 'failed')
    return <LoadError onRetry={look}>{error || t('Failed to load the model server')}</LoadError>;
  if (servers.length === 0)
    return (
      <EmptyState
        title={notRunningLine()}
        hint={
          <span className="flex flex-col gap-1" data-not-running>
            {seen.map((e) => (
              <span key={e.key}>
                {e.mine
                  ? t('Your model server was last seen {time}.', { time: dateTime(e.at) })
                  : t('The model server run by {name} was last seen {time}.', {
                      name: e.name,
                      time: dateTime(e.at),
                    })}
              </span>
            ))}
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

  return (
    <div className="flex flex-col gap-8" data-testid="model-server">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex flex-col gap-1 text-sm" data-status>
          {!servers.some((s) => s.mine) && <OwnNotRunning seen={seen.find((e) => e.mine)} />}
          {servers.map((s, i) => (
            <StatusLine
              key={s.key}
              server={s}
              index={i}
              now={now}
              onFailedOnly={() => setFailedOnly((was) => new Set(was).add(s.key))}
            />
          ))}
        </div>
        <div className="ml-auto">{refresh}</div>
      </div>

      {servers.map((s, i) => (
        <section
          key={s.key}
          className="flex flex-col gap-4"
          data-server={s.name}
          aria-labelledby={sectionId(i, 'name')}
        >
          <h2 id={sectionId(i, 'name')} className="text-base font-semibold">
            {t('Run by {name}', { name: s.name })}
          </h2>
          {s.state === 'ready' ? (
            <ModelServerView
              index={i}
              host={s.host}
              version={s.version}
              projects={projects}
              failedOnly={failedOnly.has(s.key)}
              onFailedOnly={(on) =>
                setFailedOnly((was) => {
                  const next = new Set(was);
                  if (on) next.add(s.key);
                  else next.delete(s.key);
                  return next;
                })
              }
            />
          ) : s.state === 'outdated' ? (
            <p className="text-sm text-muted-foreground">
              {t('The model server needs an update to show its state here.')}
            </p>
          ) : s.state === 'gone' ? (
            <p className="text-sm text-muted-foreground">
              {t('Stopped answering. Refresh to look again.')}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              {s.error || t('Failed to load the model server')}
            </p>
          )}
        </section>
      ))}
    </div>
  );
};
