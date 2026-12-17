import { describe, it, expect, vi, afterEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, all, texts } from '@ui/test/renderComponent.jsx';
import { AdminModelServer } from './AdminModelServer';
import { readModelHost } from '@/domain/trainedModels';

const status = { version: 2, serviceId: 'trained-models', units: {} };
const project = (id, name, withStatus = true) => ({
  id,
  name,
  config: withStatus
    ? { igt: { initialized: true, trainedModelsStatus: status } }
    : { igt: { initialized: true } },
});

const HOST = {
  startedAt: '2026-12-14T06:00:00Z',
  code: { version: 'abc123', changed: false },
  projects: ['p2'],
  training: [
    {
      projectId: 'p2',
      unitId: 'g',
      fieldName: 'Gloss',
      task: 'gloss',
      plugin: 'lookup',
      runId: 'r1',
      startedAt: '2026-12-14T07:00:00Z',
      trigger: 'grew',
    },
  ],
  waiting: [
    {
      projectId: 'p1',
      unitId: 't',
      fieldName: 'Free',
      task: 'translation',
      plugin: 'memory',
      runId: 'r2',
      askedAt: '2026-12-14T07:05:00Z',
      trigger: 'asked',
    },
  ],
  recent: [
    {
      projectId: 'gone',
      unitId: 'g',
      fieldName: 'Gloss',
      task: 'gloss',
      plugin: 'lookup',
      runId: 'r0',
      startedAt: '2026-12-14T05:00:00Z',
      finishedAt: '2026-12-14T06:30:00Z',
      outcome: 'failed',
      failure: 'interrupted',
    },
  ],
  loaded: [
    {
      projectId: 'p1',
      unitId: 'g',
      fieldName: 'Gloss',
      task: 'gloss',
      plugin: 'lookup',
      runId: 'r9',
      megabytes: 0,
    },
  ],
  cap: { models: 2 },
  gpu: { usedMb: 3100, totalMb: 24000 },
};

const FAILED = {
  id: 2,
  at: '2026-12-14T07:10:05Z',
  projectId: 'p2',
  unitId: 'g',
  fieldName: 'Gloss',
  task: 'gloss',
  requester: 'ada@x.com',
  ms: 2400,
  result: 'failed',
  reason: 'The field this model was trained for is no longer a gloss field of this project.',
};

// Ten minutes ago, inside the status line's hour.
const RECENT = new Date(Date.now() - 10 * 60000).toISOString();

// What a server of answer version 2 adds.
const ACTIVITY = {
  requests: [
    FAILED,
    {
      ...FAILED,
      id: 1,
      at: '2026-12-14T07:09:00Z',
      ms: 75000,
      result: 'done',
      reason: null,
      requester: null,
    },
  ],
  tasks: [
    { task: 'gloss', requests: 2, failed: 1 },
    { task: 'tag', requests: 7, failed: 3 },
  ],
  failedLastHour: 1,
  problemsLastHour: 1,
  problems: [
    {
      kind: 'plugin',
      plugin: 'cwomp',
      at: '2026-12-14T06:20:00Z',
      lastAt: RECENT,
      overAt: null,
      count: null,
      projectIds: ['p2'],
      projectCount: 1,
    },
    {
      // Long over: below, not on the status line.
      kind: 'disconnected',
      at: '2026-12-14T06:10:00Z',
      lastAt: '2026-12-14T06:11:00Z',
      overAt: '2026-12-14T06:12:00Z',
      count: 3,
      projectIds: ['p1', 'p2'],
      projectCount: 23,
    },
  ],
  held: [{ projectId: 'p1', holder: 'Ada' }],
  lastPass: {
    kind: 'nightly',
    startedAt: '2026-12-14T02:00:00Z',
    finishedAt: '2026-12-14T02:12:00Z',
    ended: 'finished',
    trained: 2,
    kept: 1,
    failed: 0,
    skipped: 5,
    projectsFailed: 0,
  },
  passRunning: false,
};

const QUIET = {
  ...HOST,
  ...ACTIVITY,
  problems: [],
  tasks: [],
  requests: [],
  held: [],
  failedLastHour: 0,
  problemsLastHour: 0,
};

const ADMIN = {
  claimedBy: 'admin@x.com',
  claimedByName: 'Admin',
  claimedByYou: true,
  runnerName: 'Admin',
  runByYou: true,
};
const ADA = {
  claimedBy: 'ada@x.com',
  claimedByName: 'Ada Lovelace',
  claimedByYou: false,
  runnerName: 'Ada Lovelace',
  runByYou: false,
};

