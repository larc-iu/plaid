// Making an MP3 play from the time asked for.
//
// An MP3 has no table of where each moment of it is. Asked for a time, the
// browser's player works out a place in the file from the length and the size,
// or from the hundred coarse points of a Xing header, and calls whatever it
// lands on the time it was asked for. In a file of constant bitrate that is
// right to a few hundredths of a second. In one of variable bitrate it is
// wrong by up to several seconds, by a different amount in every place, while
// the waveform, drawn from the decoded sound, is right.
//
// Every other format the browser plays seeks right, an MP4 among them, since
// it lists where every frame is and when it plays. So the MP3 is handed to
// the player as an MP4: a list of its frames, made by reading each frame's
// header, and then the MP3's own bytes, untouched. Nothing is decoded or
// encoded again, and the media element stays the player of it, with its
// speed, its volume and its clock.

import { mp3Frame, mp3Start, sameMp3Stream } from './mediaSampleRate.js';
import { readRange } from './mediaRange.js';

const LAYER_III = 1;
// Read at once while the frames are listed.
const READ_BYTES = 4 * 1024 * 1024;
// The sound starts this near the start of the file, or past its ID3 tag, or
// the file is not taken for an MP3.
const START_BYTES = 64 * 1024;
// Past a place in the file, room for the longest frame and the next header.
const FRAME_ROOM = 4096;
// An MP3's frame borrows bytes from the ones before it, a dozen of them in a
// quiet file of low bitrate, so the first frames decoded after a seek are
// silent. The player starts decoding at the last frame named as one to start
// from (the `stss` box) and drops what comes before the time asked for. With
// one frame in this many named, all but a few times in a thousand have the
// frames they borrow from decoded. A seek decodes up to 18 s of sound, some 15
// ms more work than with one in 128.
const START_EVERY = 512;
// A decoder's own delay, trimmed with the encoder's (ffmpeg's mp3dec.c, which
// Chrome plays and decodes by).
const DECODER_DELAY = 529;

const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const textAt = (view, at, length) => {
  let out = '';
  for (let i = at; i < at + length && i < view.byteLength; i += 1) {
    out += String.fromCharCode(view.getUint8(i));
  }
  return out;
};

// What the first frame says of the file when it is the header an encoder puts
// there, which holds no sound: `{ variable, named, delay, padding }`, whether
// the bitrate varies, how many frames of sound it says follow (0 when it does
// not say), and how many samples a decoder trims from the start and the end.
// Null when it is a frame of sound.
function headerFrame(view, i, frame) {
  if (textAt(view, i + 36, 4) === 'VBRI') {
    return { variable: true, named: 0, delay: 0, padding: 0 };
  }
  const mono = frame.channels === 1;
  const side = frame.version === 3 ? (mono ? 17 : 32) : mono ? 9 : 17;
  const at = i + 4 + side;
  const name = textAt(view, at, 4);
  if (name !== 'Xing' && name !== 'Info') return null;
  // The frame count, the byte count, the hundred points and the quality, each
  // there when its flag is, then the encoder's name, with the two lengths to
  // trim 21 bytes after it, 12 bits each.
  const flags = at + 8 <= view.byteLength ? view.getUint32(at + 4) : 0;
  const named = flags & 1 && at + 12 <= view.byteLength ? view.getUint32(at + 8) : 0;
  const encoder =
    at +
    8 +
    (flags & 1 ? 4 : 0) +
    (flags & 2 ? 4 : 0) +
    (flags & 4 ? 100 : 0) +
    (flags & 8 ? 4 : 0);
  let delay = 0;
  let padding = 0;
  if (
    ['LAME', 'Lavf', 'Lavc'].includes(textAt(view, encoder, 4)) &&
    encoder + 24 <= view.byteLength
  ) {
    const both = view.getUint32(encoder + 20) & 0xffffff;
    delay = (both >> 12) + DECODER_DELAY;
    padding = Math.max(0, (both & 0xfff) - DECODER_DELAY);
  }
  return { variable: name === 'Xing', named, delay, padding };
}

// The first frame at or after `from`, and before `limit`, that is an MP3's,
// of a stream with `stream` when that is given. At `from` itself it is taken
// as it is. Past other bytes, which can look like a frame header, it counts
// only when another of its stream follows it.
function findFrame(view, from, limit, stream = null) {
  for (let at = from; at < limit && at + 4 <= view.byteLength; at += 1) {
    const frame = mp3Frame(view, at);
    if (!frame?.length || frame.layer !== LAYER_III) continue;
    if (stream && !sameMp3Stream(frame, stream)) continue;
    if (at === from) return { at, frame };
    const next = mp3Frame(view, at + frame.length);
    if (next && sameMp3Stream(next, frame)) return { at, frame };
  }
  return null;
}

