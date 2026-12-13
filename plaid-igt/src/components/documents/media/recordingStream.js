// The whole recording read as it arrives, for the waveform. One read gives
// three things: how far it has come (bytes of the whole, for the waveform's
// placeholder), the file itself as a Blob at the end (for speech detection and
// anything else that wants it whole), and for a PCM WAV its envelope, computed
// slice by slice while the rest is still on its way, so the waveform is drawn
// from the left as the bytes come and is complete the moment the last one is
// in. The envelope is peaksOfPcmWav's over the same bytes a Blob of the file
// would give, so it is the one the whole file gives.
//
// Nothing here touches the page: a worker runs it (recordingReadWorker.js),
// and the page runs it itself where it cannot start one (recordingRead.js).

import { readWavInfo } from '../../../domain/media/wavAdpcm.js';
import { peaksOfPcmWav } from './waveform.js';

// How often progress is said while bytes come.
const PROGRESS_MS = 100;
// A WAV whose format and data chunks are not found in this many bytes from the
// start is read whole first, as before (its envelope comes from the Blob).
const HEADER_LIMIT = 1 << 20;
// Buckets of the envelope computed at once as the bytes come: two seconds of
// sound, so on a slow line the waveform moves on every few seconds.
const ARRIVING_SLICE = 2000;

/**
 * The bytes of a file as they arrive, for a reader that asks for them in
 * order: `read(from, to)` waits until bytes up to `to` are here, or the file
 * has ended, and gives what there is. `release(upTo)` lets go of whole chunks
 * that end at or before `upTo`, which no read will ask for again. `stop()` lets
 * go of everything and keeps nothing more.
 */
export function arrivingBytes() {
  let chunks = [];
  let loaded = 0;
  let ended = false;
  let stopped = false;
  let error = null;
  let waiters = [];
  const wake = () => {
    waiters = waiters.filter((w) => {
      if (error) w.reject(error);
      else if (ended || loaded >= w.need) w.resolve();
      else return true;
      return false;
    });
  };
  return {
    get loaded() {
      return loaded;
    },
    push(bytes) {
      if (!stopped) chunks.push({ at: loaded, bytes });
      loaded += bytes.length;
      wake();
    },
    end() {
      ended = true;
      wake();
    },
    fail(e) {
      error = e;
      wake();
    },
    stop() {
      stopped = true;
      chunks = [];
    },
    release(upTo) {
      while (chunks.length && chunks[0].at + chunks[0].bytes.length <= upTo) chunks.shift();
    },
    async read(from, to) {
      if (!error && !ended && loaded < to) {
        await new Promise((resolve, reject) => waiters.push({ need: to, resolve, reject }));
      }
      if (error) throw error;
      const end = Math.min(to, loaded);
      const out = new Uint8Array(Math.max(0, end - from));
      for (const { at, bytes } of chunks) {
        if (at >= end) break;
        const s = Math.max(from, at);
        const e = Math.min(end, at + bytes.length);
        if (e > s) out.set(bytes.subarray(s - at, e - at), s - from);
      }
      return out;
    },
  };
}

// The file's length when the response says it, and the bytes counted are the
// bytes it says (not compressed on the way).
const totalOf = (response) => {
  if (!response.headers) return null;
  const coding = response.headers.get('Content-Encoding');
  if (coding && coding !== 'identity') return null;
  const length = Number(response.headers.get('Content-Length'));
  return Number.isFinite(length) && length > 0 ? length : null;
};

/**
 * Read `response` to its end, telling `post` how it goes:
 *
 * - `{type: 'head', total}` once, `total` the file's length in bytes or null
 * - `{type: 'progress', loaded}` every PROGRESS_MS or so while bytes come
 * - `{type: 'channels', channels}` once a WAV's header is read
 * - `{type: 'slice', from, to, buckets, mono, lanes}` for each stretch of a
 *   WAV's envelope that is final, `buckets` its length, `mono` and `lanes`
 *   (one per channel, or null) the peaks of buckets `from` to `to`
 * - `{type: 'done', blob, result}` at the end: the file, and the envelope
 *   (wavEnvelope's shape) or null when none was computed on the way
 *
 * `envelope` is `{duration, perChannel}` to compute a WAV's envelope as it
 * comes, or null. `post(message, transfer)` may hand buffers over. Rejects on
 * a failed response or read, having said nothing more.
 */
export async function readArriving(response, { envelope = null, post, now = () => Date.now() }) {
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (!response.body) {
    // Nothing to read as it comes: the file whole, and its envelope from it.
    post({ type: 'head', total: totalOf(response) });
    const file = await response.blob();
    post({ type: 'progress', loaded: file.size });
    post({ type: 'done', blob: file, result: null });
    return;
  }
  const total = totalOf(response);
  post({ type: 'head', total });
  const type = response.headers?.get('Content-Type') ?? '';
  const [forBlob, forUs] = response.body.tee();
  const blob = new Response(forBlob, { headers: { 'Content-Type': type } }).blob();
  // Keeps the rejection for the await below, not an unhandled one meanwhile.
  blob.catch(() => {});

  const bytes = arrivingBytes();
  const computing = envelope && total ? envelopeAsItComes(bytes, total, envelope, post) : null;
  if (!computing) bytes.stop();
  else computing.catch(() => {});

  const reader = forUs.getReader();
  let loaded = 0;
  let saidAt = now();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      loaded += value.length;
      bytes.push(value);
      if (now() - saidAt >= PROGRESS_MS) {
        saidAt = now();
        post({ type: 'progress', loaded });
      }
    }
  } catch (error) {
    bytes.fail(error);
    throw error;
  }
  bytes.end();
  post({ type: 'progress', loaded });
  const file = await blob;
  // A WAV this cannot read is read from the Blob, as before.
  const result = computing ? await computing.catch(() => null) : null;
  const buffers = result
    ? [result.envelope.peaks.buffer, ...(result.envelopes ?? []).map((e) => e.peaks.buffer)]
    : [];
  post({ type: 'done', blob: file, result }, buffers);
}

// The envelope of the WAV in `bytes`, slice by slice as they come, or null for
// a file this does not read (not a WAV, a coding peaksOfPcmWav does not take,
// a header further in than HEADER_LIMIT). Each finished slice is posted.
async function envelopeAsItComes(bytes, total, { duration, perChannel }, post) {
  const headerRead = (from, to) =>
    from >= HEADER_LIMIT ? Promise.resolve(new Uint8Array(0)) : bytes.read(from, to);
  const info = await readWavInfo(headerRead, total).catch(() => null);
  if (!info || info.dataOffset == null) {
    bytes.stop();
    return null;
  }
  if (info.channels > 0) post({ type: 'channels', channels: info.channels });
  // The envelope reads forward only from here: what it has read goes.
  const read = async (from, to) => {
    const got = await bytes.read(from, to);
    bytes.release(from);
    return got;
  };
  const result = await peaksOfPcmWav(read, info, duration, {
    perChannel,
    slice: ARRIVING_SLICE,
    pause: () => Promise.resolve(),
    onSlice: (from, to, mono, lanes) => {
      const part = mono.slice(from, to);
      const laneParts = lanes ? lanes.map((lane) => lane.slice(from, to)) : null;
      post({ type: 'slice', from, to, buckets: mono.length, mono: part, lanes: laneParts }, [
        part.buffer,
        ...(laneParts ?? []).map((l) => l.buffer),
      ]);
    },
  });
  bytes.stop();
  return result;
}
