// The pitch tracker: autocorrelation after Boersma (1993), "Accurate
// short-term analysis of the fundamental frequency and the
// harmonics-to-noise ratio of a sampled sound", with the settings Praat's
// "To Pitch (ac)" has unless changed. pitch.praat.test.js holds it to
// Praat's own numbers.
//
// Two things differ from Praat. The level loudness is judged against is
// given, not taken from the sound given, so a moment's voicing does not
// depend on the stretch it was worked out in. And the times of the frames are
// given, where Praat centres them in the sound.

import { createFft, powerOfTwo } from './fft.js';

const PERIODS_PER_WINDOW = 3;
const INTERPOLATION_DEPTH = 0.5;
const MAX_CANDIDATES = 15;
const SILENCE_THRESHOLD = 0.03;
const VOICING_THRESHOLD = 0.45;
const OCTAVE_COST = 0.01;
const OCTAVE_JUMP_COST = 0.35;
const VOICED_UNVOICED_COST = 0.14;
// Praat weighs the two costs of a change by the step between frames, against
// this one.
const COST_STEP = 0.01;
// Samples each side a peak's first height and its final place are read from.
const FIRST_DEPTH = 30;
const FINAL_DEPTH = 70;
const PEAK_TOLERANCE = 1e-6;
const GOLDEN = (3 - Math.sqrt(5)) / 2;

// The height of `r`, an autocorrelation from lag 0 (the same at negative
// lags), at the lag `x` between samples, by a sinc under a raised cosine.
function between(r, x, depth) {
  const left = Math.floor(x);
  if (x === left) return r[left];
  const right = left + 1;
  const reach = Math.min(depth, r.length - right);
  if (reach <= 1) return r[left] + (x - left) * (r[right] - r[left]);
  const side = (distance, at, step) => {
    const width = distance + reach;
    let a = Math.PI * distance;
    let half = 0.5 * Math.sin(a);
    // cos(a / width), stepped on by pi / width each time.
    const turn = 2 * Math.cos(Math.PI / width);
    let cos = Math.cos(a / width);
    let before = Math.cos((a - Math.PI) / width);
    let sum = 0;
    for (let i = 0, lag = at; i < reach; i += 1, lag += step) {
      sum += r[lag < 0 ? -lag : lag] * (half / a) * (1 + cos);
      a += Math.PI;
      half = -half;
      const next = turn * cos - before;
      before = cos;
      cos = next;
    }
    return sum;
  };
  return side(x - left, left, -1) + side(right - x, right, 1);
}

// The peak of `r` between lags `from` and `to`, by Brent's method.
function peakBetween(r, from, to) {
  const height = (x) => between(r, x, FINAL_DEPTH);
  let a = from;
  let b = to;
  let x = (from + to) / 2;
  let w = x;
  let v = x;
  let fx = height(x);
  let fw = fx;
  let fv = fx;
  let d = 0;
  let e = 0;
  for (let i = 0; i < 40; i += 1) {
    const middle = (a + b) / 2;
    if (Math.abs(x - middle) <= 2 * PEAK_TOLERANCE - (b - a) / 2) break;
    let golden = true;
    if (Math.abs(e) > PEAK_TOLERANCE) {
      // The top of the parabola through the last three.
      const p = (x - w) * (fx - fv);
      const q = (x - v) * (fx - fw);
      let top = (x - v) * q - (x - w) * p;
      let under = 2 * (q - p);
      if (under > 0) top = -top;
      under = Math.abs(under);
      const last = e;
      e = d;
      if (
        Math.abs(top) < Math.abs(0.5 * under * last) &&
        top > under * (a - x) &&
        top < under * (b - x)
      ) {
        d = top / under;
        golden = false;
      }
    }
    if (golden) {
      e = x >= middle ? a - x : b - x;
      d = GOLDEN * e;
    }
    const u = Math.abs(d) >= PEAK_TOLERANCE ? x + d : x + Math.sign(d || 1) * PEAK_TOLERANCE;
    const fu = height(u);
    if (fu >= fx) {
      if (u >= x) a = x;
      else b = x;
      v = w;
      fv = fw;
      w = x;
      fw = fx;
      x = u;
      fx = fu;
    } else {
      if (u < x) a = u;
      else b = u;
      if (fu >= fw || w === x) {
        v = w;
        fv = fw;
        w = u;
        fw = fu;
      } else if (fu >= fv || v === x || v === w) {
        v = u;
        fv = fu;
      }
    }
  }
  return { lag: x, height: fx };
}

