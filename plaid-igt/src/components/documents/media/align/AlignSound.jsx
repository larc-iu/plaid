import React from 'react';
import { speakerHue } from '../../../../domain/speakerHue.js';
import { PitchScale, SoundPicture } from '../SoundPicture.jsx';
import { TimeRuler, RULER_BAND } from '../TimeRuler.jsx';
import { drawWaveform } from '../useWaveform.js';
import { WaveformPlaceholder } from '../WaveformPlaceholder.jsx';

// From this zoom the spectrogram and the pitch line are drawn, in pixels a
// second. Lower than the timeline's: the picture is taller here, and a long
// segment across the window is still worth seeing whole.
export const ALIGN_SOUND_MIN_ZOOM = 25;

// The width of the pitch scale's own lane, right of the sound.
const SCALE_WIDTH = 32;

function Waveform({ envelope, from, to, duration, pixelsPerSecond, height, color }) {
  const ref = React.useRef(null);
  React.useLayoutEffect(() => {
    drawWaveform(ref.current, envelope, { from, to, duration, pixelsPerSecond, height, color });
  }, [envelope, from, to, duration, pixelsPerSecond, height, color]);
  return <canvas ref={ref} aria-hidden="true" className="absolute inset-0 h-full w-full" />;
}

/**
 * The time axis and the sound of one segment: the ruler, the waveform, the
 * spectrogram and the pitch line over it, pale outside the segment, with the
 * chosen word marked. `axis` is `{ from, to, pixelsPerSecond, drawn }`, `drawn`
 * the stretch worth drawing.
 */
export function AlignSound({
  mediaOps,
  sound,
  speaker,
  speakers,
  segment,
  axis,
  height,
  mark,
  onSeek,
}) {
  const { from, to, pixelsPerSecond, drawn } = axis;
  const { duration, waveform } = mediaOps;
  const lane = React.useMemo(() => sound.laneFor(speaker), [sound, speaker]);
  const lanes = React.useMemo(() => [lane], [lane]);
  const envelope =
    (lane.channel === null ? null : waveform.envelopes?.[lane.channel]) ?? waveform.envelope;
  const color =
    lane.channel === null ? null : `hsla(${speakerHue(speaker, speakers)}, 60%, 45%, 0.45)`;
  const { spectrogram, pitch } = sound.switches;
  const pictures =
    (spectrogram || pitch) &&
    sound.analysis &&
    !sound.unavailable &&
    pixelsPerSecond >= ALIGN_SOUND_MIN_ZOOM;
  const x = (time) => (time - from) * pixelsPerSecond;
  // What the timeline's own parts place on the whole recording.
  const recording = {
    left: `${-from * pixelsPerSecond}px`,
    width: `${duration * pixelsPerSecond}px`,
  };
  const outside = 'pointer-events-none absolute inset-y-0 z-[2] bg-background/60';
  return (
    <div style={{ paddingTop: `${RULER_BAND}px` }}>
      <div
        data-align-sound=""
        className="relative cursor-pointer overflow-hidden bg-muted/50"
        style={{ height: `${height}px`, overflow: 'visible' }}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) =>
          onSeek(
            from + (e.clientX - e.currentTarget.getBoundingClientRect().left) / pixelsPerSecond,
          )
        }
      >
        <div className="pointer-events-none absolute inset-y-0" style={recording}>
          <TimeRuler
            from={drawn.from}
            to={drawn.to}
            duration={duration}
            pixelsPerSecond={pixelsPerSecond}
          />
        </div>
        {waveform.loading ? (
          <div className="absolute inset-y-0" style={recording}>
            <WaveformPlaceholder
              waveform={waveform}
              duration={duration}
              timelineWidth={duration * pixelsPerSecond}
              pixelsPerSecond={pixelsPerSecond}
              from={drawn.from}
              to={drawn.to}
              laneColors={[color]}
              onRetry={mediaOps.retryMedia}
            />
          </div>
        ) : (
          <div
            className="absolute inset-y-0"
            style={{
              left: `${x(drawn.from)}px`,
              width: `${(drawn.to - drawn.from) * pixelsPerSecond}px`,
            }}
          >
            {envelope && envelope !== 'failed' && height > 0 && (
              <Waveform
                envelope={envelope}
                from={drawn.from}
                to={drawn.to}
                duration={duration}
                pixelsPerSecond={pixelsPerSecond}
                height={height}
                color={color}
              />
            )}
            {pictures && height > 0 && (
              <SoundPicture
                analysis={sound.analysis}
                lanes={lanes}
                from={drawn.from}
                to={drawn.to}
                pixelsPerSecond={pixelsPerSecond}
                height={height}
                spectrogram={spectrogram}
                pitch={pitch}
              />
            )}
          </div>
        )}
        <div
          className={`${outside} left-0 border-r border-foreground/50`}
          style={{ width: `${Math.max(0, x(segment.timeBegin))}px` }}
        />
        <div
          className={`${outside} right-0 border-l border-foreground/50`}
          style={{ width: `${Math.max(0, x(to) - x(segment.timeEnd))}px` }}
        />
        {mark && (
          <div
            data-align-mark=""
            className="pointer-events-none absolute inset-y-0 z-[2] border-x border-ring bg-primary/10"
            style={{
              left: `${x(mark.begin)}px`,
              width: `${Math.max(1, x(mark.end) - x(mark.begin))}px`,
            }}
          />
        )}
      </div>
    </div>
  );
}

/** The pitch scale of the sound, in a lane of its own beside it. */
export function AlignScale({ sound, speaker, pixelsPerSecond, height }) {
  const lanes = React.useMemo(() => [sound.laneFor(speaker)], [sound, speaker]);
  const on = sound.switches.pitch && !sound.unavailable && pixelsPerSecond >= ALIGN_SOUND_MIN_ZOOM;
  return (
    <div
      className="relative shrink-0"
      style={{ width: `${SCALE_WIDTH}px`, marginTop: `${RULER_BAND}px`, height: `${height}px` }}
    >
      {on && height > 0 && <PitchScale lanes={lanes} height={height} />}
    </div>
  );
}
