// The waveform envelope core computes when a PCM WAV recording is stored
// (GET /documents/:id/media/envelope, plaid.media.envelope in core). It is
// peaksOfPcmWav's envelope to the bit, so the waveform drawn from it is the
// one drawn from the recording, and the tab need not read an hour of
// recording before it can draw anything. Any recording core has none for, an
// older core, or a format this does not know, and the tab reads the recording
// as it always did.
//
// The file, little-endian: "PLWE", the format version (u16), the channel
// count (u16), lanes (u16: the per-channel envelopes in the file, 0 or the
// channel count when it is more than one), 0 (u16), buckets (u32), the
// recording's last-modified time and size (two u64), then the peaks in blocks
// of 2000 buckets (the last shorter), each block the float32s of the channels
// averaged, then each lane's. Core sends it gzipped, which the browser undoes.
//
// It is drawn as it arrives: each block is the next two seconds of every
// lane, so the stretch on screen at the start is drawn after the first few
// kilobytes, and each speaker's lane grows from the left with the others.

import { levelOf } from './waveform.js';
import { REDRAW_MS, SHOW_MS, partialLevel } from './recordingRead.js';

const MAGIC = 'PLWE';
const FORMAT_VERSION = 2;
const HEADER_BYTES = 32;
const BLOCK_BUCKETS = 2000;
// The stretch from the start drawn block by block as it comes, outside the
// redraw cadence: 20 seconds, 2000 px at the zoom the timeline opens at (100
// px a second), wider than the timeline on any common screen. Each of these
// drawings is of 20 seconds at most, so they cost little.
const FIRST_SCREEN_BUCKETS = 20000;

/** The `v` of a versioned media URL (the document's `mediaUrl`), or null. */
export const mediaVersionOf = (mediaUrl) => {
  if (!mediaUrl) return null;
  try {
    return new URL(mediaUrl, 'http://plaid.invalid').searchParams.get('v');
  } catch {
    return null;
  }
};

/**
 * Core's envelope read as its bytes come. `push(bytes)` takes the next piece
 * (a Uint8Array) and answers false once the file is not one this reads (not
 * this format and version, longer than its header says, or without the lanes
 * `perChannel` asks for). `head` is `{channelCount, lanes, buckets, total}`
 * once the header is in (`total` the file's length), `filled` the buckets
 * whose peaks are in, `peaks` and `lanePeaks` the envelopes so far (one per
 * channel when asked for and the recording has more than one, else null).
 * `finish()` is the whole envelope as useWaveform holds one, or null when
 * the file was not all there or not one this reads.
 */
export function arrivingEnvelope(perChannel = false) {
  const head = new Uint8Array(HEADER_BYTES);
  let headFill = 0;
  let info = null;
  let bad = false;
  let peaks = null;
  let lanePeaks = null;
  let lanes = 0;
  let block = null;
  let blockFill = 0;
  let filled = 0;
  let received = 0;

  const readHeader = () => {
    const view = new DataView(head.buffer);
    const magic = String.fromCharCode(...head.subarray(0, 4));
    if (magic !== MAGIC || view.getUint16(4, true) !== FORMAT_VERSION) return null;
    const channelCount = view.getUint16(6, true);
    const fileLanes = view.getUint16(8, true);
    const buckets = view.getUint32(12, true);
    if (!(channelCount > 0) || !(buckets > 0)) return null;
    if (fileLanes !== 0 && fileLanes !== channelCount) return null;
    if (perChannel && channelCount > 1 && fileLanes !== channelCount) return null;
    return {
      channelCount,
      lanes: fileLanes,
      buckets,
      total: HEADER_BYTES + 4 * buckets * (1 + fileLanes),
    };
  };

  // The block that starts at bucket `filled`, in bytes.
  const blockBytes = () => 4 * Math.min(BLOCK_BUCKETS, info.buckets - filled) * (1 + lanes);

  const takeBlock = () => {
    const n = Math.min(BLOCK_BUCKETS, info.buckets - filled);
    const floats = new Float32Array(block.buffer, 0, n * (1 + lanes));
    peaks.set(floats.subarray(0, n), filled);
    lanePeaks?.forEach((lane, i) => lane.set(floats.subarray(n * (i + 1), n * (i + 2)), filled));
    filled += n;
    blockFill = 0;
  };

  return {
    get head() {
      return info;
    },
    get filled() {
      return filled;
    },
    get received() {
      return received;
    },
    get peaks() {
      return peaks;
    },
    get lanePeaks() {
      return lanePeaks;
    },
    push(bytes) {
      if (bad) return false;
      received += bytes.length;
      let at = 0;
      if (!info) {
        const n = Math.min(bytes.length, HEADER_BYTES - headFill);
        head.set(bytes.subarray(0, n), headFill);
        headFill += n;
        at = n;
        if (headFill < HEADER_BYTES) return true;
        info = readHeader();
        if (!info) {
          bad = true;
          return false;
        }
        lanes = info.lanes;
        peaks = new Float32Array(info.buckets);
        lanePeaks =
          perChannel && info.channelCount > 1
            ? Array.from({ length: lanes }, () => new Float32Array(info.buckets))
            : null;
        block = new Uint8Array(4 * BLOCK_BUCKETS * (1 + lanes));
      }
      while (at < bytes.length) {
        if (filled >= info.buckets) {
          bad = true;
          return false;
        }
        const n = Math.min(blockBytes() - blockFill, bytes.length - at);
        block.set(bytes.subarray(at, at + n), blockFill);
        blockFill += n;
        at += n;
        if (blockFill === blockBytes()) takeBlock();
      }
      return true;
    },
    finish() {
      if (bad || !info || filled !== info.buckets || received !== info.total) return null;
      return {
        envelope: { peaks, level: levelOf(peaks) },
        envelopes: lanePeaks
          ? lanePeaks.map((lane) => ({ peaks: lane, level: levelOf(lane) }))
          : null,
        channelCount: info.channelCount,
      };
    },
  };
}

