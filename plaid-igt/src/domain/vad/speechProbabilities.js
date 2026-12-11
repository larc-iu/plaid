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
 * @param {number|null} [channel]     listen to this one channel (0-based)
 *                                    rather than the mix of them all, for a
 *                                    recording with a speaker on each channel
 * @returns {Promise<{probs: Float32Array, lengthSamples: number} | null>}
 *          null when cancelled
 */
export async function speechProbabilities(
  blob,
  { onProgress, onReady, signal, channel = null } = {},
) {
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
    else if (data.type === 'cancelled') ran.resolve(null);
    else if (data.type === 'error') fail(new Error(data.message));
  };
  worker.onerror = (event) => fail(new Error(event.message || t('Speech detection failed.')));
  const abort = () => worker.postMessage({ type: 'cancel' });
  signal?.addEventListener('abort', abort, { once: true });

  try {
    worker.postMessage({ type: 'load' });
    // The timeline's waveform may be decoding the same recording now, and then
    // gets the same arrays: a copy goes to the worker, never the shared one.
    const perChannel = Number.isInteger(channel);
    const [, { samples: mono, channels, shared }] = await Promise.all([
      ready.then(() => {
        if (!signal?.aborted) onReady?.();
      }),
      decodeShared(blob, { perChannel }),
    ]);
    const decoded = perChannel ? (channels?.[channel] ?? mono) : mono;
    const samples = shared ? decoded.slice() : decoded;
    const lengthSamples = samples.length;
    if (signal?.aborted) return null;

    // Transferred, not copied: an hour of audio is not worth duplicating.
    worker.postMessage({ type: 'run', samples }, [samples.buffer]);
    const probs = await done;
    return probs ? { probs, lengthSamples } : null;
  } finally {
    signal?.removeEventListener('abort', abort);
    worker.terminate();
  }
}
