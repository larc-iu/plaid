import React from 'react';
import { cn } from '@ui/lib/utils';
import { MAX_CANVAS_WIDTH } from './waveform.js';
import { pitchTime, tilesOver, TILE_SECONDS } from '../../../domain/sound/soundTiles.js';
import { placeOnScale, rangePieces, scaleMarks } from '../../../domain/sound/pitchRange.js';

// The spectrogram and the pitch line of a stretch of a recording, over
// whatever time axis they are placed on: they fill the box they are in, whose
// left edge is `from` and right edge `to`.
//
// A lane is `{ channel, level, base, spans, scale }`: the channel drawn (null
// for all averaged), the level its loudness is judged against, the pitch
// range outside `spans`, the stretches with a range of their own
// (rangePieces), and the scale the line is drawn on (pitchScale). soundLanes
// makes them. Several are stacked, as the waveform's are.

// The pitch line's own space: a unit is a millisecond across and a
// thousandth of the lane down.
const ACROSS = 1000;
const DOWN = 1000;

// The stretches of `indexes` (tiles in order) that follow one another.
const runsOf = (indexes) => {
  const runs = [];
  for (const i of indexes) {
    const last = runs[runs.length - 1];
    if (last && last.to === i) last.to = i + 1;
    else runs.push({ from: i, to: i + 1 });
  }
  return runs;
};

const share = (time, from, to) => `${((time - from) / (to - from)) * 100}%`;

/** One lane's spectrogram, drawn where its tiles are there, on paper of its own. */
function SpectrogramLane({ analysis, version, lane, from, to, pixelsPerSecond, height }) {
  const ref = React.useRef(null);
  const ready = React.useMemo(
    () =>
      tilesOver(from, to)
        .sort((a, b) => a - b)
        .filter((i) => analysis.image(lane.channel, i)),
    // `version` is when what is there changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [analysis, lane.channel, from, to, version],
  );
  React.useLayoutEffect(() => {
    const canvas = ref.current;
    const ratio = window.devicePixelRatio || 1;
    const width = (to - from) * pixelsPerSecond;
    canvas.width = Math.min(Math.max(1, Math.round(width * ratio)), MAX_CANVAS_WIDTH);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingQuality = 'high';
    const scale = canvas.width / (to - from);
    for (const index of ready) {
      const image = analysis.image(lane.channel, index);
      if (!image) continue;
      // Whole pixels, so that two tiles meet with neither a gap nor a dark
      // line between them.
      const x0 = Math.round((index * TILE_SECONDS - from) * scale);
      const x1 = Math.round(((index + 1) * TILE_SECONDS - from) * scale);
      // The first and last rows are centred on the lane's edges.
      ctx.drawImage(image, 0, 0.5, image.width, image.height - 1, x0, 0, x1 - x0, canvas.height);
    }
  }, [analysis, lane.channel, ready, from, to, pixelsPerSecond, height]);
  return (
    <>
      {runsOf(ready).map((run) => {
        const start = Math.max(from, run.from * TILE_SECONDS);
        const end = Math.min(to, run.to * TILE_SECONDS);
        return (
          <div
            key={run.from}
            className="absolute inset-y-0 bg-white dark:bg-neutral-400"
            style={{ left: share(start, from, to), width: share(from + end - start, from, to) }}
          />
        );
      })}
      <canvas
        ref={ref}
        data-spectrogram={ready.length}
        className="absolute inset-0 h-full w-full"
      />
    </>
  );
}

// The line through one tile's voiced moments from `start` to `end`, as an SVG
// path. Broken wherever there is no voice.
const linePath = (hz, index, start, end, from, scale, open) => {
  let path = '';
  let drawing = open;
  for (let i = 0; i < hz.length; i += 1) {
    const time = pitchTime(index, i);
    if (time < start || time >= end) continue;
    const inside = hz[i] >= scale.low && hz[i] <= scale.high;
    if (!inside) {
      drawing = false;
      continue;
    }
    const x = ((time - from) * ACROSS).toFixed(1);
    const y = (placeOnScale(scale, hz[i]) * DOWN).toFixed(1);
    // A moment by itself is a dot, which a line to where it stands draws.
    path += drawing ? `L${x} ${y}` : `M${x} ${y}h0`;
    drawing = true;
  }
  return { path, drawing };
};

