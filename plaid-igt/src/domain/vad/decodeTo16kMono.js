// Getting a recording into the one shape the model accepts: mono, 16 kHz,
// float samples in [-1, 1].
//
// `decodeAudioData` resamples to the context's rate, so asking a 16 kHz
// OfflineAudioContext to decode does the work in the browser's own resampler
// rather than a hand-rolled one. Not every browser honours the context rate,
// hence the render fallback below.
//
// Size matters here. An hour of 16 kHz mono is 230 MB of Float32, about a
// fifth of an hour decoded at 44.1 kHz in stereo. The channels are kept apart
// only when asked for (`perChannel`): a recording with a speaker on each
// channel is listened to channel by channel, and the rest of the time the
// average is all anything needs.

import { t } from '@ui/lib/i18n.js';
import { nextTask } from '../nextTask.js';

const OfflineCtx = () =>
  typeof window !== 'undefined' && (window.OfflineAudioContext || window.webkitOfflineAudioContext);

export const TARGET_RATE = 16000;

const channelsOf = (buffer) =>
  Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));

// The channels' mean, a slice at a time with the page handed back between
// slices: an hour of stereo in one go was half a second in which the tab
// answered nothing, typing in a transcript row included. A slice is a
// million samples, about a minute of the recording and a few milliseconds.
const MIX_SLICE = 1 << 20;
export const mixToMono = async (channels, { pause = nextTask, slice = MIX_SLICE } = {}) => {
  if (channels.length === 1) return channels[0];
  const mono = new Float32Array(channels[0].length);
  for (let from = 0; from < mono.length; from += slice) {
    const to = Math.min(mono.length, from + slice);
    for (const channel of channels) {
      for (let i = from; i < to; i++) mono[i] += channel[i];
    }
    for (let i = from; i < to; i++) mono[i] /= channels.length;
    if (to < mono.length) await pause();
  }
  return mono;
};

/** `samples` at `fromRate` rendered at `toRate`, through the browser's resampler. */
const resampleMono = async (samples, fromRate, toRate) => {
  if (fromRate === toRate) return samples;
  const Ctx = OfflineCtx();
  const length = Math.max(1, Math.ceil((samples.length * toRate) / fromRate));
  const context = new Ctx(1, length, toRate);
  const source = context.createBufferSource();
  const buffer = context.createBuffer(1, samples.length, fromRate);
  buffer.copyToChannel(samples, 0);
  source.buffer = buffer;
  source.connect(context.destination);
  source.start();
  const rendered = await context.startRendering();
  return rendered.getChannelData(0);
};

/**
 * Decode `blob` at 16 kHz: `{ mono, channels, channelCount }`, where
 * `channels` is one Float32Array per channel when `perChannel` is asked for
 * and null otherwise. Throws with the browser's own message when the file is
 * not decodable audio (a video container without an audio track, say), and
 * an AbortError once `signal` is aborted, at the next step: the browser's
 * decode itself cannot be stopped.
 */
export async function decodeTo16k(blob, { perChannel = false, signal } = {}) {
  const Ctx = OfflineCtx();
  if (!Ctx) throw new Error(t('This browser has no OfflineAudioContext.'));
  // `arrayBuffer()` hands back a fresh copy each call, and decodeAudioData
  // detaches what it is given, so this never disturbs another decode of the
  // same blob.
  const bytes = await blob.arrayBuffer();
  signal?.throwIfAborted();
  const decoded = await new Ctx(1, 1, TARGET_RATE).decodeAudioData(bytes);
  signal?.throwIfAborted();
  const at16k = async (samples) =>
    decoded.sampleRate === TARGET_RATE
      ? samples
      : resampleMono(samples, decoded.sampleRate, TARGET_RATE);
  const channels = channelsOf(decoded);
  const mono = await at16k(await mixToMono(channels));
  const kept = perChannel && channels.length > 1 ? await Promise.all(channels.map(at16k)) : null;
  return { mono, channels: kept, channelCount: channels.length };
}

/** Decode `blob` to a mono Float32Array at 16 kHz, stopped by `signal` as decodeTo16k is. */
export async function decodeTo16kMono(blob, { signal } = {}) {
  return (await decodeTo16k(blob, { signal })).mono;
}
