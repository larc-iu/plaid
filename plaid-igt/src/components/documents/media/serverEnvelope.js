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
// channel count when it is more than one), 0 (u16), buckets (u32), the recording's
// last-modified time and size (two u64), then buckets float32s of the
// channels averaged and as many for each lane. Asked for without lanes, core
// sends the file only as far as the averaged envelope, its header unchanged.

import { levelOf } from './waveform.js';

const MAGIC = 'PLWE';
const FORMAT_VERSION = 1;
const HEADER_BYTES = 32;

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
 * The envelope in `buffer` (an ArrayBuffer) as useWaveform holds one:
 * `{envelope: {peaks, level}, envelopes, channelCount}`, `envelopes` being
 * one per channel when `perChannel` is asked for and the recording has more
 * than one, as peaksOfPcmWav gives. Null for anything that is not this
 * format and version, whole or cut after the averaged envelope, or that lacks
 * the lanes asked for.
 */
export const parseServerEnvelope = (buffer, perChannel = false) => {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < HEADER_BYTES) return null;
  const view = new DataView(buffer);
  const magic = String.fromCharCode(...new Uint8Array(buffer, 0, 4));
  if (magic !== MAGIC || view.getUint16(4, true) !== FORMAT_VERSION) return null;
  const channelCount = view.getUint16(6, true);
  const lanes = view.getUint16(8, true);
  const buckets = view.getUint32(12, true);
  if (!(channelCount > 0) || !(buckets > 0)) return null;
  const mixOnly = buffer.byteLength === HEADER_BYTES + 4 * buckets;
  if (!mixOnly && buffer.byteLength !== HEADER_BYTES + 4 * buckets * (1 + lanes)) return null;
  const wantLanes = perChannel && channelCount > 1;
  if (wantLanes && (mixOnly || lanes !== channelCount)) return null;
  // Each its own buffer: an envelope is kept in the browser's store, which
  // would copy the whole file for a view into it.
  const floats = (k) => {
    const from = HEADER_BYTES + 4 * buckets * k;
    return new Float32Array(buffer.slice(from, from + 4 * buckets));
  };
  const peaks = floats(0);
  const envelopes = wantLanes
    ? Array.from({ length: lanes }, (_, i) => {
        const lane = floats(i + 1);
        return { peaks: lane, level: levelOf(lane) };
      })
    : null;
  return { envelope: { peaks, level: levelOf(peaks) }, envelopes, channelCount };
};
