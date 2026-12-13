import { describe, it, expect, vi, afterEach } from 'vitest';
import { encodeWav } from '../../../domain/media/wavFixture.js';
import { readArriving } from './recordingStream.js';
import { readRecording } from './recordingRead.js';
import { wavEnvelopeOf } from './wavEnvelope.js';

// The page's side of the whole-file read. What matters: the envelope the
// worker computed is the one handed on, before the file; the waveform so far
// is shown as it grows; a worker that never ran leaves the page to read the
// file itself; and a read stopped or failed says so once and ends.

const tone = (seconds, rate) =>
  Float32Array.from({ length: seconds * rate }, (_, i) => Math.sin(i / 3) * ((i % 11) / 11));
const wav = encodeWav([tone(5, 8000), tone(5, 8000).reverse()], 8000);

const served = (bytes = wav) =>
  vi.fn(
    async () =>
      new Response(bytes, {
        headers: { 'Content-Type': 'audio/wav', 'Content-Length': String(bytes.length) },
      }),
  );

// A worker that runs the worker's own work in this thread: one message in,
// what recordingReadWorker.js would say out.
const workers = [];
class FakeWorker {
  constructor(url, options) {
    this.url = String(url);
    this.options = options;
    this.terminated = false;
    workers.push(this);
  }
  postMessage({ url, envelope }) {
    this.sent = { url, envelope };
    this.run = (async () => {
      const post = (data) => !this.terminated && this.onmessage?.({ data });
      try {
        await readArriving(await fetch(url), { envelope, post });
      } catch (error) {
        post({ type: 'error', message: error.message });
      }
    })();
  }
  terminate() {
    this.terminated = true;
  }
}

// A worker whose script never loads.
class BrokenWorker extends FakeWorker {
  postMessage() {
    setTimeout(() => this.onerror?.({ message: 'failed to load' }), 0);
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  workers.length = 0;
});

