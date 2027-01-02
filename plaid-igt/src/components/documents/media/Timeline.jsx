import React from 'react';
import { cpSlicer } from '@larc-iu/plaid-client';
import { ZoomIn, ZoomOut, Play, Pause, Scissors, FoldHorizontal, Trash2, X } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  TooltipProvider,
} from '@ui/components/ui/tooltip';
import { useDocumentCtx } from '../contexts/DocumentContext.jsx';
import { useTimelineOperations, clampZoom, MIN_ZOOM, MAX_ZOOM } from './useTimelineOperations.js';
import { drawWaveform } from './useWaveform.js';
import { TIMELINE_HEIGHT as TRACK_HEIGHT } from './waveform.js';
import { WaveformPlaceholder } from './WaveformPlaceholder.jsx';
import { formatTime } from '@/domain/media/formatTime.js';
import { ribbonPlace } from './ribbonPlace.js';
import { TimeRuler, RULER_BAND } from './TimeRuler.jsx';
import { assignLanes } from '../../../domain/alignmentTimes.js';
import { speakerHue } from '../../../domain/speakerHue.js';
import { stableKey } from '@ui/domain/pendingIds.js';
import { keys } from '@/lib/keymap.js';
import { playsRange } from './selectionRow.js';
import { ariaKeys } from './ariaKeys.js';
import { segmentMark } from './segmentMark.js';
import { useSoundView } from './useSoundView.js';
import { PitchScale, SoundPicture } from './SoundPicture.jsx';
import { SoundSwitches } from './SoundSwitches.jsx';
import { t } from '@ui/lib/i18n.js';
import { cn } from '@ui/lib/utils';

// A segment's colours: its speaker's hue (speakerHue.js), or the theme's
// primary colour when it has none.
const segmentColors = (speaker, speakers, resizing) => {
  if (!speaker) {
    return {
      fill: `hsl(var(--primary) / ${resizing ? 0.25 : 0.15})`,
      stroke: 'hsl(var(--primary) / 0.45)',
    };
  }
  const hue = speakerHue(speaker, speakers);
  return {
    fill: `hsla(${hue}, 65%, 45%, ${resizing ? 0.35 : 0.2})`,
    stroke: `hsl(${hue}, 60%, 40%)`,
  };
};

// A proposal's colours: grey, as the Analyze grid draws a guess, since it is
// a suggestion and nothing is stored as a segment until someone types into it.
// Dashed, as the transcript's proposal row is.
const PROPOSAL_STROKE = 'hsl(var(--muted-foreground) / 0.7)';
const PROPOSAL_FILL = 'hsl(var(--muted-foreground) / 0.06)';

// Exactly the recording's length at this zoom, where the track itself may be
// stretched to fill the box: what is placed as a share of the recording is
// placed inside one of these. It takes no pointer itself, so a press on it is
// a press on the track.
const ScaleLayer = ({ width, children }) => (
  <div
    style={{
      position: 'absolute',
      left: 0,
      top: 0,
      bottom: 0,
      width: `${width}px`,
      pointerEvents: 'none',
    }}
  >
    {children}
  </div>
);

// The waveform for one stretch of the recording, drawn straight onto the
// canvas whenever the stretch or the zoom changes. Between a zoom and its
// redraw the old picture is stretched to the new width, since its box is a
// share of the track. With a speaker on each channel the track is one lane
// per channel (`lane` of `laneCount`), each in its speaker's colour.
const WaveformCanvas = ({
  envelope,
  from,
  to,
  duration,
  pixelsPerSecond,
  lane = 0,
  laneCount = 1,
  color = null,
  channel = null,
}) => {
  const ref = React.useRef(null);
  const height = TRACK_HEIGHT / laneCount;
  React.useLayoutEffect(() => {
    drawWaveform(ref.current, envelope, { from, to, duration, pixelsPerSecond, height, color });
  }, [envelope, from, to, duration, pixelsPerSecond, height, color]);
  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      data-waveform-lane={channel ?? undefined}
      style={{
        position: 'absolute',
        top: `${(lane * 100) / laneCount}%`,
        left: `${(from / duration) * 100}%`,
        width: `${((to - from) / duration) * 100}%`,
        height: `${100 / laneCount}%`,
        pointerEvents: 'none',
        zIndex: 1,
      }}
    />
  );
};

// A channel lane's colour: its speaker's hue, else the theme's primary.
const laneColor = (speaker, speakers) =>
  speaker ? `hsla(${speakerHue(speaker, speakers)}, 60%, 45%, 0.45)` : null;

// The zoom from which the spectrogram and the pitch line are drawn, in pixels
// a second. Further out a syllable is too narrow to read either.
const SOUND_MIN_ZOOM = 100;

// How far the selection's ring stands outside its box (a 1px gap and a 2px
// ring), clear of the segment borders it sits on.
const RING_OUTSET = 3;

