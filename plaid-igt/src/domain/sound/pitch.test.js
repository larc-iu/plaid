import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { trackPitch } from './pitch.js';
import { analyseTile, pitchTime, soundUnder, tilesOver, TILE_SECONDS } from './soundTiles.js';
import { CLIPS, CLIP_RATE } from './soundFixture.js';
import { levelOf, peaksOf } from '../../components/documents/media/waveform.js';

// Praat's numbers for the clips of soundFixture.js, got with parselmouth 0.4.7:
// `Sound(clip, 16000).to_pitch_ac(pitch_floor=75.0, pitch_ceiling=500.0)`,
// every other setting Praat's own. `first` and `step` are the times of its
// frames.
const PRAAT = JSON.parse(readFileSync(join(import.meta.dirname, 'pitch.praat.json'), 'utf8'));

const RANGE = { floor: 75, ceiling: 500 };
const semitones = (a, b) => Math.abs(12 * Math.log2(a / b));
const loudest = (samples) => {
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  return samples.reduce((a, b) => Math.max(a, Math.abs(b - mean)), 0);
};

describe("the pitch tracker against Praat's numbers", () => {
  it.each(Object.keys(CLIPS))('%s', (name) => {
    const samples = CLIPS[name]();
    const { first, step, hz } = PRAAT.clips[name];
    const times = hz.map((_, i) => first + i * step);
    const got = trackPitch(samples, CLIP_RATE, times, { ...RANGE, level: loudest(samples) });
    const voicing = hz.filter((h, i) => h > 0 !== got[i] > 0).length;
    const worst = Math.max(
      0,
      ...hz.map((h, i) => (h > 0 && got[i] > 0 ? semitones(h, got[i]) : 0)),
    );
    // Browsers and Node differ in the last bits of a sine.
    expect(voicing).toBeLessThanOrEqual(1);
    expect(worst).toBeLessThan(0.01);
  });

  it('has clips with a voice in them and clips without', () => {
    const voiced = Object.entries(PRAAT.clips).map(([name, { hz }]) => [
      name,
      hz.some((h) => h > 0),
    ]);
    expect(Object.fromEntries(voiced)).toMatchObject({ level: true, steps: true, hiss: false });
  });
});

// Ten seconds of a voice that says something quiet every second, at any rate.
const SECONDS = 10;
const quiet = (rate) => {
  const out = new Float32Array(SECONDS * rate);
  for (let i = 0; i < out.length; i += 1) {
    const t = (i + 0.5) / rate;
    if (t % 1 > 0.7) continue;
    const loud = 0.05 + 0.02 * Math.sin(t);
    for (let h = 1; h < 10; h += 1) {
      out[i] += (loud / h) * Math.sin(2 * Math.PI * h * 140 * t);
    }
  }
  return out;
};
const tileOf = (samples, rate, index, level) => {
  const { from, to } = soundUnder(index, [RANGE]);
  const start = Math.floor(from * rate);
  const sound = { samples: samples.slice(start, Math.ceil(to * rate)), rate, start };
  return analyseTile({ sound, index, level, spectrogram: false, ranges: [RANGE] }).pitches[0];
};
const levelIn = (samples) => peaksOf([samples], SECONDS).level;

describe('a tile', () => {
  it('has the same line whatever else is asked for, and joins the next', () => {
    const samples = quiet(16000);
    const line = [0, 1, 2, 3, 4].flatMap((i) => [...tileOf(samples, 16000, i, levelIn(samples))]);
    line.forEach((hz, i) => {
      const t = pitchTime(0, i) % 1;
      if (t > 0.03 && t < 0.67)
        expect(semitones(hz, 140), `at ${pitchTime(0, i)}`).toBeLessThan(0.1);
      if (t > 0.75 && t < 0.95) expect(hz).toBe(0);
    });
  });

  it.each([8000, 11025, 22050, 44100, 48000])('has the line of a recording at %i Hz', (rate) => {
    const samples = quiet(rate);
    const line = tileOf(samples, rate, 2, levelIn(samples));
    line.forEach((hz, i) => {
      const t = pitchTime(2, i) % 1;
      if (t > 0.03 && t < 0.67) expect(semitones(hz, 140)).toBeLessThan(0.1);
      if (t > 0.75 && t < 0.95) expect(hz).toBe(0);
    });
  });

  it('keeps the line of quiet speech when a door slams elsewhere', () => {
    const calm = quiet(16000);
    const slammed = calm.slice();
    // 50 ms, twenty times as loud as the speech, in the last tile.
    for (let i = 0; i < 800; i += 1) slammed[9.8 * 16000 + i] = i % 2 ? 1 : -1;
    const level = levelIn(slammed);
    const before = tileOf(calm, 16000, 1, levelIn(calm));
    const after = tileOf(slammed, 16000, 1, level);
    expect([...after].map((hz) => hz > 0)).toEqual([...before].map((hz) => hz > 0));
    after.forEach((hz, i) => hz > 0 && expect(semitones(hz, before[i])).toBeLessThan(0.1));
    // Judged against the loudest sound of all, the same speech is no voice.
    const faint = calm.map((v) => v / 4);
    const voiced = (line) => [...line].filter((hz) => hz > 0).length;
    expect(voiced(tileOf(faint, 16000, 1, 1))).toBe(0);
    expect(
      voiced(tileOf(faint, 16000, 1, levelOf(peaksOf([faint], SECONDS).peaks))),
    ).toBeGreaterThan(100);
  });
});

describe('tilesOver', () => {
  it('gives the tiles a stretch touches, from its middle out', () => {
    expect(tilesOver(3, 9)).toEqual([2, 3, 1, 4]);
    expect(tilesOver(0, TILE_SECONDS)).toEqual([0]);
    expect(tilesOver(5, 5)).toEqual([]);
  });
});
