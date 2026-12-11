// Core's envelope of a PCM WAV against the one this app computes from the
// recording's bytes. The WAVs and .peaks files are core's test fixtures
// (plaid-core/src/test/plaid/media/envelope), which core's own test checks
// its envelope against: a change on one side that is not made on the other
// fails one test or the other.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readWavInfo } from '../../../domain/media/wavAdpcm.js';
import { peaksOfPcmWav } from './waveform.js';
import {
  arrivingEnvelope,
  mediaVersionOf,
  parseServerEnvelope,
  readServerEnvelope,
} from './serverEnvelope.js';

// Vitest runs from plaid-igt.
const DIR = join(process.cwd(), '../plaid-core/src/test/plaid/media/envelope/');
const bufferOf = (name) => {
  const b = readFileSync(DIR + name);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};
const NAMES = readdirSync(DIR)
  .filter((f) => f.endsWith('.peaks'))
  .map((f) => f.slice(0, -'.peaks'.length));

// What the browser computes from the recording, with the length core divides
// into buckets (frames over rate), which is the element's for every file
// Chrome plays.
const browserEnvelope = async (name, perChannel) => {
  const bytes = new Uint8Array(readFileSync(`${DIR}${name}.wav`));
  const read = async (a, b) => bytes.slice(a, Math.min(b, bytes.length));
  const info = await readWavInfo(read, bytes.length);
  const duration = Math.floor(info.dataSize / info.blockAlign) / info.sampleRate;
  return peaksOfPcmWav(read, info, duration, { perChannel, pause: async () => {} });
};

const bits = (f32) => Array.from(new Uint32Array(f32.buffer, f32.byteOffset, f32.length));

describe("core's envelope", () => {
  it('has fixtures to compare', () => {
    expect(NAMES.length).toBeGreaterThan(15);
  });

  for (const name of NAMES) {
    it(`${name} is the browser's to the bit, mixed and per channel`, async () => {
      for (const perChannel of [false, true]) {
        const ours = await browserEnvelope(name, perChannel);
        const core = parseServerEnvelope(bufferOf(`${name}.peaks`), perChannel);
        expect(core.channelCount).toBe(ours.channelCount);
        expect(bits(core.envelope.peaks)).toEqual(bits(ours.envelope.peaks));
        expect(core.envelope.level).toBe(ours.envelope.level);
        if (ours.envelopes) {
          expect(core.envelopes).toHaveLength(ours.envelopes.length);
          core.envelopes.forEach((e, i) => {
            expect(bits(e.peaks)).toEqual(bits(ours.envelopes[i].peaks));
            expect(e.level).toBe(ours.envelopes[i].level);
          });
        } else {
          expect(core.envelopes).toBeNull();
        }
      }
    });
  }
});

describe('parseServerEnvelope', () => {
  const good = () => bufferOf('pcm16-stereo.peaks');
  const changed = (at, value, size = 2) => {
    const b = good();
    const v = new DataView(b);
    if (size === 2) v.setUint16(at, value, true);
    else v.setUint8(at, value);
    return b;
  };

  it('reads the file without lanes, and refuses it for lanes it lacks', () => {
    const b = good();
    const buckets = new DataView(b).getUint32(12, true);
    const mix = b.slice(0, 32 + 4 * buckets);
    new DataView(mix).setUint16(8, 0, true);
    const parsed = parseServerEnvelope(mix, false);
    expect(parsed.channelCount).toBe(2);
    expect(parsed.envelope.peaks).toHaveLength(buckets);
    expect(parsed.envelopes).toBeNull();
    expect(parseServerEnvelope(mix, true)).toBeNull();
  });

  it('refuses another format, another version, or a file cut short', () => {
    expect(parseServerEnvelope(changed(0, 0x51, 1))).toBeNull();
    expect(parseServerEnvelope(changed(4, 1))).toBeNull();
    expect(parseServerEnvelope(changed(4, 3))).toBeNull();
    expect(parseServerEnvelope(good().slice(0, -4))).toBeNull();
    const longer = new Uint8Array(good().byteLength + 4);
    longer.set(new Uint8Array(good()));
    expect(parseServerEnvelope(longer.buffer)).toBeNull();
    expect(parseServerEnvelope(new ArrayBuffer(8))).toBeNull();
    expect(parseServerEnvelope(null)).toBeNull();
  });
});

