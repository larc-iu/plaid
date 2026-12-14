import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { notifyWarning } from '@/utils/feedback';
import { t } from '@ui/lib/i18n.js';
import { decodeShared } from '../../../domain/vad/sharedDecode.js';
import { TARGET_RATE } from '../../../domain/vad/decodeTo16kMono.js';
import { MAX_CANVAS_WIDTH, TIMELINE_HEIGHT, barsFor, peaksOfInSlices } from './waveform.js';
import { wavEnvelopeOf, wavEnvelopeOffThread } from './wavEnvelope.js';
import { keepEnvelope, readKeptEnvelope } from './envelopeStore.js';
import { readServerEnvelope } from './serverEnvelope.js';

// Drawing the timeline's waveform: decode once, redraw the stretch on screen.
//
// Two costs, kept apart. DECODING is slow and does not depend on the view, so
// it happens once per recording and produces an amplitude envelope; every zoom
// and scroll is drawn from that, in a millisecond or two, straight onto a
// canvas on the timeline. (It used to be drawn off screen and encoded to a PNG
// for a CSS background, which cost more than the drawing and arrived a beat
// after the zoom it was for.) See waveform.js for why only a window is drawn.
//
// There used to be a localStorage cache of the finished PNG, keyed by a hash
// over the recording's bytes and the full timeline width. It cannot survive
// windowed drawing (there is no one image any more), and it was reading the
// whole recording just to look in the cache. What it actually bought — not
// decoding again on the way back to a document — is the envelope cache below.
//
// A recording with a speaker on each channel (`perChannel`) gets an envelope
// per channel as well, for a lane each on the timeline.

// Envelopes for the last few recordings looked at. Keyed by the recording's
// versioned URL (the document's `mediaUrl`, whose `?v=` changes when the file
// is replaced), because the tab refetches the recording and gets a fresh Blob.
// Byte length and duration are no identity: two takes of one length are
// routine, and one drew the other's picture.
const ENVELOPE_CACHE_LIMIT = 3;
const envelopeCache = new Map();
const rememberEnvelope = (key, value) => {
  envelopeCache.delete(key);
  envelopeCache.set(key, value);
  while (envelopeCache.size > ENVELOPE_CACHE_LIMIT) {
    envelopeCache.delete(envelopeCache.keys().next().value);
  }
  return value;
};

// A theme colour for the canvas, which cannot read CSS variables itself. The
// shadcn variables hold bare HSL components ("221.2 83.2% 53.3%").
const themeColor = (name, alpha) => {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const [h, s, l] = raw.split(/\s+/);
  return h && s && l ? `hsla(${h}, ${s}, ${l}, ${alpha})` : `rgba(144, 202, 249, ${alpha})`;
};

// The samples the envelope is drawn from: the recording as mono 16 kHz, the
// decode speech detection makes, and the same one when both run at once
// (sharedDecode.js). Not the device rate, which ran out of memory on a long
// recording (110 minutes of a 16 kHz MP3 at 44.1 kHz is 291 million samples),
// and not lower: 8 kHz drops everything above 4 kHz, where [s] and [f] are,
// and drew them as silence. Mono is the channels mixed, so a recording with
// the voice on one channel still draws it.
//
// A PCM WAV (every recording with a speaker per channel is one) is not
// decoded at all: its envelope is read from its bytes a slice at a time
// (peaksOfPcmWav). Decoding takes the whole file and every sample at once,
// which for an hour at 48 kHz in stereo was about 3.7 GB, in the tab of
// anyone who only opened the document.
const decodeForEnvelope = (blob, perChannel) => decodeShared(blob, { perChannel });

const envelopesOf = async (blob, duration, perChannel, slices) => {
  // In a worker where the page can start one, else here a slice at a time,
  // as it is too when the worker fails.
  const onPage = () => wavEnvelopeOf(blob, duration, perChannel, slices);
  const fromBytes = await (wavEnvelopeOffThread(blob, duration, perChannel, slices)?.catch(
    onPage,
  ) ?? onPage());
  if (fromBytes || slices.cancelled()) return fromBytes;
  // Each sample at its own time, and the sound's length kept with the
  // envelope: a recording whose sound and player length disagree is drawn as
  // it sounds, and the tab says so (soundLength.js).
  const { samples, channels, channelCount } = await decodeForEnvelope(blob, perChannel);
  const atTime = { ...slices, rate: TARGET_RATE };
  const envelope = await peaksOfInSlices([samples], duration, atTime);
  if (!envelope) return null;
  let envelopes = null;
  if (channels) {
    envelopes = [];
    for (const channel of channels) {
      const one = await peaksOfInSlices([channel], duration, atTime);
      if (!one) return null;
      envelopes.push(one);
    }
  }
  return { envelope, envelopes, channelCount, sound: samples.length / TARGET_RATE };
};

