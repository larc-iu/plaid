import { describe, it, expect, vi, beforeEach } from 'vitest';

import { renderComponent } from '../test/renderComponent.jsx';

// The toasts are what this hook is FOR: three of the bugs in its history were
// about which one it said, not about what it did.
vi.mock('../lib/notify.js', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
  notifyWarning: vi.fn(),
}));

const notify = await import('../lib/notify.js');
const { useServiceRequest } = await import('./useServiceRequest.js');

// A client whose one service request answers however the test says.
const fakeClient = (answer) => ({
  messages: {
    requestService: vi.fn(async () => {
      const result = answer();
      if (result instanceof Error) throw result;
      return result;
    }),
    discoverServices: vi.fn(async () => []),
    cancelServiceRequest: vi.fn(async () => {}),
    attachServiceRequest: vi.fn(async () => ({})),
  },
});

const mount = async (client) => {
  const seen = { current: null };
  const Probe = () => {
    seen.current = useServiceRequest(client);
    return null;
  };
  const r = await renderComponent(<Probe />);
  return { ...r, hook: () => seen.current };
};

const COPY = {
  successTitle: 'Tokenization complete',
  successMessage: 'The document was tokenized.',
  errorTitle: 'Tokenization failed',
  errorMessage: 'Could not tokenize the document.',
  stoppedTitle: 'Tokenization',
};

const run = async (r, options = COPY) => {
  let thrown = null;
  await r.step(async () => {
    try {
      await r.hook().requestService('p1', 'd1', 'svc', {}, options);
    } catch (err) {
      thrown = err;
    }
  });
  return thrown;
};

beforeEach(() => {
  for (const fn of Object.values(notify)) fn.mockClear();
});

describe('a run that was stopped', () => {
  it('is neither congratulated nor reported as a failure', async () => {
    // `stopped: true` comes back as an ordinary RESULT: the service was asked
    // and agreed. Three separate bugs came of reading it as a success, and one
    // of them titled it "Tokenization Complete. Stopped."
    const r = await mount(fakeClient(() => ({ stopped: true })));
    const thrown = await run(r);

    expect(thrown).toBe(null);
    expect(notify.notifySuccess).not.toHaveBeenCalled();
    expect(notify.notifyError).not.toHaveBeenCalled();
    expect(notify.notifyInfo).toHaveBeenCalledWith(
      'Stopped partway. Earlier results are in the document.',
      'Tokenization',
    );
    // Not 100%: nothing finished.
    expect(r.hook().progressPercent).toBe(null);
    expect(r.hook().progressMessage).toBe('Stopped.');
    await r.unmount();
  });

  it('lets a caller who can read the counts warn instead of congratulating', async () => {
    // A service reports a per-item failure in its counts rather than by failing
    // the request, so a run where every sentence failed still comes back a
    // success with its counts at zero.
    const r = await mount(fakeClient(() => ({ words: 0 })));
    await run(r, {
      ...COPY,
      notice: (result) =>
        result.words === 0
          ? { level: 'warning', title: 'Nothing to do', message: 'No word was written.' }
          : null,
    });

    expect(notify.notifySuccess).not.toHaveBeenCalled();
    expect(notify.notifyWarning).toHaveBeenCalledWith('No word was written.', 'Nothing to do');
    await r.unmount();
  });

  it('keeps a sticky notice on screen until it is dismissed', async () => {
    // A notice naming each failed sentence is the only record of them.
    const r = await mount(fakeClient(() => ({ failed: 1 })));
    await run(r, {
      ...COPY,
      notice: () => ({
        level: 'success',
        title: 'Drafted 2 sentences',
        message: 'Failed to draft sentence 3: The reply was cut off at the token limit.',
        sticky: true,
      }),
    });

    expect(notify.notifySuccess).toHaveBeenCalledWith(
      'Failed to draft sentence 3: The reply was cut off at the token limit.',
      'Drafted 2 sentences',
      { duration: Infinity },
    );
    await r.unmount();
  });
});

