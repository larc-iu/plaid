// Core's envelope of a PCM WAV against the one this app computes from the
// recording's bytes. The WAVs and .peaks files are core's test fixtures
// (plaid-core/src/test/plaid/media/envelope), which core's own test checks
// its envelope against: a change on one side that is not made on the other
// fails one test or the other.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readWavInfo } from '../../../domain/media/wavAdpcm.js';
import { peaksOfPcmWav } from './waveform.js';
import { mediaVersionOf, parseServerEnvelope } from './serverEnvelope.js';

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

  it('reads what core serves without lanes', () => {
    const b = good();
    const buckets = new DataView(b).getUint32(12, true);
    const mono = b.slice(0, 32 + 4 * buckets);
    new DataView(mono).setUint16(8, 0, true);
    const parsed = parseServerEnvelope(mono, false);
    expect(parsed.channelCount).toBe(2);
    expect(parsed.envelope.peaks).toHaveLength(buckets);
    expect(parsed.envelopes).toBeNull();
    // ...and refuses it for lanes it lacks.
    expect(parseServerEnvelope(mono, true)).toBeNull();
  });

  it('refuses another format, another version, or a file cut short', () => {
    expect(parseServerEnvelope(changed(0, 0x51, 1))).toBeNull();
    expect(parseServerEnvelope(changed(4, 2))).toBeNull();
    expect(parseServerEnvelope(good().slice(0, -4))).toBeNull();
    expect(parseServerEnvelope(new ArrayBuffer(8))).toBeNull();
    expect(parseServerEnvelope(null)).toBeNull();
  });
});

describe('mediaVersionOf', () => {
  it('is the v of a media URL', () => {
    expect(mediaVersionOf('/api/v1/documents/d/media?v=17-200')).toBe('17-200');
    expect(mediaVersionOf('/api/v1/documents/d/media')).toBeNull();
    expect(mediaVersionOf(null)).toBeNull();
  });
});
