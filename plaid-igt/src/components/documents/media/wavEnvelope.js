// A PCM WAV's envelope, read from its bytes (peaksOfPcmWav), in a worker
// where there is one. On the page the read is cut into slices between which
// the page answers, but on a slow machine the slices still added up to
// seconds of a tab that stuttered as it opened. The worker reads the same
// bytes with no slices, since nothing waits on it.

import { readWavInfo } from '../../../domain/media/wavAdpcm.js';
import { peaksOfPcmWav } from './waveform.js';

// How often a run in the worker asks whether the recording is still wanted.
const CANCEL_POLL_MS = 250;

const readerOf = (blob) => async (from, to) =>
  new Uint8Array(await blob.slice(from, Math.min(to, blob.size)).arrayBuffer());

/**
 * The envelope of `blob` if it is a WAV peaksOfPcmWav can read, else null.
 * `slices` are peaksOfPcmWav's `pause` and `cancelled`.
 */
export const wavEnvelopeOf = async (blob, duration, perChannel, slices = {}) => {
  const read = readerOf(blob);
  const info = await readWavInfo(read, blob.size).catch(() => null);
  return info ? peaksOfPcmWav(read, info, duration, { perChannel, ...slices }) : null;
};

// The buffers of an envelope, handed to the page rather than copied.
export const envelopeBuffers = (result) =>
  result
    ? [result.envelope.peaks.buffer, ...(result.envelopes ?? []).map((e) => e.peaks.buffer)]
    : [];

/**
 * wavEnvelopeOf in a worker: resolves to what it gives, or to null once
 * `cancelled()` says the recording is no longer wanted. Undefined where the
 * page cannot start a worker, for the caller to read it on the page.
 */
export const wavEnvelopeOffThread = (
  blob,
  duration,
  perChannel,
  { cancelled = () => false } = {},
) => {
  if (typeof Worker === 'undefined') return undefined;
  let worker;
  try {
    worker = new Worker(new URL('./wavEnvelopeWorker.js', import.meta.url), { type: 'module' });
  } catch {
    return undefined;
  }
  return new Promise((resolve, reject) => {
    const done = () => {
      clearInterval(poll);
      worker.terminate();
    };
    const poll = setInterval(() => {
      if (!cancelled()) return;
      done();
      resolve(null);
    }, CANCEL_POLL_MS);
    worker.onmessage = ({ data }) => {
      done();
      if (data.error) reject(new Error(data.error));
      else resolve(data.result);
    };
    worker.onerror = (event) => {
      done();
      reject(new Error(event.message || 'The waveform worker failed.'));
    };
    worker.postMessage({ blob, duration, perChannel });
  });
};