// The recording that `reading` is reading, with the envelope it was asked to
// compute on the way: what it gives is this hook's envelope when it was asked
// for the same length and lanes.
const streamedFits = (reading, mediaKey, duration, perChannel) =>
  !!reading &&
  reading.key === mediaKey &&
  reading.envelopeFor?.duration === duration &&
  reading.envelopeFor?.perChannel === perChannel;

/**
 * The recording's amplitude envelope, made once per recording, from the first
 * of these to have it:
 *
 * 1. this tab's cache, or the browser's (envelopeStore.js), for a recording
 *    drawn before, and failing those the envelope core computed when a PCM
 *    WAV was stored (`fetchEnvelope`, serverEnvelope.js), drawn as far as it
 *    has come while it arrives (that reading's `partial`);
 * 2. the whole-file read behind the player (`reading`, recordingRead.js),
 *    which for a PCM WAV computes it as the bytes arrive, and is drawn as far
 *    as it has come meanwhile (the reading's `partial`);
 * 3. the whole file once it is here (`mediaBlob`): a WAV read from its bytes,
 *    anything else decoded.
 *
 * @param {Blob|null} mediaBlob    the recording, once all of it has arrived
 * @param {string|null} mediaKey   names that recording and its version (the
 *                                 document's `mediaUrl`), null without one
 * @param {number} duration        seconds
 * @param {boolean} perChannel     an envelope per channel as well
 * @param {Object|null} reading    the whole-file read under way (readRecording)
 * @param {Function|null} fetchEnvelope  `(perChannel, {onChunk, signal}) =>
 *                                 Promise<ArrayBuffer|null>`, core's envelope
 *                                 of the recording, each piece given to
 *                                 `onChunk` as it arrives
 * @returns {{envelope: {peaks: Float32Array, level: number}|null|'failed',
 *   envelopes: Array<{peaks, level}>|null, channelCount: number|null,
 *   sound: number|null, loading: boolean, reading: Object|null,
 *   needsFile: boolean}}
 *   `sound` is the seconds of sound a decode found, null for an envelope
 *   read from a WAV's bytes or core's (a PCM WAV, whose length the player
 *   reads from the same header).
 *   `'failed'` when the recording could not be decoded, which draws a flat line.
 *   `envelopes` is one per channel when asked for and the recording has more
 *   than one, else null. `channelCount` is known once a WAV's header is read
 *   or the decode lands. `loading` while there is a recording and no envelope
 *   yet, and `reading` is the read to show the progress of: core's envelope
 *   while it arrives, else the read of this recording.
 *   `needsFile` once neither cache nor core has it: only then does the
 *   waveform wait on the whole file, which the caller reads for it.
 */