// A client with projects p1, p2 (with a status) and p3 (none). `live` and
// `offline` map a project to the account whose control service it lists.
const fakeClient = ({
  live = { p2: ADMIN },
  offline = {},
  answer = () => ({ ...HOST, ...ACTIVITY }),
  extras = { host: 2 },
} = {}) => ({
  projects: {
    list: vi.fn(async () => [
      project('p1', 'Alpha'),
      project('p2', 'Beta'),
      project('p3', 'Gamma', false),
    ]),
  },
  messages: {
    discoverServices: vi.fn(async (pid) =>
      live[pid]
        ? [{ serviceId: 'trained-models', online: true, extras, ...live[pid] }]
        : offline[pid]
          ? [
              {
                serviceId: 'trained-models',
                online: false,
                lastSeenAt: offline[pid] === ADA ? '2026-12-14T05:30:00Z' : '2026-12-14T05:00:00Z',
                extras,
                ...offline[pid],
                runnerName: undefined,
                runByYou: undefined,
              },
            ]
          : [],
    ),
    requestService: vi.fn(async (pid, _s, data) => answer(pid, data)),
  },
});

const settle = (v) => v.step(async () => new Promise((r) => setTimeout(r, 0)));

const mount = async (client) => {
  const v = await renderComponent(
    <MemoryRouter>
      <AdminModelServer client={client} />
    </MemoryRouter>,
  );
  await settle(v);
  await settle(v);
  await settle(v);
  return v;
};

const section = (v, title) =>
  [...v.container.querySelectorAll('div.rounded-md.border')].find(
    (d) => d.querySelector('h3')?.textContent === title,
  );
const statusLines = (v) => texts(v.container, '[data-status-line]');
const asked = (client) => client.messages.requestService.mock.calls.map((c) => c[0]);
const discovered = (client) => client.messages.discoverServices.mock.calls.map((c) => c[0]);

afterEach(() => {
  vi.useRealTimers();
});

