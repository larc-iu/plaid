import { useCallback, useEffect, useMemo, useState } from 'react';
import { useStickyState } from '@ui/hooks/useStickyState.js';
import { pitchScale, rangeOf, soundLanes } from '../../../domain/sound/pitchRange.js';
import { readPitchRanges, writePitchRanges } from './timelineView.js';
import { useSoundAnalysis } from './useSoundAnalysis.js';
import { t } from '@ui/lib/i18n.js';

const isSwitch = (value) => typeof value === 'boolean';

/** Why the pictures of `sound` (useSoundView) are not there for the recording, or null. */
export const soundRefusal = (sound, readOnly) =>
  !sound.unavailable
    ? null
    : readOnly
      ? t('Pitch and spectrogram are not available for this recording.')
      : t(
          'Pitch and spectrogram are not available for this recording. Convert it to MP3 and upload it again.',
        );

// The two switches of a view, kept in this browser under its own keys and
// standing at `initial` until they are first pressed.
const useSwitches = (view, initial) => {
  const [spectrogram, onSpectrogram] = useStickyState(
    `plaid_igt_${view}_spectrogram`,
    initial,
    isSwitch,
  );
  const [pitch, onPitch] = useStickyState(`plaid_igt_${view}_pitch`, initial, isSwitch);
  return { spectrogram, onSpectrogram, pitch, onPitch };
};

/**
 * What the Media tab shows of the recording's sound in `view`, 'transcript' or
 * 'align': the view's switches, the speakers' pitch ranges, kept with the
 * document's other view settings, and the lanes SoundPicture draws. Called
 * once, above both views: they share the one analysis of the recording, so
 * that going from one to the other reads and decodes nothing again. `laneFor(speaker)`
 * is the lane of one speaker alone.
 */
export function useSoundView(mediaOps, view) {
  const views = { transcript: useSwitches('transcript', false), align: useSwitches('align', true) };
  const { spectrogram, onSpectrogram, pitch, onPitch } = views[view];
  const sound = useSoundAnalysis(mediaOps, { wanted: spectrogram || pitch });

  const documentId = mediaOps.document?.id ?? null;
  const [ranges, setRanges] = useState(() => readPitchRanges(documentId));
  useEffect(() => setRanges(readPitchRanges(documentId)), [documentId]);
  const saveRanges = useCallback(
    (next) => {
      setRanges(next);
      writePitchRanges(documentId, next);
    },
    [documentId],
  );

  // As the waveform's lanes: one per channel once there is more than one.
  const { alignmentTokens, waveform } = mediaOps;
  const channelSpeakers = waveform.envelopes?.length > 1 ? mediaOps.channelSpeakers : null;
  const segments = useMemo(
    () =>
      (alignmentTokens || []).map(({ metadata }) => ({
        from: metadata?.timeBegin ?? 0,
        to: metadata?.timeEnd ?? 0,
        speaker: metadata?.speaker || '',
      })),
    [alignmentTokens],
  );
  // The speakers a range is set for: the channels', or else the segments',
  // and no speaker, whose range what no segment covers has.
  const speakers = useMemo(() => {
    const names = new Set(channelSpeakers ?? segments.map((s) => s.speaker));
    if (!channelSpeakers) names.add('');
    return [...names].sort((a, b) => (a === '') - (b === '') || a.localeCompare(b));
  }, [channelSpeakers, segments]);
  const { levelOf } = sound;
  const lanes = useMemo(
    () =>
      soundLanes({
        channelSpeakers,
        segments,
        rangeFor: (speaker) => rangeOf(ranges, speaker),
        levelOf,
      }),
    [channelSpeakers, segments, ranges, levelOf],
  );

  // The channel of `speaker` where each speaker has one, else the recording as
  // it is heard, in the speaker's own range.
  const laneFor = useCallback(
    (speaker) => {
      const at = channelSpeakers ? channelSpeakers.indexOf(speaker) : -1;
      const channel = at < 0 ? null : at;
      const base = rangeOf(ranges, speaker);
      return { channel, level: levelOf(channel), base, spans: [], scale: pitchScale([base]) };
    },
    [channelSpeakers, ranges, levelOf],
  );

  const { analysis, unavailable, decoding } = sound;
  return useMemo(
    () => ({
      analysis,
      unavailable,
      decoding,
      lanes,
      laneFor,
      switches: {
        spectrogram,
        onSpectrogram,
        pitch,
        onPitch,
        speakers,
        ranges,
        onRanges: saveRanges,
      },
    }),
    [
      analysis,
      unavailable,
      decoding,
      lanes,
      laneFor,
      spectrogram,
      onSpectrogram,
      pitch,
      onPitch,
      speakers,
      ranges,
      saveRanges,
    ],
  );
}
