import { describe, it, expect, vi, beforeEach } from 'vitest';

// A request whose answer is lost says only `pending`, whether it reached the
// server or not. The record read after it says which: "It is still working."
// is said only of work the record names. When the record cannot be read either,
// the page says neither.

vi.mock('../../lib/notify.js', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
  notifyWarning: vi.fn(),
  dismissToast: vi.fn(),
}));

const { notifyError, notifyWarning } = await import('../../lib/notify.js');
const { changesTheView, jobs, serviceCache, startApply, startTurn } = await import('./jobs.js');

const KEYS = { meta: 'igt:assistant:p1:meta:c1', conv: 'igt:assistant:p1:conv:c1' };
const service = { serviceId: 'igt:assist:one' };
const plan = { id: 'plan-1', summary: '1 change' };
const lost = Object.assign(new Error('Network error'), { pending: true });

const DISPLAY = [
  { kind: 'user', text: 'gloss it', createdAt: '1' },
  { kind: 'assistant', text: 'P', plan, status: null, createdAt: '2' },
];

// `server(records, data, requestId)`: what the server did before the answer
// was lost.
const setup = ({ server = () => {}, saved = true, readFails = false } = {}) => {
  const records = new Map(
    saved
      ? [
          [KEYS.meta, { id: 'c1', pending: null }],
          [KEYS.conv, { messages: [], display: DISPLAY }],
        ]
      : [],
  );
  const client = {
    messages: {
      requestService: vi.fn(async (_p, _s, data, _t, _on, _sig, { requestId }) => {
        server(records, data, requestId);
        throw lost;
      }),
    },
    userData: {
      get: vi.fn(async (_u, key) => {
        if (readFails) throw new Error('offline');
        if (!records.has(key)) throw Object.assign(new Error('no'), { status: 404 });
        return { value: structuredClone(records.get(key)) };
      }),
    },
  };
  return { client, userId: 'u1', app: 'igt', projectId: 'p1' };
};

const send = (store, over = {}) =>
  startTurn({
    store,
    service,
    conv: { id: 'c1', messages: [], display: [...DISPLAY, { kind: 'user', text: 'and this' }] },
    text: 'and this',
    ...over,
  });
const approve = (store, over = {}) =>
  startApply({ store, service, conv: { id: 'c1', messages: [], display: DISPLAY }, plan, ...over });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  jobs.clear();
  serviceCache.clear();
});

describe('a message whose answer was lost', () => {
  it('that never reached the server was not sent, and keeps its text', async () => {
    const j = send(setup());
    await j.promise;
    expect(notifyWarning).not.toHaveBeenCalled();
    expect(notifyError).toHaveBeenCalledWith('The message was not sent.');
    expect(j.unsent).toBe('and this');
  });

  it('that is being answered is still working', async () => {
    const j = send(
      setup({
        server: (records, _d, requestId) =>
          records.set(KEYS.meta, { id: 'c1', pending: { kind: 'turn', requestId } }),
      }),
    );
    await j.promise;
    expect(notifyWarning.mock.calls[0][0]).toContain('It is still working.');
    expect(notifyError).not.toHaveBeenCalled();
    // The record names the request, so it has the message: sent again from the
    // composer it would be asked twice.
    expect(j.unsent).toBe(null);
  });

  it('that was answered meanwhile says nothing, and its text does not come back', async () => {
    const j = send(
      setup({
        server: (records, data) =>
          records.set(KEYS.conv, {
            messages: [],
            display: [
              ...DISPLAY,
              { kind: 'user', text: data.text },
              { kind: 'assistant', text: 'A' },
            ],
          }),
      }),
    );
    await j.promise;
    expect(notifyWarning).not.toHaveBeenCalled();
    expect(notifyError).not.toHaveBeenCalled();
    expect(j.unsent).toBe(null);
  });

  it('is said neither sent nor not sent when the record cannot be read', async () => {
    const j = send(setup({ readFails: true }));
    await j.promise;
    expect(notifyWarning.mock.calls[0][0]).toBe(
      'Lost contact with the server. Reload to check whether the message was sent.',
    );
    expect(notifyError).not.toHaveBeenCalled();
    expect(j.unsent).toBe('and this');
  });

  it('and was the first of its conversation leaves a new conversation, not a deleted one', async () => {
    const j = send(setup({ saved: false, readFails: true }), { create: true });
    const { conv } = await j.promise;
    expect(conv).toMatchObject({ id: 'c1', draft: true, display: [] });
    expect(j.gone).toBeFalsy();
    expect(j.unsent).toBe('and this');
    // The service may have it all the same.
    expect(notifyWarning.mock.calls[0][0]).toBe(
      'Lost contact with the server. Reload to check whether the message was sent.',
    );
    expect(notifyError).not.toHaveBeenCalled();
  });
});

describe('an approval whose answer was lost', () => {
  it('is said neither applied nor not applied when the record cannot be read', async () => {
    const j = approve(setup({ readFails: true }));
    await j.promise;
    expect(notifyWarning.mock.calls[0][0]).toBe(
      'Lost contact with the server. Reload to check whether the changes were applied.',
    );
    expect(notifyError).not.toHaveBeenCalled();
    expect(changesTheView(j)).toBe(false);
  });

  it('that never reached the server was not applied', async () => {
    await approve(setup()).promise;
    expect(notifyWarning).not.toHaveBeenCalled();
    expect(notifyError.mock.calls[0][1]).toBe('Not applied');
  });

  it('that never recorded what the page wrote says approve again', async () => {
    const store = setup();
    store.client.messages.requestService.mockResolvedValueOnce({ kind: 'ready' });
    await approve(store, { writeFirst: async () => true }).promise;
    expect(notifyError.mock.calls[0][1]).toBe('Not recorded');
  });

  it('that is being applied is still working', async () => {
    const j = approve(
      setup({
        server: (records, _d, requestId) =>
          records.set(KEYS.meta, {
            id: 'c1',
            pending: { kind: 'apply', requestId, planId: 'plan-1' },
          }),
      }),
    );
    await j.promise;
    expect(notifyWarning.mock.calls[0][0]).toContain('It is still working.');
    expect(changesTheView(j)).toBe(false);
  });

  it('that was applied meanwhile is said by its card, and the page is read again', async () => {
    const j = approve(
      setup({
        server: (records) =>
          records.set(KEYS.conv, {
            messages: [],
            display: [DISPLAY[0], { ...DISPLAY[1], status: 'applied' }],
          }),
      }),
    );
    await j.promise;
    expect(notifyWarning).not.toHaveBeenCalled();
    expect(notifyError).not.toHaveBeenCalled();
    expect(changesTheView(j)).toBe(true);
  });
});