// A height over 1 is an effect of the interpolation.
const strengthOf = (height) => (height > 1 ? 1 / height : height);

// What the window, the transform and its own autocorrelation are for a rate
// and a floor, kept for the last ones asked for.
const kept = new Map();
function windowFor(rate, floor) {
  const key = `${rate}|${floor}`;
  const had = kept.get(key);
  if (had) return had;
  const period = Math.floor(rate / floor);
  const half = Math.floor(Math.floor((PERIODS_PER_WINDOW * rate) / floor) / 2) - 1;
  const length = 2 * half;
  let size = 1;
  while (size < length * (1 + INTERPOLATION_DEPTH)) size *= 2;
  const transform = createFft(size);
  const hann = new Float64Array(length);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let i = 0; i < length; i += 1) {
    hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 1)) / (length + 1));
    re[i] = hann[i];
  }
  powerOfTwo(transform, re, im);
  transform(re, im);
  const lags = Math.floor(length * INTERPOLATION_DEPTH);
  const own = Float64Array.from({ length: lags + 1 }, (_, i) => re[i] / re[0]);
  const made = {
    period,
    halfPeriod: Math.floor(period / 2) + 1,
    half,
    length,
    size,
    transform,
    hann,
    lags,
    own,
    maxLag: Math.min(length, Math.floor(length / PERIODS_PER_WINDOW) + 2),
  };
  if (kept.size > 8) kept.clear();
  kept.set(key, made);
  return made;
}

/** Seconds of sound a frame needs each side of its time. */
export const pitchRoom = (floor) => PERIODS_PER_WINDOW / floor / 2 + 1 / floor;

/**
 * The pitch at each of `times`, seconds from the start of `samples` at
 * `rate`, evenly `step` apart: a Float32Array of Hz, 0 where there is no
 * voice. `level` is what loudness is judged against, from 0 to 1, and a frame
 * as loud or louder counts as fully loud. Sound outside `samples` is silence.
 */