/**
 * The frames of sound in an MP3: `{ rate, channels, version, samples, named,
 * delay, padding, offsets, sizes }`, `samples` in each frame, `named` how many
 * frames the file says it has, `offsets` and `sizes` in bytes. Null for a file that is not an MP3 or whose frames do not say
 * their length. Bytes of other files can look like a few frames, so the frames
 * must be most of the file.
 */
export async function mp3Frames(blob) {
  const load = async (at) =>
    new DataView(await blob.slice(at, Math.min(at + READ_BYTES, blob.size)).arrayBuffer());
  const start = mp3Start(new DataView(await blob.slice(0, 10).arrayBuffer()));
  if (start === null) return null;
  let base = start;
  let view = await load(base);
  const offsets = [];
  const sizes = [];
  let first = null;
  let header = null;
  let pos = base;
  while (pos + 4 <= blob.size) {
    let atEnd = base + view.byteLength >= blob.size;
    if (!atEnd && pos + FRAME_ROOM > base + view.byteLength) {
      base = pos;
      view = await load(base);
      atEnd = base + view.byteLength >= blob.size;
    }
    const limit = atEnd ? view.byteLength : view.byteLength - FRAME_ROOM + 1;
    const found = findFrame(view, pos - base, first ? limit : Math.min(limit, START_BYTES), first);
    if (!found) {
      if (atEnd || !first) break;
      pos = base + limit;
      continue;
    }
    const { at, frame } = found;
    // The last frame, cut off.
    if (base + at + frame.length > blob.size) break;
    if (!first) {
      first = frame;
      header = headerFrame(view, at, frame);
    }
    if (first !== frame || !header) {
      offsets.push(base + at);
      sizes.push(frame.length);
    }
    pos = base + at + frame.length;
  }
  const listed = sizes.reduce((sum, n) => sum + n, 0);
  if (listed === 0 || listed < (blob.size - start) / 2) return null;
  return {
    rate: first.rate,
    channels: first.channels,
    version: first.version,
    samples: first.version === 3 ? 1152 : 576,
    named: header?.named ?? 0,
    delay: header?.delay ?? 0,
    padding: header?.padding ?? 0,
    offsets,
    sizes,
  };
}

const u16 = (n) => [(n >>> 8) & 0xff, n & 0xff];
const u32 = (n) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const zeros = (n) => new Array(n).fill(0);
const chars = (text) => Array.from(text, (c) => c.charCodeAt(0));

const joined = (parts) => {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};
const box = (type, ...parts) => {
  const body = joined(parts);
  return joined([u32(body.length + 8), chars(type), body]);
};
// A box that starts with its version, 0 here, and flags.
const fullBox = (type, flags, ...parts) => box(type, u32(flags), ...parts);
const numbers = (values, plus = 0) => {
  const out = new DataView(new ArrayBuffer(values.length * 4));
  values.forEach((v, i) => out.setUint32(i * 4, v + plus));
  return new Uint8Array(out.buffer);
};

const MATRIX = [...u32(0x10000), ...zeros(12), ...u32(0x10000), ...zeros(12), ...u32(0x40000000)];

// The descriptors of the sound: MPEG-1 audio (0x6b), or MPEG-2 (0x69) at the
// lower sample rates.
const esds = (version) => {
  const config = [0x04, 13, version === 3 ? 0x6b : 0x69, 0x15, ...zeros(11)];
  const sync = [0x06, 1, 0x02];
  return fullBox('esds', 0, [0x03, 3 + config.length + sync.length, 0, 1, 0], config, sync);
};

/**
 * What goes before an MP3's own bytes to make an MP4 of them, for the frames
 * `mp3Frames` lists in a file of `size` bytes. The times in it are those a
 * decoder gives the MP3: the samples it trims from the start and the end are
 * left out by the track's edit list, and its length is the one the MP3 names,
 * so a copy cut off part way is as long as before (soundLength.js).
 */
