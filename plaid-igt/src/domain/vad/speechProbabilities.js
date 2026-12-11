// Main-thread side of the detector: decode, hand the samples to the worker,
// report progress, give back the per-frame probabilities.
//
// The probabilities are the expensive part and they do NOT depend on any of
// the parameters the user tunes. So the Media tab runs this once per recording
// and keeps the result. Moving the threshold or a duration re-runs only
// speechTimestamps.js, which is instant. That is the whole reason this
// returns probabilities rather than segments.

import { t } from '@ui/lib/i18n.js';
import { decodeShared } from './sharedDecode.js';

/**
 * @param {Blob} blob                 the recording, as fetched for playback
 * @param {(fraction: number) => void} [onProgress]  0..1, model frames only
 * @param {() => void} [onReady]      called once the model has loaded, while
 *                                    the recording may still be decoding
 * @param {AbortSignal} [signal]      a stop: the worker is terminated at once
 *                                    and this answers null, however long the
 *                                    model or the recording would still take
 * @param {number|null} [channel]     listen to this one channel (0-based)
 *                                    rather than the mix of them all, for a
 *                                    recording with a speaker on each channel
 * @returns {Promise<{probs: Float32Array, lengthSamples: number} | null>}
 *          null when stopped
 */
export async function speechProbabilities(
  blob,
  { onProgress, onReady, signal, channel = null } = {},
) {
  if (signal?.aborted) return null;
  // The worker loads the model while the recording decodes, so a model that
  // cannot load is known at once, not after the decode.
  const worker = new Worker(new URL('./vadWorker.js', import.meta.url), { type: 'module' });
  let loaded;
  let ran;
  const ready = new Promise((resolve, reject) => {
    loaded = { resolve, reject };
  });
  const done = new Promise((resolve, reject) => {
    ran = { resolve, reject };
  });
  // Either may be left unawaited when the other fails first.
  ready.catch(() => {});
  done.catch(() => {});
  const fail = (error) => {
    loaded.reject(error);
    ran.reject(error);
  };
  worker.onmessage = ({ data }) => {
    if (data.type === 'ready') loaded.resolve();
    else if (data.type === 'progress') onProgress?.(data.total ? data.done / data.total : 0);
    else if (data.type === 'result') ran.resolve(data.probs);
    else if (data.type === 'error') fail(new Error(data.message));
  };
  worker.onerror = (event) => fail(new Error(event.message || t('Speech detection failed.')));
  // A stop ends the worker where it is: its frame loop awaits the model on
  // every frame, so a message asking it to stop would be read only once the
  // loop had finished, and a model still loading would never be asked at all.
  let stopped;
  const stop = new Promise((resolve) => {
    stopped = resolve;
  });
  const abort = () => {
    worker.terminate();
    stopped(null);
  };
  signal?.addEventListener('abort', abort, { once: true });
  const unlessStopped = (promise) => Promise.race([promise, stop]);

  try {
    worker.postMessage({ type: 'load' });
    // The timeline's waveform may be decoding the same recording now, and then
    // gets the same arrays: a copy goes to the worker, never the shared one.
    const perChannel = Number.isInteger(channel);
    const both = Promise.all([
      ready.then(() => {
        if (!signal?.aborted) onReady?.();
      }),
      decodeShared(blob, { perChannel }),
    ]);
    both.catch(() => {});
    const loadedAndDecoded = await unlessStopped(both);
    if (!loadedAndDecoded || signal?.aborted) return null;
    const [, { samples: mono, channels, shared }] = loadedAndDecoded;
    const decoded = perChannel ? (channels?.[channel] ?? mono) : mono;
    const samples = shared ? decoded.slice() : decoded;
    const lengthSamples = samples.length;

    // Transferred, not copied: an hour of audio is not worth duplicating.
    worker.postMessage({ type: 'run', samples }, [samples.buffer]);
    const probs = await unlessStopped(done);
    return probs && !signal?.aborted ? { probs, lengthSamples } : null;
  } finally {
    signal?.removeEventListener('abort', abort);
    worker.terminate();
  }
}
