import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../lib/notify.js', () => ({ notifyError: vi.fn() }));

import { renderComponent } from '../../test/renderComponent.jsx';
import { useAssistantChoice } from './useAssistantChoice.js';
import { serviceCache } from './jobs.js';
import { remembered } from './rememberedChoice.js';
import { notifyError } from '../../lib/notify.js';

// Which assistant answers. A conversation keeps the one it started with, so
// the picker is offered while a thread is new and again only where the one it
// is bound to has gone offline.

const svc = (id, over = {}) => ({
  serviceId: id,
  serviceName: `Assistant ${id}`,
  tasks: ['assist'],
  online: true,
  extras: { model: `model/${id}`, app: 'igt', record: 4, tasks: ['assist'] },
  ...over,
});

const fakeClient = (found) => ({
  messages: { discoverServices: vi.fn().mockResolvedValue(found) },
});

const mount = async (client, meta = null) => {
  const box = {};
  const Probe = ({ conversationMeta }) => {
    box.choice = useAssistantChoice({
      client,
      projectId: 'p1',
      app: 'igt',
      meta: conversationMeta,
    });
    return (
      <span data-testid="c">
        {[
          box.choice.service?.serviceId ?? 'none',
          box.choice.canChoose ? 'choose' : 'fixed',
          box.choice.wentOffline ? 'offline' : 'online',
        ].join('/')}
      </span>
    );
  };
  const r = await renderComponent(<Probe conversationMeta={meta} />);
  return {
    ...r,
    box,
    Probe,
    read: () => r.container.querySelector('[data-testid="c"]').textContent,
  };
};

beforeEach(() => {
  serviceCache.clear();
  remembered.clear();
  vi.clearAllMocks();
});

describe('useAssistantChoice', () => {
  it('keeps only this app’s online assistants', async () => {
    const client = fakeClient([
      svc('igt:one'),
      svc('ud:one', { extras: { model: 'm', app: 'ud', record: 4, tasks: ['assist'] } }),
      svc('igt:off', { online: false }),
    ]);
    const { box, read, unmount } = await mount(client);
    expect(box.choice.assistants.map((s) => s.serviceId)).toEqual(['igt:one']);
    expect(read()).toBe('igt:one/fixed/online');
    await unmount();
  });

  it('offers a choice only where there is more than one and no thread is bound', async () => {
    const client = fakeClient([svc('igt:one'), svc('igt:two')]);
    const { read, unmount } = await mount(client);
    expect(read()).toBe('igt:one/choose/online');
    await unmount();
  });

  it('pins a thread to the assistant it started with', async () => {
    const client = fakeClient([svc('igt:one'), svc('igt:two')]);
    const { read, unmount } = await mount(client, { serviceId: 'igt:two' });
    expect(read()).toBe('igt:two/fixed/online');
    await unmount();
  });

  it('says so when the thread’s own assistant is gone, and names a replacement', async () => {
    const client = fakeClient([svc('igt:one'), svc('igt:two')]);
    const { read, unmount } = await mount(client, { serviceId: 'igt:gone' });
    expect(read()).toBe('igt:one/choose/offline');
    await unmount();
  });

  it('takes a pick until the thread is bound', async () => {
    const client = fakeClient([svc('igt:one'), svc('igt:two')]);
    const { box, read, step, unmount } = await mount(client);
    await step(() => box.choice.choose('igt:two'));
    expect(read()).toBe('igt:two/choose/online');
    await unmount();
  });

  it('shows what it already knew while it re-checks', async () => {
    // Switching tabs used to blank the picker on every visit.
    serviceCache.set('p1', [svc('igt:cached')]);
    let settle;
    const client = {
      messages: {
        discoverServices: vi.fn(() => new Promise((r) => (settle = r))),
      },
    };
    const { box, read, step, unmount } = await mount(client);
    expect(read()).toBe('igt:cached/fixed/online');
    expect(box.choice.discovering).toBe(false);
    await step(async () => {
      settle([svc('igt:fresh')]);
    });
    expect(read()).toBe('igt:fresh/fixed/online');
    await unmount();
  });

  it('keeps what it had when discovery fails', async () => {
    serviceCache.set('p1', [svc('igt:cached')]);
    const client = { messages: { discoverServices: vi.fn().mockRejectedValue(new Error('no')) } };
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { read, unmount } = await mount(client);
    expect(read()).toBe('igt:cached/fixed/online');
    err.mockRestore();
    await unmount();
  });
});

