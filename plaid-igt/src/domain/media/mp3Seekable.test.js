import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { mp4Duration } from './headerDuration.js';
import { isVariableMp3, mp3Frames, seekableMp3 } from './mp3Seekable.js';

// Files made here frame by frame: MPEG-1 Layer III at 48 kHz, each frame its
// header and then bytes that are no header.
const KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const FILL = 0x55;
const frame = (kbps, { mono = false } = {}) => {
  const out = new Uint8Array((144 * kbps) / 48).fill(FILL);
  out.set([0xff, 0xfb, (KBPS.indexOf(kbps) << 4) | 0x04, mono ? 0xc0 : 0x40]);
  return out;
};
const ascii = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
// The header frame ffmpeg writes: every field there, then its name and the
// lengths to trim, 1105 samples from the start and 95 from the end.
const headerFrame = (name, { encoder = 'Lavf', mono = false } = {}) => {
  const out = frame(128, { mono }).fill(0, 4);
  const at = 4 + (mono ? 17 : 32);
  out.set(ascii(name), at);
  out[at + 7] = 0x0f;
  out.set(ascii(encoder), at + 120);
  const both = (576 << 12) | 624;
  out.set([both >> 16, (both >> 8) & 0xff, both & 0xff], at + 141);
  return out;
};
const VARIED = [96, 320, 160, 192, 96, 128];
const varied = (count) => Array.from({ length: count }, (_, i) => frame(VARIED[i % 6]));
const constant = (count) => Array.from({ length: count }, () => frame(128));
const fileOf = (...parts) => new Blob(parts.flat());
const placesOf = (parts, from = 0) => {
  let at = from;
  return parts.map((p) => {
    const here = at;
    at += p.length;
    return here;
  });
};

describe('mp3Frames', () => {
  it('lists every frame of sound, and leaves out the header frame', async () => {
    const header = headerFrame('Xing');
    const sound = varied(20);
    const got = await mp3Frames(fileOf(header, sound));
    expect(got.offsets).toEqual(placesOf(sound, header.length));
    expect(got.sizes).toEqual(sound.map((f) => f.length));
    expect(got).toMatchObject({
      rate: 48000,
      channels: 2,
      samples: 1152,
      delay: 1105,
      padding: 95,
    });
  });

  it('counts the first frame as sound in a file with no header frame, and trims nothing', async () => {
    const got = await mp3Frames(fileOf(varied(6)));
    expect(got.offsets).toHaveLength(6);
    expect(got).toMatchObject({ delay: 0, padding: 0 });
  });

  it('trims nothing when the header frame names no encoder that says how much', async () => {
    const got = await mp3Frames(fileOf(headerFrame('Xing', { encoder: 'Some' }), varied(6)));
    expect(got.offsets).toHaveLength(6);
    expect(got).toMatchObject({ delay: 0, padding: 0 });
  });

  it('starts past an ID3 tag, and passes over other bytes among and after the frames', async () => {
    const tag = new Uint8Array(10 + 300);
    tag.set(ascii('ID3'));
    tag.set([0, 0, 2, 300 - 256], 6);
    const [a, b] = [varied(5), varied(4)];
    const junk = new Uint8Array(77).fill(0xff);
    const got = await mp3Frames(fileOf(tag, a, junk, b, ascii('TAG'), new Uint8Array(125)));
    const bAt = 310 + a.reduce((n, f) => n + f.length, 0) + 77;
    expect(got.offsets).toEqual([...placesOf(a, 310), ...placesOf(b, bAt)]);
  });

  it('leaves out a last frame that is cut off', async () => {
    const got = await mp3Frames(fileOf(varied(5), frame(320).subarray(0, 100)));
    expect(got.offsets).toHaveLength(5);
  });

  it('lists the frames of a file longer than it reads at once', async () => {
    const parts = varied(12000);
    const got = await mp3Frames(fileOf(parts));
    expect(got.offsets).toEqual(placesOf(parts));
  });

  it('is null for other files', async () => {
    expect(await mp3Frames(new Blob([ascii('RIFF'), new Uint8Array(500)]))).toBeNull();
    expect(await mp3Frames(new Blob([new Uint8Array(5000)]))).toBeNull();
    // An MP4 with an MP3's frames as its sound track, a video perhaps.
    const ftyp = new Uint8Array(32);
    ftyp.set([0, 0, 0, 32, ...ascii('ftypisom')]);
    expect(await mp3Frames(fileOf(ftyp, varied(300)))).toBeNull();
    // A few frames in a file of something else.
    expect(await mp3Frames(fileOf(varied(3), new Uint8Array(9000)))).toBeNull();
    expect(await mp3Frames(new Blob([]))).toBeNull();
  });
});