export function trackPitch(samples, rate, times, { floor, ceiling, level, step = COST_STEP }) {
  const w = windowFor(rate, floor);
  const count = times.length;
  const re = new Float64Array(w.size);
  const im = new Float64Array(w.size);
  const r = new Float64Array(w.lags + 1);
  const loudness = new Float64Array(count);
  const frames = new Array(count);

  const sampleAt = (i) => (i >= 0 && i < samples.length ? samples[i] : 0);
  // One frame's sound, its own mean taken off, under the window.
  const fill = (into, f) => {
    into.fill(0);
    if (f >= count) return;
    // Sample n is the sound at (n + 0.5) / rate.
    const right = Math.floor(times[f] * rate - 0.5) + 1;
    let mean = 0;
    for (let i = right - w.period; i < right + w.period; i += 1) mean += sampleAt(i);
    mean /= 2 * w.period;
    let peak = 0;
    for (let j = 0; j < w.length; j += 1) {
      const v = (sampleAt(right - w.half + j) - mean) * w.hann[j];
      into[j] = v;
      if (j >= w.half - w.halfPeriod && j < w.half + w.halfPeriod) {
        const loud = v < 0 ? -v : v;
        if (loud > peak) peak = loud;
      }
    }
    loudness[f] = Math.min(1, peak / level);
  };

  // The places the autocorrelation peaks: `{ log, strength }`, the strongest
  // MAX_CANDIDATES - 1 of them, the last candidate being no voice.
  const candidatesOf = (ac) => {
    const found = [];
    if (!(ac[0] > 0)) return found;
    for (let i = 0; i <= w.lags; i += 1) r[i] = ac[i] / (ac[0] * w.own[i]);
    for (let i = 2; i < w.maxLag && i < w.lags; i += 1) {
      if (!(r[i] > 0.5 * VOICING_THRESHOLD && r[i] > r[i - 1] && r[i] >= r[i + 1])) continue;
      const slope = 0.5 * (r[i + 1] - r[i - 1]);
      const bend = 2 * r[i] - r[i - 1] - r[i + 1];
      const lag = i + slope / bend;
      // Above the ceiling a peak says no more than "no voice" does.
      if (rate / lag > ceiling * 1.1) continue;
      const strength = strengthOf(between(r, lag, FIRST_DEPTH));
      const worth = strength - OCTAVE_COST * Math.log2((floor * lag) / rate);
      if (found.length === MAX_CANDIDATES - 1) {
        let weakest = 0;
        for (let k = 1; k < found.length; k += 1) {
          if (found[k].worth < found[weakest].worth) weakest = k;
        }
        if (worth <= found[weakest].worth) continue;
        found.splice(weakest, 1);
      }
      found.push({ at: i, worth, log: 0, strength: 0 });
    }
    const voiced = [];
    for (const c of found) {
      const { lag, height } = peakBetween(r, c.at - 1, c.at + 1);
      if (rate / lag >= ceiling) continue;
      voiced.push({ log: Math.log2(rate / lag), strength: strengthOf(height) });
    }
    return voiced;
  };

  for (let f = 0; f < count; f += 2) {
    fill(re, f);
    fill(im, f + 1);
    powerOfTwo(w.transform, re, im);
    w.transform(re, im);
    frames[f] = candidatesOf(re);
    if (f + 1 < count) frames[f + 1] = candidatesOf(im);
  }
  return bestPath(frames, loudness, ceiling, step);
}

// The path through the frames' candidates with the most strength for the
// least jumping about. Candidate 0 of every frame is no voice.
function bestPath(frames, loudness, ceiling, step) {
  const count = frames.length;
  const out = new Float32Array(count);
  const weight = COST_STEP / step;
  const jump = OCTAVE_JUMP_COST * weight;
  const change = VOICED_UNVOICED_COST * weight;
  const top = Math.log2(ceiling);
  const from = new Array(count);
  let before = null;
  for (let f = 0; f < count; f += 1) {
    const voiced = frames[f];
    const worth = new Float64Array(voiced.length + 1);
    worth[0] =
      VOICING_THRESHOLD +
      Math.max(0, 2 - loudness[f] / (SILENCE_THRESHOLD / (1 + VOICING_THRESHOLD)));
    voiced.forEach((c, i) => {
      worth[i + 1] = c.strength - OCTAVE_COST * (top - c.log);
    });
    from[f] = new Uint8Array(worth.length);
    if (before) {
      const last = frames[f - 1];
      for (let i = 0; i < worth.length; i += 1) {
        let best = -Infinity;
        for (let j = 0; j < before.length; j += 1) {
          const cost =
            i === 0 && j === 0
              ? 0
              : i === 0 || j === 0
                ? change
                : jump * Math.abs(voiced[i - 1].log - last[j - 1].log);
          if (before[j] - cost > best) {
            best = before[j] - cost;
            from[f][i] = j;
          }
        }
        worth[i] += best;
      }
    }
    before = worth;
  }
  if (!before) return out;
  let at = before.indexOf(Math.max(...before));
  for (let f = count - 1; f >= 0; f -= 1) {
    if (at > 0) out[f] = 2 ** frames[f][at - 1].log;
    at = from[f][at];
  }
  return out;
}
