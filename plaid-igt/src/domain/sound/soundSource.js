// The sound of a stretch of a recording, without decoding the rest of it.
//
// - A PCM WAV: the stretch's bytes.
// - An MP3: the stretch's frames, listed once from the whole file and decoded
//   by themselves. The frames before it that they borrow from are decoded
//   with them and dropped.
// - Anything else is decoded whole, once, and kept at 16 kHz. Measured in
//   Chrome on stereo at 44.1 kHz, 20 minutes take about 850 MB while they are
//   decoded and 90 MB after, and it grows with the length, so
//   WHOLE_DECODE_LIMIT is the longest.

import { decodeShared } from '../vad/sharedDecode.js';
import { TARGET_RATE } from '../vad/decodeTo16kMono.js';
import { readWavInfo } from '../media/wavAdpcm.js';
import { mp3Frames } from '../media/mp3Seekable.js';
import { wavSampleReader } from './wavSamples.js';

/** The longest recording decoded whole, in seconds. */
export const WHOLE_DECODE_LIMIT = 20 * 60;

// An MP3's frame borrows up to this many bytes from the ones before it,
// counting only what they hold besides their headers. In a file of 8 kbit/s, or
// in the silence of one of variable bitrate, a frame holds so few that they
// are over a hundred frames back.
const borrowed = ({ version }) => (version === 3 ? 511 : 255);
// The most of a frame that is not sound: its header, a checksum and how its
// sound is laid out.
const headerBytes = ({ version, channels }) =>
  6 + (version === 3 ? (channels === 1 ? 17 : 32) : channels === 1 ? 9 : 17);
// A frame's sound is laid over the one before it, twice on its way out.
const FRAMES_UNDER = 2;

// The first frame to decode for frame `index` to come out right.
const decodeFrom = (frames, index) => {
  let at = Math.max(0, index - FRAMES_UNDER);
  const empty = headerBytes(frames);
  for (let need = borrowed(frames); at > 0 && need > 0; ) {
    at -= 1;
    need -= Math.max(0, frames.sizes[at] - empty);
  }
  return at;
};

// Read at once from the server to tell what a file is. A WAV's header is
// nearly always in it.
const HEAD_BYTES = 4096;

const bytesOf = async (blob, from, to) =>
  new Uint8Array(await blob.slice(from, Math.min(to, blob.size)).arrayBuffer());

const mixed = (channels, channel, from, to) => {
  const picked = channel === null ? channels : [channels[channel] ?? channels[0]];
  const out = new Float32Array(Math.max(0, to - from));
  for (const samples of picked) {
    for (let i = 0; i < out.length; i += 1) out[i] += samples[from + i] / picked.length;
  }
  return out;
};

const wavSource = (read, info, sampleAt) => {
  const { channels, blockAlign, dataOffset, dataSize, sampleRate } = info;
  const size = info.bitsPerSample / 8;
  const frames = Math.floor(dataSize / blockAlign);
  return {
    async cut(from, to, channel) {
      const first = Math.min(frames, Math.max(0, Math.floor(from * sampleRate)));
      const last = Math.min(frames, Math.max(first, Math.ceil(to * sampleRate)));
      const samples = new Float32Array(last - first);
      if (last > first) {
        const bytes = await read(dataOffset + first * blockAlign, dataOffset + last * blockAlign);
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const picked =
          channel === null ? Array.from({ length: channels }, (_, c) => c) : [channel % channels];
        const have = Math.min(samples.length, Math.floor(bytes.byteLength / blockAlign));
        for (const c of picked) {
          for (let i = 0; i < have; i += 1) {
            samples[i] += sampleAt(view, i * blockAlign + c * size) / picked.length;
          }
        }
      }
      return { samples, rate: sampleRate, start: first };
    },
  };
};

