import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// A stop ends the run at once, wherever it is: while the model is still
// loading (or never loads), and while its frame loop runs. The loop awaits the
// model on every frame, so a message asking it to stop would be read only at
// the end of the run, and the banner said "Stopping…" for all of it.

vi.mock('./sharedDecode.js', () => ({
  decodeShared: vi.fn(async () => ({
    samples: new Float32Array(16),
    channels: null,
    shared: false,
  })),
}));
const { speechProbabilities } = await import('./speechProbabilities.js');

// A worker that answers only what the test tells it to.
let workers;
class FakeWorker {
  constructor() {
    this.posted = [];
    this.terminated = false;
    workers.push(this);
  }
  postMessage(message) {
    this.posted.push(message.type);
  }
  terminate() {
    this.terminated = true;
  }
  say(data) {
    this.onmessage?.({ data });
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  workers = [];
  vi.stubGlobal('Worker', FakeWorker);
});
afterEach(() => vi.unstubAllGlobals());

describe('speechProbabilities, stopped', () => {
  it('answers null at once while the model never loads, and ends its worker', async () => {
    const controller = new AbortController();
    const onReady = vi.fn();
    let answer = 'waiting';
    speechProbabilities({ size: 1 }, { signal: controller.signal, onReady }).then((r) => {
      answer = r;
    });
    await tick();
    expect(workers[0].posted).toEqual(['load']);
    expect(answer).toBe('waiting');
    controller.abort();
    await tick();
    expect(answer).toBe(null);
    expect(workers[0].terminated).toBe(true);
    expect(onReady).not.toHaveBeenCalled();
  });

  it('answers null at once mid-run, without waiting for the loop to see it', async () => {
    const controller = new AbortController();
    let answer = 'waiting';
    speechProbabilities({ size: 1 }, { signal: controller.signal }).then((r) => {
      answer = r;
    });
    await tick();
    workers[0].say({ type: 'ready' });
    await tick();
    expect(workers[0].posted).toEqual(['load', 'run']);
    controller.abort();
    await tick();
    expect(answer).toBe(null);
    expect(workers[0].terminated).toBe(true);
    // What the worker says after the stop changes nothing.
    workers[0].say({ type: 'result', probs: new Float32Array(1) });
    await tick();
    expect(answer).toBe(null);
  });

  it('starts no worker for a run stopped before it began', async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await speechProbabilities({ size: 1 }, { signal: controller.signal })).toBe(null);
    expect(workers).toHaveLength(0);
  });

  it('runs to its result when nobody stops it', async () => {
    const onReady = vi.fn();
    const answer = speechProbabilities({ size: 1 }, { onReady });
    await tick();
    workers[0].say({ type: 'ready' });
    await tick();
    expect(onReady).toHaveBeenCalledTimes(1);
    const probs = new Float32Array([0.5]);
    workers[0].say({ type: 'result', probs });
    expect(await answer).toEqual({ probs, lengthSamples: 16 });
    expect(workers[0].terminated).toBe(true);
  });
});