describe('AdminModelServer', () => {
  it('looks at every project once and asks the server on one of them', async () => {
    const client = fakeClient();
    const v = await mount(client);
    expect(discovered(client)).toEqual(['p1', 'p2', 'p3']);
    expect(client.messages.requestService).toHaveBeenCalledWith(
      'p2',
      'trained-models',
      { action: 'host' },
      30000,
      undefined,
      undefined,
      { noOperation: true },
    );
    const text = v.container.textContent;
    expect(texts(v.container, 'h2')).toEqual(['Run by Admin']);
    expect(text).toContain('Running since');
    expect(text).toContain('Code abc123');
    expect(v.container.querySelector('[data-covers]').textContent).toBe('Covers 1 project.');
    expect(v.container.querySelector('[data-gpu]').textContent).toBe(
      'GPU memory: 3,100 of 24,000 MB in use.',
    );
    expect(text).toContain('Models loaded, at most 2 at once');
    const rows = texts(v.container, 'tbody tr');
    expect(
      rows.some(
        (r) =>
          r.startsWith('Beta') &&
          r.includes('Word analysis') &&
          r.includes('lookup') &&
          r.includes('More training data'),
      ),
    ).toBe(true);
    expect(
      rows.some((r) => r.startsWith('Alpha') && r.includes('Translation') && r.includes('Request')),
    ).toBe(true);
    expect(
      rows.some(
        (r) => r.startsWith('gone') && r.includes('Failed') && r.includes('1 hour 30 minutes'),
      ),
    ).toBe(true);
    expect(all(v.container, 'tbody a').map((a) => a.textContent)).toContain('Beta');
    // Read-only: Refresh, the status line's jumps, the requests' filter, the
    // column headers' sort buttons, nothing else.
    const headers = texts(v.container, 'thead th');
    const jumps = texts(v.container, '[data-status-line] button');
    expect(
      texts(v.container, 'button').filter(
        (b) => !['Refresh', 'Failed only', ...jumps, ...headers].includes(b),
      ),
    ).toEqual([]);
  });

  it('says at the top whether it runs and what is wrong, each a jump to its section', async () => {
    const v = await mount(fakeClient());
    // The last hour only: one failed request, the plug-in that still fails,
    // and the connection lost long ago and back not at all.
    expect(statusLines(v)).toEqual([
      "Run by Admin: Running. 1 request failed in the last hour. 1 problem in the last hour. 1 project is held by another account's model server.",
    ]);
    const jumps = all(v.container, '[data-status-line] button');
    const target = document.getElementById('model-server-0-problems');
    target.scrollIntoView = vi.fn();
    await v.step(async () => jumps[1].click());
    expect(target.scrollIntoView).toHaveBeenCalled();
    const held = document.getElementById('model-server-0-held');
    held.scrollIntoView = vi.fn();
    await v.step(async () => jumps[2].click());
    expect(held.scrollIntoView).toHaveBeenCalled();
    // The problems come first in the server's view, before the requests.
    const titles = texts(v.container, 'h3');
    expect(titles.indexOf('Problems since the server started')).toBeLessThan(
      titles.indexOf('Recent requests'),
    );
  });

  it('says nothing is wrong when nothing is, and does not count a connection that came back', async () => {
    const v = await mount(
      fakeClient({
        answer: () => ({
          ...QUIET,
          problems: [
            { kind: 'reconnected', at: 'x', lastAt: 'x', count: 1, projectIds: [], plugin: null },
          ],
        }),
      }),
    );
    expect(statusLines(v)).toEqual(['Run by Admin: Running. Nothing is wrong.']);
  });

  it('shows every server running, one per account, the signed-in admin’s own first', async () => {
    const client = fakeClient({ live: { p1: ADA, p2: ADMIN, p3: ADMIN } });
    const v = await mount(client);
    expect(texts(v.container, 'h2')).toEqual(['Run by Admin', 'Run by Ada Lovelace']);
    // Each server is asked once, on one of its projects.
    expect(asked(client).sort()).toEqual(['p1', 'p2']);
    expect(statusLines(v)).toHaveLength(2);
    expect(statusLines(v)[1]).toMatch(/^Run by Ada Lovelace: Running\./);
  });

  it('never takes an offline registration for the server that runs, and says first that one’s own is down', async () => {
    // The admin's server left p1 behind, offline: Ada's runs on p2.
    const client = fakeClient({ live: { p2: ADA }, offline: { p1: ADMIN } });
    const v = await mount(client);
    expect(asked(client)).toEqual(['p2']);
    expect(texts(v.container, 'h2')).toEqual(['Run by Ada Lovelace']);
    const [own, ada] = statusLines(v);
    expect(own).toMatch(/^Your model server is not running\. It was last seen .*\.$/);
    expect(ada).toMatch(/^Run by Ada Lovelace: Running\./);
  });

  it('says nothing of one’s own server where one never ran it and another runs', async () => {
    const v = await mount(fakeClient({ live: { p2: ADA } }));
    expect(statusLines(v)).toHaveLength(1);
    expect(statusLines(v)[0]).toMatch(/^Run by Ada Lovelace: Running\./);
    expect(v.container.textContent).not.toContain('Your model server');
  });

  it('says nothing of one’s own server while it runs, beside another', async () => {
    const v = await mount(fakeClient({ live: { p1: ADA, p2: ADMIN }, offline: { p3: ADMIN } }));
    expect(statusLines(v).map((l) => l.split(':')[0])).toEqual([
      'Run by Admin',
      'Run by Ada Lovelace',
    ]);
  });

  it('says no model server runs only when none is online, and when one was last seen', async () => {
    const client = fakeClient({ live: {}, offline: { p1: ADMIN, p2: ADA } });
    const v = await mount(client);
    const empty = v.container.querySelector('[data-testid="empty-state"]');
    expect(empty.textContent).toContain('The model server is not running.');
    // Whose, the caller's own first though Ada's was seen later.
    expect(texts(v.container, '[data-not-running] > span')).toEqual([
      expect.stringMatching(/^Your model server was last seen .*\.$/),
      expect.stringMatching(/^The model server run by Ada Lovelace was last seen .*\.$/),
      'The manual says how to start it.',
    ]);
    expect(empty.querySelector('a').getAttribute('href')).toBe(
      'https://larc-iu.github.io/plaid/manual.html#_serving',
    );
    expect(client.messages.requestService).not.toHaveBeenCalled();
  });

  it('looks again on Refresh and on coming back, and finds a server started since', async () => {
    const client = fakeClient({ live: {} });
    const v = await mount(client);
    expect(v.container.textContent).toContain('The model server is not running.');
    client.messages.discoverServices.mockImplementation(async (pid) =>
      pid === 'p3'
        ? [{ serviceId: 'trained-models', online: true, extras: { host: 2 }, ...ADMIN }]
        : [],
    );
    await v.step(async () => document.dispatchEvent(new Event('visibilitychange')));
    await settle(v);
    await settle(v);
    expect(asked(client)).toEqual(['p3']);
    expect(texts(v.container, 'h2')).toEqual(['Run by Admin']);
    client.messages.discoverServices.mockClear();
    const refresh = all(v.container, 'button').find((b) => b.textContent.includes('Refresh'));
    await v.step(async () => refresh.click());
    await settle(v);
    expect(discovered(client)).toEqual(['p1', 'p2', 'p3']);
  });

  it('shows the requests once each, failed ones by a filter, to the second', async () => {
    const v = await mount(fakeClient());
    const counts = texts(section(v, 'Requests since the server started'), 'tbody tr');
    expect(counts).toEqual([
      'Speech-to-text00',
      'Tagging73',
      'Translation00',
      'Word analysis21',
    ]);
    expect(section(v, 'Recent failures')).toBeUndefined();
    const table = section(v, 'Recent requests');
    const requests = texts(table, 'tbody tr');
    expect(requests).toHaveLength(2);
    expect(requests[0]).toContain('ada@x.com');
    expect(requests[0]).toContain('2.4 s');
    expect(requests[0]).toContain('Failed');
    expect(requests[0]).toContain(FAILED.reason);
    expect(requests[0]).toMatch(/:05/);
    expect(requests[1]).toContain('1 min 15 s');
    expect(requests[1]).toContain('Done');
    const filter = all(table, 'button').find((b) => b.textContent === 'Failed only');
    expect(filter.getAttribute('aria-pressed')).toBe('false');
    await v.step(async () => filter.click());
    expect(filter.getAttribute('aria-pressed')).toBe('true');
    expect(texts(section(v, 'Recent requests'), 'tbody tr')).toEqual([requests[0]]);
  });

  it('shows 25 requests a page, the rest behind the pager', async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      ...FAILED,
      id: i + 1,
      result: 'done',
      reason: null,
    }));
    const v = await mount(fakeClient({ answer: () => ({ ...QUIET, requests: many }) }));
    expect(texts(section(v, 'Recent requests'), 'tbody tr')).toHaveLength(25);
  });

  it('names each problem in words, with no count for a fault that stands', async () => {
    const v = await mount(fakeClient());
    const [plugin, lost] = texts(section(v, 'Problems since the server started'), 'tbody tr');
    expect(plugin).toMatch(/^The plug-in cwomp could not load.*Beta$/);
    expect(lost).toContain('Lost the connection to Plaid');
    expect(lost).toContain('3');
    expect(lost).toContain('Alpha, Beta and 21 more');
    expect(v.container.textContent).toContain("The server's log says more about each.");
  });

  it('says a problem it has no words for as something that went wrong', async () => {
    const v = await mount(
      fakeClient({
        answer: () => ({
          ...QUIET,
          problems: [{ kind: 'new-kind', at: 'x', lastAt: 'x', count: 1, projectIds: [] }],
        }),
      }),
    );
    expect(texts(section(v, 'Problems since the server started'), 'tbody tr')[0]).toMatch(
      /^Something went wrong/,
    );
  });

  it('names the projects another account holds and what to do, in that order', async () => {
    const v = await mount(fakeClient());
    const held = v.container.querySelector('[data-held]');
    expect(held.textContent).toBe(
      "Held by another account's model server: Alpha (Ada).To serve them here, stop that server, release them on the Services tab, then restart this one.",
    );
    expect(held.querySelector('a').getAttribute('href')).toBe('/admin?tab=services');
  });

  it('says how the last pass ended, and a failed or stopped one at the top', async () => {
    const pass = (over, running = false) =>
      fakeClient({
        answer: () => ({
          ...QUIET,
          lastPass: { ...ACTIVITY.lastPass, ...over },
          passRunning: running,
        }),
      });
    const box = (v) => v.container.querySelector('[data-testid="last-pass"]').textContent;

    const finished = await mount(pass({}));
    expect(box(finished)).toContain('StateFinished');
    expect(box(finished)).toContain('New model in use2');
    expect(box(finished)).toContain('Fields not trained5');
    expect(box(finished)).not.toContain('Projects that failed');
    expect(box(finished)).toContain('12 minutes');

    const running = await mount(pass({ finishedAt: null, ended: null, trained: null }, true));
    expect(box(running)).toContain('StateUnder way');
    expect(box(running)).not.toContain('End');
    expect(box(running)).not.toContain('New model in use');
    expect(statusLines(running)).toEqual(['Run by Admin: Running. Nothing is wrong.']);

    const killed = await mount(pass({ finishedAt: null, ended: null }));
    expect(box(killed)).toContain('StateStopped before it finished');
    expect(statusLines(killed)).toEqual([
      'Run by Admin: Running. The last training pass stopped before it finished.',
    ]);

    const failed = await mount(pass({ ended: 'failed', projectsFailed: 2 }));
    expect(box(failed)).toContain('StateFailed');
    expect(box(failed)).toContain('Projects that failed2');
    expect(statusLines(failed)).toEqual(['Run by Admin: Running. The last training pass failed.']);

    const stopped = await mount(pass({ ended: 'stopped' }));
    expect(box(stopped)).toContain('StateStopped before it finished');
  });

  it('shows the parts an older server gives, and that it needs an update for the rest', async () => {
    const v = await mount(fakeClient({ extras: { host: 1 }, answer: () => HOST }));
    expect(v.container.querySelector('[data-older]').textContent).toBe(
      'The model server needs an update to show its requests, problems and training passes here.',
    );
    expect(section(v, 'Training now')).toBeTruthy();
    expect(section(v, 'Recent requests')).toBeUndefined();
    expect(v.container.querySelector('[data-held]')).toBe(null);
  });

  it('says a model server of older code needs an update, without asking it', async () => {
    const client = fakeClient({ extras: { tasks: [] } });
    // Without `host` in its extras, only the status names it.
    const v = await mount(client);
    expect(statusLines(v)).toEqual([
      'Run by Admin: Running. It needs an update to show its state here.',
    ]);
    expect(client.messages.requestService).not.toHaveBeenCalled();
  });

  it('gives a commit short, the whole on hover, as the Server tab does', async () => {
    const commit = 'd760349c2694c44977c2ad69a2e74861586462cc';
    const v = await mount(
      fakeClient({ answer: () => ({ ...HOST, code: { version: commit, changed: true } }) }),
    );
    const span = v.container.querySelector(`[title="${commit}"]`);
    expect(span.textContent).toBe('d760349c2');
    expect(span.parentElement.textContent).toBe('Code d760349c2, with local changes');
  });

  it('shows the refusal as the service says it', async () => {
    const client = fakeClient({
      answer: () => {
        throw new Error('Only an administrator may see this.');
      },
    });
    const v = await mount(client);
    expect(v.container.textContent).toContain('Only an administrator may see this.');
  });

  it('asks the servers again now and then only while something trains or waits, never looking', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const client = fakeClient({ answer: () => ({ ...QUIET, training: [], waiting: [] }) });
    const v = await mount(client);
    expect(client.messages.requestService).toHaveBeenCalledTimes(1);
    await v.step(async () => vi.advanceTimersByTimeAsync(40000));
    expect(client.messages.requestService).toHaveBeenCalledTimes(1);

    const busy = fakeClient();
    const w = await mount(busy);
    expect(busy.messages.requestService).toHaveBeenCalledTimes(1);
    await w.step(async () => vi.advanceTimersByTimeAsync(15500));
    expect(busy.messages.requestService).toHaveBeenCalledTimes(2);
    expect(busy.messages.discoverServices).toHaveBeenCalledTimes(3);
  });

  it('says a server that stopped answering since, until Refresh looks again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const client = fakeClient();
    const v = await mount(client);
    client.messages.requestService.mockImplementation(async () => {
      throw Object.assign(new Error('gone'), { notLive: true });
    });
    await v.step(async () => vi.advanceTimersByTimeAsync(15500));
    await settle(v);
    expect(statusLines(v)).toEqual(['Run by Admin: Stopped answering. Refresh to look again.']);
  });
});

