// A recording's identity, read from its own bytes: its length and a hash over
// evenly spaced samples of it (the whole file when it is small). Two takes of
// one length differ in their samples, so neither is taken for the other. The
// same file uploaded again, copied, or carried in an archive gets the same
// print, which a stamp of when it was uploaded would not. Reading a few dozen
// kilobytes of a file already in memory costs nothing next to playing it.

const SAMPLES = 32;
const SAMPLE_BYTES = 4096;

// Two independent 32-bit FNV-1a style lanes, so a print is 64 bits wide.
const hashInto = (state, bytes) => {
  let [a, b] = state;
  for (let i = 0; i < bytes.length; i += 1) {
    a = Math.imul(a ^ bytes[i], 16777619);
    b = Math.imul(b ^ bytes[i], 2246822519);
  }
  return [a >>> 0, b >>> 0];
};

const hex = (n) => n.toString(16).padStart(8, '0');

// Where the samples start and end in a file of `size` bytes: the first and
// the last, and the rest spread evenly between, or the whole of a small file.
const samplesOf = (size) => {
  if (size <= SAMPLES * SAMPLE_BYTES) return [[0, size]];
  const step = (size - SAMPLE_BYTES) / (SAMPLES - 1);
  return Array.from({ length: SAMPLES }, (_, i) => {
    const start = Math.floor(i * step);
    return [start, start + SAMPLE_BYTES];
  });
};

/**
 * The print of a file of `size` bytes whose bytes `read(from, to)` gives (a
 * Promise of a Uint8Array, or of null when it cannot): the samples are asked
 * for at once and hashed in order. Null when a read gave null.
 * @returns {Promise<string|null>}
 */
async function printOf(read, size) {
  const samples = await Promise.all(samplesOf(size).map(([from, to]) => read(from, to)));
  if (samples.some((bytes) => !bytes)) return null;
  let state = [2166136261, 3735928559];
  for (const bytes of samples) state = hashInto(state, bytes);
  return `${size}:${hex(state[0])}${hex(state[1])}`;
}

/**
 * `<byte length>:<16 hex digits>` for `blob`, or null without one.
 * @param {Blob|null} blob
 * @returns {Promise<string|null>}
 */
export async function mediaFingerprint(blob) {
  if (!blob) return null;
  return printOf(
    async (from, to) => new Uint8Array(await blob.slice(from, to).arrayBuffer()),
    blob.size,
  );
}

const RANGE_PRINT_MIN_BYTES = 1024 * 1024;

/**
 * The same print read through the recording's link with range requests:
 * about 128 KB of the file and its length, rather than all of it, so the
 * speech-detection proposals kept for this recording show without waiting
 * for the whole file. Null for a file under 1 MB, and when the server does
 * not answer a range with 206
 * (that response is stopped, not read) or a read fails: the caller then
 * takes the print of the whole file once it has it.
 * @param {string} url      the recording's media link
 * @param {AbortSignal} [signal]
 * @returns {Promise<string|null>}
 */
export async function mediaFingerprintByRange(url, { signal } = {}) {
  // Bytes `from` to `to` of the file, and its whole length, or null.
  const ranged = async (from, to) => {
    if (signal?.aborted) return null;
    const controller = new AbortController();
    const stop = () => controller.abort();
    signal?.addEventListener('abort', stop);
    try {
      // Past the browser's cache. Chrome lets one request at a time use a
      // URL's cache entry, and this is the player's own link: the 32 reads
      // went one round trip after another, and a seek of the player's,
      // queued behind them, played seconds late. Each is read once.
      const response = await fetch(url, {
        headers: { Range: `bytes=${from}-${to - 1}` },
        cache: 'no-store',
        signal: controller.signal,
      });
      const range = response.headers?.get('Content-Range') ?? '';
      const size = Number(/\/(\d+)$/.exec(range)?.[1]);
      if (response.status !== 206 || !(size > 0)) {
        controller.abort();
        return null;
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      return bytes.length === Math.min(to, size) - from ? { bytes, size } : null;
    } catch {
      return null;
    } finally {
      signal?.removeEventListener('abort', stop);
    }
  };
  const first = await ranged(0, SAMPLE_BYTES);
  if (!first) return null;
  const { size } = first;
  // A smaller file is soon here whole, and its print by range would be an
  // eighth of it or more, read again on the line the waveform waits on.
  if (size < RANGE_PRINT_MIN_BYTES) return null;
  const head = first.bytes;
  return printOf(async (from, to) => {
    if (from === 0 && to <= head.length) return head.subarray(0, to);
    // A small file is read whole: what the first read gave, and the rest.
    const start = from === 0 ? head.length : from;
    const got = await ranged(start, to);
    if (!got || got.size !== size) return null;
    if (from !== 0) return got.bytes;
    const whole = new Uint8Array(to);
    whole.set(head);
    whole.set(got.bytes, head.length);
    return whole;
  }, size);
}