describe('readRecording', () => {
  it('hands on the envelope computed in the worker before the file, and it is the file’s', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('fetch', served());
    const order = [];
    const reading = readRecording('link:rec', {
      key: '/media?v=1',
      envelope: { duration: 5, perChannel: true },
    });
    expect(workers[0].url).toMatch(/recordingReadWorker\.js/);
    expect(workers[0].options).toEqual({ type: 'module' });
    expect(workers[0].sent).toEqual({
      url: 'link:rec',
      envelope: { duration: 5, perChannel: true },
    });
    reading.envelope.then(() => order.push('envelope'));
    reading.blob.then(() => order.push('blob'));
    const [env, file, channels] = await Promise.all([
      reading.envelope,
      reading.blob,
      reading.channels,
    ]);
    expect(order).toEqual(['envelope', 'blob']);
    expect(channels).toBe(2);
    const whole = await wavEnvelopeOf(new Blob([wav]), 5, true);
    expect(Array.from(env.envelope.peaks)).toEqual(Array.from(whole.envelope.peaks));
    expect(env.envelopes.map((e) => Array.from(e.peaks))).toEqual(
      whole.envelopes.map((e) => Array.from(e.peaks)),
    );
    expect(file.size).toBe(wav.length);
    expect(reading.get()).toMatchObject({ loaded: wav.length, total: wav.length, done: true });
    expect(reading.get().partial).toBeNull();
    expect(workers[0].terminated).toBe(true);
  });

  it('shows the envelope so far as it grows, its level from what is in, drawn again at most every two seconds', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    // The worker's own read never answers: the test says what it says.
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {})),
    );
    const reading = readRecording('link:rec', { envelope: { duration: 10, perChannel: false } });
    const seen = [];
    reading.subscribe(() => seen.push(reading.get()));
    const worker = workers[0];
    const say = (data) => worker.onmessage({ data });
    say({ type: 'head', total: 1000 });
    say({ type: 'progress', loaded: 400 });
    say({
      type: 'slice',
      from: 0,
      to: 4,
      buckets: 10,
      mono: Float32Array.from([0.1, 0.2, 0.3, 0.4]),
      lanes: null,
    });
    // Shown at most every so often, not on every message.
    expect(seen).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen).toHaveLength(1);
    const { partial, loaded, total } = seen[0];
    expect([loaded, total]).toEqual([400, 1000]);
    expect(partial.envelope.filled).toBe(4);
    expect(partial.envelope.peaks).toHaveLength(10);
    expect(Array.from(partial.envelope.peaks.subarray(0, 4))).toEqual(
      Array.from(Float32Array.from([0.1, 0.2, 0.3, 0.4])),
    );
    expect(partial.envelope.level).toBeGreaterThan(0.3);
    say({
      type: 'slice',
      from: 4,
      to: 10,
      buckets: 10,
      mono: new Float32Array(6).fill(0.9),
      lanes: null,
    });
    // The bar moves on, and the waveform so far is drawn again two seconds on.
    say({ type: 'progress', loaded: 600 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen).toHaveLength(2);
    expect(seen[1].loaded).toBe(600);
    expect(seen[1].partial).toBe(seen[0].partial);
    say({ type: 'progress', loaded: 700 });
    await vi.advanceTimersByTimeAsync(2000);
    const last = seen[seen.length - 1];
    expect(last.loaded).toBe(700);
    expect(last.partial.envelope.filled).toBe(10);
  });

  it('reads on the page when the worker never ran, with the envelope then from the file', async () => {
    vi.stubGlobal('Worker', BrokenWorker);
    vi.stubGlobal('fetch', served());
    const reading = readRecording('link:rec', { envelope: { duration: 5, perChannel: false } });
    const file = await reading.blob;
    expect(file.size).toBe(wav.length);
    expect(await reading.envelope).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe('link:rec');
    expect(workers[0].terminated).toBe(true);
  });

  it('reads on the page where there are no workers', async () => {
    vi.stubGlobal('Worker', undefined);
    vi.stubGlobal('fetch', served());
    const reading = readRecording('link:rec');
    expect((await reading.blob).size).toBe(wav.length);
  });

  it('a read that fails says so, once, and the waveform is not waited on', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('gone', { status: 404 })),
    );
    const reading = readRecording('link:rec', { envelope: { duration: 5, perChannel: false } });
    const heard = vi.fn();
    reading.subscribe(heard);
    await expect(reading.blob).rejects.toThrow('HTTP 404');
    expect(await reading.envelope).toBeNull();
    expect(await reading.channels).toBeNull();
    expect(reading.get().failed).toBe(true);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('a read stopped ends the worker and rejects the file as stopped', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {})),
    );
    const stop = new AbortController();
    const reading = readRecording('link:rec', { signal: stop.signal });
    stop.abort();
    await expect(reading.blob).rejects.toMatchObject({ name: 'AbortError' });
    expect(await reading.envelope).toBeNull();
    expect(workers[0].terminated).toBe(true);
  });

  it('with a limit, reads a file within it and stops at the headers of one past it', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('fetch', served());
    const within = readRecording('link:rec', { limit: wav.length });
    expect((await within.blob).size).toBe(wav.length);
    const past = readRecording('link:rec', { limit: wav.length - 1 });
    await expect(past.blob).rejects.toMatchObject({ overLimit: true });
    expect(workers[1].terminated).toBe(true);
  });

  it('with a limit, does not read a file whose length the server does not say', async () => {
    vi.stubGlobal('Worker', undefined);
    vi.stubGlobal(
      'fetch',
      // A length on a compressed body is not the file's.
      vi.fn(
        async () =>
          new Response(wav, {
            headers: {
              'Content-Type': 'audio/wav',
              'Content-Encoding': 'br',
              'Content-Length': '9',
            },
          }),
      ),
    );
    const reading = readRecording('link:rec', { limit: 10 * wav.length });
    await expect(reading.blob).rejects.toMatchObject({ overLimit: true });
  });
});