describe('AdminModelServer, what the status line looks at', () => {
  it('takes both counts from the server’s answer, never the browser’s clock', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const v = await mount(
      fakeClient({
        answer: () => ({
          ...QUIET,
          failedLastHour: 4,
          problemsLastHour: 2,
          problems: ACTIVITY.problems,
        }),
      }),
    );
    const line =
      'Run by Admin: Running. 4 requests failed in the last hour. 2 problems in the last hour.';
    expect(statusLines(v)).toEqual([line]);
    // Left open two hours with nothing asked: the line stays as the server said.
    await v.step(async () => vi.advanceTimersByTimeAsync(2 * 60 * 60000));
    expect(statusLines(v)).toEqual([line]);
  });

  it('flags a finished pass whose trainings failed, and says where to look', async () => {
    const v = await mount(
      fakeClient({
        answer: () => ({ ...QUIET, lastPass: { ...ACTIVITY.lastPass, failed: 2 } }),
      }),
    );
    expect(statusLines(v)).toEqual(['Run by Admin: Running. 2 trainings failed in the last pass.']);
    expect(v.container.querySelector('[data-note]').textContent).toBe(
      'Recent trainings says why each failed.',
    );
  });

  it('says where a failed pass says why', async () => {
    const v = await mount(
      fakeClient({
        answer: () => ({ ...QUIET, lastPass: { ...ACTIVITY.lastPass, ended: 'failed' } }),
      }),
    );
    expect(v.container.querySelector('[data-note]').textContent).toBe(
      "Why it failed is in the model server's log for a Train now, and in the output of the nightly training for the others.",
    );
  });

  it('turns on Failed only from the failed requests on the status line', async () => {
    const v = await mount(fakeClient());
    const jump = all(v.container, '[data-status-line] button')[0];
    document.getElementById('model-server-0-requests').scrollIntoView = vi.fn();
    await v.step(async () => jump.click());
    const filter = all(section(v, 'Recent requests'), 'button').find(
      (b) => b.textContent === 'Failed only',
    );
    expect(filter.getAttribute('aria-pressed')).toBe('true');
    expect(texts(section(v, 'Recent requests'), 'tbody tr')).toHaveLength(1);
  });

  it('shows a problem that is over as over, with when, and how many projects it had beyond those named', async () => {
    const v = await mount(fakeClient());
    const rows = texts(section(v, 'Problems since the server started'), 'tbody tr');
    expect(rows[1]).toMatch(/^Lost the connection to PlaidOver since /);
    expect(rows[1]).toContain('Alpha, Beta and 21 more');
    expect(rows[0]).not.toContain('Over since');
  });
});