/**
 * The envelope in `buffer` (an ArrayBuffer, the whole file) as useWaveform
 * holds one: `{envelope: {peaks, level}, envelopes, channelCount}`,
 * `envelopes` being one per channel when `perChannel` is asked for and the
 * recording has more than one, as peaksOfPcmWav gives. Null for anything that
 * is not this format and version whole, or that lacks the lanes asked for.
 */
export const parseServerEnvelope = (buffer, perChannel = false) => {
  if (!(buffer instanceof ArrayBuffer)) return null;
  const reading = arrivingEnvelope(perChannel);
  reading.push(new Uint8Array(buffer));
  return reading.finish();
};

/**
 * Read core's envelope, drawn as it arrives: `fetchEnvelope({onChunk,
 * signal})` asks for it and answers the whole file, or null when there is
 * none. The reading is what the waveform's placeholder reads, as for the
 * whole-file read (recordingRead.js): `subscribe(listener)` and `get()` for
 * `{loaded, total, done, failed, partial}`, `partial` the envelope so far
 * (`{envelope, envelopes}`, each `{peaks, level, filled}`). Each block of the
 * first 20 seconds, the screen the timeline opens on, is shown as soon as it
 * is in; then the bar moves once a second and the waveform so far is drawn
 * again at most every two seconds, as for the recording. `channels` resolves to the recording's channel count
 * as soon as the header is in, as the whole-file read's does, or null.
 * `envelope` resolves to the whole envelope, or null when there was none, it was not one this reads, or the read failed or was stopped
 * (`stop()`): the tab then reads the recording.
 */
export function readServerEnvelope(fetchEnvelope, { key = null, perChannel = false } = {}) {
  const controller = new AbortController();
  const arriving = arrivingEnvelope(perChannel);
  let good = true;
  let done = false;
  let snapshot = { loaded: 0, total: null, done: false, failed: false, partial: null };
  let partial = null;
  let partialFilled = 0;
  let partialAt = -Infinity;
  let timer = null;
  let redrawTimer = null;
  const listeners = new Set();
  let channelsOf;
  const channels = new Promise((resolve) => {
    channelsOf = resolve;
  });

  const partialOf = () => {
    const filled = arriving.filled;
    if (!(filled > 0)) return null;
    const peaks = arriving.peaks;
    return {
      envelope: { peaks, level: partialLevel(peaks, filled), filled },
      envelopes:
        arriving.lanePeaks?.map((lane) => ({
          peaks: lane,
          level: partialLevel(lane, filled),
          filled,
        })) ?? null,
    };
  };
  const show = (forced = false) => {
    clearTimeout(timer);
    timer = null;
    const now = Date.now();
    if (!done && arriving.filled !== partialFilled) {
      if (forced || now - partialAt >= REDRAW_MS) {
        partial = partialOf();
        partialFilled = arriving.filled;
        partialAt = now;
      } else if (!redrawTimer) {
        // Drawn then, whatever else arrives meanwhile.
        redrawTimer = setTimeout(
          () => {
            redrawTimer = null;
            show();
          },
          REDRAW_MS - (now - partialAt),
        );
      }
    }
    snapshot = {
      loaded: arriving.received,
      total: arriving.head?.total ?? null,
      done,
      failed: false,
      partial: done ? null : partial,
    };
    for (const listener of listeners) listener();
  };
  const showSoon = () => {
    if (!timer) timer = setTimeout(show, SHOW_MS);
  };

  const onChunk = (bytes) => {
    if (!good || done) return;
    const before = arriving.filled;
    good = arriving.push(bytes);
    if (!good) {
      controller.abort();
      return;
    }
    if (arriving.head) channelsOf(arriving.head.channelCount);
    // The first screen block by block.
    if (before < FIRST_SCREEN_BUCKETS && arriving.filled > before) show(true);
    else showSoon();
  };

  const envelope = (async () => {
    try {
      const buffer = await fetchEnvelope({ onChunk, signal: controller.signal });
      if (!buffer || !good) return null;
      // A fetch that gave no pieces gave the file whole.
      const whole =
        arriving.received === 0 ? parseServerEnvelope(buffer, perChannel) : arriving.finish();
      channelsOf(whole?.channelCount ?? null);
      return whole;
    } catch (error) {
      if (!controller.signal.aborted) console.warn('Could not fetch the waveform envelope:', error);
      return null;
    } finally {
      done = true;
      channelsOf(null);
      clearTimeout(timer);
      clearTimeout(redrawTimer);
      partial = null;
      show();
    }
  })();

  return {
    key,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get: () => snapshot,
    channels,
    envelope,
    stop: () => controller.abort(),
  };
}
