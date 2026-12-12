import React from 'react';
import { Button } from '@ui/components/ui/button';
import { Progress } from '@ui/components/ui/progress';
import { t } from '@ui/lib/i18n.js';
import { formatBytes } from '@/utils/formatBytes';
import { drawWaveform } from './useWaveform.js';
import { TIMELINE_HEIGHT } from './waveform.js';

// What the timeline shows in the waveform's place until the waveform is
// there: a still band along each lane's middle where the waveform will be
// drawn (one height all along, so it reads as no sound at all rather than as
// a guess at one), and in the corner of the stretch on screen how far the read
// has come, in bytes of the whole when the server says the whole. A PCM WAV
// is drawn as far as it has come, in the waveform's own colours, and the band
// covers only what is still to come. When the read fails the band fades and
// Try again asks for the recording again, as the player's does.
//
// The band does not pulse. A pulse over the width of an hour's timeline was a
// long task most frames on a slow computer, on the compositor or not: the bar
// and the waveform moving say that the read is going on.
//
// It takes no pointer, apart from Try again: a press anywhere else is a press
// on the track, as before. Nothing in it is in the layout's flow.

const noSubscribe = () => () => {};
const nothing = () => null;

// A stretch of the waveform as far as it has come, drawn as the timeline
// draws the whole one (Timeline.jsx's WaveformCanvas).
const PartialCanvas = ({
  envelope,
  from,
  to,
  duration,
  pixelsPerSecond,
  lane,
  laneCount,
  color,
}) => {
  const ref = React.useRef(null);
  const height = TIMELINE_HEIGHT / laneCount;
  React.useLayoutEffect(() => {
    drawWaveform(ref.current, envelope, { from, to, duration, pixelsPerSecond, height, color });
  }, [envelope, from, to, duration, pixelsPerSecond, height, color]);
  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      data-waveform-partial={lane}
      style={{
        position: 'absolute',
        top: `${(lane * 100) / laneCount}%`,
        left: `${(from / duration) * 100}%`,
        width: `${((to - from) / duration) * 100}%`,
        height: `${100 / laneCount}%`,
      }}
    />
  );
};

/**
 * @param {Object} waveform   useWaveform's result
 * @param {number} duration   seconds
 * @param {number} timelineWidth  the recording's width at this zoom, px
 * @param {number} pixelsPerSecond
 * @param {number} from, to   the stretch drawn, seconds
 * @param {Array<string|null>} laneColors  one per waveform lane (a speaker per
 *   channel), or one null for a single lane
 * @param {Function|null} onRetry  asks for the recording again
 */
export function WaveformPlaceholder({
  waveform,
  duration,
  timelineWidth,
  pixelsPerSecond,
  from,
  to,
  laneColors = [null],
  onRetry = null,
}) {
  const reading = waveform?.reading ?? null;
  const read = React.useSyncExternalStore(
    reading?.subscribe ?? noSubscribe,
    reading?.get ?? nothing,
    nothing,
  );
  if (!waveform?.loading || !(duration > 0)) return null;

  const failed = !!read?.failed;
  const partial = failed ? null : (read?.partial ?? null);
  const laneCount = Math.max(1, laneColors.length);
  const lanes =
    partial && laneCount > 1
      ? partial.envelopes?.length === laneCount
        ? partial.envelopes
        : null
      : partial
        ? [partial.envelope]
        : null;
  // Time the waveform is drawn up to, the same share of the recording as of
  // its buckets.
  const drawnTo = lanes ? (lanes[0].filled / lanes[0].peaks.length) * duration : 0;
  const state = failed ? 'failed' : lanes ? 'partial' : 'loading';
  const known = !failed && !read?.done && read?.total > 0;
  const pct = known ? Math.min(100, (read.loaded / read.total) * 100) : null;

  // Each layer is laid out and painted on its own (contain, and a layer of
  // its own to the compositor), so the bar moving and the waveform growing do
  // not lay out or paint the segment blocks around them again: on an hour of
  // segments on a slow computer that was most of a frame, several times a
  // second.
  const layer = {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: `${timelineWidth}px`,
    pointerEvents: 'none',
    contain: 'strict',
    willChange: 'transform',
  };
  return (
    <>
      <div data-waveform={state} style={{ ...layer, zIndex: 1 }}>
        {lanes &&
          drawnTo > from &&
          lanes.map((envelope, lane) => (
            <PartialCanvas
              key={lane}
              envelope={envelope}
              from={from}
              to={Math.min(to, drawnTo)}
              duration={duration}
              pixelsPerSecond={pixelsPerSecond}
              lane={lane}
              laneCount={laneCount}
              color={laneColors[lane] ?? null}
            />
          ))}
        {laneColors.map((_, lane) => (
          <div
            key={lane}
            aria-hidden="true"
            className={
              failed ? 'rounded-full bg-muted-foreground/10' : 'rounded-full bg-muted-foreground/15'
            }
            style={{
              position: 'absolute',
              left: `${(drawnTo / duration) * 100}%`,
              right: 0,
              top: `${((lane + 0.5) * 100) / laneCount}%`,
              height: `${30 / laneCount}%`,
              transform: 'translateY(-50%)',
            }}
          />
        ))}
      </div>
      {/* In the corner of the stretch on screen, wherever it is scrolled to,
          over the segments and their handles (so it can be read, and Try again
          pressed) and under the playhead. Only Try again takes the pointer. */}
      <div style={{ ...layer, zIndex: 6 }}>
        <div
          className="sticky flex w-max items-center gap-2 rounded-sm bg-card/90 px-1.5 py-0.5 text-xs text-muted-foreground"
          style={{ left: 6, marginLeft: 6, marginTop: 4 }}
        >
          {failed ? (
            <>
              <span>{t('Waveform unavailable')}</span>
              {onRetry && (
                <Button
                  variant="outline"
                  size="sm"
                  className="pointer-events-auto h-6 px-2 text-xs"
                  onClick={onRetry}
                >
                  {t('Try again')}
                </Button>
              )}
            </>
          ) : (
            <>
              {/* The byte count is the recording's, so the line says what is
                  being read: beside "Loading waveform" it read as the
                  waveform's own size. */}
              <span>{known ? t('Reading the recording…') : t('Loading waveform…')}</span>
              {/* The bar steps rather than glides: it moves several times a
                  second, and a width transition is a layout every frame. */}
              <Progress
                value={pct ?? undefined}
                label={t('Loading waveform…')}
                data-waveform-progress={pct == null ? 'unknown' : Math.floor(pct)}
                className="h-1.5 w-24 [&_*]:transition-none motion-reduce:[&_*]:animate-none"
              />
              {known && (
                <span className="tabular-nums">
                  {t('{sent} of {total}', {
                    sent: formatBytes(read.loaded),
                    total: formatBytes(read.total),
                  })}
                </span>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}
