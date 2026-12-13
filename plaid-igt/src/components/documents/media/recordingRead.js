// The whole recording, read behind the player for the waveform and speech
// detection, in a worker where the page can start one (recordingStream.js
// has what it does). The page hears how far it has come and, for a PCM WAV,
// the envelope as far as it has come, and gets the file at the end.

import { readArriving } from './recordingStream.js';
import { levelOf } from './waveform.js';

// How often what has arrived is shown: the waveform's placeholder and the
// waveform drawn so far are the only things that read it. The waveform so far
// is drawn again less often than the bar moves (every two seconds), since each drawing takes its
// level over what is in and draws the stretch on screen: on a slow computer
// that is tens of milliseconds. The bar moves once a second: at 150 ms its
// re-rendering alone slowed typing on a slow computer for the whole read.
export const SHOW_MS = 1000;
export const REDRAW_MS = 2000;
// The waveform so far is scaled by a level read from a small sample of what is
// in. The whole waveform, drawn once the read is done, has its own.
const PARTIAL_LEVEL_SAMPLE = 4096;

export const partialLevel = (peaks, filled) =>
  levelOf(peaks.subarray(0, filled), PARTIAL_LEVEL_SAMPLE);

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const abortError = () => new DOMException('The read was stopped.', 'AbortError');

/**
 * Start reading the recording at `url` (its media link). `key` names the
 * recording (the document's mediaUrl). `envelope` is `{duration, perChannel}`
 * to have a WAV's envelope computed as it arrives, or null.
 *
 * The reading: `subscribe(listener)` and `get()` for what has arrived,
 * `{loaded, total, done, failed, partial}`, a new object each time something
 * changed, where `partial` is the envelope as far as it has come
 * (`{envelope, envelopes}`, each envelope `{peaks, level, filled}` with
 * `filled` buckets holding their peak), or null. `blob` resolves to the file,
 * and rejects when the read fails or is stopped. `envelope` resolves to the
 * envelope computed on the way (wavEnvelope's shape), or null. `channels`
 * resolves to a WAV's channel count once its header is read, or null.
 * With `limit` (bytes), a file longer than that, or of a length the server
 * does not say, is not read: `blob` rejects with an error whose `overLimit`
 * is true, as soon as the response's headers are in.
 */
export function readRecording(
  url,
  { key = null, envelope = null, signal = null, limit = null } = {},
) {
  const blob = deferred();
  const computed = deferred();
  const channels = deferred();
  // Nothing waits on a stopped read's file.
  blob.promise.catch(() => {});

  let total = null;
  let loaded = 0;
  let done = false;
  let failed = false;
  let mono = null;
  let lanes = null;
  let filled = 0;
  let snapshot = { loaded, total, done, failed, partial: null };
  let partial = null;
  let partialFilled = 0;
  let partialAt = -Infinity;
  const listeners = new Set();
  let timer = null;
  let redrawTimer = null;

  const partialOf = () =>
    mono && filled > 0
      ? {
          envelope: { peaks: mono, level: partialLevel(mono, filled), filled },
          envelopes: lanes
            ? lanes.map((peaks) => ({ peaks, level: partialLevel(peaks, filled), filled }))
            : null,
        }
      : null;
  const show = () => {
    clearTimeout(timer);
    timer = null;
    if (done || failed) {
      clearTimeout(redrawTimer);
      redrawTimer = null;
    }
    const now = Date.now();
    if (filled !== partialFilled) {
      if (now - partialAt >= REDRAW_MS) {
        partial = partialOf();
        partialFilled = filled;
        partialAt = now;
      } else if (!done && !failed && !redrawTimer) {
        // Drawn then, whatever else arrives meanwhile.
        redrawTimer = setTimeout(
          () => {
            redrawTimer = null;
            show();
          },
          REDRAW_MS - (now - partialAt),
        );
      }
    }
    snapshot = { loaded, total, done, failed, partial: done ? null : partial };
    for (const listener of listeners) listener();
  };
  const showSoon = () => {
    if (!timer) timer = setTimeout(show, SHOW_MS);
  };

  let stop = () => {};
  const fail = (error) => {
    if (done || failed) return;
    failed = true;
    stop();
    computed.resolve(null);
    channels.resolve(null);
    blob.reject(error);
    show();
  };

  const handle = (message) => {
    if (done || failed) return;
    if (message.type === 'head') {
      total = message.total;
      if (limit !== null && (total === null || total > limit)) {
        fail(
          Object.assign(new Error('The recording is longer than the limit.'), { overLimit: true }),
        );
        return;
      }
      showSoon();
    } else if (message.type === 'progress') {
      loaded = message.loaded;
      showSoon();
    } else if (message.type === 'channels') {
      channels.resolve(message.channels);
    } else if (message.type === 'slice') {
      if (!mono) {
        mono = new Float32Array(message.buckets);
        lanes = message.lanes ? message.lanes.map(() => new Float32Array(message.buckets)) : null;
      }
      mono.set(message.mono, message.from);
      lanes?.forEach((lane, i) => lane.set(message.lanes[i], message.from));
      filled = message.to;
      showSoon();
    } else if (message.type === 'done') {
      done = true;
      // The envelope first: whoever waits on it hears before the file lands.
      computed.resolve(message.result ?? null);
      channels.resolve(null);
      blob.resolve(message.blob);
      mono = null;
      lanes = null;
      partial = null;
      show();
    } else if (message.type === 'error') {
      fail(new Error(message.message));
    }
  };

  // On the page, where a worker cannot start or did not load: the same read,
  // and a WAV's envelope from the Blob at the end, as before.
  const onPage = async () => {
    const controller = new AbortController();
    stop = () => controller.abort();
    try {
      // Out of the HTTP cache, as in the worker (recordingReadWorker.js).
      const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
      await readArriving(response, { envelope: null, post: handle });
    } catch (error) {
      fail(error);
    }
  };

  let worker = null;
  if (typeof Worker !== 'undefined') {
    try {
      worker = new Worker(new URL('./recordingReadWorker.js', import.meta.url), {
        type: 'module',
      });
    } catch {
      worker = null;
    }
  }
  if (worker) {
    let heard = false;
    stop = () => worker.terminate();
    worker.onmessage = ({ data }) => {
      heard = true;
      handle(data);
      if (done) worker.terminate();
    };
    worker.onerror = (event) => {
      worker.terminate();
      // A worker that never ran (its script did not load) is no failure of
      // the recording's: the page reads it.
      if (heard) fail(new Error(event.message || 'The recording could not be read.'));
      else onPage();
    };
    worker.postMessage({ url, envelope });
  } else {
    onPage();
  }

  signal?.addEventListener('abort', () => {
    if (done || failed) return;
    failed = true;
    stop();
    clearTimeout(timer);
    clearTimeout(redrawTimer);
    computed.resolve(null);
    channels.resolve(null);
    blob.reject(abortError());
  });

  return {
    key,
    envelopeFor: envelope,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get: () => snapshot,
    blob: blob.promise,
    envelope: computed.promise,
    channels: channels.promise,
  };
}