// The ribbon over the selected block: its actions, in a band of its own over
// the ruler, with a stem down to the block's top edge at its left end, so it
// is plain what they act on. Play, and for a segment or a proposal Split and
// Merge. Nothing else: the row in the transcript shows the times. Placed by
// the Timeline (placeRibbon), never by a render, so a scroll moves it with no
// layout. The band is there whether or not anything is selected, so nothing
// moves on a selection, and nothing else is in it.
const RIBBON_HEIGHT = 24;
// The band: the ribbon, and a little air between it and the ruler.
const RIBBON_BAND = RIBBON_HEIGHT + 2;
const RIBBON_BUTTON = 'h-[22px] shrink-0 rounded-[3px]';
const SelectionRibbon = React.forwardRef(function SelectionRibbon(
  {
    kind,
    playing,
    onPlay,
    segmentId = null,
    onSplit = null,
    onMerge = null,
    onRemove = null,
    stemRef,
    stemLength,
  },
  ref,
) {
  return (
    <div
      ref={ref}
      role="group"
      aria-label={
        kind === 'segment'
          ? t('Selected segment')
          : kind === 'proposal'
            ? t('Proposed segment')
            : t('Selected stretch')
      }
      data-selection-ribbon={kind}
      className={cn(
        'absolute left-0 top-0 z-20 flex items-center gap-px rounded-md rounded-bl-none border bg-popover p-px text-popover-foreground shadow-sm',
        kind === 'proposal' ? 'border-dashed border-muted-foreground/70' : 'border-ring',
      )}
      // Hidden until placed, so it never shows a frame at the left end.
      style={{ height: `${RIBBON_HEIGHT}px`, visibility: 'hidden' }}
    >
      {/* The stem, from under its left end down to the block's top edge,
          through the ruler (and the upper lane, for a block in a lower one).
          Moved along by the ribbon's transform, and by its own when the
          ribbon is held inside the view to the left of the block. */}
      <div
        ref={stemRef}
        aria-hidden="true"
        data-selection-stem=""
        className={cn(
          'pointer-events-none absolute -left-px top-full w-px',
          kind === 'proposal' ? 'bg-muted-foreground/70' : 'bg-ring',
        )}
        style={{ height: `${stemLength}px` }}
      />
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className={cn(RIBBON_BUTTON, 'w-[22px]')}
            aria-label={playing ? t('Pause selection') : t('Play selection')}
            aria-keyshortcuts={ariaKeys('media.playSegment')}
            tabIndex={-1}
            onClick={onPlay}
          >
            {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {playing
            ? t('Pause')
            : t('Play selection · {keys}', { keys: keys.words('media.playSegment') })}
        </TooltipContent>
      </Tooltip>
      {segmentId != null && onSplit && (
        <>
          <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-border" />
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className={cn(RIBBON_BUTTON, 'gap-1 px-1.5 text-xs')}
                aria-keyshortcuts={ariaKeys('media.splitSelected')}
                tabIndex={-1}
                // The press leaves the focus where it was (DocumentMedia), so
                // a caret in the segment's row is still there to cut the text.
                onClick={() => onSplit(segmentId)}
              >
                <Scissors className="h-3.5 w-3.5" />
                {t('Split')}
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {t('Split at playback · {keys}', { keys: keys.words('media.splitSelected') })}
            </TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className={cn(RIBBON_BUTTON, 'gap-1 px-1.5 text-xs')}
                aria-keyshortcuts={ariaKeys('media.mergeNext')}
                tabIndex={-1}
                onClick={() => onMerge(segmentId)}
              >
                <FoldHorizontal className="h-3.5 w-3.5" />
                {t('Merge')}
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {t('Merge with next · {keys}', { keys: keys.words('media.mergeNext') })}
            </TooltipContent>
          </Tooltip>
        </>
      )}
      {segmentId != null && onRemove && (
        <>
          <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-border" />
          {/* The row's own trash, or its × for a proposal: the same name,
              key and action (the row's, by ops.removeRow), so the two never
              disagree. A segment with annotations asks first, at its row. */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className={cn(
                  RIBBON_BUTTON,
                  'w-[22px]',
                  kind === 'segment' && 'hover:text-destructive',
                )}
                aria-label={
                  kind === 'segment' ? t('Delete segment') : t('Discard proposed segment')
                }
                aria-keyshortcuts={ariaKeys('media.deleteRow')}
                tabIndex={-1}
                // The pointer's: a question opens without the focus.
                onClick={() => onRemove(segmentId, { focus: false })}
              >
                {kind === 'segment' ? (
                  <Trash2 className="h-3.5 w-3.5" />
                ) : (
                  <X className="h-3.5 w-3.5" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {kind === 'segment'
                ? t('Delete segment · {keys}', { keys: keys.words('media.deleteRow') })
                : t('Discard proposed segment · {keys}', { keys: keys.words('media.deleteRow') })}
            </TooltipContent>
          </Tooltip>
        </>
      )}
    </div>
  );
});

// The grip on an edge of a segment or a proposal, by one fixed rule. On an
// edge no other block touches it is 10 px centred on the line, so a press on
// the line or a few pixels either side takes the edge. Where two blocks touch
// (`touching`) the 10 px are split at the line, 5 px inside each block, so a
// press left of the line moves the earlier block's end and one right of it the
// later block's start (REV M6, R2-M1). On a block narrower than 20 px
// (`blockPx`) a grip is at most half its width, so both edges stay reachable
// and a still press on either is a click on the block. Drawn only under the
// pointer or mid-drag (`shown`): on every block they were a heavy bar between
// every pair, and the pointer's resize cursor finds them anyway.
const GRIP = 10;
const Grip = ({ side, color, shown, touching, blockPx, onMouseDown }) => {
  const width = Math.min(touching ? GRIP / 2 : GRIP, Math.max(1, blockPx / 2));
  // The line is drawn 2 px wide on the block's side of the edge.
  const inside = side === 'left' ? 'to right' : 'to left';
  const lineAt = touching ? 0 : width / 2;
  return (
    <div
      data-grip={side}
      onMouseDown={onMouseDown}
      className={shown ? '' : 'opacity-0 transition-opacity group-hover:opacity-100'}
      style={{
        position: 'absolute',
        [side]: touching ? 0 : -width / 2,
        top: 0,
        bottom: 0,
        width: `${width}px`,
        background: `linear-gradient(${inside}, transparent ${lineAt}px, ${color} ${lineAt}px, ${color} ${lineAt + 2}px, transparent ${lineAt + 2}px)`,
        cursor: 'ew-resize',
        zIndex: 5,
      }}
    />
  );
};

/** Times to the millisecond, where an edge is the same edge. */
const edgeKey = (t) => Math.round(t * 1000);

// Under this width a block shows neither its words nor its speaker: the
// title and the row carry them.
const LABEL_MIN_PX = 40;

// The times of an edge being dragged, over the block, as it goes.
const DragTimes = ({ start, end }) => (
  <div
    data-drag-times=""
    className="pointer-events-none absolute left-0 top-0 z-[6] whitespace-nowrap rounded-sm bg-card px-1 font-mono text-[11px] tabular-nums text-foreground shadow"
  >
    {formatTime(start)} – {formatTime(end)}
  </div>
);

// One segment on the track, drawn again only when something it shows
// changes: a zoom, its own times, text or speaker, its lane, or a drag of one
// of its edges. A playback tick, a drag of another segment's edge or a write to
// another segment draws none of the others, and neither does a text edit
// before it, which moves only its offsets. It is given the segment's id and
// metadata, never the segment, whose offsets it has no use for and which a
// text edit elsewhere would make stale.
const SegmentBlock = React.memo(function SegmentBlock({
  segmentId,
  metadata,
  text,
  pixelsPerSecond,
  lane,
  laneCount,
  speakers,
  readOnly,
  resizeBounds,
  touchLeft = false,
  touchRight = false,
  onResizeStart,
  threshold,
  contributor,
}) {
  const tokenStart = metadata?.timeBegin || 0;
  const tokenEnd = metadata?.timeEnd || metadata?.timeBegin || 1;
  const isBeingResized = !!resizeBounds;

  // Use temp bounds if actively resizing, otherwise use current token metadata (updated optimistically)
  const displayStart = isBeingResized ? resizeBounds.start : tokenStart;
  const displayEnd = isBeingResized ? resizeBounds.end : tokenEnd;
  const displayWidth = (displayEnd - displayStart) * pixelsPerSecond;
  const speaker = metadata?.speaker || '';
  const colors = segmentColors(speaker, speakers, isBeingResized);
  const labelled = displayWidth >= LABEL_MIN_PX;
  // Its words wear the transcript row's mark, the Analyze grid's
  // (segmentMark.js), with no key in its tooltip: Enter accepts in the row.
  // The box keeps its speaker's colour.
  const mark = segmentMark(metadata, text, { threshold, contributor, readOnly: true });

  return (
    <div
      className="group"
      style={{
        position: 'absolute',
        left: `${displayStart * pixelsPerSecond}px`,
        width: `${displayWidth}px`,
        top: `${(lane * 100) / laneCount}%`,
        height: `${100 / laneCount}%`,
        backgroundColor: colors.fill,
        border: `1px solid ${colors.stroke}`,
        borderRadius: '0px',
        lineHeight: '14px',
        fontSize: '12px',
        cursor: 'pointer',
        color: 'hsl(var(--foreground))',
        fontWeight: 500,
        zIndex: 3,
      }}
      // A click on it is told from a drag by the track (useTimelineOperations).
      data-segment-block={segmentId}
      title={
        speaker
          ? t('{speaker}: {text} ({from} - {to})', {
              speaker,
              text: text,
              from: formatTime(displayStart),
              to: formatTime(displayEnd),
            })
          : t('{text} ({from} - {to})', {
              text: text,
              from: formatTime(displayStart),
              to: formatTime(displayEnd),
            })
      }
    >
      {/* Speaker label (diarization) — sits in the corner over the
        transcription; hidden on very narrow segments where there's
        no room (the title tooltip still carries it). */}
      {speaker && labelled && (
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            maxWidth: '100%',
            padding: '0 4px',
            fontSize: '9px',
            lineHeight: '13px',
            fontWeight: 700,
            color: '#fff',
            backgroundColor: colors.stroke,
            borderBottomRightRadius: '3px',
            overflow: 'hidden',
            whiteSpace: 'nowrap',
            textOverflow: 'ellipsis',
            pointerEvents: 'none',
            zIndex: 4,
          }}
          title={speaker}
        >
          {speaker}
        </div>
      )}

      {/* Its words on one line, cut off at its right edge. */}
      {labelled && (
        <div
          dir="auto"
          className="font-text"
          style={{
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            padding: '0 6px',
            overflow: 'hidden',
            // A halo in the card's colour, so the words read over
            // the waveform drawn behind them.
            textShadow:
              '0 0 2px hsl(var(--card)), 0 0 2px hsl(var(--card)), 0 0 1px hsl(var(--card))',
          }}
        >
          {/* A marked one is given room under its line for the underline,
              which the cut-off would clip, and the box stays centred. */}
          <span className={cn('min-w-0 truncate', mark && ['-mb-1 pb-1', mark.className])}>
            {text}
          </span>
        </div>
      )}

      {isBeingResized && <DragTimes start={displayStart} end={displayEnd} />}

      {!readOnly && (
        <>
          <Grip
            side="left"
            color={colors.stroke}
            shown={isBeingResized}
            touching={touchLeft}
            blockPx={displayWidth}
            onMouseDown={(e) => onResizeStart(e, segmentId, 'left')}
          />
          <Grip
            side="right"
            color={colors.stroke}
            shown={isBeingResized}
            touching={touchRight}
            blockPx={displayWidth}
            onMouseDown={(e) => onResizeStart(e, segmentId, 'right')}
          />
        </>
      )}
    </div>
  );
});

export const Timeline = React.memo(function Timeline({ mediaOps, readOnly = false }) {
  const { doc } = useDocumentCtx();

  // Drag-to-select marks a stretch for the new-segment row: manual time
  // alignment, which works with no ASR service registered, so it is gated by
  // `readOnly` alone, exactly like editing/resizing existing alignments.
  const canCreateSelection = !readOnly;

  // Destructure what we need from mediaOps
  const {
    selection,
    handlePlaySelection: onPlaySelection,
    pixelsPerSecond,
    isPlaying,
    playingSelection,
  } = mediaOps;
  const selectionPlaying = isPlaying && playsRange(playingSelection, selection);

  // The same array while the names are the same: knownSpeakers is made anew on
  // every read, and a segment's colour is its speaker's place in it.
  const speakerNames = doc.knownSpeakers;
  const speakersKey = JSON.stringify(speakerNames);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const speakers = React.useMemo(() => speakerNames, [speakersKey]);
  // The body spread into code points once per text, and each segment's text
  // cut from that, not spread again twice per segment on every render.
  const body = doc.body || '';
  const sliceBody = React.useMemo(() => cpSlicer(body), [body]);

  // Overlapping segments (cross-talk) stack in lanes instead of painting over
  // each other; a transcript with no overlap is one full-height lane.
  const { lanes, count: laneCount } = React.useMemo(
    () => assignLanes(doc.alignmentTokens || []),
    [doc.alignmentTokens],
  );
  // The segment selected, by its id (selectionRow.js), when there are lanes:
  // its ring then goes round its lane only, not the other speaker's.
  const selectedSegment = React.useMemo(() => {
    if (selection?.kind !== 'segment') return null;
    return (doc.alignmentTokens || []).find((tok) => tok.id === selection.id) ?? null;
  }, [selection, doc.alignmentTokens]);
  const selectionLane =
    selectedSegment && laneCount > 1 ? (lanes.get(selectedSegment.id) ?? null) : null;
  // Or the speech-detection proposal it is, which the card splits and merges
  // as it does a segment.
  const proposalsNow = mediaOps.vad?.proposals;
  const selectedProposal = React.useMemo(() => {
    if (selection?.kind !== 'proposal') return null;
    return (proposalsNow || []).find((p) => p.id === selection.id) ?? null;
  }, [selection, proposalsNow]);

  // Use timeline operations hook directly
  const timelineOps = useTimelineOperations(mediaOps, { readOnly });
  const { drawn } = timelineOps;
  const duration = mediaOps.duration;

  const {
    isDragging,
    tempSelection,
    waveformEnvelope,
    waveformEnvelopes,
    isLoadingWaveform,
    isResizing,
    resizingId,
    tempTokenBounds,
    timelineWidth,
    getVisibleTokens,
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
    handleResizeStart,
    timelineRef,
    needleRef,
    attachTimelineContainer,
    timelineContainerRef,
    attachWheelArea,
    handleTimelineScroll,
    autoScrollToTime,
    revealRange,
    TIMELINE_HEIGHT,
  } = timelineOps;

  // The ribbon over the selected block (SelectionRibbon): over a segment, a
  // proposal, or a stretch dragged out. It stands on the block as it is drawn,
  // so it follows an edge being dragged.
  const ribbonKind = !selection
    ? null
    : selectedSegment
      ? 'segment'
      : selectedProposal
        ? 'proposal'
        : 'stretch';
  const selectedId = selectedSegment?.id ?? selectedProposal?.id ?? null;
  const ribbonOn =
    selection && isResizing && tempTokenBounds && resizingId != null && resizingId === selectedId
      ? tempTokenBounds
      : selection;
  const ribbonRef = React.useRef(null);
  const stemRef = React.useRef(null);
  const ribbonOnRef = React.useRef(ribbonOn);
  ribbonOnRef.current = ribbonOn;
  const ppsRef = React.useRef(pixelsPerSecond);
  ppsRef.current = pixelsPerSecond;
  // Its width, read once per change of what it holds, never during a scroll.
  const ribbonWidth = React.useRef(0);
  // The playhead the ribbon goes by: taken while playback rests, at a seek,
  // when playback starts or stops and when the selection changes, but not
  // as it plays, so the buttons do not slide under the pointer (takeHead).
  const headRef = React.useRef(null);
  // The ribbon put over its block's visible part (ribbonPlace), centred on
  // the playhead when that is in the block. A transform, so neither a scroll
  // nor a zoom lays anything out for it.
  const placeRibbon = React.useCallback(() => {
    const el = ribbonRef.current;
    const box = timelineContainerRef.current;
    const on = ribbonOnRef.current;
    const pps = ppsRef.current;
    if (!el || !box || !on || !(pps > 0)) return;
    const time = headRef.current;
    const onHead = time !== null && on.start <= time && time <= on.end;
    // The needle's own x (useTimelineOperations), on a whole device pixel,
    // so a stem on it is the same line.
    const dpr = window.devicePixelRatio || 1;
    const needle = onHead ? Math.round(time * pps * dpr) / dpr - box.scrollLeft : null;
    const at = ribbonPlace(
      on.start * pps - box.scrollLeft,
      on.end * pps - box.scrollLeft,
      box.clientWidth,
      ribbonWidth.current,
      needle,
    );
    el.style.visibility = at === null ? 'hidden' : 'visible';
    if (at === null) return;
    const x = Math.round(box.clientLeft + at.x);
    el.style.transform = `translateX(${x}px)`;
    const stem = stemRef.current;
    if (!stem) return;
    // On the playhead in view, the stem is the needle carried up to the
    // ribbon, in its red: where the two cross a lane they are one line.
    const onNeedle = onHead && needle >= 0 && needle <= box.clientWidth;
    const stemX = onNeedle
      ? box.clientLeft + needle - x
      : Math.round(box.clientLeft + at.x + at.stem) - x;
    stem.style.transform = `translateX(${stemX}px)`;
    stem.style.backgroundColor = onNeedle ? 'hsl(var(--destructive))' : '';
  }, [timelineContainerRef]);
  const isPlayingRef = React.useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const takeHead = React.useCallback(
    (time) => {
      headRef.current = time;
      placeRibbon();
    },
    [placeRibbon],
  );
  const { clock, mediaElement } = mediaOps;
  // While playback rests, every move of the playhead.
  React.useEffect(
    () =>
      clock.subscribe((time) => {
        if (!isPlayingRef.current) takeHead(time);
      }),
    [clock, takeHead],
  );
  // A seek, playing or not.
  React.useEffect(() => {
    if (!mediaElement) return undefined;
    const seeked = () => takeHead(mediaElement.currentTime);
    mediaElement.addEventListener('seeked', seeked);
    return () => mediaElement.removeEventListener('seeked', seeked);
  }, [mediaElement, takeHead]);
  // Playback starting or stopping, and another selection.
  React.useLayoutEffect(() => {
    takeHead(clock.get());
  }, [isPlaying, selection?.start, selection?.end, clock, takeHead]);
  // After a render that moved its block, zoomed, or changed what it holds:
  // declared after useTimelineOperations, so a zoom's scroll is already set.
  React.useLayoutEffect(() => {
    if (!ribbonRef.current) return;
    ribbonWidth.current = ribbonRef.current.offsetWidth;
  }, [ribbonKind, selectionPlaying, readOnly]);
  React.useLayoutEffect(placeRibbon, [
    placeRibbon,
    ribbonKind,
    ribbonOn?.start,
    ribbonOn?.end,
    pixelsPerSecond,
    timelineWidth,
  ]);
  const onTimelineScroll = React.useCallback(() => {
    placeRibbon();
    handleTimelineScroll();
  }, [placeRibbon, handleTimelineScroll]);
  // And when the view's width changes.
  const timelineBox = timelineOps.timelineContainer;
  React.useEffect(() => {
    if (!timelineBox || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(placeRibbon);
    observer.observe(timelineBox);
    return () => observer.disconnect();
  }, [timelineBox, placeRibbon]);

  const proposals = mediaOps.vad?.proposals;
  // Where blocks start and end, to the millisecond, so a grip knows whether
  // another block touches its edge (see Grip).
  const edges = React.useMemo(() => {
    const starts = new Set();
    const ends = new Set();
    for (const tok of doc.alignmentTokens || []) {
      starts.add(edgeKey(tok.metadata?.timeBegin ?? 0));
      ends.add(edgeKey(tok.metadata?.timeEnd ?? 0));
    }
    for (const p of proposals || []) {
      starts.add(edgeKey(p.timeBegin));
      ends.add(edgeKey(p.timeEnd));
    }
    return { starts, ends };
  }, [doc.alignmentTokens, proposals]);
  // Placed as shares of the recording rather than in pixels. A zoom draws
  // them again for their grips, whose width a narrow block caps. The one whose
  // edge is being dragged is drawn on its own, at the dragged times, so a drag
  // draws only it on each frame.
  const draggedProposal =
    isResizing && tempTokenBounds ? (proposals || []).find((p) => p.id === resizingId) : null;
  const proposalBlock = React.useCallback(
    (p, bounds = null) => {
      const from = bounds ? bounds.start : p.timeBegin;
      const to = bounds ? bounds.end : p.timeEnd;
      return (
        <div
          key={p.id}
          className="group"
          data-vad-proposal={p.id}
          style={{
            position: 'absolute',
            left: `${(from / duration) * 100}%`,
            width: `max(1px, ${((to - from) / duration) * 100}%)`,
            top: 0,
            bottom: 0,
            backgroundColor: PROPOSAL_FILL,
            border: `1px dashed ${PROPOSAL_STROKE}`,
            cursor: 'pointer',
            pointerEvents: 'auto',
            zIndex: 2,
          }}
          title={t('Proposed segment ({from} - {to})', {
            from: formatTime(from),
            to: formatTime(to),
          })}
        >
          {bounds && <DragTimes start={from} end={to} />}
          {!readOnly && (
            <>
              <Grip
                side="left"
                color={PROPOSAL_STROKE}
                shown={!!bounds}
                touching={edges.ends.has(edgeKey(from))}
                blockPx={(to - from) * pixelsPerSecond}
                onMouseDown={(e) => handleResizeStart(e, p.id, 'left')}
              />
              <Grip
                side="right"
                color={PROPOSAL_STROKE}
                shown={!!bounds}
                touching={edges.starts.has(edgeKey(to))}
                blockPx={(to - from) * pixelsPerSecond}
                onMouseDown={(e) => handleResizeStart(e, p.id, 'right')}
              />
            </>
          )}
        </div>
      );
    },
    [duration, readOnly, handleResizeStart, edges, pixelsPerSecond],
  );
  const draggedId = draggedProposal?.id ?? null;
  const proposalBlocks = React.useMemo(
    () =>
      !duration
        ? null
        : (proposals || [])
            .filter((p) => p.id !== draggedId && p.timeEnd >= drawn.from && p.timeBegin <= drawn.to)
            .map((p) => proposalBlock(p)),
    [proposals, drawn, duration, draggedId, proposalBlock],
  );

  const onPixelsPerSecondChange = timelineOps.zoomTo;
  const { fitToWidth } = timelineOps;

  // One lane per channel when the document says which speaker each channel
  // is (channelSpeakers), and the recording decoded to more than one.
  const channelSpeakers = mediaOps.channelSpeakers ?? null;
  const channelLanes =
    channelSpeakers && waveformEnvelopes && waveformEnvelopes.length > 1 ? waveformEnvelopes : null;

  // The spectrogram and the pitch line (SoundPicture), and why they are not
  // there: in the tooltip of their switches, and beside the title for
  // whoever has one on.
  const sound = useSoundView(mediaOps, { view: 'transcript', initial: false });
  const soundOn = sound.switches.spectrogram || sound.switches.pitch;
  const noSound = !sound.unavailable
    ? null
    : readOnly
      ? t('Pitch and spectrogram are not available for this recording.')
      : t(
          'Pitch and spectrogram are not available for this recording. Convert it to MP3 and upload it again.',
        );
  const soundHint = !soundOn
    ? null
    : (noSound ??
      (pixelsPerSecond < SOUND_MIN_ZOOM
        ? t('Zoom in to {zoom}px/s for pitch and spectrogram', { zoom: SOUND_MIN_ZOOM })
        : sound.decoding
          ? t('Loading pitch and spectrogram…')
          : null));
  const soundDrawn = soundOn && !noSound && pixelsPerSecond >= SOUND_MIN_ZOOM && sound.analysis;

  // Open on the view this document was left at, or the whole recording
  // fitted to the lane, once, when the duration first arrives. Not on every
  // duration change and never after a person has zoomed themselves: `opened`
  // remembers which recording was opened. Leaving the tab unmounts all of
  // this, and the view comes back from where it was kept (timelineView.js).
  const { openView } = timelineOps;
  const opened = React.useRef(null);
  const recording = mediaOps.document?.mediaUrl ?? null;
  React.useEffect(() => {
    // Keyed by the recording, not by its length, which may come first from the
    // document and a moment later, a hair different, from the element.
    if (!mediaOps.duration || opened.current === recording) return;
    if (openView() !== null) opened.current = recording;
  }, [mediaOps.duration, recording, openView]);

  // Register autoScrollToTime with mediaOps
  React.useEffect(() => {
    if (mediaOps.setAutoScrollToTime) {
      mediaOps.setAutoScrollToTime(autoScrollToTime);
    }
  }, [mediaOps, autoScrollToTime]);
  // And the rule that brings a row's box into view.
  React.useEffect(() => {
    mediaOps.setRevealOnTimeline?.(revealRange);
  }, [mediaOps, revealRange]);

  return (
    <TooltipProvider>
      <div className="rounded-lg border bg-card px-2 pb-2 pt-1">
        <div className="flex flex-col gap-1">
          {/* The timeline's own controls. The selection's are on its ribbon. */}
          <div className="flex h-8 items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 text-sm font-medium">{t('Timeline')}</span>
              {(soundHint || !readOnly) && (
                <span
                  className="truncate text-xs text-muted-foreground"
                  title={soundHint ?? undefined}
                >
                  {soundHint ?? t('Drag on the timeline to add a segment')}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <SoundSwitches {...sound.switches} reason={noSound} />
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8"
                    aria-label={t('Zoom out')}
                    onClick={() => onPixelsPerSecondChange(clampZoom(pixelsPerSecond / 2))}
                    disabled={pixelsPerSecond <= MIN_ZOOM}
                  >
                    <ZoomOut className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t('Zoom out')}</TooltipContent>
              </Tooltip>
              <span className="w-16 text-center text-sm tabular-nums text-muted-foreground">
                {Math.round(pixelsPerSecond)}px/s{/* i18n-ignore: a unit */}
              </span>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8"
                    aria-label={t('Zoom in')}
                    onClick={() => onPixelsPerSecondChange(clampZoom(pixelsPerSecond * 2))}
                    disabled={pixelsPerSecond >= MAX_ZOOM}
                  >
                    <ZoomIn className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t('Zoom in')}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 px-2 text-sm font-normal"
                    onClick={fitToWidth}
                  >
                    {t('Fit')}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t('Fit the recording to the width')}</TooltipContent>
              </Tooltip>
            </div>
          </div>

          {/* Timeline Visualization, under the ribbon's band. The wheel is
              the timeline's over the band and the ribbon too. */}
          <div
            ref={attachWheelArea}
            className="relative"
            style={{ paddingTop: `${RIBBON_BAND}px` }}
          >
            <div
              ref={attachTimelineContainer}
              tabIndex={0}
              aria-label={t('Timeline')}
              style={{
                overflowX: 'auto',
                border: '1px solid hsl(var(--border))',
                borderRadius: '4px',
                paddingTop: `${RULER_BAND}px`,
              }}
              onScroll={onTimelineScroll}
            >
              <div
                ref={timelineRef}
                data-timeline="track"
                style={{
                  position: 'relative',
                  height: `${TIMELINE_HEIGHT}px`,
                  width: `${timelineWidth}px`,
                  minWidth: '100%',
                  cursor: canCreateSelection && isDragging ? 'grabbing' : 'pointer',
                  backgroundColor: 'hsl(var(--muted) / 0.5)',
                  userSelect: 'none',
                }}
                onMouseDown={handleMouseDown}
                onMouseMove={handleMouseMove}
                onMouseUp={handleMouseUp}
                onMouseLeave={handleMouseUp} // End drag if mouse leaves timeline
              >
                <TimeRuler
                  from={drawn.from}
                  to={drawn.to}
                  duration={duration}
                  pixelsPerSecond={pixelsPerSecond}
                />

                {/* Waveform, for the drawn stretch only, so it stays sharp at
                  every zoom on a recording of any length. With a speaker per
                  channel, one lane per channel, stacked, in the speaker's
                  colour. */}
                {waveformEnvelope && duration > 0 && (
                  <ScaleLayer width={timelineWidth}>
                    {channelLanes ? (
                      channelLanes.map((envelope, c) => (
                        <WaveformCanvas
                          key={c}
                          channel={c}
                          envelope={envelope}
                          from={drawn.from}
                          to={drawn.to}
                          duration={duration}
                          pixelsPerSecond={pixelsPerSecond}
                          lane={c}
                          laneCount={channelLanes.length}
                          color={laneColor(channelSpeakers?.[c], speakers)}
                        />
                      ))
                    ) : (
                      <WaveformCanvas
                        envelope={waveformEnvelope}
                        from={drawn.from}
                        to={drawn.to}
                        duration={duration}
                        pixelsPerSecond={pixelsPerSecond}
                      />
                    )}
                  </ScaleLayer>
                )}

                {/* The spectrogram, over the waveform, and the pitch line, over
                  either, for the drawn stretch and in the same lanes. */}
                {soundDrawn && duration > 0 && (
                  <>
                    <ScaleLayer width={timelineWidth}>
                      <div
                        className="absolute inset-y-0"
                        style={{
                          left: `${(drawn.from / duration) * 100}%`,
                          width: `${((drawn.to - drawn.from) / duration) * 100}%`,
                          zIndex: 1,
                        }}
                      >
                        <SoundPicture
                          analysis={sound.analysis}
                          lanes={sound.lanes}
                          from={drawn.from}
                          to={drawn.to}
                          pixelsPerSecond={pixelsPerSecond}
                          height={TIMELINE_HEIGHT}
                          spectrogram={sound.switches.spectrogram}
                          pitch={sound.switches.pitch}
                        />
                      </div>
                    </ScaleLayer>
                    {sound.switches.pitch && (
                      // Held at the right of the view as the track scrolls. At
                      // the left it stood on the words of a segment that starts
                      // the recording, which no scroll brings out from under it.
                      <div className="pointer-events-none sticky left-full z-[6] h-0 w-0">
                        <PitchScale lanes={sound.lanes} height={TIMELINE_HEIGHT} />
                      </div>
                    )}
                  </>
                )}

                {/* The waveform's place until it is there (WaveformPlaceholder.jsx). */}
                {isLoadingWaveform && (
                  <WaveformPlaceholder
                    waveform={mediaOps.waveform}
                    duration={duration}
                    timelineWidth={timelineWidth}
                    pixelsPerSecond={pixelsPerSecond}
                    from={drawn.from}
                    to={drawn.to}
                    laneColors={
                      channelSpeakers?.length > 1
                        ? channelSpeakers.map((speaker) => laneColor(speaker, speakers))
                        : [null]
                    }
                    onRetry={mediaOps.retryMedia}
                  />
                )}

                {/* The selection: a ring round the stretch, or round the lane of
                  the segment it is when there are lanes. */}
                {selection && (
                  <div
                    data-selection=""
                    style={{
                      position: 'absolute',
                      left: `${selection.start * pixelsPerSecond}px`,
                      width: `${Math.max(1, (selection.end - selection.start) * pixelsPerSecond)}px`,
                      top: selectionLane === null ? 0 : `${(selectionLane * 100) / laneCount}%`,
                      height: selectionLane === null ? '100%' : `${100 / laneCount}%`,
                      backgroundColor: 'hsl(var(--primary) / 0.08)',
                      // A ring outside the box, clear of the segment borders it
                      // sits on, as a focus ring stands clear of a field.
                      boxShadow: `0 0 0 1px hsl(var(--card)), 0 0 0 ${RING_OUTSET}px hsl(var(--ring))`,
                      pointerEvents: 'none',
                      zIndex: 4,
                    }}
                  />
                )}

                {/* Temporary selection highlight */}
                {tempSelection && (
                  <div
                    style={{
                      position: 'absolute',
                      left: `${tempSelection.start * pixelsPerSecond}px`,
                      width: `${(tempSelection.end - tempSelection.start) * pixelsPerSecond}px`,
                      top: 0,
                      bottom: 0,
                      backgroundColor: 'hsl(var(--primary) / 0.2)',
                      border: '1px solid hsl(var(--primary))',
                      pointerEvents: 'none',
                      zIndex: 5,
                    }}
                  />
                )}

                {/* Current time indicator */}
                <div
                  ref={needleRef}
                  data-playhead=""
                  // Placed by the clock (useTimelineOperations), never here.
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: 0,
                    bottom: 0,
                    width: '1px',
                    backgroundColor: 'hsl(var(--destructive))',
                    pointerEvents: 'none',
                    willChange: 'transform',
                    zIndex: 10,
                  }}
                />

                {/* Proposed segments from speech detection. Not data: they hold
                  no text, nothing has been written, and one becomes a real
                  segment only when it is typed into. Drawn behind the real
                  ones, outlined rather than filled, so the difference is
                  visible at a glance. Memoized so the playhead moving does not
                  re-render a long recording's worth of them. */}
                <ScaleLayer width={timelineWidth}>
                  {proposalBlocks}
                  {draggedProposal &&
                    duration > 0 &&
                    proposalBlock(draggedProposal, tempTokenBounds)}
                </ScaleLayer>

                {/* Alignment tokens */}
                {getVisibleTokens().map((token) => (
                  <SegmentBlock
                    key={stableKey(token.id)}
                    segmentId={token.id}
                    metadata={token.metadata}
                    text={sliceBody(token.begin, token.end) || ''}
                    pixelsPerSecond={pixelsPerSecond}
                    lane={lanes.get(token.id) ?? 0}
                    laneCount={laneCount}
                    speakers={speakers}
                    readOnly={readOnly}
                    resizeBounds={isResizing && resizingId === token.id ? tempTokenBounds : null}
                    touchLeft={edges.ends.has(edgeKey(token.metadata?.timeBegin ?? 0))}
                    touchRight={edges.starts.has(edgeKey(token.metadata?.timeEnd ?? 0))}
                    onResizeStart={handleResizeStart}
                    threshold={doc.confidenceThreshold}
                    contributor={doc.isContributor}
                  />
                ))}
              </div>
            </div>
            {ribbonKind && (
              <SelectionRibbon
                ref={ribbonRef}
                kind={ribbonKind}
                playing={selectionPlaying}
                onPlay={onPlaySelection}
                segmentId={readOnly ? null : selectedId}
                // By the row, as its Alt+Enter and Alt+M: what is typed in it
                // is saved first, and a split cuts it at the caret.
                onSplit={(id) =>
                  mediaOps.reshapeRow(id, 'media.split') || mediaOps.handleSplitSegment(id)
                }
                onMerge={(id) =>
                  mediaOps.reshapeRow(id, 'media.merge') || mediaOps.handleMergeSegment(id)
                }
                onRemove={mediaOps.removeRow}
                stemRef={stemRef}
                // Down to the block's top edge: the air under the ribbon, the
                // timeline's border, the ruler, and the lanes above its own.
                stemLength={
                  RIBBON_BAND -
                  RIBBON_HEIGHT +
                  1 +
                  RULER_BAND +
                  (selectionLane === null ? 0 : (selectionLane * TIMELINE_HEIGHT) / laneCount)
                }
              />
            )}
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
});
