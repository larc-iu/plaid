import { describe, it, expect, vi, afterEach } from 'vitest';
import { encodeWav } from '../../../domain/media/wavFixture.js';
import { envelopeBuffers, wavEnvelopeOf, wavEnvelopeOffThread } from './wavEnvelope.js';

// A WAV's envelope read in a worker gives what it gives read on the page, and
// a recording no longer wanted stops the worker.

const tone = (seconds, rate) =>
  Float32Array.from({ length: seconds * rate }, (_, i) => Math.sin(i / 5) * ((i % 7) / 7));
const wavBlob = () => new Blob([encodeWav([tone(2, 8000), tone(2, 8000)], 8000)]);

// A worker that runs the worker's own work in this thread, as the real one
// does in its own: one message in, the envelope out.
const workers = [];
class FakeWorker {
  constructor(url, options) {
    this.url = String(url);
    this.options = options;
    this.terminated = false;
    workers.push(this);
  }
  postMessage({ blob, duration, perChannel }) {
    this.hold = wavEnvelopeOf(blob, duration, perChannel).then((result) => {
      if (!this.terminated) this.onmessage?.({ data: { result } });
    });
  }
  terminate() {
    this.terminated = true;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  workers.length = 0;
});

describe('wavEnvelopeOffThread', () => {
  it('reads the envelope in a worker, as it is read on the page', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const blob = wavBlob();
    const off = await wavEnvelopeOffThread(blob, 2, true);
    const here = await wavEnvelopeOf(blob, 2, true);
    expect(workers).toHaveLength(1);
    expect(workers[0].url).toMatch(/wavEnvelopeWorker\.js/);
    expect(workers[0].options).toEqual({ type: 'module' });
    expect(off.channelCount).toBe(2);
    expect(Array.from(off.envelope.peaks)).toEqual(Array.from(here.envelope.peaks));
    expect(off.envelopes).toHaveLength(2);
    expect(workers[0].terminated).toBe(true);
  });

  it('gives null for a file that is not a WAV', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    expect(await wavEnvelopeOffThread(new Blob(['not audio at all']), 2, false)).toBeNull();
  });

  it('stops the worker and gives null once the recording is not wanted', async () => {
    vi.useFakeTimers();
    class Silent extends FakeWorker {
      postMessage() {}
    }
    vi.stubGlobal('Worker', Silent);
    let wanted = true;
    const run = wavEnvelopeOffThread(wavBlob(), 2, false, { cancelled: () => !wanted });
    wanted = false;
    await vi.advanceTimersByTimeAsync(300);
    expect(await run).toBeNull();
    expect(workers[0].terminated).toBe(true);
  });

  it('is undefined where there are no workers, for the page to read it', () => {
    vi.stubGlobal('Worker', undefined);
    expect(wavEnvelopeOffThread(wavBlob(), 2, false)).toBeUndefined();
  });

  it('hands over the buffers of every envelope', async () => {
    const out = await wavEnvelopeOf(wavBlob(), 2, true);
    expect(envelopeBuffers(out)).toHaveLength(3);
    expect(envelopeBuffers(null)).toEqual([]);
  });
});
