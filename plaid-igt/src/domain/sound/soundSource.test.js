import { describe, expect, it, vi } from 'vitest';
import { openSoundSource, WHOLE_DECODE_LIMIT } from './soundSource.js';
import { encodeWav } from '../media/wavFixture.js';
import { encodeMp3 } from '../media/mp3Encode.js';

// A decoder cannot run here: e2e/media-spectrogram.spec.js holds the samples
// of an MP3's stretch to those of the whole file in Chrome.

const RATE = 8000;
const ramp = (from) => Float32Array.from({ length: RATE * 4 }, (_, i) => (from + i) / 65536);
const wav = encodeWav([ramp(0), ramp(20000)], RATE);
const HELD = 200_000_000;

describe('a PCM WAV', () => {
  it('is cut to the samples of the stretch, of one channel or of all averaged', async () => {
    const source = await openSoundSource({ blob: new Blob([wav]), duration: 4, heldLimit: HELD });
    const one = await source.cut(1, 1.5, 1);
    expect(one).toMatchObject({ rate: RATE, start: RATE });
    expect(one.samples).toHaveLength(RATE / 2);
    expect(one.samples[0]).toBeCloseTo((20000 + RATE) / 65536, 4);
    const both = await source.cut(1, 1.5, null);
    expect(both.samples[0]).toBeCloseTo((10000 + RATE) / 65536, 4);
    // Past the recording's end there is nothing.
    expect((await source.cut(3.9, 5, 0)).samples).toHaveLength(RATE / 10);
  });

  it('is read by range before its file is here, however large, and only its stretch', async () => {
    const asked = [];
    const readRange = vi.fn(async (from, to) => {
      asked.push(to - from);
      return { bytes: wav.slice(from, Math.min(to, wav.length)), size: wav.length };
    });
    const source = await openSoundSource({ blob: null, readRange, duration: 4, heldLimit: 1000 });
    const cut = await source.cut(2, 2.25, 0);
    expect(cut.samples[0]).toBeCloseTo((2 * RATE) / 65536, 4);
    expect(asked).toEqual([4096, RATE]);
  });
});

describe('an MP3', () => {
  const mp3 = new Blob([encodeMp3(ramp(0), 16000, 32)]);
  // Samples that say their place among the ones decoded.
  const decoder = (extra = 0) =>
    vi.fn(async (buffer) => {
      const length = (buffer.byteLength / 144) * 576 + extra;
      const samples = Float32Array.from({ length }, (_, i) => i);
      return { length, numberOfChannels: 1, getChannelData: () => samples };
    });

  it('is cut to the frames of the stretch and the ones before it, at any length', async () => {
    const decode = decoder();
    const source = await openSoundSource({
      blob: mp3,
      duration: WHOLE_DECODE_LIMIT * 9,
      heldLimit: HELD,
      decode,
    });
    const { samples, rate, start } = await source.cut(1, 1.25, null);
    expect({ rate, start }).toEqual({ rate: 16000, start: 16000 });
    expect(samples).toHaveLength(4000);
    // Sample 16000 is in frame 27. Two are laid under it, and the 255 bytes the
    // first of those may borrow are in the two before them.
    expect(samples[0]).toBe(16000 - 23 * 576);
    expect(decode.mock.calls[0][0].byteLength).toBe(144 * (35 - 23));
  });

  it('is cut with every frame its first ones may borrow from, however small they are', async () => {
    // A stereo MP3 at 24 kHz and 8 kbit/s, whose frames hold 3 bytes of sound
    // each, and a frame borrows from up to 255 bytes before it.
    const size = 24;
    const bytes = new Uint8Array(400 * size);
    for (let at = 0; at < bytes.length; at += size) bytes.set([0xff, 0xf3, 0x14, 0], at);
    const decode = vi.fn(async (buffer) => {
      const length = (buffer.byteLength / size) * 576;
      return { length, numberOfChannels: 1, getChannelData: () => new Float32Array(length) };
    });
    const source = await openSoundSource({
      blob: new Blob([bytes]),
      duration: 400 * 0.024,
      heldLimit: HELD,
      decode,
    });
    await source.cut(300 * 0.024, 301 * 0.024, null);
    expect(decode.mock.calls[0][0].byteLength / size - 1).toBeGreaterThanOrEqual(85);
  });

  it('is decoded whole when a stretch of it decodes to another length', async () => {
    const decodeWhole = vi.fn(async () => ({ samples: ramp(5), channels: null, channelCount: 1 }));
    const open = (duration) =>
      openSoundSource({ blob: mp3, duration, heldLimit: HELD, decode: decoder(7), decodeWhole });
    const { samples } = await (await open(2)).cut(0.5, 1, null);
    expect(samples[0]).toBe(ramp(5)[8000]);
    await expect((await open(WHOLE_DECODE_LIMIT + 1)).cut(0.5, 1, null)).rejects.toThrow();
  });
});

describe('any other file', () => {
  const blob = new Blob(['OggS and then whatever it holds']);
  const decodeWhole = vi.fn(async () => ({
    samples: ramp(0),
    channels: [ramp(0), ramp(20000)],
    channelCount: 2,
  }));

  it('is decoded whole once, up to the limit, and says while it is', async () => {
    const onWhole = vi.fn();
    const source = await openSoundSource({
      blob,
      duration: WHOLE_DECODE_LIMIT,
      perChannel: true,
      heldLimit: HELD,
      decodeWhole,
      onWhole,
    });
    expect(decodeWhole).not.toHaveBeenCalled();
    const first = source.cut(1, 2, 1);
    expect(onWhole.mock.calls).toEqual([[true]]);
    expect((await first).samples[0]).toBeCloseTo(36000 / 65536);
    expect(onWhole.mock.calls).toEqual([[true], [false]]);
    await source.cut(0, 1, 0);
    expect(decodeWhole).toHaveBeenCalledTimes(1);
    expect(onWhole).toHaveBeenCalledTimes(2);
  });

  it('is not available past the limit', async () => {
    const source = await openSoundSource({
      blob,
      duration: WHOLE_DECODE_LIMIT + 1,
      heldLimit: HELD,
      decodeWhole,
    });
    expect(source).toBe('unavailable');
  });

  it('is waited for while its file is on its way, and not available when it is streamed', async () => {
    const readRange = async () => ({ bytes: new Uint8Array(4096), size: HELD + 1 });
    expect(await openSoundSource({ readRange, duration: 4, heldLimit: HELD + 1 })).toBe(null);
    expect(await openSoundSource({ readRange, duration: 4, heldLimit: HELD })).toBe('unavailable');
  });
});
