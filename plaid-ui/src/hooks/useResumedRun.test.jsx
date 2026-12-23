import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderComponent } from '../test/renderComponent.jsx';

// A run rejoined after a reload takes the write lock again. Its banner clock
// must go on from when the run began, not start again at 0:00.

// Still running by default: the rejoin never settles within the test.
let attach = () => new Promise(() => {});
vi.mock('./useServiceRequest.js', () => ({
  useServiceRequest: () => ({
    attachToRequest: (...args) => attach(...args),
    cancelRequest: () => {},
    progressPercent: null,
    progressMessage: '',
  }),
}));

const notify = vi.hoisted(() => ({
  notifySuccess: vi.fn(),
  notifyWarning: vi.fn(),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
}));
vi.mock('../lib/notify.js', () => notify);

const { useResumedRun } = await import('./useResumedRun.js');
const { writeRunRecord, readRunRecord } = await import('../domain/runRecord.js');

describe('useResumedRun', () => {
  beforeEach(() => {
    localStorage.clear();
    attach = () => new Promise(() => {});
    Object.values(notify).forEach((f) => f.mockClear());
  });

  it('hands the lock the start the run record carries', async () => {
    // The run began five minutes before this page loaded.
    const startedAt = Date.now() - 5 * 60_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(startedAt);
    writeRunRecord('d1', { requestId: 'r1', projectId: 'p1', label: 'Draft' });
    clock.mockRestore();
    expect(readRunRecord('d1').startedAt).toBe(startedAt);

    const lock = { step: vi.fn(), report: vi.fn(), onProgress: vi.fn(), release: vi.fn() };
    const acquire = vi.fn(() => lock);
    const Probe = () => {
      useResumedRun({}, { id: 'd1', _reload: async () => {} }, acquire);
      return null;
    };
    await renderComponent(<Probe />);

    expect(acquire).toHaveBeenCalledTimes(1);
    expect(acquire.mock.calls[0][0]).toBe('Draft');
    expect(acquire.mock.calls[0][1].startedAt).toBe(startedAt);
  });

  // A run that finished while the page was away says what the page that
  // started it would have said: the app's words for the counts, by the run's
  // task (R18). A draft that failed every sentence must not be announced as
  // finished.
  const drafted = (result) =>
    result.drafted
      ? { level: 'success', title: `Drafted ${result.drafted}`, message: '' }
      : { level: 'warning', title: 'Nothing drafted', message: 'Sentence 1 failed.', sticky: true };
  const rejoin = async (
    result,
    {
      task = 'draft-graph',
      notices = { 'draft-graph': drafted },
      label = 'Draft',
      stepsAfter,
      step: stepName,
      fails,
    } = {},
  ) => {
    writeRunRecord('d1', {
      requestId: 'r1',
      projectId: 'p1',
      label,
      task,
      ...(stepsAfter ? { stepsAfter } : {}),
      ...(stepName ? { step: stepName } : {}),
    });
    attach = () => (fails ? Promise.reject(fails) : Promise.resolve(result));
    const lock = { step: vi.fn(), report: vi.fn(), onProgress: vi.fn(), release: vi.fn() };
    const Probe = () => {
      useResumedRun({}, { id: 'd1', _reload: async () => {} }, () => lock, notices);
      return null;
    };
    const view = await renderComponent(<Probe />);
    await view.step(() => new Promise((r) => setTimeout(r, 0)));
    await view.unmount();
    expect(lock.release).toHaveBeenCalled();
  };

  it("words the counts as the task's notice does, a warning sticky", async () => {
    await rejoin({ drafted: 0, sentencesFailed: [{ sentence: 1, reason: 'x' }] });
    expect(notify.notifySuccess).not.toHaveBeenCalled();
    expect(notify.notifyWarning).toHaveBeenCalledWith('Sentence 1 failed.', 'Nothing drafted', {
      duration: Infinity,
    });
  });

  it('says nothing and keeps the record once the document is left again', async () => {
    writeRunRecord('d1', { requestId: 'r1', projectId: 'p1', label: 'Draft' });
    let finish;
    attach = () => new Promise((done) => (finish = done));
    const lock = { step: vi.fn(), report: vi.fn(), onProgress: vi.fn(), release: vi.fn() };
    const acquire = vi.fn(() => lock);
    const Probe = () => {
      useResumedRun({}, { id: 'd1', _reload: async () => {} }, acquire);
      return null;
    };
    const view = await renderComponent(<Probe />);
    await view.step(() => new Promise((r) => setTimeout(r, 0)));
    acquire.mock.calls[0][1].onLeave();
    await view.step(async () => finish({}));
    await view.step(() => new Promise((r) => setTimeout(r, 0)));
    expect(lock.release).toHaveBeenCalled();
    expect(readRunRecord('d1').requestId).toBe('r1');
    for (const say of Object.values(notify)) expect(say).not.toHaveBeenCalled();
    await view.unmount();
  });

  it("words a success as the task's notice does", async () => {
    await rejoin({ drafted: 3 });
    expect(notify.notifyWarning).not.toHaveBeenCalled();
    expect(notify.notifySuccess).toHaveBeenCalledWith(undefined, 'Drafted 3');
  });

  it('never shows a notice text the result carries', async () => {
    await rejoin(
      { notice: { level: 'success', title: 'Drafted', message: 'Drafted 3 sentences.' } },
      { notices: {} },
    );
    expect(notify.notifySuccess).toHaveBeenCalledWith('Draft finished.', 'Draft');
    expect(notify.notifySuccess).toHaveBeenCalledTimes(1);
  });

  it('says the run finished for a task the app words nothing for', async () => {
    await rejoin({ tokensCreated: 4 }, { task: 'tokenize' });
    expect(notify.notifySuccess).toHaveBeenCalledWith('Draft finished.', 'Draft');
  });

  // REV-W3-SVC F2: a rejoined Auto-analyze step words its own counts, then
  // names the steps after it, which did not run (RUN-UX 4).
  const analyzed = (result) => ({
    level: result.wordsWritten ? 'success' : 'warning',
    title: 'Auto-analyze',
    message: result.wordsWritten
      ? 'Proposed analyses for 3 words.'
      : 'Could not analyze 2 sentences.',
  });
  const step = { task: 'analyze', notices: { analyze: analyzed }, label: 'Auto-analyze' };

  it("words a rejoined step's counts and names the steps after it that did not run", async () => {
    await rejoin(
      { wordsWritten: 0, sentencesFailed: [{}, {}] },
      { ...step, stepsAfter: ['Link to the lexicon'] },
    );
    expect(notify.notifySuccess).not.toHaveBeenCalled();
    expect(notify.notifyWarning).toHaveBeenCalledWith(
      'Could not analyze 2 sentences. Link to the lexicon did not run.',
      'Auto-analyze',
    );
  });

  it('names every step after it, and says so after a step that went well too', async () => {
    await rejoin(
      { wordsWritten: 3 },
      {
        ...step,
        stepsAfter: [
          'Copy previous analyses',
          'Propose segmentation and glosses',
          'Link to the lexicon',
        ],
      },
    );
    expect(notify.notifySuccess).not.toHaveBeenCalled();
    expect(notify.notifyWarning).toHaveBeenCalledWith(
      'Proposed analyses for 3 words. Copy previous analyses, Propose segmentation and glosses and Link to the lexicon did not run.',
      'Auto-analyze',
    );
  });

  it('words a rejoined last step as the step alone', async () => {
    await rejoin({ wordsWritten: 3 }, step);
    expect(notify.notifySuccess).toHaveBeenCalledWith(
      'Proposed analyses for 3 words.',
      'Auto-analyze',
    );
  });

  // REV-RUN-1: what a left Auto-analyze run's step came to is said once, by
  // the page that comes back, and the steps after it did not run whatever it
  // came to.
  const left = {
    ...step,
    step: 'Propose translations',
    stepsAfter: ['Copy previous analyses', 'Link to the lexicon'],
  };

  it('names the steps that did not run when the step is gone from the server', async () => {
    await rejoin(null, { ...left, fails: Object.assign(new Error('gone'), { status: 404 }) });
    expect(notify.notifyWarning).toHaveBeenCalledWith(
      'Copy previous analyses and Link to the lexicon did not run.',
      'Auto-analyze',
    );
    expect(notify.notifyError).not.toHaveBeenCalled();
    expect(readRunRecord('d1')).toBe(null);
  });

  // The person always learns how a run went: one that ended with the app
  // closed is said as the document opens, and never a second time.
  it.each([
    ['finished', async () => ({ drafted: 3 }), 'notifySuccess'],
    ['failed', () => Promise.reject(new Error('The model is not loaded')), 'notifyError'],
    ['was stopped', async () => ({ stopped: true }), 'notifyInfo'],
  ])('says once that a run %s while the app was closed', async (_, answer, say) => {
    writeRunRecord('d1', { requestId: 'r1', projectId: 'p1', label: 'Draft' });
    attach = answer;
    for (let opened = 0; opened < 2; opened += 1) {
      const lock = { step: vi.fn(), report: vi.fn(), onProgress: vi.fn(), release: vi.fn() };
      const Probe = () => {
        useResumedRun({}, { id: 'd1', _reload: async () => {} }, () => lock);
        return null;
      };
      const view = await renderComponent(<Probe />);
      await view.step(() => new Promise((r) => setTimeout(r, 5)));
      await view.unmount();
      expect(notify[say]).toHaveBeenCalledTimes(1);
      expect(readRunRecord('d1')).toBe(null);
    }
    expect(Object.values(notify).flatMap((fn) => fn.mock.calls)).toHaveLength(1);
  });

  it('reads the document again when its run was announced while it loaded', async () => {
    writeRunRecord('d1', { requestId: 'r1', projectId: 'p1', label: 'Draft' });
    const lock = { report: vi.fn(), release: vi.fn() };
    const reload = vi.fn(async () => {});
    const Probe = ({ doc }) => {
      useResumedRun({}, doc, () => lock, {}, 'd1');
      return null;
    };
    const view = await renderComponent(<Probe doc={null} />);
    localStorage.clear(); // said from another page
    await view.rerender(<Probe doc={{ id: 'd1', _reload: reload }} />);
    await vi.waitFor(() => expect(lock.release).toHaveBeenCalled());
    expect(reload).toHaveBeenCalledTimes(1);
    for (const fn of Object.values(notify)) expect(fn).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('says nothing of a run of one request that is gone from the server', async () => {
    await rejoin(null, { fails: Object.assign(new Error('gone'), { status: 404 }) });
    for (const fn of Object.values(notify)) expect(fn).not.toHaveBeenCalled();
  });

  it('says a step that failed failed, and names the steps that did not run', async () => {
    await rejoin(null, { ...left, fails: new Error('The model is not loaded') });
    expect(notify.notifyError).toHaveBeenCalledTimes(1);
    expect(notify.notifyError).toHaveBeenCalledWith(
      'Propose translations failed: The model is not loaded. Copy previous analyses and Link to the lexicon did not run.',
      'Auto-analyze',
    );
    expect(notify.notifyWarning).not.toHaveBeenCalled();
  });

  it('says a run of one request that failed failed, by its name', async () => {
    await rejoin(null, { fails: new Error('The model is not loaded.') });
    expect(notify.notifyError).toHaveBeenCalledWith(
      'Draft failed: The model is not loaded.',
      'Draft',
    );
  });

  it('says it could not rejoin when the server would not answer', async () => {
    await rejoin(null, { fails: Object.assign(new Error('HTTP 500'), { status: 500 }) });
    expect(notify.notifyWarning).toHaveBeenCalledWith('Failed to rejoin the run.', 'Draft');
    expect(notify.notifyError).not.toHaveBeenCalled();
  });

  // REV-RUN-3: Auto-analyze left during a built-in step, or between steps,
  // has nothing to rejoin. Its record says only what did not run.
  it('names the steps that did not run from a record with nothing to rejoin', async () => {
    writeRunRecord('d1', {
      projectId: 'p1',
      label: 'Auto-analyze',
      stepsAfter: ['Propose segmentation and glosses', 'Link to the lexicon'],
    });
    const acquire = vi.fn();
    const Probe = () => {
      useResumedRun({}, { id: 'd1', _reload: async () => {} }, acquire);
      return null;
    };
    const view = await renderComponent(<Probe />);
    await view.unmount();
    expect(acquire).not.toHaveBeenCalled();
    expect(notify.notifyWarning).toHaveBeenCalledWith(
      'Propose segmentation and glosses and Link to the lexicon did not run.',
      'Auto-analyze',
    );
    expect(readRunRecord('d1')).toBe(null);
  });

  it('says a stopped run stopped, whatever its counts', async () => {
    await rejoin({ stopped: true, drafted: 0 });
    // Not that earlier results are in the document: it may have none.
    expect(notify.notifyInfo).toHaveBeenCalledWith('Stopped.', 'Draft');
    expect(notify.notifyWarning).not.toHaveBeenCalled();
  });

  // H-SERVICES-4: the page that orders the steps is open in another tab.
  describe('while the page that orders the run is open', () => {
    const openPages = new Set();
    beforeEach(() => {
      openPages.clear();
      vi.stubGlobal('navigator', {
        locks: {
          query: async () => ({ held: [...openPages].map((name) => ({ name })) }),
          request: async () => {},
        },
      });
    });
    afterEach(() => vi.unstubAllGlobals());

    const setUp = async () => {
      openPages.add('plaid_igt_run_d1');
      writeRunRecord('d1', {
        requestId: 'r1',
        projectId: 'p1',
        label: 'Auto-analyze',
        stepsAfter: ['Gloss'],
      });
      const answers = {};
      const asked = [];
      attach = (_project, id) => {
        asked.push(id);
        return new Promise((resolve) => {
          answers[id] = resolve;
        });
      };
      const lock = { step: vi.fn(), report: vi.fn(), onProgress: vi.fn(), release: vi.fn() };
      const reload = vi.fn(async () => {});
      const Probe = () => {
        useResumedRun({}, { id: 'd1', _reload: reload }, () => lock);
        return null;
      };
      const view = await renderComponent(<Probe />);
      await vi.waitFor(() => expect(asked).toEqual(['r1']));
      return { answers, asked, lock, reload, view };
    };

    it('goes on to its next step and says nothing of the steps to come', async () => {
      const { answers, asked, lock, reload, view } = await setUp();
      writeRunRecord('d1', { requestId: 'r2', projectId: 'p1', label: 'Auto-analyze' });
      answers.r1({});
      await vi.waitFor(() => expect(asked).toEqual(['r1', 'r2']));
      expect(lock.release).not.toHaveBeenCalled();
      localStorage.clear();
      openPages.clear();
      answers.r2({});
      await vi.waitFor(() => expect(lock.release).toHaveBeenCalled());
      expect(reload).toHaveBeenCalledTimes(1);
      Object.values(notify).forEach((f) => expect(f).not.toHaveBeenCalled());
      await view.unmount();
    });

    it('takes the run from there when that page closes', async () => {
      const { answers, asked, view } = await setUp();
      openPages.clear();
      answers.r1({});
      await vi.waitFor(() => expect(asked).toEqual(['r1', 'r1']));
      answers.r1({});
      await vi.waitFor(() =>
        expect(notify.notifyWarning).toHaveBeenCalledWith(
          expect.stringContaining('Gloss did not run.'),
          'Auto-analyze',
        ),
      );
      expect(readRunRecord('d1')).toBe(null);
      await view.unmount();
    });
  });
});