// `whole` reads the rest should a stretch ever decode to another length than
// its frames', null where the file is too long for that.
const mp3Source = (blob, frames, decode, whole) => {
  const { rate, samples: perFrame, delay, padding, offsets, sizes } = frames;
  const count = offsets.length;
  const sounding = count * perFrame - delay - padding;
  let exact = true;
  return {
    async cut(from, to, channel) {
      if (!exact) return whole.cut(from, to, channel);
      const first = Math.min(sounding, Math.max(0, Math.floor(from * rate)));
      const last = Math.min(sounding, Math.max(first, Math.ceil(to * rate)));
      if (last === first) return { samples: new Float32Array(0), rate, start: first };
      // A decoder leaves the delay out of the sound, so the sound's sample n
      // is the frames' sample n + delay.
      const firstFrame = decodeFrom(frames, Math.floor((first + delay) / perFrame));
      const lastFrame = Math.min(count - 1, Math.floor((last - 1 + delay) / perFrame));
      const bytes = await bytesOf(blob, offsets[firstFrame], offsets[lastFrame] + sizes[lastFrame]);
      const decoded = await decode(bytes.buffer, rate);
      const expected = (lastFrame - firstFrame + 1) * perFrame;
      if (decoded.length !== expected) {
        if (whole) {
          exact = false;
          return whole.cut(from, to, channel);
        }
        throw new Error(`An MP3's stretch decoded to ${decoded.length} samples, not ${expected}.`);
      }
      const at = first + delay - firstFrame * perFrame;
      const channels = Array.from({ length: decoded.numberOfChannels }, (_, c) =>
        decoded.getChannelData(c),
      );
      return { samples: mixed(channels, channel, at, at + last - first), rate, start: first };
    },
  };
};

const wholeSource = (blob, perChannel, decodeWhole, onWhole) => {
  let decoding = null;
  return {
    async cut(from, to, channel) {
      if (!decoding) {
        onWhole(true);
        decoding = decodeWhole(blob, { perChannel })
          .then(({ samples, channels }) => (channels && perChannel ? channels : [samples]))
          .finally(() => onWhole(false));
      }
      const channels = await decoding;
      const { length } = channels[0];
      const first = Math.min(length, Math.max(0, Math.floor(from * TARGET_RATE)));
      const last = Math.min(length, Math.max(first, Math.ceil(to * TARGET_RATE)));
      return {
        samples: mixed(channels, channel, first, last),
        rate: TARGET_RATE,
        start: first,
      };
    },
  };
};

const decodeInPage = (buffer, rate) =>
  new window.OfflineAudioContext(1, 1, rate).decodeAudioData(buffer);

/**
 * How the sound of a recording is read: `{ cut(from, to, channel) }`, which
 * gives `{ samples, rate, start }` for those seconds of one channel, or of
 * all of them averaged when `channel` is null, `start` being the first
 * sample's number in the recording. `'unavailable'` for one that cannot be
 * read so, and null while it is not known or has to wait for the whole file.
 *
 * @param {Blob|null} blob      the recording, once all of it is here
 * @param {Function} readRange  `(from, to) => Promise<{bytes, size}|null>`,
 *                              its bytes from the server before then
 * @param {number} duration     seconds
 * @param {boolean} perChannel  whether channels are asked for one by one
 * @param {number} heldLimit    the largest file the page holds whole, in bytes
 * @param {Function} onWhole    told true as a decode of the whole file starts,
 *                              which may take seconds, and false as it ends
 */
export async function openSoundSource({
  blob,
  readRange = null,
  duration,
  perChannel = false,
  heldLimit,
  onWhole = () => {},
  decode = decodeInPage,
  decodeWhole = decodeShared,
}) {
  const head = blob ? null : await readRange(0, HEAD_BYTES);
  if (!blob && !head) return null;
  const size = blob?.size ?? head.size;
  const read = async (from, to) => {
    if (blob) return bytesOf(blob, from, to);
    const end = Math.min(to, size);
    if (end <= head.bytes.length) return head.bytes.subarray(from, end);
    const got = await readRange(from, end);
    if (!got) throw new Error('The recording could not be read.');
    return got.bytes;
  };
  const info = await readWavInfo(read, size);
  const sampleAt = info ? wavSampleReader(info) : null;
  if (sampleAt) return wavSource(read, info, sampleAt);
  // A compressed file is read from the page's own copy.
  if (size > heldLimit) return 'unavailable';
  if (!blob) return null;
  const whole =
    duration <= WHOLE_DECODE_LIMIT ? wholeSource(blob, perChannel, decodeWhole, onWhole) : null;
  const frames = await mp3Frames(blob);
  if (frames) return mp3Source(blob, frames, decode, whole);
  return whole ?? 'unavailable';
}
