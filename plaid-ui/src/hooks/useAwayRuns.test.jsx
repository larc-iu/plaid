import { describe, it, expect, vi, beforeEach } from 'vitest';
import { StrictMode, useEffect } from 'react';
import { renderComponent } from '../test/renderComponent.jsx';
import { drawn } from '../test/toasts.jsx';

// A run whose document was left is announced once, on the page the person is
// on as it ends, with a link to the document (Luke, 2026-12-23). The hooks
// here are the real ones: the document's page (useServiceRun, useWriteLock,
// useResumedRun) and the shell around it (useAwayRuns). Only the client and
// the toasts are not.

const toasts = vi.hoisted(() => []);
vi.mock('sonner', () => {
  const record = (kind) => (title, options) => toasts.push({ kind, title, ...options });
  const toast = record('info');
  for (const kind of ['success', 'error', 'warning']) toast[kind] = record(kind);
  toast.dismiss = () => {};
  return { toast };
});
vi.mock('./useServiceSpot.js', () => ({
  useServiceSpot: () => ({
    service: { serviceId: 'svc' },
    params: { errors: {}, coerced: () => ({}) },
  }),
}));

const { useAwayRuns } = await import('./useAwayRuns.js');
const { useResumedRun } = await import('./useResumedRun.js');
const { useServiceRequest } = await import('./useServiceRequest.js');
const { useServiceRun } = await import('./useServiceRun.js');
const { useWriteLock } = await import('./useWriteLock.js');
const {
  readRunRecord,
  seeRun,
  writeRunRecord,
  followInTab,
  clearRunRecord,
  __resetUnloadingForTests,
} = await import('../domain/runRecord.js');

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

// A server holding one request, as core does: an attach to one still running
// answers when it ends, and to one that is over at once.
const makeServer = () => {
  const answers = [];
  let over = null;
  const settle = (fn, value) => {
    over = [fn, value];
    for (const answer of answers.splice(0)) answer[fn](value);
  };
  const wait = () => new Promise((resolve, reject) => answers.push({ resolve, reject }));
  const client = {
    documents: { get: vi.fn(async () => ({ version: 1, name: 'Story 1' })) },
    messages: {
      discoverServices: vi.fn(async () => []),
      requestService: vi.fn((...args) => {
        args[6].onAccepted?.();
        return wait();
      }),
      attachServiceRequest: vi.fn(async () => {
        if (!over) return wait();
        if (over[0] === 'reject') throw over[1];
        return over[1];
      }),
    },
  };
  return {
    client,
    finish: (result) => settle('resolve', result),
    fail: (error) => settle('reject', error),
    // Reachable again, the request still running.
    back: () => (over = null),
  };
};

const notices = {
  parse: ({ parsed }) =>
    parsed
      ? { level: 'success', title: 'Parsed', message: `Parsed ${parsed} sentences.` }
      : { level: 'warning', title: 'Nothing parsed', message: 'Sentence 1 failed.', sticky: true },
};
const copy = { successTitle: 'Parsed', errorTitle: 'Failed to parse', notice: notices.parse };

let page; // what the open document's page offers
const Document = ({ client, doc }) => {
  const lock = useWriteLock();
  useResumedRun(client, doc, lock.acquire, notices, 'd1');
  const request = useServiceRequest(client);
  const { start } = useServiceRun({
    request,
    task: 'parse',
    projectId: 'p1',
    doc,
    acquireWriteLock: lock.acquire,
    label: 'Parse',
    copy,
  });
  useEffect(() => {
    page = { start, held: lock.held };
  });
  return null;
};
const App = ({ server, open = false, doc }) => {
  useAwayRuns(server.client, notices);
  return open ? <Document client={server.client} doc={doc} /> : null;
};

const doc = { id: 'd1', reload: vi.fn(async () => {}), _reload: vi.fn(async () => {}) };

const setUp = async (Wrap = ({ children }) => children) => {
  const server = makeServer();
  const at = (open) => (
    <Wrap>
      <App server={server} open={open} doc={doc} />
    </Wrap>
  );
  const view = await renderComponent(at(true));
  await view.step(async () => {
    page.start();
    await tick();
  });
  const show = async (open) => {
    await view.rerender(at(open));
    await view.step(tick);
  };
  return { server, view, show, step: (fn) => view.step(async () => (fn(), await tick())) };
};

const link = '#/projects/p1/documents/d1';

beforeEach(() => {
  __resetUnloadingForTests();
  localStorage.clear();
  sessionStorage.clear();
  toasts.length = 0;
  doc._reload.mockClear();
});