describe('an assistant a request found gone (H13-PANEL-2)', () => {
  it('is looked for again at once, so the panel says none is online', async () => {
    const { ask } = await import('./jobs.js');
    const discover = vi
      .fn()
      .mockResolvedValueOnce([svc('igt:one')])
      .mockResolvedValue([svc('igt:one', { online: false })]);
    const gone = Object.assign(new Error("No live service 'igt:one' on this project"), {
      notLive: true,
    });
    const client = {
      messages: { discoverServices: discover, requestService: vi.fn().mockRejectedValue(gone) },
    };
    const { read, step, unmount } = await mount(client);
    expect(read()).toBe('igt:one/fixed/online');
    let said = null;
    await step(() =>
      ask({ client, projectId: 'p1' }, { serviceId: 'igt:one' }, 'c1', 'hold').catch((e) => {
        said = e.message;
      }),
    );
    expect(said).toBe('The assistant went offline.');
    expect(read()).toBe('none/fixed/online');
    await unmount();
  });

  // The server can answer 503 for a moment while the assistant is still
  // there: discovery decides, and the panel keeps it.
  it('is not called offline when discovery still finds it', async () => {
    const { ask } = await import('./jobs.js');
    const discover = vi.fn().mockResolvedValue([svc('igt:one')]);
    const refused = Object.assign(new Error("No live service 'igt:one' on this project"), {
      notLive: true,
      serviceId: 'igt:one',
    });
    const client = {
      messages: { discoverServices: discover, requestService: vi.fn().mockRejectedValue(refused) },
    };
    const { read, step, unmount } = await mount(client);
    let said = null;
    await step(() =>
      ask({ client, projectId: 'p1' }, { serviceId: 'igt:one' }, 'c1', 'hold').catch((e) => {
        said = e;
      }),
    );
    expect(said.message).toBe('The assistant did not take the request. Try again in a moment.');
    expect(said.notLive).toBeUndefined();
    expect(read()).toBe('igt:one/fixed/online');
    await unmount();
  });
});

