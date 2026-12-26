// Mixing several recordings, one per speaker, into one multichannel WAV in
// the browser. A long recording decodes to gigabytes, so only one decoded
// file is held at a time. Each file is read once at its own rate
// (mediaSampleRate.js reads it from the header, since the decoder resamples
// to whatever it is asked for) for its length and channels, and only those
// numbers are kept, so the dialog can say what each file is before the
// quality is chosen. The mix decodes each file again at the chosen rate,
// writes it into the WAV on the common clock (mixdown.js) and drops it before
// the next. Nothing about the offsets is kept once the file is made.

import { msg, t } from '@ui/lib/i18n.js';
import { readSampleRate } from './mediaSampleRate.js';
import { readWavInfo } from './wavAdpcm.js';
import {
  FALLBACK_RATE,
  emptyWav,
  mixName,
  mixRate,
  mixSeconds,
  wavName,
  writeChannel,
} from './mixdown.js';

const OfflineCtx = () =>
  typeof window !== 'undefined' && (window.OfflineAudioContext || window.webkitOfflineAudioContext);

// The decodes wait their turn here, one at a time across every dialog, and
// `use` runs inside the turn, so a decode left over from a closed dialog is
// gone before the next one starts. A turn whose signal is aborted is skipped,
// and one aborted while its file is read from disk decodes nothing. A decode
// under way cannot be stopped: its samples are dropped when it ends.
let turn = Promise.resolve();
function withDecoded(file, rate, signal, use) {
  const run = turn.then(async () => {
    signal?.throwIfAborted();
    const Ctx = OfflineCtx();
    if (!Ctx) throw new Error(t('This browser has no OfflineAudioContext.'));
    const bytes = await file.arrayBuffer();
    signal?.throwIfAborted();
    const decoded = await new Ctx(1, 1, rate).decodeAudioData(bytes);
    signal?.throwIfAborted();
    return use(decoded);
  });
  turn = run.catch(() => {});
  return run;
}

/**
 * What `file` is, from the browser's decode at its own rate:
 * `{ name, sampleRate, channels, seconds }`. The samples are not kept.
 * Throws with the browser's own message when the file is not decodable audio,
 * and an AbortError once `signal` is aborted.
 */
export async function readTrack(file, { signal } = {}) {
  const rate = (await readSampleRate(file)) ?? FALLBACK_RATE;
  return withDecoded(file, rate, signal, (decoded) => ({
    name: file.name || 'recording',
    sampleRate: decoded.sampleRate,
    channels: decoded.numberOfChannels,
    seconds: decoded.duration,
  }));
}

/**
 * One file chosen alone with a speaker per channel, never a video (the upload
 * card refuses one). A WAV, read off its header and not decoded, is uploaded
 * as it is: `{ channels, convert: false }`. Any other recording is made a WAV with the
 * same channels first (`keptChannelsWav`): readTrack's
 * `{ name, sampleRate, channels, seconds }` with `convert: true`.
 * Throws when the file is not decodable audio.
 */
export async function readChannelFile(file, { signal } = {}) {
  const read = async (from, to) =>
    new Uint8Array(await file.slice(from, Math.min(to, file.size)).arrayBuffer());
  const info = await readWavInfo(read, file.size).catch(() => null);
  if (info?.channels > 0) return { channels: info.channels, convert: false };
  return { ...(await readTrack(file, { signal })), convert: true };
}

/**
 * A file read by `readChannelFile` (with its `file`) as a WAV File of the same
 * channels, channel n of the file in channel n of the WAV, at the rate of
 * `quality` as a mix takes it. Decoded once and written straight in.
 */
export async function keptChannelsWav(track, { quality = 'full', signal } = {}) {
  const rate = mixRate([track], quality);
  const bytes = emptyWav(track.channels, Math.ceil(track.seconds * rate), rate);
  await withDecoded(track.file, rate, signal, (decoded) => {
    for (let c = 0; c < track.channels; c += 1) writeChannel(bytes, c, [decoded.getChannelData(c)]);
  });
  return new File([bytes], wavName(track.file.name), { type: 'audio/wav' });
}

/**
 * Tracks (`readTrack` plus the `file` and an `offset` in seconds each) as one
 * WAV File. Each file is decoded at the mix's rate, written in and dropped
 * before the next is read. `onProgress(index, total)` is told before each
 * track. Stops with an AbortError once `signal` is aborted.
 */
export async function mixTracks(tracks, { quality = 'full', onProgress, signal } = {}) {
  const rate = mixRate(tracks, quality);
  const frames = Math.ceil(mixSeconds(tracks) * rate);
  const bytes = emptyWav(tracks.length, frames, rate);
  for (const [i, track] of tracks.entries()) {
    onProgress?.(i, tracks.length);
    await withDecoded(track.file, rate, signal, (decoded) => {
      const sources = Array.from({ length: decoded.numberOfChannels }, (_, c) =>
        decoded.getChannelData(c),
      );
      writeChannel(bytes, i, sources, track.offset);
    });
  }
  onProgress?.(tracks.length, tracks.length);
  return new File([bytes], mixName(tracks[0].name, tracks.length), { type: 'audio/wav' });
}

/**
 * Files straight to a mix: `[{file, offset}]` read and mixed, for a path
 * with no dialog between the two (an ELAN import). `onProgress(step)` is
 * told what is happening, as "Decoding ana.wav" or "Writing the mix". Stops
 * with an AbortError once `signal` is aborted.
 */
export async function mixFiles(
  entries,
  { quality = 'full', onProgress, signal, read = readTrack } = {},
) {
  const tracks = [];
  for (const { file, offset } of entries) {
    // Said with the file's name, so in the interface's language already: the
    // progress line's t() finds no message for it and shows it as it is.
    onProgress?.(t('Decoding {name}', { name: file.name }));
    tracks.push({ ...(await read(file, { signal })), file, offset: offset || 0 });
  }
  // A step as the engines name theirs, translated where it is shown.
  onProgress?.(msg('Writing the mix'));
  return mixTracks(tracks, { quality, signal });
}