describe('a run whose document was left', () => {
  it.each([
    ['', undefined],
    [' (StrictMode)', StrictMode],
  ])('is announced once where the person is, with a link, not again on return%s', async (_, W) => {
    const { server, show, step } = await setUp(W);
    await show(false);
    expect(toasts).toEqual([]);
    await step(() => server.finish({ parsed: 3 }));
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({ kind: 'success', title: 'Parsed' });
    expect(drawn(toasts[0].description)).toEqual({
      text: ['Parsed 3 sentences.', 'Story 1'],
      links: [link],
    });
    expect(readRunRecord('d1')).toBe(null);
    // Asked of the request still open, not of the server again.
    expect(server.client.messages.attachServiceRequest).not.toHaveBeenCalled();

    await show(true);
    expect(toasts).toHaveLength(1);
  });

  it('is said to have failed as a failure', async () => {
    const { server, show, step } = await setUp();
    await show(false);
    await step(() => server.fail(new Error('The model is not loaded')));
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({ kind: 'error', title: 'Parse' });
    expect(drawn(toasts[0].description).text).toEqual([
      'Parse failed: The model is not loaded.',
      'Story 1',
    ]);
  });

  it('is not said to have failed when the server forgot it, since it may have finished', async () => {
    const { server, show, step } = await setUp();
    await show(false);
    await step(() => server.fail(Object.assign(new Error('gone'), { requestGone: true })));
    expect(toasts).toMatchObject([{ kind: 'warning', title: 'Parse' }]);
    expect(drawn(toasts[0].description).text).toEqual([
      'The server no longer has this request. How it ended is not known.',
      'Story 1',
    ]);
    expect(readRunRecord('d1')).toBe(null);
  });

  it('keeps a notice that names what failed until it is closed', async () => {
    const { server, show, step } = await setUp();
    await show(false);
    await step(() => server.finish({ parsed: 0 }));
    expect(toasts).toMatchObject([{ kind: 'warning', duration: Infinity }]);
  });

  it('is announced on the document alone when it is open again by then', async () => {
    const { server, show, step } = await setUp();
    await show(false);
    await show(true);
    expect(page.held).toMatchObject({ label: 'Parse' });
    await step(() => server.finish({ parsed: 3 }));
    expect(toasts).toEqual([
      { kind: 'success', title: 'Parsed', description: 'Parsed 3 sentences.' },
    ]);
    await show(false);
    expect(toasts).toHaveLength(1);
  });

  it('is announced once when the document was opened and left again', async () => {
    const { server, show, step } = await setUp();
    for (const open of [false, true, false, true, false]) await show(open);
    await step(() => server.finish({ parsed: 3 }));
    expect(toasts).toHaveLength(1);
    expect(drawn(toasts[0].description).links).toEqual([link]);
  });

  it('is announced on leaving when it ended while the document was still loading', async () => {
    const { server, view, show, step } = await setUp();
    await show(false);
    await view.rerender(<App server={server} open doc={null} />);
    await step(() => server.finish({ parsed: 3 }));
    expect(toasts).toEqual([]);
    await view.rerender(<App server={server} />);
    await view.step(tick);
    expect(toasts).toHaveLength(1);
  });

  it.each([
    ['ended', (server) => server.finish({ parsed: 3 }), 'success'],
    ['failed', (server) => server.fail(new Error('The model is not loaded')), 'error'],
  ])('is not said again when left as the results load: %s', async (_, end, kind) => {
    const { server, show, step } = await setUp();
    let loaded;
    doc.reload.mockImplementationOnce(() => new Promise((resolve) => (loaded = resolve)));
    await step(() => end(server));
    expect(toasts).toMatchObject([{ kind }]);
    await show(false);
    await step(() => loaded());
    expect(toasts).toHaveLength(1);
    expect(readRunRecord('d1')).toBe(null);
  });

  it('is said once when left as a stopped run asks what it changed', async () => {
    const { server, show, step } = await setUp();
    let read;
    server.client.documents.get.mockImplementationOnce(() => new Promise((r) => (read = r)));
    await step(() => server.finish({ stopped: true }));
    expect(toasts).toEqual([]);
    await show(false);
    await step(() => read({ version: 2 }));
    expect(toasts).toHaveLength(1);
    expect(drawn(toasts[0].description).links).toEqual([link]);
  });

  it('says contact was lost, and keeps the record for the document', async () => {
    const { server, show, step } = await setUp();
    await show(false);
    await step(() => server.fail(Object.assign(new Error('silence'), { pending: true })));
    expect(toasts).toHaveLength(1);
    expect(drawn(toasts[0].description).text).toEqual([
      'Lost contact with the service. It is still running.',
      'Story 1',
    ]);
    expect(readRunRecord('d1')).toMatchObject({ label: 'Parse' });
  });

  it('is followed again when left again after contact was lost', async () => {
    const { server, show, step } = await setUp();
    await show(false);
    await step(() => server.fail(Object.assign(new Error('silence'), { pending: true })));
    server.back();
    await show(true);
    expect(page.held).toMatchObject({ label: 'Parse' });
    await show(false);
    await step(() => server.finish({ parsed: 3 }));
    expect(toasts).toHaveLength(2);
    expect(toasts[1]).toMatchObject({ kind: 'success', title: 'Parsed' });
  });

  it("names the part a request of several was, a channel's speaker", async () => {
    const server = makeServer();
    const view = await renderComponent(<App server={server} />);
    const run = seeRun('r-anna');
    await view.step(async () => {
      writeRunRecord('d1', {
        requestId: 'r-anna',
        projectId: 'p1',
        label: 'Transcribe',
        task: 'parse',
        part: 'Anna',
      });
      run.resolve({ parsed: 3 });
      await tick();
    });
    expect(drawn(toasts[0].description).text).toEqual(['Anna: Parsed 3 sentences.', 'Story 1']);
  });

  it('is not announced for a document that is gone', async () => {
    const { server, show, step } = await setUp();
    await show(false);
    server.client.documents.get.mockRejectedValue(Object.assign(new Error('no'), { status: 404 }));
    await step(() => server.finish({ parsed: 3 }));
    expect(toasts).toEqual([]);
  });

  it('names the steps that did not run at once, when left between two steps', async () => {
    const server = makeServer();
    const view = await renderComponent(<App server={server} />);
    await view.step(async () => {
      writeRunRecord('d1', { projectId: 'p1', label: 'Auto-analyze', stepsAfter: ['Gloss'] });
      await tick();
    });
    expect(toasts).toMatchObject([{ kind: 'warning', title: 'Auto-analyze' }]);
    expect(drawn(toasts[0].description).text).toEqual(['Gloss did not run.', 'Story 1']);
    expect(readRunRecord('d1')).toBe(null);
  });

  it('says each request of a run that goes on to the next one', async () => {
    const { server, show, step } = await setUp();
    await show(false);
    const next = seeRun('r2');
    await step(() => {
      server.finish({ parsed: 3 });
      writeRunRecord('d1', { requestId: 'r2', projectId: 'p1', label: 'Parse', task: 'parse' });
    });
    expect(toasts).toHaveLength(1);
    await step(() => next.resolve({ parsed: 2 }));
    expect(toasts.map(({ description }) => drawn(description).text[0])).toEqual([
      'Parsed 3 sentences.',
      'Parsed 2 sentences.',
    ]);
  });
});

