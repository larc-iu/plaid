import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useEffect } from 'react';
import { renderComponent } from '@ui/test/renderComponent.jsx';

// Running the built-in detector, and the two ways a run ends without becoming
// proposals: it was stopped, or a second run replaced it.
//
// Neither is visible in what the tab settles on once everything has landed.
// A superseded run's result arrives after the run the linguist is waiting for,
// so a missing guard shows up as the proposals CHANGING under them, from the
// ones they asked for to the ones they abandoned, and the persistence effect
// writes the abandoned set to the document on the way past.
//
// The model and the derivation are somebody else's tests
// (speechProbabilities, speechTimestamps). Here they are the seam, so the
// probabilities ARE the regions and the derivation is the identity.

vi.mock('../../../domain/vad/speechProbabilities.js', () => ({
  speechProbabilities: vi.fn(),
}));
vi.mock('../../../domain/vad/speechTimestamps.js', async (importOriginal) => ({
  ...(await importOriginal()),
  speechTimestamps: (probs) => probs,
  toSeconds: (regions) => regions,
}));

const { speechProbabilities } = await import('../../../domain/vad/speechProbabilities.js');
const { useVadProposals } = await import('./useVadProposals.js');

const BLOB = { size: 4096 };
const FIRST = [{ timeBegin: 0.1, timeEnd: 1 }];
const SECOND = [{ timeBegin: 5, timeEnd: 6.25 }];
const idsOf = (vad) => vad.proposals.map((p) => p.id).join(' ');