function mp4Head(frames, size) {
  const { rate, channels, version, samples, named, delay, padding, offsets, sizes } = frames;
  const count = offsets.length;
  const whole = Math.max(count, named) * samples;
  const starts = offsets.map((_, i) => i + 1).filter((n) => n % START_EVERY === 1);
  // As long as the file says, which the timeline runs to. Of a last frame with
  // sound in part of it Chrome then plays nothing, up to 26 ms at 44.1 kHz.
  const heard = Math.max(1, whole - delay - padding);
  // The sound begins with a whole frame, so all of it is up to 1 ms early for
  // LAME's delay at 44.1 and 48 kHz (3 ms at 16). Told to begin within a frame,
  // Chrome trims the delay twice, and what it plays from the start on is 23 ms
  // early.
  const begin = Math.ceil(delay / samples) * samples;
  const sound = box(
    'mp4a',
    zeros(6),
    u16(1),
    zeros(8),
    u16(channels),
    u16(16),
    zeros(4),
    u16(rate),
    u16(0),
    esds(version),
  );
  const table = (dataAt) =>
    box(
      'stbl',
      fullBox('stsd', 0, u32(1), sound),
      // The last frame lasts to the end of the length named.
      fullBox(
        'stts',
        0,
        u32(2),
        u32(count - 1),
        u32(samples),
        u32(1),
        u32(whole - (count - 1) * samples),
      ),
      fullBox('stss', 0, u32(starts.length), numbers(starts)),
      // A chunk to a frame, so that each has its own place in the file.
      fullBox('stsc', 0, u32(1), u32(1), u32(1), u32(1)),
      fullBox('stsz', 0, u32(0), u32(count), numbers(sizes)),
      fullBox('stco', 0, u32(count), numbers(offsets, dataAt)),
    );
  const media = (dataAt) =>
    box(
      'mdia',
      fullBox('mdhd', 0, zeros(8), u32(rate), u32(whole), u16(0x55c4), zeros(2)),
      fullBox('hdlr', 0, zeros(4), chars('soun'), zeros(13)),
      box(
        'minf',
        fullBox('smhd', 0, zeros(4)),
        box('dinf', fullBox('dref', 0, u32(1), fullBox('url ', 1))),
        table(dataAt),
      ),
    );
  const moov = (dataAt) =>
    box(
      'moov',
      fullBox(
        'mvhd',
        0,
        zeros(8),
        u32(rate),
        u32(heard),
        u32(0x10000),
        u16(0x100),
        zeros(10),
        MATRIX,
        zeros(24),
        u32(2),
      ),
      box(
        'trak',
        fullBox(
          'tkhd',
          3,
          zeros(8),
          u32(1),
          zeros(4),
          u32(heard),
          zeros(12),
          u16(0x100),
          zeros(2),
          MATRIX,
          zeros(8),
        ),
        box('edts', fullBox('elst', 0, u32(1), u32(heard), u32(begin), u32(0x10000))),
        media(dataAt),
      ),
    );
  const ftyp = box('ftyp', chars('isom'), u32(0x200), chars('isommp41'));
  // The places depend on the head's length, which does not depend on them.
  const dataAt = ftyp.length + moov(0).length + 8;
  return joined([ftyp, moov(dataAt), u32(size + 8), chars('mdat')]);
}

/**
 * An MP3 as a file the player seeks right in: an MP4 of the same frames. Null
 * for a file that is not an MP3, or whose frames cannot be listed.
 */
export async function seekableMp3(blob) {
  const frames = await mp3Frames(blob);
  return frames && new Blob([mp4Head(frames, blob.size), blob], { type: 'audio/mp4' });
}

// How much of a file is read to tell whether its bitrate varies: its start,
// and when that has no header frame, a few places further in.
const HEAD_BYTES = 32 * 1024;
const SPOT_BYTES = 16 * 1024;
const SPOTS = [0.2, 0.4, 0.6, 0.8];

// The bitrates of the frames in `view`, each the next one's neighbour.
function bitratesIn(view, stream) {
  const bitrates = [];
  let found = findFrame(view, 0, view.byteLength, stream);
  while (found) {
    bitrates.push(found.frame.bitrate);
    const at = found.at + found.frame.length;
    const frame = mp3Frame(view, at);
    found = frame?.length && sameMp3Stream(frame, stream) ? { at, frame } : null;
  }
  return bitrates;
}

/**
 * Whether a recording is an MP3 of variable bitrate, which a player seeks
 * wrong in by seconds, told from a few short reads of it. `read(from, to)`
 * gives `{ bytes, size }`, those bytes and the length of the whole file, or
 * null.
 */
export async function isVariableMp3(read) {
  let head = await read(0, HEAD_BYTES);
  if (!head) return false;
  let start = mp3Start(viewOf(head.bytes));
  if (start === null) return false;
  // Past a long tag (a cover picture) the sound starts beyond what was read.
  if (start + FRAME_ROOM > head.bytes.length && start < head.size) {
    head = await read(start, start + HEAD_BYTES);
    if (!head) return false;
    start = 0;
  }
  const view = viewOf(head.bytes);
  const found = findFrame(view, start, view.byteLength);
  if (!found) return false;
  const header = headerFrame(view, found.at, found.frame);
  if (header) return header.variable;
  const { size } = head;
  const spots = await Promise.all(
    SPOTS.map((part) => read(Math.floor(size * part), Math.floor(size * part) + SPOT_BYTES)),
  );
  const parts = [head.bytes.subarray(found.at), ...spots.map((s) => s?.bytes ?? new Uint8Array(0))];
  const bitrates = parts.flatMap((bytes) => bitratesIn(viewOf(bytes), found.frame));
  return new Set(bitrates).size > 1;
}

/** `isVariableMp3` of the recording at `url`, read by range. False when it cannot be read so. */
export const isVariableMp3At = (url, { signal } = {}) =>
  isVariableMp3((from, to) => readRange(url, from, to, { signal }));