describe('AdminModelServer left open', () => {
  it('keeps counting the time since the server started, with nothing asked', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-14T06:00:30Z'));
    const client = fakeClient({ answer: () => ({ ...QUIET, training: [], waiting: [] }) });
    const v = await mount(client);
    const line = () =>
      [...v.container.querySelectorAll('p')].find((p) => p.textContent.startsWith('Running since'))
        .textContent;
    expect(line()).toContain('(under a minute)');
    await v.step(async () => vi.advanceTimersByTimeAsync(2 * 60000));
    expect(line()).toContain('(2 minutes)');
    expect(client.messages.requestService).toHaveBeenCalledTimes(1);
  });
});

describe('AdminModelServer before any training', () => {
  it('finds a model server on a project with no status by the service that answers host', async () => {
    const client = fakeClient({ live: { p3: ADMIN } });
    const v = await mount(client);
    expect(asked(client)).toEqual(['p3']);
    expect(v.container.textContent).toContain('Running since');
  });
});

describe('readModelHost', () => {
  it('reads the host and leaves out what is malformed', () => {
    const host = readModelHost({
      ...HOST,
      ...ACTIVITY,
      training: [{ unitId: 'x' }, 'no', ...HOST.training],
      requests: [{ result: 'done' }, ...ACTIVITY.requests],
      problems: [{ kind: 'unknown' }, { count: 2 }, ...ACTIVITY.problems],
      lastPass: { kind: 'weekly', startedAt: 'x' },
      cap: { megabytes: 8000 },
      gpu: { usedMb: 'a', totalMb: 10 },
    });
    expect(host.training).toHaveLength(1);
    expect(host.requests).toHaveLength(2);
    expect(host.requests[0].id).toBe(2);
    // A kind it has no words for is kept, as none.
    expect(host.problems.map((p) => p.kind)).toEqual([null, 'plugin', 'disconnected']);
    expect(host.problems[1]).toMatchObject({ plugin: 'cwomp', count: null });
    expect(host.lastPass).toBe(null);
    expect(host.cap).toEqual({ megabytes: 8000 });
    expect(host.gpu).toBe(null);
    expect(readModelHost({ lastPass: { ...ACTIVITY.lastPass, ended: 'odd' } }).lastPass.ended).toBe(
      null,
    );
    expect(readModelHost(null)).toMatchObject({
      startedAt: null,
      training: [],
      waiting: [],
      recent: [],
      loaded: [],
      requests: [],
      tasks: [],
      problems: [],
      held: [],
      lastPass: null,
      passRunning: false,
      cap: null,
      gpu: null,
    });
  });
});