describe('the remembered pick', () => {
  const KEY = 'igt:assistant-choice:p1';

  // An account's private store, and what discovery finds in every project.
  const account = (found, records = {}) => {
    const kept = new Map(Object.entries(records));
    return {
      kept,
      messages: { discoverServices: vi.fn(async () => found) },
      userData: {
        list: vi.fn(async (_user, { prefix }) =>
          [...kept].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })),
        ),
        put: vi.fn(async (_user, key, value) => {
          kept.set(key, value);
        }),
      },
    };
  };

  const open = async (client, props = {}) => {
    const box = {};
    const Probe = (p) => {
      box.choice = useAssistantChoice({ client, userId: 'u1', projectId: 'p1', app: 'igt', ...p });
      return null;
    };
    const r = await renderComponent(<Probe {...props} />);
    const settle = () => r.step(() => new Promise((resolve) => setTimeout(resolve, 0)));
    await settle();
    return {
      ...r,
      box,
      settle,
      answers: () => box.choice.service?.serviceId ?? null,
      show: async (p) => {
        await r.rerender(<Probe {...p} />);
        await settle();
      },
    };
  };

  const two = [svc('igt:one'), svc('igt:two')];

  it('is kept on the account and answers after a reload', async () => {
    const client = account(two);
    const first = await open(client);
    expect(first.answers()).toBe('igt:one');
    await first.step(() => first.box.choice.choose('igt:two'));
    expect(first.answers()).toBe('igt:two');
    expect(client.kept.get(KEY)).toEqual({ serviceId: 'igt:two' });
    await first.unmount();

    remembered.clear();
    const again = await open(client);
    expect(again.answers()).toBe('igt:two');
    expect(again.box.choice.canChoose).toBe(true);
    await again.unmount();
  });

  it('is of one project and one person', async () => {
    const client = account(two, { [KEY]: { serviceId: 'igt:two' } });
    const m = await open(client);
    expect(m.answers()).toBe('igt:two');
    await m.show({ projectId: 'p2' });
    expect(m.answers()).toBe('igt:one');
    await m.show({ projectId: 'p1' });
    expect(m.answers()).toBe('igt:two');
    client.kept.clear();
    await m.show({ userId: 'u2' });
    expect(m.answers()).toBe('igt:one');
    await m.unmount();
  });

  it('gives way to the first online while its assistant is offline, and is kept', async () => {
    const three = [...two, svc('igt:three', { online: false })];
    const client = account(three, { [KEY]: { serviceId: 'igt:three' } });
    const m = await open(client);
    expect(m.answers()).toBe('igt:one');
    expect(m.box.choice.wentOffline).toBe(false);
    expect(client.userData.put).not.toHaveBeenCalled();
    three[2] = svc('igt:three');
    await m.step(() => m.box.choice.refresh());
    expect(m.answers()).toBe('igt:three');
    await m.unmount();
  });

  it('does not move a conversation that has its assistant', async () => {
    const client = account(two, { [KEY]: { serviceId: 'igt:two' } });
    const m = await open(client, { meta: { id: 'c1', serviceId: 'igt:one' } });
    expect(m.answers()).toBe('igt:one');
    expect(client.userData.list).not.toHaveBeenCalled();
    await m.unmount();
  });

  it('is not changed by a stand-in picked for one conversation', async () => {
    const client = account(two, { [KEY]: { serviceId: 'igt:one' } });
    const m = await open(client, { meta: { id: 'c1', serviceId: 'igt:gone' } });
    await m.step(() => m.box.choice.choose('igt:two'));
    expect(m.answers()).toBe('igt:two');
    expect(client.userData.put).not.toHaveBeenCalled();
    await m.show({ meta: { id: 'c2', serviceId: 'igt:gone' } });
    expect(m.answers()).toBe('igt:one');
    await m.show({ meta: null });
    expect(m.answers()).toBe('igt:one');
    await m.unmount();
  });

  it('is not read where there is one assistant', async () => {
    const client = account([svc('igt:one')]);
    const m = await open(client);
    expect(m.answers()).toBe('igt:one');
    expect(client.userData.list).not.toHaveBeenCalled();
    await m.unmount();
  });

  it('is waited for, so no message goes to another assistant first', async () => {
    const client = account(two);
    let land;
    client.userData.list = vi.fn(() => new Promise((resolve) => (land = resolve)));
    const m = await open(client);
    expect(m.answers()).toBeNull();
    expect(m.box.choice.settling).toBe(true);
    await m.step(() => land([{ key: KEY, value: { serviceId: 'igt:two' } }]));
    await m.settle();
    expect(m.box.choice.settling).toBe(false);
    expect(m.answers()).toBe('igt:two');
    await m.unmount();
  });

  it('gives way to the first online when it cannot be read', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = account(two);
    client.userData.list = vi.fn().mockRejectedValue(new Error('no'));
    const m = await open(client);
    expect(m.answers()).toBe('igt:one');
    expect(m.box.choice.canChoose).toBe(true);
    err.mockRestore();
    await m.unmount();
  });

  it('holds on the page and says so when it cannot be saved', async () => {
    const client = account(two);
    client.userData.put = vi.fn().mockRejectedValue(new Error('no'));
    const m = await open(client);
    await m.step(() => m.box.choice.choose('igt:two'));
    await m.settle();
    expect(m.answers()).toBe('igt:two');
    expect(notifyError).toHaveBeenCalledTimes(1);
    // Named in the title: the server's own sentence does not say what failed.
    expect(notifyError.mock.calls[0][1]).toBe('Failed to save the choice of assistant');
    await m.unmount();
  });
});

describe('walking to another project before the first answers', () => {
  it("offers the second one's assistant, not the first one's", async () => {
    const answers = {};
    const client = {
      messages: {
        discoverServices: vi.fn((pid) => new Promise((resolve) => (answers[pid] = resolve))),
      },
    };
    const box = {};
    const Probe = ({ projectId }) => {
      box.choice = useAssistantChoice({ client, projectId, app: 'igt', meta: null });
      return null;
    };
    const r = await renderComponent(<Probe projectId="p1" />);
    await r.rerender(<Probe projectId="p2" />);
    await r.step(() => answers.p2([svc('two')]));
    await r.step(() => answers.p1([svc('one')]));
    expect(box.choice.service.serviceId).toBe('two');
    await r.unmount();
  });
});
