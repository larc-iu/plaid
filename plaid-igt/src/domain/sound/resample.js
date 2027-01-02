// Sound at any rate to SOUND_RATE, each sample worked out from its own time
// in the recording alone. A moment comes out the same whatever stretch it is
// read in, so neighbouring tiles join with no seam.

/** The rate pitch and the spectrogram are worked out at. */
export const SOUND_RATE = 16000;

// The sinc's reach each side, in its own zero crossings.
const CROSSINGS = 16;
// The low-pass stands this far under the lower of the two rates' halves, so
// that what is above it does not fold back.
const PASS = 0.95;

/** Seconds of sound needed each side of a stretch to resample it. */
export const RESAMPLE_ROOM = 0.01;

const commonDivisor = (a, b) => (b === 0 ? a : commonDivisor(b, a % b));

// What each input sample counts for in each output sample. It repeats every
// `phases` output samples, which are `step` input ones: 160 and 441 at 44.1
// kHz. `first` is where a phase's `taps` weights start.
const kept = new Map();
function weightsFor(rate) {
  const had = kept.get(rate);
  if (had) return had;
  const common = commonDivisor(rate, SOUND_RATE);
  const phases = SOUND_RATE / common;
  // Zero crossings to an input sample.
  const cut = PASS * Math.min(1, SOUND_RATE / rate);
  const reach = CROSSINGS / cut;
  const taps = 2 * Math.ceil(reach);
  const weights = new Float32Array(phases * taps);
  const first = new Int32Array(phases);
  for (let phase = 0; phase < phases; phase += 1) {
    // Sample n of a sound is the sound at (n + 0.5) / rate.
    const at = ((phase + 0.5) * rate) / SOUND_RATE - 0.5;
    first[phase] = Math.ceil(at - reach);
    for (let j = 0; j < taps; j += 1) {
      const x = Math.abs(first[phase] + j - at) * cut;
      if (x >= CROSSINGS) continue;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      weights[phase * taps + j] = cut * sinc * (0.5 + 0.5 * Math.cos((Math.PI * x) / CROSSINGS));
    }
  }
  const made = { phases, step: rate / common, taps, weights, first };
  if (kept.size > 4) kept.clear();
  kept.set(rate, made);
  return made;
}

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
  const { phases, step, taps, weights, first: starts } = weightsFor(rate);
  for (let i = 0; i < count; i += 1) {
    const round = Math.floor((first + i) / phases);
    const phase = first + i - round * phases;
    const at = round * step + starts[phase] - start;
    const row = phase * taps;
    const to = Math.min(taps, samples.length - at);
    let sum = 0;
    for (let j = Math.max(0, -at); j < to; j += 1) sum += samples[at + j] * weights[row + j];
    out[i] = sum;
  }
  return out;
}