describe('a run the client stopped waiting for', () => {
  it('says it is still going, rather than that it failed', async () => {
    // `pending` means the client gave up but the REQUEST did not: the service
    // goes on working and goes on writing. Calling that a failure is false, and
    // the caller keeps its run record so a reload can rejoin.
    const err = Object.assign(new Error('Timed out'), { pending: true });
    const r = await mount(fakeClient(() => err));
    const thrown = await run(r);

    expect(thrown).toBe(err);
    expect(notify.notifyError).not.toHaveBeenCalled();
    expect(notify.notifyWarning).toHaveBeenCalledWith(
      'Lost contact with the service. It is still running. Reload to pick it back up.',
      'Tokenization',
    );
    expect(r.hook().progressMessage).toBe('Lost contact with the service.');
    await r.unmount();
  });

  it('marks what it has already said, so a caller does not say it twice', async () => {
    // Auto-analyze toasted every service failure twice: its own guard was
    // `if (!isProcessing)`, read from a closure fixed at the render where Run
    // was pressed. The flag is the fix that does not depend on a closure.
    const err = new Error('The service broke');
    const r = await mount(fakeClient(() => err));
    const thrown = await run(r);

    expect(thrown).toBe(err);
    expect(err.reported).toBe(true);
    expect(notify.notifyError).toHaveBeenCalledWith('The service broke', 'Tokenization failed');
    await r.unmount();
  });
});

// REV-RUN-1: a page that has been left mid-run (Auto-analyze stops after the
// step in flight) said the step out loud wherever the person had gone, while
// the page they come back to says it again. `quiet` is read when the request
// settles, not when it starts.
describe('a request whose page asks for quiet', () => {
  it.each([
    ['a success', () => ({ words: 3 })],
    ['a stop', () => ({ stopped: true })],
    ['a failure', () => new Error('The service broke')],
    ['lost contact', () => Object.assign(new Error('Timed out'), { pending: true })],
  ])('says nothing of %s once quiet, and still marks a failure said', async (_, answer) => {
    let left = false;
    let settle;
    const client = fakeClient(answer);
    const asked = client.messages.requestService;
    asked.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          settle = () => {
            const result = answer();
            return result instanceof Error ? reject(result) : resolve(result);
          };
        }),
    );
    const r = await mount(client);
    let thrown = null;
    let going;
    await r.step(() => {
      going = r
        .hook()
        .requestService('p1', 'd1', 'svc', {}, { ...COPY, quiet: () => left })
        .catch((err) => {
          thrown = err;
        });
    });
    left = true;
    await r.step(async () => {
      settle();
      await going;
    });
    for (const fn of Object.values(notify)) expect(fn).not.toHaveBeenCalled();
    if (thrown) expect(thrown.reported).toBe(true);
    await r.unmount();
  });
});

// A client whose discovery answers only when the test says so, one deferred
// promise per project.
const deferredDiscovery = () => {
  const pending = new Map();
  return {
    settle: (projectId, services) => pending.get(projectId)(services),
    client: {
      messages: {
        requestService: vi.fn(async () => ({})),
        discoverServices: vi.fn(
          (projectId) => new Promise((resolve) => pending.set(projectId, resolve)),
        ),
        cancelServiceRequest: vi.fn(async () => {}),
        attachServiceRequest: vi.fn(async () => ({})),
      },
    },
  };
};

