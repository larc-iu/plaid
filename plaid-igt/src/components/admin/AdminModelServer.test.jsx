import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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
  at: '2026-12-14T07:10:00Z',
  projectId: 'p2',
  unitId: 'g',
  fieldName: 'Gloss',
  task: 'gloss',
  requester: 'ada@x.com',
  ms: 2400,
  result: 'failed',
  reason: 'The field this model was trained for is no longer a gloss field of this project.',
};

// What a server of answer version 2 adds.
const ACTIVITY = {
  requests: [
    FAILED,
    {
      ...FAILED,
      at: '2026-12-14T07:09:00Z',
      ms: 75000,
      result: 'done',
      reason: null,
      requester: null,
    },
  ],
  tasks: [{ task: 'gloss', requests: 2, failed: 1, failures: [FAILED] }],
  problems: [
    {
      kind: 'disconnected',
      at: '2026-12-14T06:10:00Z',
      lastAt: '2026-12-14T06:11:00Z',
      count: 3,
      projectIds: ['p1', 'p2'],
      detail: 'Connection refused',
    },
  ],
  held: [{ projectId: 'p1', holder: 'Ada' }],
  lastPass: {
    kind: 'nightly',
    startedAt: '2026-12-14T02:00:00Z',
    finishedAt: '2026-12-14T02:12:00Z',
    trained: 2,
    kept: 1,
    failed: 0,
    skipped: 5,
  },
  passRunning: false,
};