// One deferred per call, so two runs can be in flight at once and land out of
// order.
let runs;
const nextRun = () => {
  let finish;
  let fail;
  const promise = new Promise((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  // Nothing waits on the rejection but the hook, and an unhandled one fails the
  // run.
  promise.catch(() => {});
  runs.push({ promise, finish, fail });
  return promise;
};

let api;
let seq;

// `seq` is every DISTINCT thing the dialog has shown, in order, not just what
// it ends on: the status is half of what it says, and a run that landed after
// the one it lost to used to set it back to idle over proposals that were on
// screen.
const Probe = () => {
  const vad = useVadProposals({
    mediaBlob: BLOB,
    mediaKey: 'blob:4096',
    alignmentTokens: [],
    params: {},
    methodKey: 'builtin',
  });
  api = vad;
  useEffect(() => {
    const shown = `${vad.status}:${idsOf(vad)}`;
    if (seq[seq.length - 1] !== shown) seq.push(shown);
  });
  return null;
};

const settle = (view) =>
  view.step(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

beforeEach(() => {
  runs = [];
  seq = [];
  speechProbabilities.mockReset();
  // The model loads at once: the run has started.
  speechProbabilities.mockImplementation((_blob, { onReady }) => {
    onReady?.();
    return nextRun();
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('a detection run that is not the one on screen', () => {
  it('is dropped when a second run replaced it, however late it lands', async () => {
    const view = await renderComponent(<Probe />);
    await view.step(() => {
      api.detect();
    });
    await view.step(() => {
      api.detect();
    });
    expect(speechProbabilities).toHaveBeenCalledTimes(2);

    // The run the linguist is waiting for lands first, then the one they
    // replaced.
    await view.step(() => runs[1].finish({ probs: SECOND, lengthSamples: 10 }));
    await settle(view);
    await view.step(() => runs[0].finish({ probs: FIRST, lengthSamples: 10 }));
    await settle(view);

    // One set of proposals, ever: the ones the second run found. The abandoned
    // run's are never on screen, not even for a render, and it does not get to
    // say the tab is idle on its way out.
    expect(seq).toEqual(['idle:', 'running:', 'ready:vad-5.000-6.250']);
    expect(api.status).toBe('ready');
    expect(api.hasAnalysis).toBe(true);
    await view.unmount();
  });

  it('cannot speak over a run that is still going', async () => {
    // The replaced run fails while the one that replaced it is still working.
    // Tearing its worker down mid-run is how that happens. The dialog stays on
    // the run in flight rather than dropping to idle underneath it.
    const view = await renderComponent(<Probe />);
    await view.step(() => {
      api.detect();
    });
    await view.step(() => {
      api.detect();
    });
    await view.step(() => runs[0].fail(new Error('worker gone')));
    await settle(view);
    expect(api.status).toBe('running');
    expect(api.error).toBe(null);

    await view.step(() => runs[1].finish({ probs: SECOND, lengthSamples: 10 }));
    await settle(view);
    expect(seq).toEqual(['idle:', 'running:', 'ready:vad-5.000-6.250']);
    await view.unmount();
  });

  it('leaves the tab on the proposals it already had when a rerun is stopped', async () => {
    // Detect, then Detect again, then Stop. The earlier run's proposals are
    // still on screen the whole way, so the tab is ready, not idle. The run
    // being stopped was built before the first one landed, so it can only tell
    // them apart by asking for the proposals as they are now.
    const view = await renderComponent(<Probe />);
    await view.step(() => {
      api.detect();
    });
    await view.step(() => runs[0].finish({ probs: FIRST, lengthSamples: 10 }));
    await settle(view);
    expect(api.status).toBe('ready');

    await view.step(() => {
      api.detect();
    });
    await view.step(() => api.cancel());
    await view.step(() => runs[1].finish(null));
    await settle(view);

    expect(api.status).toBe('ready');
    expect(idsOf(api)).toBe('vad-0.100-1.000');
    await view.unmount();
  });

  it('says nothing when a stopped run comes back as an error', async () => {
    const view = await renderComponent(<Probe />);
    await view.step(() => {
      api.detect();
    });
    await view.step(() => runs[0].finish({ probs: FIRST, lengthSamples: 10 }));
    await settle(view);

    await view.step(() => {
      api.detect();
    });
    await view.step(() => api.cancel());
    await view.step(() => runs[1].fail(new Error('worker gone')));
    await settle(view);

    expect(api.status).toBe('ready');
    expect(api.error).toBe(null);
    expect(idsOf(api)).toBe('vad-0.100-1.000');
    await view.unmount();
  });

  it('is dropped when it was stopped, leaving nothing behind', async () => {
    const view = await renderComponent(<Probe />);
    await view.step(() => {
      api.detect();
    });
    await view.step(() => api.cancel());
    await view.step(() => runs[0].finish({ probs: FIRST, lengthSamples: 10 }));
    await settle(view);

    expect(seq).toEqual(['idle:', 'running:', 'idle:']);
    expect(api.hasAnalysis).toBe(false);
    await view.unmount();
  });
});

// A recording with a speaker on each channel is listened to channel by
// channel, and each channel's proposals carry its speaker.
describe('a detection run over channels', () => {
  it('runs the model once per chosen channel and labels each proposal with the speaker', async () => {
    const view = await renderComponent(<Probe />);
    const steps = [];
    await view.step(() => {
      api.detect({
        channels: [
          { channel: 0, speaker: 'Ana' },
          { channel: 2, speaker: '' },
        ],
        onStep: (i) => steps.push(i),
      });
    });
    expect(speechProbabilities).toHaveBeenCalledTimes(1);
    expect(speechProbabilities.mock.calls[0][1].channel).toBe(0);
    expect(steps).toEqual([0]);
    await view.step(() => runs[0].finish({ probs: SECOND, lengthSamples: 10 }));
    await settle(view);
    expect(speechProbabilities).toHaveBeenCalledTimes(2);
    expect(speechProbabilities.mock.calls[1][1].channel).toBe(2);
    await view.step(() => runs[1].finish({ probs: FIRST, lengthSamples: 10 }));
    await settle(view);
    expect(steps).toEqual([0, 1]);
    expect(api.status).toBe('ready');
    // In time order, the first channel's proposal with its speaker and the
    // third channel's with none, each named by its channel.
    expect(api.proposals.map((p) => [p.id, p.speaker ?? null])).toEqual([
      ['vad-2-0.100-1.000', null],
      ['vad-0-5.000-6.250', 'Ana'],
    ]);
    await view.unmount();
  });

  it('with no channels named listens to the whole recording as before', async () => {
    const view = await renderComponent(<Probe />);
    await view.step(() => {
      api.detect();
    });
    expect(speechProbabilities.mock.calls[0][1].channel).toBe(null);
    await view.step(() => runs[0].finish({ probs: FIRST, lengthSamples: 10 }));
    await settle(view);
    expect(idsOf(api)).toBe('vad-0.100-1.000');
    await view.unmount();
  });
});

// A run has started as soon as Detect is pressed with the recording loaded:
// loading the model is its first stretch, on the banner with its clock and
// Stop, and a model that does not load is a failed run.
describe('starting a detection run', () => {
  it('starts at once, says when the model has loaded, and answers how it ended', async () => {
    let ready;
    speechProbabilities.mockImplementation((_blob, { onReady }) => {
      ready = onReady;
      return nextRun();
    });
    const view = await renderComponent(<Probe />);
    const onStarted = vi.fn();
    const onModelReady = vi.fn();
    let ended;
    await view.step(() => {
      api.detect({ onStarted, onModelReady }).then((r) => {
        ended = r;
      });
    });
    expect(onStarted).toHaveBeenCalledTimes(1);
    expect(api.status).toBe('running');
    expect(onModelReady).not.toHaveBeenCalled();
    await view.step(() => ready());
    expect(onModelReady).toHaveBeenCalledTimes(1);
    await view.step(() => runs[0].finish({ probs: FIRST, lengthSamples: 10 }));
    await settle(view);
    expect(ended).toEqual({ started: true, outcome: 'done' });
    expect(api.landed).toBe(1);
    await view.unmount();
  });

  it('does not start before the recording has loaded, and says so', async () => {
    const NoBlob = () => {
      api = useVadProposals({
        mediaBlob: null,
        mediaKey: null,
        alignmentTokens: [],
        params: {},
        methodKey: 'builtin',
      });
      return null;
    };
    const view = await renderComponent(<NoBlob />);
    const onStarted = vi.fn();
    let ended;
    await view.step(async () => {
      ended = await api.detect({ onStarted });
    });
    expect(onStarted).not.toHaveBeenCalled();
    expect(ended).toEqual({
      started: false,
      outcome: 'failed',
      error: 'The recording has not loaded.',
    });
    expect(api.status).toBe('idle');
    expect(speechProbabilities).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('fails as a run, keeping the proposals there, when the model does not load', async () => {
    const view = await renderComponent(<Probe />);
    await view.step(() => {
      api.detect();
    });
    await view.step(() => runs[0].finish({ probs: FIRST, lengthSamples: 10 }));
    await settle(view);

    speechProbabilities.mockImplementation(() => Promise.reject(new Error('no model here')));
    let ended;
    await view.step(async () => {
      ended = await api.detect();
    });
    await settle(view);
    expect(ended).toEqual({ started: true, outcome: 'failed', error: 'no model here' });
    expect(api.status).toBe('error');
    expect(idsOf(api)).toBe('vad-0.100-1.000');
    await view.unmount();
  });

  it('answers why it stopped', async () => {
    const view = await renderComponent(<Probe />);
    let ended;
    await view.step(() => {
      api.detect().then((r) => {
        ended = r;
      });
    });
    await view.step(() => api.cancel());
    await view.step(() => runs[0].finish(null));
    await settle(view);
    expect(ended).toEqual({ started: true, outcome: 'stopped', reason: 'asked' });

    await view.step(() => {
      api.detect().then((r) => {
        ended = r;
      });
    });
    await view.step(() => api.clear());
    await view.step(() => runs[1].finish(null));
    await settle(view);
    expect(ended.reason).toBe('cleared');

    await view.step(() => {
      api.detect().then((r) => {
        ended = r;
      });
    });
    await view.unmount();
    runs[2].finish(null);
    await Promise.resolve();
    await Promise.resolve();
    expect(ended.reason).toBe('left');
  });

  it('keeps the proposals on screen through a run that fails, and says why', async () => {
    const view = await renderComponent(<Probe />);
    await view.step(() => {
      api.detect();
    });
    await view.step(() => runs[0].finish({ probs: FIRST, lengthSamples: 10 }));
    await settle(view);

    let ended;
    await view.step(() => {
      api.detect().then((r) => {
        ended = r;
      });
    });
    expect(api.status).toBe('running');
    // Still the first run's, until the second lands its own.
    expect(idsOf(api)).toBe('vad-0.100-1.000');
    await view.step(() => runs[1].fail(new Error('decoder gave up')));
    await settle(view);
    expect(ended).toEqual({ started: true, outcome: 'failed', error: 'decoder gave up' });
    expect(api.status).toBe('error');
    expect(api.error).toBe('decoder gave up');
    expect(idsOf(api)).toBe('vad-0.100-1.000');
    await view.unmount();
  });
});

describe('the detector’s options', () => {
  const Tuned = ({ params, onPersist }) => {
    api = useVadProposals({
      mediaBlob: BLOB,
      mediaPrint: 'print:1',
      mediaKey: 'blob:4096',
      alignmentTokens: [],
      params,
      methodKey: 'builtin',
      onPersist,
    });
    return null;
  };

  it('name the write they change, beside a discard too', async () => {
    const onPersist = vi.fn();
    const names = () => onPersist.mock.calls.map((c) => c[1]);
    const view = await renderComponent(<Tuned params={{}} onPersist={onPersist} />);
    vi.useFakeTimers();
    const found = [...FIRST];
    const tune = async (probs) => {
      // The derivation is mocked to give the run's `probs` back.
      found.splice(0, found.length, ...probs);
      await view.rerender(<Tuned params={{}} onPersist={onPersist} />);
      await settle(view);
    };
    await view.step(() => void api.detect());
    await view.step(() => runs[0].finish({ probs: found, lengthSamples: 10 }));
    await settle(view);
    await view.step(() => vi.advanceTimersByTime(2000));
    await tune(SECOND);
    await view.step(() => vi.advanceTimersByTime(2000));
    await tune([...FIRST, ...SECOND]);
    await view.step(() => api.dismiss('vad-0.100-1.000'));
    await view.step(() => vi.advanceTimersByTime(2000));
    expect(names()).toEqual([
      'Detect speech (1 proposed segment)',
      'Change speech detection options (1 proposed segment)',
      'Edit proposed segments',
    ]);
    await view.unmount();
    vi.useRealTimers();
  });
});