describe('seekableMp3', () => {
  it('is an MP4 that lists each frame where it is, as long as the sound', async () => {
    const sound = varied(1100);
    const mp3 = fileOf(headerFrame('Xing'), sound);
    const mp4 = await seekableMp3(mp3);
    expect(mp4.type).toBe('audio/mp4');
    expect(await mp4Duration(mp4)).toBeCloseTo((1099 * 1152) / 48000, 5);
    const bytes = new Uint8Array(await mp4.arrayBuffer());
    // The MP3 itself is the end of it, untouched.
    const head = mp4.size - mp3.size;
    expect(bytes.subarray(head)).toEqual(new Uint8Array(await mp3.arrayBuffer()));
    const view = new DataView(bytes.buffer);
    const table = (type) => {
      const at = Buffer.from(bytes.subarray(0, head)).indexOf(type, 0, 'latin1') + 8;
      return (skip) => {
        const count = view.getUint32(at + skip);
        return Array.from({ length: count }, (_, i) => view.getUint32(at + skip + 4 + i * 4));
      };
    };
    const sizes = table('stsz')(4);
    const places = table('stco')(0);
    expect(sizes).toEqual(sound.map((f) => f.length));
    expect(places.map((p) => [bytes[p], bytes[p + 1]])).toEqual(sound.map(() => [0xff, 0xfb]));
    expect(places[1099] + sizes[1099]).toBe(mp4.size);
    // The frames decoding may start from.
    expect(table('stss')(0)).toEqual([1, 513, 1025]);
  });

  // Within a frame, Chrome trims the delay twice and leaves out the last frame.
  it('begins and ends its sound with a whole frame', async () => {
    const mp4 = await seekableMp3(fileOf(headerFrame('Xing'), varied(10)));
    const bytes = Buffer.from(await mp4.arrayBuffer());
    const at = bytes.indexOf('elst', 0, 'latin1') + 8;
    expect([0, 4, 8].map((n) => bytes.readUInt32BE(at + n))).toEqual([1, 9 * 1152, 1152]);
    const plain = await seekableMp3(fileOf(varied(10)));
    const other = Buffer.from(await plain.arrayBuffer());
    const from = other.indexOf('elst', 0, 'latin1') + 8;
    expect([4, 8].map((n) => other.readUInt32BE(from + n))).toEqual([10 * 1152, 0]);
  });

  it('is as long as its header says when the copy was cut off part way', async () => {
    const header = headerFrame('Info');
    header.set([0, 0, 1, 44], 4 + 32 + 8); // 300 frames
    const mp4 = await seekableMp3(fileOf(header, constant(50)));
    expect(await mp4Duration(mp4)).toBeCloseTo((299 * 1152) / 48000, 5);
  });

  it('is null for a file that is not an MP3', async () => {
    expect(await seekableMp3(new Blob([ascii('OggS'), new Uint8Array(100)]))).toBeNull();
  });
});

describe('isVariableMp3', () => {
  const ask = async (blob) => {
    const reads = [];
    const read = async (from, to) => {
      const bytes = new Uint8Array(await blob.slice(from, to).arrayBuffer());
      reads.push(bytes.length);
      return { bytes, size: blob.size };
    };
    return { variable: await isVariableMp3(read), reads };
  };

  it('goes by the header frame, in one read', async () => {
    const vbr = await ask(fileOf(headerFrame('Xing'), varied(500)));
    expect(vbr).toMatchObject({ variable: true, reads: [32768] });
    const cbr = await ask(fileOf(headerFrame('Info'), constant(500)));
    expect(cbr).toMatchObject({ variable: false, reads: [32768] });
    expect((await ask(fileOf(headerFrame('Xing', { mono: true }), varied(500)))).variable).toBe(
      true,
    );
  });

  it('goes by the frames, at the start and further in, when there is no header frame', async () => {
    expect((await ask(fileOf(varied(500)))).variable).toBe(true);
    expect((await ask(fileOf(constant(500)))).variable).toBe(false);
    // One bitrate for the first quarter only.
    expect((await ask(fileOf(constant(500), varied(1500)))).variable).toBe(true);
  });

  it('reads on past a long ID3 tag', async () => {
    const tag = new Uint8Array(100_010);
    tag.set(ascii('ID3'));
    tag.set([0, (100_000 >> 14) & 0x7f, (100_000 >> 7) & 0x7f, 100_000 & 0x7f], 6);
    expect((await ask(fileOf(tag, headerFrame('Xing'), varied(100)))).variable).toBe(true);
  });

  it('is false for other files, and when the file cannot be read', async () => {
    expect((await ask(new Blob([ascii('RIFF'), new Uint8Array(50_000)]))).variable).toBe(false);
    expect(await isVariableMp3(async () => null)).toBe(false);
  });

  it('tells the recordings the browser tests play apart', async () => {
    const fixture = (name) =>
      new Blob([readFileSync(join(process.cwd(), 'e2e/media-fixtures', name))]);
    expect((await ask(fixture('pitch-vbr-200s.mp3'))).variable).toBe(true);
    expect((await ask(fixture('tones-6s.mp3'))).variable).toBe(false);
  });
});