describe('discovery while the screen moves on', () => {
  // One route component serves every document of every project in plaid-ud, so
  // this hook outlives a project. A discovery for the project just left used to
  // fill the method lists of the one just opened, and the re-entrancy guard
  // made the new project's own discovery a silent no-op, so its list was
  // dropped rather than raced.

  it('lets the newest project win, whichever answer lands first', async () => {
    const d = deferredDiscovery();
    const r = await mount(d.client);
    await r.step(() => {
      r.hook().discoverServices('A');
      r.hook().discoverServices('B');
    });
    expect(d.client.messages.discoverServices).toHaveBeenCalledTimes(2);

    // B answers, then the abandoned A answers late.
    await r.step(async () => d.settle('B', [{ serviceId: 'b' }]));
    expect(r.hook().availableServices).toEqual([{ serviceId: 'b' }]);
    await r.step(async () => d.settle('A', [{ serviceId: 'a' }]));
    expect(r.hook().availableServices).toEqual([{ serviceId: 'b' }]);
    expect(r.hook().isDiscovering).toBe(false);
    await r.unmount();
  });

  it('keeps the newest project even when the abandoned one answers first', async () => {
    const d = deferredDiscovery();
    const r = await mount(d.client);
    await r.step(() => {
      r.hook().discoverServices('A');
      r.hook().discoverServices('B');
    });
    await r.step(async () => d.settle('A', [{ serviceId: 'a' }]));
    expect(r.hook().availableServices).toEqual([]);
    // And the spinner is still the newest call's to turn off.
    expect(r.hook().isDiscovering).toBe(true);

    await r.step(async () => d.settle('B', [{ serviceId: 'b' }]));
    expect(r.hook().availableServices).toEqual([{ serviceId: 'b' }]);
    expect(r.hook().isDiscovering).toBe(false);
    await r.unmount();
  });

  it('still asks once for one project', async () => {
    const d = deferredDiscovery();
    const r = await mount(d.client);
    await r.step(() => {
      r.hook().discoverServices('A');
      r.hook().discoverServices('A');
      r.hook().discoverServices('A');
    });
    expect(d.client.messages.discoverServices).toHaveBeenCalledTimes(1);
    await r.step(async () => d.settle('A', [{ serviceId: 'a' }]));
    expect(r.hook().availableServices).toEqual([{ serviceId: 'a' }]);
    await r.unmount();
  });

  // SCL3-6: each tab of a document page and the assistant read the services
  // list on mount, so one open asked for the same list up to twelve times.
  it('shares one read with every other reader of the same list asking at the same time', async () => {
    const d = deferredDiscovery();
    const r1 = await mount(d.client);
    const r2 = await mount(d.client);
    await r1.step(() => {
      r1.hook().discoverServices('A');
      r2.hook().discoverServices('A');
    });
    expect(d.client.messages.discoverServices).toHaveBeenCalledTimes(1);
    await r1.step(async () => d.settle('A', [{ serviceId: 'a' }]));
    expect(r1.hook().availableServices).toEqual([{ serviceId: 'a' }]);
    expect(r2.hook().availableServices).toEqual([{ serviceId: 'a' }]);
    // Each has a list of its own.
    expect(r1.hook().availableServices).not.toBe(r2.hook().availableServices);
    await r1.unmount();
    await r2.unmount();
  });

  it('asks again for a project it has finished with', async () => {
    const d = deferredDiscovery();
    const r = await mount(d.client);
    // Nothing is awaited on the calls themselves: a discovery only settles
    // when the test says so, and awaiting one here would wait forever.
    await r.step(() => {
      r.hook().discoverServices('A');
    });
    await r.step(async () => d.settle('A', [{ serviceId: 'a' }]));
    await r.step(() => {
      r.hook().discoverServices('A');
    });
    expect(d.client.messages.discoverServices).toHaveBeenCalledTimes(2);
    await r.unmount();
  });

  it('empties the list when the newest project cannot be asked', async () => {
    const client = {
      messages: {
        requestService: vi.fn(async () => ({})),
        discoverServices: vi.fn(async () => {
          throw new Error('HTTP 500 boom at http://localhost:8085/api/v1/messages');
        }),
        cancelServiceRequest: vi.fn(async () => {}),
        attachServiceRequest: vi.fn(async () => ({})),
      },
    };
    const r = await mount(client);
    await r.step(() => r.hook().discoverServices('A'));
    expect(r.hook().availableServices).toEqual([]);
    expect(r.hook().isDiscovering).toBe(false);
    await r.unmount();
  });
});

describe('what a failed run says', () => {
  it('shows no request URL and no bare id', async () => {
    const err = new Error(
      'HTTP 423 locked 11111111-2222-3333-4444-555555555555 at http://localhost:8085/api/v1/x',
    );
    err.status = 423;
    const r = await mount(fakeClient(() => err));
    await run(r);

    const [said] = notify.notifyError.mock.calls[0];
    expect(said).not.toMatch(/http/);
    expect(said).not.toMatch(/1111/);
    expect(said).toMatch(/being edited right now/);
    // The progress line is on screen for as long as the dialog is, so it says
    // the same thing rather than the raw message.
    expect(r.hook().progressMessage).toBe(said);
    await r.unmount();
  });
});

