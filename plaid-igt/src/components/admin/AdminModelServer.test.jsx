import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, all, texts } from '@ui/test/renderComponent.jsx';
import { AdminModelServer } from './AdminModelServer';
import { readModelHost } from '@/domain/trainedModels';

const status = { version: 2, serviceId: 'trained-models', units: {} };
const project = (id, name, withStatus = true) => ({
  id,
  name,
  config: withStatus ? { igt: { trainedModelsStatus: status } } : {},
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

// A client with projects p1 (no service live), p2 (live) and p3 (no status).
const fakeClient = ({ live = ['p2'], answer = () => HOST, extras = { host: 1 } } = {}) => ({
  projects: {
    list: vi.fn(async () => [
      project('p1', 'Alpha'),
      project('p2', 'Beta'),
      project('p3', 'Gamma', false),
    ]),
  },
  messages: {
    discoverServices: vi.fn(async (pid) =>
      live.includes(pid) ? [{ serviceId: 'trained-models', online: true, extras }] : [],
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
  return v;
};

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('AdminModelServer', () => {
  it('asks the control service of a project where it is live, for the whole host', async () => {
    const client = fakeClient();
    const v = await mount(client);
    // Every project is asked, one with no status too.
    expect(client.messages.discoverServices).toHaveBeenCalledTimes(3);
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
    // Read-only: Refresh and the column headers' sort buttons, nothing else.
    const headers = texts(v.container, 'thead th');
    expect(
      texts(v.container, 'button').filter((b) => b !== 'Refresh' && !headers.includes(b)),
    ).toEqual([]);
  });

  it('shows that the model server is not running where no project has it live', async () => {
    const client = fakeClient({ live: [] });
    const v = await mount(client);
    expect(v.container.querySelector('[data-testid="empty-state"]').textContent).toContain(
      'The model server is not running.',
    );
    expect(client.messages.requestService).not.toHaveBeenCalled();
  });

  it('says a model server of older code needs an update, without asking it', async () => {
    const client = fakeClient({ extras: { tasks: [] } });
    const v = await mount(client);
    expect(v.container.querySelector('[data-testid="empty-state"]').textContent).toContain(
      'The model server needs an update to show its state here.',
    );
    expect(client.messages.requestService).not.toHaveBeenCalled();
  });

  it('names the projects another model server serves, whose trainings it does not show', async () => {
    const client = fakeClient({
      live: ['p1', 'p2'],
      answer: () => ({ ...HOST, projects: ['p1'] }),
    });
    const v = await mount(client);
    expect(v.container.querySelector('[data-elsewhere]').textContent).toBe(
      'This page shows the model server of Alpha. Another model server serves Beta, and its trainings are not shown.',
    );
    const one = await mount(
      fakeClient({ live: ['p1', 'p2'], answer: () => ({ ...HOST, projects: ['p1', 'p2'] }) }),
    );
    expect(one.container.querySelector('[data-elsewhere]')).toBe(null);
  });

  it('asks a model server that answers the page before one of older code', async () => {
    const client = fakeClient({
      live: ['p1', 'p2'],
      answer: () => ({ ...HOST, projects: ['p2'] }),
    });
    client.messages.discoverServices = vi.fn(async (pid) => [
      { serviceId: 'trained-models', online: true, extras: pid === 'p2' ? { host: 1 } : {} },
    ]);
    const v = await mount(client);
    expect(client.messages.requestService.mock.calls[0][0]).toBe('p2');
    expect(v.container.querySelector('[data-elsewhere]').textContent).toContain(
      'Another model server serves Alpha',
    );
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
    const idle = { ...HOST, training: [], waiting: [] };
    const client = fakeClient({ answer: () => idle });
    const v = await mount(client);
    expect(client.messages.requestService).toHaveBeenCalledTimes(1);
    await v.step(async () => vi.advanceTimersByTimeAsync(40000));
    expect(client.messages.requestService).toHaveBeenCalledTimes(1);

    const busy = fakeClient();
    const w = await mount(busy);
    expect(busy.messages.requestService).toHaveBeenCalledTimes(1);
    await w.step(async () => vi.advanceTimersByTimeAsync(15500));
    expect(busy.messages.requestService).toHaveBeenCalledTimes(2);
    // The service found live is asked again without discovery.
    expect(busy.messages.discoverServices).toHaveBeenCalledTimes(3);
  });
});

describe('AdminModelServer left open', () => {
  it('keeps counting the time since the server started, with nothing asked', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-14T06:00:30Z'));
    const idle = { ...HOST, training: [], waiting: [] };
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
      training: [{ unitId: 'x' }, 'no', ...HOST.training],
      cap: { megabytes: 8000 },
      gpu: { usedMb: 'a', totalMb: 10 },
    });
    expect(host.training).toHaveLength(1);
    expect(host.cap).toEqual({ megabytes: 8000 });
    expect(host.gpu).toBe(null);
    expect(readModelHost(null)).toMatchObject({
      startedAt: null,
      training: [],
      waiting: [],
      recent: [],
      loaded: [],
      cap: null,
      gpu: null,
    });
  });
});
