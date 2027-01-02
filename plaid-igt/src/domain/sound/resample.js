// Sound at any rate to SOUND_RATE, each sample worked out from its own time
// in the recording alone. A moment comes out the same whatever stretch it is
// read in, so neighbouring tiles join with no seam.

/** The rate pitch and the spectrogram are worked out at. */
export const SOUND_RATE = 16000;

// The sinc's reach each side, in its own zero crossings, and how finely its
// table is cut (read between two entries).
const CROSSINGS = 16;
const PER_CROSSING = 256;
const TABLE = (() => {
  const table = new Float32Array(CROSSINGS * PER_CROSSING + 2);
  for (let i = 0; i <= CROSSINGS * PER_CROSSING; i += 1) {
    const x = i / PER_CROSSING;
    const sinc = i === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    table[i] = sinc * (0.5 + 0.5 * Math.cos((Math.PI * x) / CROSSINGS));
  }
  return table;
})();
// The low-pass stands this far under the lower of the two rates' halves, so
// that what is above it does not fold back.
const PASS = 0.95;

/** Seconds of sound needed each side of a stretch to resample it. */
export const RESAMPLE_ROOM = 0.01;

/**
 * `count` samples at SOUND_RATE from sample `first` of the recording at that
 * rate, read from `samples` at `rate`, whose first is the recording's sample
 * `start`. Sound that is not in `samples` is silence.
 */
export function resampleTo16k({ samples, rate, start }, first, count) {
  const out = new Float32Array(count);
  if (rate === SOUND_RATE) {
    for (let i = Math.max(0, start - first); i < count; i += 1) {
      const at = first + i - start;
      if (at >= samples.length) break;
      out[i] = samples[at];
    }
    return out;
  }
  const ratio = rate / SOUND_RATE;
  // Zero crossings to an input sample.
  const cut = PASS * Math.min(1, 1 / ratio);
  const reach = CROSSINGS / cut;
  for (let i = 0; i < count; i += 1) {
    // Sample n of the recording is the sound at (n + 0.5) / rate.
    const at = (first + i + 0.5) * ratio - 0.5 - start;
    const from = Math.max(0, Math.ceil(at - reach));
    const to = Math.min(samples.length - 1, Math.floor(at + reach));
    let sum = 0;
    for (let j = from; j <= to; j += 1) {
      const x = Math.abs(j - at) * cut * PER_CROSSING;
      const k = x | 0;
      sum += samples[j] * (TABLE[k] + (x - k) * (TABLE[k + 1] - TABLE[k]));
    }
    out[i] = sum * cut;
  }
  return out;
}