export function useWaveform({
  mediaBlob,
  mediaKey,
  duration,
  perChannel = false,
  reading = null,
  fetchEnvelope = null,
}) {
  const key = mediaKey ? `${mediaKey}${perChannel ? '#channels' : ''}` : null;
  const [state, setState] = useState({ key: null, drawn: null });
  // The key drawn, for the effects below to stop at. A recording that could
  // not be decoded is tried again with the next file read of it.
  const drawnKeyRef = useRef(null);
  drawnKeyRef.current =
    state.key === key && state.drawn && state.drawn.envelope !== 'failed' ? key : null;
  // The recording whose decode failed and was said so, so a second look at it
  // draws the flat line again without a second notice.
  const failedRef = useRef(null);

  // An envelope for `key`, from whichever source had it first. One that came
  // from the recording is kept, here and in the browser.
  const settle = useCallback((forKey, drawn, { keep = false } = {}) => {
    if (keep && envelopeCache.get(forKey) !== drawn) {
      rememberEnvelope(forKey, drawn);
      keepEnvelope(forKey, drawn);
    }
    setState((s) =>
      s.key === forKey && s.drawn && s.drawn.envelope !== 'failed' ? s : { key: forKey, drawn },
    );
  }, []);

  // The key that neither the caches nor core had an envelope for.
  const [missedKey, setMissedKey] = useState(null);
  // Core's envelope while it arrives, drawn as far as it has come.
  const [arriving, setArriving] = useState(null);
  const fetchRef = useRef(fetchEnvelope);
  fetchRef.current = fetchEnvelope;

  // 1. Kept from before, or core's.
  useEffect(() => {
    if (!key) return undefined;
    const cached = envelopeCache.get(key);
    if (cached) {
      setState({ key, drawn: cached });
      return undefined;
    }
    let live = true;
    let served = null;
    (async () => {
      const kept = await readKeptEnvelope(key);
      if (!live || drawnKeyRef.current === key) return;
      if (kept) {
        rememberEnvelope(key, kept);
        settle(key, kept);
        return;
      }
      const fetchEnvelope = fetchRef.current;
      if (fetchEnvelope) {
        served = readServerEnvelope((options) => fetchEnvelope(perChannel, options), {
          key,
          perChannel,
        });
        setArriving(served);
      }
      const envelope = served ? await served.envelope : null;
      if (!live || drawnKeyRef.current === key) return;
      if (envelope) settle(key, envelope, { keep: true });
      else setMissedKey(key);
      setArriving((a) => (a === served ? null : a));
    })();
    return () => {
      live = false;
      served?.stop();
    };
    // perChannel is part of the key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, settle]);

  // 2. Computed on the way in by the whole-file read.
  const streaming = streamedFits(reading, mediaKey, duration, perChannel) ? reading : null;
  useEffect(() => {
    if (!streaming || !key) return undefined;
    let live = true;
    streaming.envelope.then((result) => {
      if (live && result && drawnKeyRef.current !== key) settle(key, result, { keep: true });
    });
    return () => {
      live = false;
    };
  }, [streaming, key, settle]);

  // 3. From the whole file.
  useEffect(() => {
    if (!mediaBlob || !duration || !key) return undefined;
    if (drawnKeyRef.current === key) return undefined;
    let cancelled = false;
    (async () => {
      try {
        // What the read computed on the way, when it did, is this file's.
        const streamed = streaming ? await streaming.envelope : null;
        if (cancelled || drawnKeyRef.current === key) return;
        if (streamed) {
          settle(key, streamed, { keep: true });
          return;
        }
        const drawn = await envelopesOf(mediaBlob, duration, perChannel, {
          cancelled: () => cancelled,
        });
        if (cancelled || !drawn) return;
        // A decode the recording has moved on from is kept nowhere.
        settle(key, drawn, { keep: true });
      } catch (error) {
        if (failedRef.current !== mediaBlob) {
          failedRef.current = mediaBlob;
          console.error('Failed to generate waveform:', error);
          notifyWarning(t('The timeline shows a flat line.'), t('Waveform unavailable'));
        }
        if (!cancelled) {
          setState({ key, drawn: { envelope: 'failed', envelopes: null, channelCount: null } });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mediaBlob, key, duration, perChannel, streaming, settle]);

  // The channel count before the envelope is whole: from the header of core's
  // envelope as it arrives, else from the WAV's header as the read starts.
  // Mute, Solo and the channel list wait on it.
  const headerSource = arriving && arriving.key === key ? arriving : reading;
  const [header, setHeader] = useState({ reading: null, channels: null });
  useEffect(() => {
    if (!headerSource?.channels) return undefined;
    let live = true;
    headerSource.channels.then((channels) => {
      if (live && channels > 0) setHeader({ reading: headerSource, channels });
    });
    return () => {
      live = false;
    };
  }, [headerSource]);

  const current = state.key === key ? state.drawn : null;
  const envelope = current?.envelope ?? null;
  const envelopes = current?.envelopes ?? null;
  const channelCount =
    current?.channelCount ?? (header.reading === headerSource ? header.channels : null);
  const sound = current?.sound ?? null;
  const loading = !!key && !!duration && !current;
  const shownReading = current
    ? null
    : arriving && arriving.key === key
      ? arriving
      : reading && reading.key === mediaKey
        ? reading
        : null;
  const needsFile = !!key && missedKey === key && (!current || current.envelope === 'failed');
  // The same object while nothing in it changed: it rides on the tab's
  // mediaOps, and a new one each render drew the player, the timeline and
  // the transcript again whenever the media hook did. How far the read has
  // come is not in it: the placeholder reads that from `reading` itself.
  return useMemo(
    () => ({ envelope, envelopes, channelCount, sound, loading, reading: shownReading, needsFile }),
    [envelope, envelopes, channelCount, sound, loading, shownReading, needsFile],
  );
}

/**
 * Draw the envelope for the stretch `from`..`to` seconds into `canvas`, at the
 * zoom `pixelsPerSecond`, sized for the screen it is on. Synchronous and a few
 * milliseconds: there is no image to encode, the canvas is the picture.
 * `height` is the lane's in CSS pixels (the whole track unless given), and
 * `color` the bars' (the theme's primary unless given).
 */
export function drawWaveform(
  canvas,
  envelope,
  { from, to, duration, pixelsPerSecond, height = TIMELINE_HEIGHT, color = null },
) {
  if (!canvas || !(duration > 0) || !(to > from)) return;
  const pixelRatio = window.devicePixelRatio || 1;
  const width = (to - from) * pixelsPerSecond;
  canvas.width = Math.min(Math.max(1, Math.round(width * pixelRatio)), MAX_CANVAS_WIDTH);
  canvas.height = height * pixelRatio;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(canvas.width / width, pixelRatio);
  if (envelope === 'failed') {
    // No amplitudes, so a flat centreline rather than randomised bars, which
    // would read as a genuine signal.
    ctx.fillStyle = color ?? themeColor('--primary', 0.3);
    ctx.fillRect(0, height / 2, width, 1);
    return;
  }
  const timelineWidth = duration * pixelsPerSecond;
  ctx.fillStyle = color ?? themeColor('--primary', 0.35);
  for (const bar of barsFor({
    peaks: envelope.peaks,
    level: envelope.level,
    left: from * pixelsPerSecond,
    width,
    timelineWidth,
    drawWidth: width,
    height,
  })) {
    ctx.fillRect(bar.x, bar.y, bar.width, bar.height);
  }
}