describe('after a reload', () => {
  // The record and the tab's mark are what a reload keeps.
  const reloaded = async ({ thisTab = true, before } = {}) => {
    const server = makeServer();
    localStorage.setItem(
      'plaid_igt_run_d1',
      JSON.stringify({ requestId: 'r-old', projectId: 'p1', label: 'Parse', task: 'parse' }),
    );
    if (thisTab) followInTab('d1');
    before?.(server);
    const view = await renderComponent(
      <StrictMode>
        <App server={server} />
      </StrictMode>,
    );
    await view.step(tick);
    return { server, step: (fn) => view.step(async () => (fn(), await tick())) };
  };

  it('a run still going is announced on the page the person is on', async () => {
    const { server, step } = await reloaded();
    expect(toasts).toEqual([]);
    await step(() => server.finish({ parsed: 3 }));
    expect(toasts).toHaveLength(1);
    expect(readRunRecord('d1')).toBe(null);
  });

  it('a run that ended as the page reloaded is announced once', async () => {
    await reloaded({ before: (server) => server.finish({ parsed: 3 }) });
    expect(toasts).toHaveLength(1);
    expect(drawn(toasts[0].description).links).toEqual([link]);
    expect(readRunRecord('d1')).toBe(null);
  });

  it('a run of the person signed in here before is not announced to the next one', async () => {
    localStorage.setItem('userId', 'b@x.org');
    const { server, step } = await reloaded();
    expect(server.client.messages.attachServiceRequest).not.toHaveBeenCalled();
    await step(() => server.finish({ parsed: 3 }));
    expect(toasts).toEqual([]);
  });

  it("another tab's run is left to it", async () => {
    const { server } = await reloaded({ thisTab: false });
    expect(server.client.messages.attachServiceRequest).not.toHaveBeenCalled();
    expect(readRunRecord('d1')).not.toBe(null);
    clearRunRecord('d1');
  });
});