describe('what the hook hands back', () => {
  it('is over when it is over, whichever way it ended', async () => {
    const r = await mount(fakeClient(() => new Error('nope')));
    await run(r);
    expect(r.hook().isProcessing).toBe(false);
    await r.unmount();
  });

  it('carries no state nothing reads', async () => {
    // `processStatus`, `processError` and `clearProcessStatus` were an API that
    // nothing called, and `attachToRequest` left the status at 'started' on a
    // failure, which was invisible for exactly that reason.
    const r = await mount(fakeClient(() => ({})));
    expect(Object.keys(r.hook()).sort()).toEqual([
      'attachToRequest',
      'availableServices',
      'cancelRequest',
      'discoverServices',
      'hasServices',
      'isDiscovering',
      'isProcessing',
      'progressMessage',
      'progressPercent',
      'requestService',
    ]);
    await r.unmount();
  });
});

// N2-SERVICES-4: the toast named the service by its id ("No live service
// 'asr:whisper-asr' on this project").
describe('useServiceRequest: a service that is not running', () => {
  beforeEach(() => vi.clearAllMocks());

  const notLive = () =>
    Object.assign(new Error("No live service 'svc' on this project"), {
      notLive: true,
      serviceId: 'svc',
    });

  it('is named as the person knows it', async () => {
    const client = fakeClient(notLive);
    client.messages.discoverServices = vi.fn(async () => [
      { serviceId: 'svc', serviceName: 'Whisper ASR' },
    ]);
    const r = await mount(client);
    await r.step(async () => {
      await r.hook().discoverServices('p1');
    });
    await run(r);
    expect(notify.notifyError).toHaveBeenCalledWith(
      'Whisper ASR is not running on this project.',
      COPY.errorTitle,
    );
    await r.unmount();
  });

  it('is "the service" when it was never discovered', async () => {
    const r = await mount(fakeClient(notLive));
    await run(r);
    expect(notify.notifyError).toHaveBeenCalledWith(
      'The service is not running on this project.',
      COPY.errorTitle,
    );
    await r.unmount();
  });
});