/** One lane's pitch line. */
function PitchLane({ analysis, version, lane, from, to }) {
  const path = React.useMemo(() => {
    let out = '';
    for (const piece of rangePieces(lane.spans, lane.base, from, to)) {
      let drawing = false;
      const first = Math.floor(piece.from / TILE_SECONDS);
      for (let i = first; i * TILE_SECONDS < piece.to; i += 1) {
        const hz = analysis.pitch(lane.channel, i, piece.range);
        if (!hz) {
          drawing = false;
          continue;
        }
        const line = linePath(hz, i, piece.from, piece.to, from, lane.scale, drawing);
        out += line.path;
        drawing = line.drawing;
      }
    }
    return out;
    // `version` is when what is there changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis, lane, from, to, version]);
  return (
    <svg
      data-pitch=""
      data-pitch-scale={`${lane.scale.low} ${lane.scale.high}`}
      className="absolute inset-0 h-full w-full"
      viewBox={`0 0 ${(to - from) * ACROSS} ${DOWN}`}
      preserveAspectRatio="none"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {/* A halo, so the line reads over dark and light alike. */}
      <path d={path} className="stroke-white" strokeWidth="4.5" vectorEffect="non-scaling-stroke" />
      <path
        d={path}
        className="stroke-blue-600"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

// The tiles the lanes need over `from` to `to`, the ones nearest the middle
// first.
const tilesFor = (lanes, from, to, spectrogram, pitch) =>
  tilesOver(from, to).flatMap((index) =>
    lanes
      .filter((lane) => lane.level !== null)
      .map((lane) => {
        const start = index * TILE_SECONDS;
        const ranges = pitch
          ? rangePieces(
              lane.spans,
              lane.base,
              Math.max(from, start),
              Math.min(to, start + TILE_SECONDS),
            ).map((piece) => piece.range)
          : [];
        return {
          index,
          channel: lane.channel,
          level: lane.level,
          spectrogram,
          ranges: ranges.filter(
            (r, i) => ranges.findIndex((o) => o.floor === r.floor && o.ceiling === r.ceiling) === i,
          ),
        };
      }),
  );

/**
 * The spectrogram and the pitch line of `from` to `to` seconds, filling the
 * box it is placed in, `height` pixels tall. It asks `analysis`
 * (createSoundAnalysis) for what it draws, and draws each tile as it comes.
 */
export const SoundPicture = React.memo(function SoundPicture({
  analysis,
  lanes,
  from,
  to,
  pixelsPerSecond,
  height,
  spectrogram,
  pitch,
}) {
  const version = React.useSyncExternalStore(analysis.subscribe, analysis.version);
  React.useEffect(() => {
    analysis.want(tilesFor(lanes, from, to, spectrogram, pitch));
  }, [analysis, lanes, from, to, spectrogram, pitch]);
  // Nothing is worked out for a picture that is gone.
  React.useEffect(() => () => analysis.want([]), [analysis]);
  if (!(to > from)) return null;
  const laneHeight = height / lanes.length;
  return lanes.map((lane, i) => (
    <div
      key={lane.channel ?? 'all'}
      aria-hidden="true"
      data-sound-lane={lane.channel ?? 'all'}
      className={cn(
        'pointer-events-none absolute inset-x-0 overflow-hidden',
        i > 0 && 'border-t border-muted-foreground/50',
      )}
      style={{ top: `${(i * 100) / lanes.length}%`, height: `${100 / lanes.length}%` }}
    >
      {spectrogram && (
        <SpectrogramLane
          {...{ analysis, version, lane, from, to, pixelsPerSecond }}
          height={laneHeight}
        />
      )}
      {pitch && <PitchLane {...{ analysis, version, lane, from, to }} />}
    </div>
  ));
});

/** The Hz scale of the pitch lines, ending at the right edge of the box it is placed in. */
export const PitchScale = React.memo(function PitchScale({ lanes, height }) {
  const laneHeight = height / lanes.length;
  return lanes.map((lane, i) => (
    <div
      key={lane.channel ?? 'all'}
      aria-hidden="true"
      data-pitch-marks=""
      className="pointer-events-none absolute right-0 w-8 text-[9px] leading-none tabular-nums"
      style={{ top: `${i * laneHeight}px`, height: `${laneHeight}px` }}
    >
      {scaleMarks(lane.scale, laneHeight).map((hz) => (
        <span
          key={hz}
          className="absolute right-0 -translate-y-1/2 rounded-l-sm bg-card/85 px-0.5 py-px text-foreground"
          style={{ top: `${placeOnScale(lane.scale, hz) * 100}%` }}
        >
          {hz}
        </span>
      ))}
    </div>
  ));
});
