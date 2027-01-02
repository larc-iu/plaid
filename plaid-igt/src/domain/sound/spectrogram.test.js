import { describe, expect, it } from 'vitest';
import { COLUMNS_PER_SECOND, SPECTROGRAM_ROWS, spectrogramInk } from './spectrogram.js';
import { SOUND_RATE, resampleTo16k } from './resample.js';

const tone = (hz, loud, seconds = 0.5, rate = SOUND_RATE) =>
  Float32Array.from(
    { length: seconds * rate },
    (_, i) => loud * Math.sin((2 * Math.PI * hz * (i + 0.5)) / rate),
  );
const columnOf = (ink, columns, column) =>
  Array.from({ length: SPECTROGRAM_ROWS }, (_, row) => ink[row * columns + column]);

describe('spectrogramInk', () => {
  it('is darkest at the height of a tone, 0 Hz at the bottom and 5 kHz at the top', () => {
    for (const hz of [500, 2000, 4500]) {
      const ink = spectrogramInk(tone(hz, 0.05), 0, 500, 0.3);
      const column = columnOf(ink, 500, 250);
      const row = column.indexOf(Math.max(...column));
      expect(Math.abs((1 - row / (SPECTROGRAM_ROWS - 1)) * 5000 - hz)).toBeLessThan(63);
    }
  });

  it('shows a click at its own time', () => {
    const samples = new Float32Array(SOUND_RATE);
    samples[Math.round(0.4 * SOUND_RATE)] = 1;
    const ink = spectrogramInk(samples, 0, COLUMNS_PER_SECOND, 0.3);
    const row = Array.from({ length: COLUMNS_PER_SECOND }, (_, c) => ink[40 * 1000 + c]);
    const dark = row.flatMap((v, c) => (v === Math.max(...row) ? [c] : []));
    // Between the columns from 399 to 401 ms.
    expect(Math.abs((dark[0] + dark.at(-1)) / 2 - 399.5)).toBeLessThan(1);
  });

  it('is as dark for a sound whatever is louder beside it, and darker for a louder level of it', () => {
    const at = (loud, level) =>
      Math.max(...columnOf(spectrogramInk(tone(1000, loud), 0, 500, level), 500, 250));
    expect(at(0.1, 0.3)).toBeGreaterThan(at(0.01, 0.3));
    expect(at(0.01, 0.03)).toBe(at(0.1, 0.3));
    expect(at(0, 0.3)).toBe(0);
  });
});

describe('resampleTo16k', () => {
  it.each([8000, 11025, 44100, 48000])('gives a tone at %i Hz its own samples', (rate) => {
    const sound = { samples: tone(1000, 0.5, 1, rate), rate, start: 0 };
    const got = resampleTo16k(sound, 4000, 4000);
    const want = tone(1000, 0.5, 1).subarray(4000, 8000);
    got.forEach((v, i) => expect(Math.abs(v - want[i])).toBeLessThan(0.005));
  });

  it('gives a moment the same samples in any stretch, and silence outside the sound', () => {
    const samples = tone(440, 0.5, 1, 44100);
    const whole = resampleTo16k({ samples, rate: 44100, start: 0 }, 6000, 500);
    const part = { samples: samples.slice(16000, 19000), rate: 44100, start: 16000 };
    expect(resampleTo16k(part, 6000, 500)).toEqual(whole);
    expect([...resampleTo16k({ samples, rate: 16000, start: 0 }, -3, 3)]).toEqual([0, 0, 0]);
  });
});
