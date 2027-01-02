import { useCallback, useEffect, useMemo, useState } from 'react';
import { useStickyState } from '@ui/hooks/useStickyState.js';
import { rangeOf, soundLanes } from '../../../domain/sound/pitchRange.js';
import { readPitchRanges, writePitchRanges } from './timelineView.js';
import { useSoundAnalysis } from './useSoundAnalysis.js';

const isSwitch = (value) => typeof value === 'boolean';

/**
 * What a view of the recording shows of its sound: the two switches, kept in
 * this browser under `view`'s own keys and standing at `initial` until they
 * are first pressed, the speakers' pitch ranges, kept with the document's
 * other view settings, and the lanes SoundPicture draws.
 */
export function useSoundView(mediaOps, { view, initial }) {
  const [spectrogram, setSpectrogram] = useStickyState(
    `plaid_igt_${view}_spectrogram`,
    initial,
    isSwitch,
  );
  const [pitch, setPitch] = useStickyState(`plaid_igt_${view}_pitch`, initial, isSwitch);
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

  return {
    analysis: sound.analysis,
    unavailable: sound.unavailable,
    decoding: sound.decoding,
    lanes,
    switches: {
      spectrogram,
      onSpectrogram: setSpectrogram,
      pitch,
      onPitch: setPitch,
      speakers,
      ranges,
      onRanges: saveRanges,
    },
  };
}