// A run whose dialog waits to see it start: the client says when the service
// has taken the request, and a refusal before then carries the words its toast
// would have used, for a dialog that says them instead (`quiet`).
describe('a run that has to start before its dialog closes', () => {
  beforeEach(() => vi.clearAllMocks());

  it('calls onAccepted when the client says the request was taken', async () => {
    const client = fakeClient(() => ({}));
    const r = await mount(client);
    const onAccepted = vi.fn();
    await r.step(async () => {
      await r.hook().requestService('p1', 'd1', 'svc', {}, { ...COPY, onAccepted });
    });
    expect(onAccepted).not.toHaveBeenCalled();
    client.messages.requestService.mock.calls[0][6].onAccepted('r');
    expect(onAccepted).toHaveBeenCalledWith('r');
    expect(client.messages.cancelServiceRequest).not.toHaveBeenCalled();
    await r.unmount();
  });

  // Stop is on the banner before the request is out, and the server keeps no
  // cancel for a request it has not seen.
  it('does not send a request stopped while the version is read', async () => {
    const client = fakeClient(() => ({}));
    let version;
    client.documents = { get: vi.fn(() => new Promise((done) => (version = done))) };
    const r = await mount(client);
    let ended;
    await r.step(async () => {
      ended = r.hook().requestService('p1', 'd1', 'svc', {}, { ...COPY, runName: 'Parse' });
    });
    await r.step(() => r.hook().cancelRequest());
    await r.step(async () => {
      version({ version: 3 });
      await ended;
    });
    expect(client.messages.requestService).not.toHaveBeenCalled();
    expect(await ended).toEqual({ stopped: true });
    expect(notify.notifyInfo).toHaveBeenCalledWith('Nothing was written.', COPY.stoppedTitle);
    await r.unmount();
  });

  it('asks again to stop a request the server had not taken yet', async () => {
    let finish;
    const client = fakeClient(() => new Promise((done) => (finish = done)));
    client.messages.cancelServiceRequest.mockRejectedValueOnce(new Error('404'));
    const r = await mount(client);
    let ended;
    await r.step(async () => {
      ended = r.hook().requestService('p1', 'd1', 'svc', {}, COPY);
    });
    await r.step(() => r.hook().cancelRequest());
    const [project, , , , , , { requestId, onAccepted }] =
      client.messages.requestService.mock.calls[0];
    await r.step(async () => onAccepted(requestId));
    expect(client.messages.cancelServiceRequest.mock.calls).toEqual([
      [project, requestId],
      [project, requestId],
    ]);
    await r.step(async () => {
      finish({ stopped: true });
      await ended;
    });
    await r.unmount();
  });

  it('says nothing of a success its caller words itself', async () => {
    const r = await mount(fakeClient(() => ({})));
    await run(r, { ...COPY, successMessage: null });
    expect(notify.notifySuccess).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('puts the words of a quiet refusal on the error', async () => {
    const r = await mount(
      fakeClient(() =>
        Object.assign(new Error("No live service 'svc' on this project"), {
          notLive: true,
          serviceId: 'svc',
        }),
      ),
    );
    const thrown = await run(r, { ...COPY, quiet: () => true });
    expect(thrown.said).toBe('The service is not running on this project.');
    expect(notify.notifyError).not.toHaveBeenCalled();
    await r.unmount();
  });
});

// A stopped run that reads the document's version says what it finds, and a
// caller's own stop words, more exact and still true, win when the document
// did not change: umr Compare's "No report was written." (REV-G5-R2-2).
describe('a stopped run that reads the version', () => {
  const versioned = (versions) => ({
    ...fakeClient(() => ({ stopped: true })),
    documents: {
      get: vi.fn(async () => ({ version: versions.length > 1 ? versions.shift() : versions[0] })),
    },
  });
  const said = () => notify.notifyInfo.mock.calls.map(([message]) => message);

  it.each([
    [[3, 3], 'No report was written.'],
    [[3, 4], 'The document changed during the run.'],
  ])('with its own stop words and versions %o says %s', async (versions, words) => {
    const r = await mount(versioned(versions));
    await run(r, { ...COPY, runName: 'Compare', stoppedMessage: 'No report was written.' });
    expect(said()).toEqual([words]);
    await r.unmount();
  });

  it('without its own stop words says nothing was written when nothing changed', async () => {
    const r = await mount(versioned([3, 3]));
    await run(r, { ...COPY, runName: 'Draft' });
    expect(said()).toEqual(['Nothing was written.']);
    await r.unmount();
  });

  it('keeps the hedged words when the version cannot be read', async () => {
    const r = await mount(fakeClient(() => ({ stopped: true })));
    await run(r, { ...COPY, runName: 'Draft' });
    expect(said()).toEqual(['Stopped partway. Earlier results are in the document.']);
    await r.unmount();
  });
});

// H3-10-4: a run the server stopped at a version mismatch said "Redo your
// edit." to a person who had made none, and "Run Parse again to finish." of a
// parse that had written nothing.
describe('a run stopped because the document changed elsewhere', () => {
  it('names the change and the run, and asks for no edit to be redone', async () => {
    const err = new Error('HTTP 409 Document version mismatch');
    const client = {
      ...fakeClient(() => err),
      documents: {
        get: vi.fn().mockResolvedValueOnce({ version: 3 }).mockResolvedValue({ version: 4 }),
      },
    };
    const r = await mount(client);
    await run(r, { ...COPY, runName: 'Parse' });
    const [said] = notify.notifyError.mock.calls[0];
    expect(said).toBe('Changed elsewhere during the run. Run Parse again.');
    await r.unmount();
  });
});

// core-users-services-r5#1: a run the server forgot in a restart was said to
// be "still running", and the page never read what it had written. The run may
// have finished (its result is kept fifteen minutes), or be in its writes
// still, so it is not said to have failed, nor to have written nothing.
describe('a run the server no longer has', () => {
  it.each([
    [4, ' The document changed during the run.'],
    [3, ''],
  ])('is not said to have failed or to have written nothing (version %i)', async (now, became) => {
    const err = Object.assign(new Error('The server no longer has this request.'), {
      requestGone: true,
    });
    const client = {
      ...fakeClient(() => err),
      documents: {
        get: vi.fn().mockResolvedValueOnce({ version: 3 }).mockResolvedValue({ version: now }),
      },
    };
    const r = await mount(client);
    await run(r, { ...COPY, runName: 'Parse' });
    expect(notify.notifyError).not.toHaveBeenCalled();
    const [said] = notify.notifyWarning.mock.calls[0];
    expect(said).toBe(
      `The server no longer has this request. How it ended is not known.${became}`,
    );
    await r.unmount();
  });
});
