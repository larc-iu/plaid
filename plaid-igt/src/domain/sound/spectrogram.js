// The spectrogram: wideband, so that a voice's formants show as bands and
// not its harmonics as lines, from 0 to 5 kHz. Loudness is judged against a
// level given for the whole recording, so a moment is as dark in one stretch
// as in another.

import { createFft, powerOfTwo } from './fft.js';
import { SOUND_RATE } from './resample.js';

const SPECTROGRAM_TOP = 5000;
/** Columns to a second, one for each pixel at the timeline's closest zoom. */
export const COLUMNS_PER_SECOND = 1000;

const FFT_SIZE = 256;
const BIN_HZ = SOUND_RATE / FFT_SIZE;
/** Rows, from SPECTROGRAM_TOP at the top down to 0. */
export const SPECTROGRAM_ROWS = SPECTROGRAM_TOP / BIN_HZ + 1;

// A Gaussian window 5 ms wide as Praat counts it, which reaches over twice
// that.
const WINDOW = Math.round(0.01 * SOUND_RATE);
/** Seconds of sound a column needs each side of its time. */
export const SPECTROGRAM_ROOM = WINDOW / 2 / SOUND_RATE + 2 / SOUND_RATE;
// The high notes of a voice are weak: each octave is raised by 6 dB, from 50
// Hz up.
const EMPHASIS = Math.exp((-2 * Math.PI * 50) / SOUND_RATE);
// Black from this many dB over a tone at 1 kHz as loud as the level, white
// from SHOWN_DB under that.
const BLACK_DB = -2;
const SHOWN_DB = 50;

const hopOf = SOUND_RATE / COLUMNS_PER_SECOND;

/**
 * How dark each place is, 0 to 255, `columns` by SPECTROGRAM_ROWS, a row
 * after another from the top. `samples` are at SOUND_RATE and the first
 * column starts at its sample `at`.
 */
export function spectrogramInk(samples, at, columns, level) {
  const ink = new Uint8Array(columns * SPECTROGRAM_ROWS);
  const transform = createFft(FFT_SIZE);
  const gauss = new Float64Array(WINDOW);
  let weight = 0;
  for (let i = 0; i < WINDOW; i += 1) {
    const x = (i + 0.5) / WINDOW - 0.5;
    gauss[i] = (Math.exp(-48 * x * x) - Math.exp(-12)) / (1 - Math.exp(-12));
    weight += gauss[i];
  }
  const emphasisAt1k = 1 - EMPHASIS * Math.cos((2 * Math.PI * 1000) / SOUND_RATE);
  const acrossAt1k = EMPHASIS * Math.sin((2 * Math.PI * 1000) / SOUND_RATE);
  const tone = ((level * weight) / 2) ** 2 * (emphasisAt1k ** 2 + acrossAt1k ** 2);
  const white = BLACK_DB - SHOWN_DB;

  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  const sampleAt = (i) => (i >= 0 && i < samples.length ? samples[i] : 0);
  const fill = (into, column) => {
    into.fill(0);
    if (column >= columns) return;
    const first = at + column * hopOf + hopOf / 2 - WINDOW / 2;
    for (let i = 0; i < WINDOW; i += 1) {
      into[i] = (sampleAt(first + i) - EMPHASIS * sampleAt(first + i - 1)) * gauss[i];
    }
  };
  const draw = (power, column) => {
    if (column >= columns) return;
    for (let row = 0; row < SPECTROGRAM_ROWS; row += 1) {
      const p = power[SPECTROGRAM_ROWS - 1 - row];
      if (!(p > 0)) continue;
      const dark = (10 * Math.log10(p / tone) - white) / SHOWN_DB;
      if (dark > 0) ink[row * columns + column] = Math.min(255, Math.round(dark * 255));
    }
  };
  for (let column = 0; column < columns; column += 2) {
    fill(re, column);
    fill(im, column + 1);
    powerOfTwo(transform, re, im);
    draw(re, column);
    draw(im, column + 1);
  }
  return ink;
}