describe('arrivingEnvelope', () => {
  it('fills every lane block by block, whatever the pieces, to the same envelope', () => {
    const b = new Uint8Array(bufferOf('blocks-3ch.peaks'));
    const whole = parseServerEnvelope(b.buffer.slice(0), true);
    for (const size of [1, 7, 1000, 8001, b.length]) {
      const reading = arrivingEnvelope(true);
      const filledAt = [];
      for (let at = 0; at < b.length; at += size) {
        expect(reading.push(b.subarray(at, at + size))).toBe(true);
        filledAt.push(reading.filled);
      }
      // Two seconds at a time, every lane at once.
      expect(filledAt.every((f) => [0, 2000, 4000, 5500].includes(f))).toBe(true);
      expect(filledAt.at(-1)).toBe(5500);
      const got = reading.finish();
      expect(bits(got.envelope.peaks)).toEqual(bits(whole.envelope.peaks));
      got.envelopes.forEach((e, i) =>
        expect(bits(e.peaks)).toEqual(bits(whole.envelopes[i].peaks)),
      );
    }
  });

  it('has the first block of each lane once its bytes are in', () => {
    const b = new Uint8Array(bufferOf('blocks-3ch.peaks'));
    const whole = parseServerEnvelope(b.buffer.slice(0), true);
    const reading = arrivingEnvelope(true);
    reading.push(b.subarray(0, 32 + 4 * 2000 * 4 - 1));
    expect(reading.filled).toBe(0);
    reading.push(b.subarray(32 + 4 * 2000 * 4 - 1, 32 + 4 * 2000 * 4));
    expect(reading.filled).toBe(2000);
    expect(reading.head).toMatchObject({ channelCount: 3, lanes: 3, buckets: 5500 });
    reading.lanePeaks.forEach((lane, i) =>
      expect(bits(lane.subarray(0, 2000))).toEqual(
        bits(whole.envelopes[i].peaks.subarray(0, 2000)),
      ),
    );
    expect(reading.finish()).toBeNull();
  });
});

describe('readServerEnvelope', () => {
  afterEach(() => vi.useRealTimers());

  // An envelope of one channel and `buckets` buckets, as core writes it.
  const mono = (buckets) => {
    const b = new Uint8Array(32 + 4 * buckets);
    const v = new DataView(b.buffer);
    [...'PLWE'].forEach((c, i) => v.setUint8(i, c.charCodeAt(0)));
    v.setUint16(4, 2, true);
    v.setUint16(6, 1, true);
    v.setUint32(12, buckets, true);
    for (let i = 0; i < buckets; i += 1) v.setFloat32(32 + 4 * i, (i % 7) / 7, true);
    return b;
  };
  const upTo = (buckets) => 32 + 4 * buckets;

  it('shows each block of the first screen at once, then every two seconds', async () => {
    vi.useFakeTimers();
    const file = mono(60000);
    let onChunk;
    let finish;
    const reading = readServerEnvelope(
      (options) =>
        new Promise((resolve) => {
          onChunk = options.onChunk;
          finish = () => resolve(file.buffer);
        }),
    );
    const filled = () => reading.get().partial?.envelope.filled ?? 0;
    await Promise.resolve();
    onChunk(file.subarray(0, upTo(2000)));
    expect(filled()).toBe(2000);
    expect(reading.get().total).toBe(file.length);
    onChunk(file.subarray(upTo(2000), upTo(18000) - 1));
    expect(filled()).toBe(16000);
    onChunk(file.subarray(upTo(18000) - 1, upTo(20000)));
    expect(filled()).toBe(20000);
    onChunk(file.subarray(upTo(20000), upTo(40000)));
    vi.advanceTimersByTime(1000);
    // The bar moves, the waveform waits for its two seconds.
    expect(reading.get().loaded).toBe(upTo(40000));
    expect(filled()).toBe(20000);
    vi.advanceTimersByTime(1000);
    expect(filled()).toBe(40000);
    onChunk(file.subarray(upTo(40000)));
    finish();
    const got = await reading.envelope;
    expect(got.envelope.peaks).toHaveLength(60000);
    expect(reading.get()).toMatchObject({ done: true, partial: null });
  });

  it('is null and stops the read for a file it does not read', async () => {
    const file = mono(10);
    new DataView(file.buffer).setUint16(4, 9, true);
    let signal;
    const reading = readServerEnvelope(async (options) => {
      signal = options.signal;
      options.onChunk(file);
      return file.buffer;
    });
    expect(await reading.envelope).toBeNull();
    expect(signal.aborted).toBe(true);
  });
});

describe('mediaVersionOf', () => {
  it('is the v of a media URL', () => {
    expect(mediaVersionOf('/api/v1/documents/d/media?v=17-200')).toBe('17-200');
    expect(mediaVersionOf('/api/v1/documents/d/media')).toBeNull();
    expect(mediaVersionOf(null)).toBeNull();
  });
});