// A client with projects p1 and p2 (with a status) and p3 (none), the
// control service live on `live`, listed offline on `offline`.
const fakeClient = ({
  live = ['p2'],
  offline = [],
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
      live.includes(pid)
        ? [{ serviceId: 'trained-models', online: true, extras }]
        : offline.includes(pid)
          ? [{ serviceId: 'trained-models', online: false, extras }]
          : [],
    ),
    requestService: vi.fn(async (_p, _s, data) => answer(data)),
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

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('AdminModelServer', () => {
  it('asks the control service of a project where it is live, for the whole server', async () => {
    const client = fakeClient();
    const v = await mount(client);
    // The projects are looked through eight at once, those with a status
    // first, and the look stops at the first eight where one has it.
    expect(client.messages.discoverServices.mock.calls.map((c) => c[0])).toEqual([
      'p1',
      'p2',
      'p3',
    ]);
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
    expect(text).toContain('Running since');
    expect(text).toContain('Code abc123');
    expect(v.container.querySelector('[data-answered]').textContent).toMatch(/^Last answered /);
    expect(v.container.querySelector('[data-covers]').textContent).toBe('Covers 1 project.');
    expect(v.container.querySelector('[data-gpu]').textContent).toBe(
      'GPU memory: 3,100 of 24,000 MB in use.',
    );
    expect(text).toContain('Models loaded, at most 2 at once');
    // Each section's rows, projects named and linked, an unknown one by its id.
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
    // Read-only: Refresh, the column headers' sort buttons, nothing else.
    const headers = texts(v.container, 'thead th');
    expect(
      texts(v.container, 'button').filter((b) => b !== 'Refresh' && !headers.includes(b)),
    ).toEqual([]);
  });

  it('asks the project that answered last again, and no other', async () => {
    await mount(fakeClient());
    const again = fakeClient();
    await mount(again);
    expect(again.messages.discoverServices.mock.calls.map((c) => c[0])).toEqual(['p2']);
    expect(again.messages.requestService).toHaveBeenCalledTimes(1);
  });

  it('looks through the projects again on Refresh', async () => {
    await mount(fakeClient());
    const again = fakeClient({ live: ['p1'] });
    const v = await mount(again);
    // p2 no longer lists it at all, so the projects are looked through.
    expect(again.messages.requestService.mock.calls[0][0]).toBe('p1');
    again.messages.discoverServices.mockClear();
    const refresh = all(v.container, 'button').find((b) => b.textContent.includes('Refresh'));
    await v.step(async () => refresh.click());
    await settle(v);
    expect(again.messages.discoverServices.mock.calls.map((c) => c[0])).toEqual(['p1', 'p2', 'p3']);
  });

  it('shows the requests, their failures, the last pass and the problems', async () => {
    const v = await mount(fakeClient());
    const counts = texts(section(v, 'Requests since the server started'), 'tbody tr');
    expect(counts).toEqual(['Speech-to-text00', 'Translation00', 'Word analysis21']);
    const [failure] = texts(section(v, 'Recent failures'), 'tbody tr');
    expect(failure).toContain('Beta');
    expect(failure).toContain('Word analysis');
    expect(failure).toContain(FAILED.reason);
    const requests = texts(section(v, 'Recent requests'), 'tbody tr');
    expect(requests).toHaveLength(2);
    expect(requests[0]).toContain('ada@x.com');
    expect(requests[0]).toContain('2.4 s');
    expect(requests[0]).toContain('Failed');
    expect(requests[1]).toContain('1 min 15 s');
    expect(requests[1]).toContain('Done');
    const pass = v.container.querySelector('[data-testid="last-pass"]').textContent;
    expect(pass).toContain('Nightly pass');
    expect(pass).toContain('12 minutes');
    expect(pass).toContain('New model in use2');
    expect(pass).toContain('No improvement1');
    expect(pass).toContain('Fields not trained5');
    const [problem] = texts(section(v, 'Problems since the server started'), 'tbody tr');
    expect(problem).toContain('Lost the connection to Plaid');
    expect(problem).toContain('Alpha and Beta');
    expect(problem).toContain('Connection refused');
  });

  it('names the projects another account holds and points to Release in Services', async () => {
    const v = await mount(fakeClient());
    const held = v.container.querySelector('[data-held]');
    expect(held.textContent).toBe(
      "Held by another account's model server: Alpha (Ada).Release their services on the Services tab, then restart this model server.",
    );
    expect(held.querySelector('a').getAttribute('href')).toBe('/admin?tab=services');
  });

  it('says a pass under way, and one stopped before it finished', async () => {
    const running = await mount(
      fakeClient({
        answer: () => ({
          ...HOST,
          ...ACTIVITY,
          lastPass: { ...ACTIVITY.lastPass, finishedAt: null, trained: null },
          passRunning: true,
        }),
      }),
    );
    expect(running.container.querySelector('[data-testid="last-pass"]').textContent).toContain(
      'Under way',
    );
    expect(running.container.querySelector('[data-testid="last-pass"]').textContent).not.toContain(
      'New model in use',
    );
    localStorage.clear();
    const stopped = await mount(
      fakeClient({
        answer: () => ({
          ...HOST,
          ...ACTIVITY,
          lastPass: { ...ACTIVITY.lastPass, finishedAt: null },
        }),
      }),
    );
    expect(stopped.container.querySelector('[data-testid="last-pass"]').textContent).toContain(
      'Stopped before it finished',
    );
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

  it('shows that the model server is not running, and where the manual says how to start it', async () => {
    const client = fakeClient({ live: [] });
    const v = await mount(client);
    const empty = v.container.querySelector('[data-testid="empty-state"]');
    expect(empty.textContent).toContain('The model server is not running.');
    expect(empty.textContent).toContain('The manual says how to start it.');
    expect(empty.querySelector('a').getAttribute('href')).toBe(
      'https://larc-iu.github.io/plaid/manual.html#_serving',
    );
    expect(client.messages.requestService).not.toHaveBeenCalled();
  });

  it('remembers a project where it is listed offline, and asks only that one next time', async () => {
    await mount(fakeClient({ live: [], offline: ['p1'] }));
    const again = fakeClient({ live: [], offline: ['p1'] });
    const v = await mount(again);
    expect(again.messages.discoverServices.mock.calls.map((c) => c[0])).toEqual(['p1']);
    expect(v.container.textContent).toContain('The model server is not running.');
  });

  it('keeps what it last knew when the server stops while the page is open', async () => {
    const client = fakeClient();
    const v = await mount(client);
    client.messages.discoverServices = vi.fn(async () => [
      { serviceId: 'trained-models', online: false, extras: { host: 2 } },
    ]);
    await v.step(async () => document.dispatchEvent(new Event('visibilitychange')));
    await settle(v);
    const hint = v.container.querySelector('[data-not-running]').textContent;
    expect(hint).toMatch(/^Last answered .*\. It had been running since .*\./);
  });

  it('says a model server of older code needs an update, without asking it', async () => {
    const client = fakeClient({ extras: { tasks: [] } });
    // Without `host` in its extras, only the status names it.
    const v = await mount(client);
    expect(v.container.querySelector('[data-testid="empty-state"]').textContent).toContain(
      'The model server needs an update to show its state here.',
    );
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

  it('asks again now and then only while something trains or waits', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const idle = { ...HOST, ...ACTIVITY, training: [], waiting: [] };
    const client = fakeClient({ answer: () => idle });
    const v = await mount(client);
    expect(client.messages.requestService).toHaveBeenCalledTimes(1);
    await v.step(async () => vi.advanceTimersByTimeAsync(40000));
    expect(client.messages.requestService).toHaveBeenCalledTimes(1);

    localStorage.clear();
    const busy = fakeClient();
    const w = await mount(busy);
    expect(busy.messages.requestService).toHaveBeenCalledTimes(1);
    await w.step(async () => vi.advanceTimersByTimeAsync(15500));
    expect(busy.messages.requestService).toHaveBeenCalledTimes(2);
    // The project that answered is asked again, alone.
    expect(busy.messages.discoverServices).toHaveBeenCalledTimes(4);
    expect(busy.messages.discoverServices.mock.calls[3][0]).toBe('p2');
  });
});

describe('AdminModelServer left open', () => {
  it('keeps counting the time since the server started, with nothing asked', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-14T06:00:30Z'));
    const idle = { ...HOST, ...ACTIVITY, training: [], waiting: [] };
    const client = fakeClient({ answer: () => idle });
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
    const client = fakeClient({ live: ['p3'] });
    const v = await mount(client);
    expect(client.messages.requestService).toHaveBeenCalledWith(
      'p3',
      'trained-models',
      { action: 'host' },
      30000,
      undefined,
      undefined,
      { noOperation: true },
    );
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
      problems: [{ kind: 'unknown' }, ...ACTIVITY.problems],
      lastPass: { kind: 'weekly', startedAt: 'x' },
      cap: { megabytes: 8000 },
      gpu: { usedMb: 'a', totalMb: 10 },
    });
    expect(host.training).toHaveLength(1);
    expect(host.requests).toHaveLength(2);
    expect(host.problems).toHaveLength(1);
    expect(host.lastPass).toBe(null);
    expect(host.cap).toEqual({ megabytes: 8000 });
    expect(host.gpu).toBe(null);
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

describe('AdminModelServer on a large install', () => {
  it('stops looking at the first eight projects where one has the service', async () => {
    const many = Array.from({ length: 40 }, (_, i) => project(`q${i}`, `Q${i}`, i < 30));
    const client = fakeClient({ live: ['q3', 'q20'] });
    client.projects.list = vi.fn(async () => many);
    await mount(client);
    expect(client.messages.discoverServices).toHaveBeenCalledTimes(8);
    expect(client.messages.requestService.mock.calls[0][0]).toBe('q3');
  });
});
