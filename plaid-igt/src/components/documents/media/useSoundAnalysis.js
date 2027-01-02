import { useEffect, useMemo, useRef, useState } from 'react';
import { createSoundAnalysis } from '../../../domain/sound/soundAnalysis.js';
import { openSoundSource } from '../../../domain/sound/soundSource.js';
import { readRange } from '../../../domain/media/mediaRange.js';
import { PLAY_FROM_FILE_LIMIT } from './useMediaOperations.js';

// A decode shorter than this, in milliseconds, is not said.
const DECODE_SAID_AFTER = 400;

/**
 * The spectrogram and pitch of the recording on the Media tab
 * (soundAnalysis.js): `{ analysis, unavailable, decoding, levelOf }`.
 *
 * `analysis` is null while there is no recording. `unavailable` is whether
 * its sound cannot be read a stretch at a time and it is too long, or too
 * large, to decode whole. `decoding` is whether it is being decoded whole, and
 * has been for a moment. `levelOf(channel)` is the level its loudness is
 * judged against, null until the waveform is there: the waveform's own, which
 * is a high percentile of the whole recording's peaks, so one door slam does
 * not set it. `channel` is null for a recording whose channels are not
 * speakers.
 *
 * The recording's own copy on the page is read once it is here. Before then,
 * and for one the player streams, a WAV is read by range through the player's
 * link, once the player is done with its first read and only while `wanted`:
 * nobody who looks at the waveform alone asks the server for more.
 */
export function useSoundAnalysis(mediaOps, { wanted }) {
  const { mediaBlob, mediaBlobKey, authenticatedMediaUrl, mediaReady, duration, waveform } =
    mediaOps;
  const key = mediaBlobKey ?? null;
  const perChannel = !!mediaOps.channelSpeakers;
  const [analysis, setAnalysis] = useState(null);
  const [unavailableKey, setUnavailableKey] = useState(null);
  const [decoding, setDecoding] = useState(false);

  useEffect(() => {
    if (!key) return undefined;
    const made = createSoundAnalysis(key, {
      onFail: (error) => console.error('Could not work out pitch and spectrogram:', error),
    });
    setAnalysis(made);
    return () => {
      made.stop();
      setAnalysis(null);
    };
  }, [key]);

  const link = wanted && !mediaBlob && mediaReady ? authenticatedMediaUrl : null;
  // The length sets only whether a file may be decoded whole, and the
  // player's may differ a hair from the stored one.
  const durationRef = useRef(duration);
  durationRef.current = duration;
  const hasLength = duration > 0;
  useEffect(() => {
    if (!analysis || !hasLength || !(mediaBlob || link)) return undefined;
    let live = true;
    let said = null;
    openSoundSource({
      blob: mediaBlob,
      readRange: (from, to) => readRange(link, from, to),
      duration: durationRef.current,
      perChannel,
      heldLimit: PLAY_FROM_FILE_LIMIT,
      onWhole: (on) => {
        if (!live) return;
        clearTimeout(said);
        if (on) said = setTimeout(() => setDecoding(true), DECODE_SAID_AFTER);
        else setDecoding(false);
      },
    }).then(
      (source) => {
        if (!live) return;
        setUnavailableKey(source === 'unavailable' ? key : null);
        analysis.setSource(source === 'unavailable' ? null : source);
      },
      // Read again with the next link, or from the page's copy.
      (error) => console.error('Could not read the recording for pitch and spectrogram:', error),
    );
    return () => {
      live = false;
      clearTimeout(said);
      setDecoding(false);
    };
  }, [analysis, key, mediaBlob, link, perChannel, hasLength]);

  const { envelope, envelopes } = waveform;
  const failed = envelope === 'failed';
  return useMemo(
    () => ({
      analysis,
      unavailable: !!key && (failed || unavailableKey === key),
      decoding,
      levelOf: (channel) =>
        failed ? null : ((channel === null ? envelope : envelopes?.[channel])?.level ?? null),
    }),
    [analysis, key, failed, unavailableKey, decoding, envelope, envelopes],
  );
}
