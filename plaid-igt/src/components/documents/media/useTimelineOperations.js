import { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { clampResize, MIN_SEGMENT, toMs } from '../../../domain/alignmentTimes.js';
import { mediaVersionOf } from './serverEnvelope.js';
import { readPlaybackPosition, readTimelineView, writeTimelineView } from './timelineView.js';
import { clampProposalEdge, retimeRegion } from './proposalReshape.js';
import { proposalId } from '../../../domain/media/keptProposals.js';
import { proposalSelection } from './selectionRow.js';
import { anchorScroll, anchorTime } from './zoomAnchor.js';

// Constants
const TIMELINE_HEIGHT = 100;
// A wheel event in line mode (Firefox, some Windows mice) reports lines, not
// pixels. Roughly one text line.
const WHEEL_LINE_HEIGHT = 16;
// The pixels in one unit of a wheel event's deltas, over `box`.
const wheelScale = ({ deltaMode }, box) =>
  deltaMode === 1 ? WHEEL_LINE_HEIGHT : deltaMode === 2 ? box.clientWidth : 1;

// The caret out of whatever box held it, as a press on a part of the page that
// takes no focus moves it.
const leaveTextBox = () => {
  const el = document.activeElement;
  if (el && el !== document.body) el.blur?.();
};

// How far the zoom can go, named once: the wheel, the buttons and Fit all read
// the same bounds. Below MIN_ZOOM a segment is thinner than its own border.
// MAX_ZOOM is a millisecond a pixel, so an edge can be placed to the
// millisecond by eye, as the time boxes place it by hand.
export const MIN_ZOOM = 4;
export const MAX_ZOOM = 1000;
// What one step of the wheel multiplies or divides the zoom by, and the most
// any one wheel event does.
const WHEEL_ZOOM_STEP = 1.1;
// What a Ctrl+wheel event of `delta` pixels multiplies the zoom by. A pinch on
// a trackpad comes as such events, many a second, and Chrome reports the
// fingers' spread in each as 100 * ln(scale): a pinch zooms by that scale. A
// notch of a mouse wheel reports far more (100 or 120) and is one step.
const wheelZoom = (delta) =>
  Math.min(WHEEL_ZOOM_STEP, Math.max(1 / WHEEL_ZOOM_STEP, Math.exp(-delta / 100)));
// How long a zoom or a scroll rests before the view is kept.
const VIEW_SAVE_DELAY_MS = 400;
// How far a press may move and still be a click on the track.
const CLICK_SLOP_PX = 3;

// The drawn stretch is let grow to this many screens before it is cut back.
const DRAWN_SCREENS_MAX = 3;
// What is drawn either side of the screen, in screens: enough that a scroll
// does not reach the stretch's end before the next frame draws more.
const DRAWN_MARGIN = 0.5;

// Whether `position`, in pixels on the track, is in the scrolling box's view.
const inView = (box, position) =>
  position >= box.scrollLeft && position <= box.scrollLeft + box.clientWidth;

export const clampZoom = (px) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, px));
// The zoom a document's timeline first opens at: wide enough for a segment's
// words, whatever the recording's length.
export const OPEN_ZOOM = 100;
// Left short of the container's full width so the last segment's right edge is
// not flush against the scroll boundary.
const FIT_MARGIN = 8;

// `readOnly`: a reader's press on the track selects or seeks, and never marks
// a stretch for a new segment.
export const useTimelineOperations = (mediaOps, { readOnly = false } = {}) => {
  const doc = mediaOps.doc;
  // The element as state, not as `mediaElementRef.current`. A ref read during
  // render re-renders nothing when it fills in, so the needle loop and the
  // click target were both dead until something else happened to re-render
  // the timeline.
  const mediaElement = mediaOps.mediaElement;

  // Local timeline state
  const [isDragging, setIsDragging] = useState(false);
  const [dragStart, setDragStart] = useState(null);
  const [tempSelection, setTempSelection] = useState(null);

  // Resize state management
  const [isResizing, setIsResizing] = useState(false);
  // The segment whose edge is dragged, by id: what it is now is read from the
  // document whenever it is needed, never from an object kept since the press.
  const [resizingId, setResizingId] = useState(null);
  const [tempTokenBounds, setTempTokenBounds] = useState(null);
  // A drag or a resize draws its new extent once per animation frame, the
  // last one the pointer reached, not on every pointer move: a mouse reports
  // several moves a frame, and each one drew the timeline again.
  const [setTempSelectionInFrame, cancelTempSelection] = usePerFrame(setTempSelection);
  const [setTempTokenBoundsInFrame, cancelTempTokenBounds] = usePerFrame(setTempTokenBounds);

  // The stretch of the recording drawn, in seconds: the screen and a screen
  // either side. Segments, proposals and the waveform outside it are not on
  // the page at all (a recording with speech detection run has a thousand
  // proposals, and every one was laid out again at every zoom step). It moves
  // only when the screen leaves it, not with every pixel of a scroll.
  const [drawn, setDrawn] = useState({ from: 0, to: 0 });

  // Refs
  const timelineRef = useRef(null);
  const needleRef = useRef(null);
  const timelineContainerRef = useRef(null);
  // The scrolling box in state as well, for the one thing that has to happen
  // WHEN it arrives rather than whenever it is next read: the wheel listener
  // goes on the node itself, so the effect that adds it has to re-run then.
  const [timelineContainer, setTimelineContainer] = useState(null);
  const attachTimelineContainer = useCallback((node) => {
    timelineContainerRef.current = node;
    setTimelineContainer(node);
  }, []);
  // What takes the wheel, when the Timeline gives one: the box holding the
  // scrolling box and the ribbon's band over it, so a wheel over the band or
  // the ribbon pans and zooms as one over the track does. Else the scrolling
  // box itself.
  const [wheelArea, setWheelArea] = useState(null);
  const attachWheelArea = useCallback((node) => setWheelArea(node), []);
  // A resize in progress: the token, which edge, the bounds the last move
  // computed, and how far the edge sat from where the press landed, so the
  // edge moves by the pointer's movement rather than jumping to the pointer. In a ref because the move and the release are separate native
  // events, and the release must commit what the last move worked out rather
  // than what the handler was created with.
  const resizeRef = useRef({ id: null, handle: null, bounds: null, offset: 0 });
  // The zoom asked for and not yet drawn: `{ time, x, pixelsPerSecond }`, the
  // time to have at `x` pixels into the view, taken by a layout effect once the
  // new zoom, and so the track's width, is on the page. `follow`: whether the
  // playhead goes on being followed after it.
  const zoomAnchorRef = useRef(null);
  // The last one taken, with the scroll it came to (zoomAnchor.js).
  const lastAnchorRef = useRef(null);
  // Set by a zoom while playing: the view stays where the zoom put it until
  // the playhead next runs out of it, or playback is moved or started.
  // `{ seen }`: whether the playhead has been in the view since.
  const heldRef = useRef(null);

  // Zoom and timeline calculations
  const timelineWidth = mediaOps.duration * mediaOps.pixelsPerSecond;

  const handlePixelsPerSecondChange = useCallback(
    (newPixelsPerSecond) => {
      mediaOps.setPixelsPerSecond(newPixelsPerSecond);
    },
    [mediaOps],
  );

  // The zoom buttons, anchored the way ctrl+wheel is anchored on the pointer:
  // on the playhead when it is on screen, since clicking a segment moves
  // playback to it and that is the segment the person is looking at, else on
  // the middle of the view. Without an anchor the scroll offset stayed put in
  // pixels and the segment being worked on slid off the screen.
  const zoomTo = useCallback(
    (newPixelsPerSecond) => {
      const container = timelineContainerRef.current;
      const old = mediaOps.pixelsPerSecond;
      if (container && old > 0) {
        const width = container.clientWidth;
        const needleX = mediaOps.clock.get() * old - container.scrollLeft;
        const anchorX = needleX >= 0 && needleX <= width ? needleX : width / 2;
        zoomAnchorRef.current = {
          time: (container.scrollLeft + anchorX) / old,
          x: anchorX,
          pixelsPerSecond: newPixelsPerSecond,
        };
      }
      handlePixelsPerSecondChange(newPixelsPerSecond);
    },
    [mediaOps.pixelsPerSecond, mediaOps.clock, handlePixelsPerSecondChange],
  );

  // The whole recording across the lane, the way ELAN and Praat fit a file to
  // the window when they open one. Without it the zoom was a fixed 25 px/s
  // whatever the recording: a 16-second file sat in the left quarter with its
  // segment text clipped mid-word, and a 40-minute interview was a 60,000-pixel
  // lane to wheel across. Returns the zoom it chose, or null when there is
  // nothing to measure yet.
  const fitToWidth = useCallback(() => {
    const container = timelineContainerRef.current;
    const duration = mediaOps.duration;
    if (!container || !duration) return null;
    // A little short of the full width so the last segment's right edge is not
    // flush against the scroll boundary.
    const width = container.clientWidth - FIT_MARGIN;
    if (width <= 0) return null;
    const next = clampZoom(width / duration);
    zoomAnchorRef.current = { time: 0, x: 0, pixelsPerSecond: next, follow: true };
    handlePixelsPerSecondChange(next);
    return next;
  }, [mediaOps.duration, handlePixelsPerSecondChange]);

  // The view the timeline opens on: where this document's was left, else
  // OPEN_ZOOM with playback a quarter of the way in (Fit is a button).
  // Returns the zoom it chose, or null when there is nothing to measure yet.
  const openView = useCallback(() => {
    const container = timelineContainerRef.current;
    const duration = mediaOps.duration;
    if (!container || !duration) return null;
    const id = mediaOps.document?.id ?? null;
    const view = readTimelineView(id);
    if (!view && !(container.clientWidth > 0)) return null;
    const chosen = clampZoom(view ? view.pixelsPerSecond : OPEN_ZOOM);
    // A position kept past the end (a shorter recording since) is ignored, as
    // the player ignores it (REV N4).
    const kept = readPlaybackPosition(id, mediaVersionOf(mediaOps.document?.mediaUrl));
    const playback = kept != null && kept < duration ? kept : (mediaOps.clock.get() ?? 0);
    const left = Math.max(
      0,
      Math.min(view ? view.left : playback - (container.clientWidth * 0.25) / chosen, duration),
    );
    if (chosen === mediaOps.pixelsPerSecond) {
      // The zoom is already this one, so nothing re-renders to put the
      // scroll back: put it back here.
      container.scrollLeft = left * chosen;
    } else {
      zoomAnchorRef.current = { time: left, x: 0, pixelsPerSecond: chosen, follow: true };
      handlePixelsPerSecondChange(chosen);
    }
    openedRef.current = true;
    return chosen;
  }, [
    mediaOps.duration,
    mediaOps.document?.id,
    mediaOps.document?.mediaUrl,
    mediaOps.pixelsPerSecond,
    mediaOps.clock,
    handlePixelsPerSecondChange,
  ]);

  // Bring the drawn stretch back over the screen when the screen has left it,
  // or when it has grown to many screens (a zoom in), which would put back on
  // the page what windowing keeps off it.
  const durationRef = useRef(0);
  durationRef.current = mediaOps.duration;
  const pixelsPerSecondRef = useRef(mediaOps.pixelsPerSecond);
  pixelsPerSecondRef.current = mediaOps.pixelsPerSecond;
  const updateDrawn = useCallback(() => {
    const container = timelineContainerRef.current;
    const duration = durationRef.current;
    const pps = pixelsPerSecondRef.current;
    if (!container || !duration || !(pps > 0)) return;
    const from = container.scrollLeft / pps;
    const span = Math.max(1, container.clientWidth) / pps;
    const to = Math.min(duration, from + span);
    setDrawn((d) => {
      const covered = d.from <= from && Math.min(d.to, duration) >= to;
      if (covered && d.to - d.from <= span * DRAWN_SCREENS_MAX) return d;
      const margin = span * DRAWN_MARGIN;
      return { from: Math.max(0, from - margin), to: Math.min(duration, to + margin) };
    });
  }, []);
  useLayoutEffect(updateDrawn, [updateDrawn, mediaOps.duration, mediaOps.pixelsPerSecond]);

  // This document's view (zoom, and the time at the left edge) is kept as it
  // changes, for the next time the tab opens on it (timelineView.js). Not
  // before the view it opened on has been put back: the first frame, fitted
  // or at 0, would otherwise be kept over the one being restored.
  const documentId = mediaOps.document?.id ?? null;
  const openedRef = useRef(false);
  const saveTimerRef = useRef(null);
  const saveView = useCallback(() => {
    const container = timelineContainerRef.current;
    const pps = pixelsPerSecondRef.current;
    if (!openedRef.current || !container || !(pps > 0) || !durationRef.current) return;
    writeTimelineView(documentId, { pixelsPerSecond: pps, left: container.scrollLeft / pps });
  }, [documentId]);
  const scheduleSave = useCallback(() => {
    clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(saveView, VIEW_SAVE_DELAY_MS);
  }, [saveView]);
  // Leaving the tab keeps what was there at that moment. A layout effect, whose
  // cleanup runs while the scrolling box is still there to be read.
  useLayoutEffect(
    () => () => {
      if (saveTimerRef.current === null) return;
      clearTimeout(saveTimerRef.current);
      saveView();
    },
    [saveView],
  );
  useEffect(() => {
    if (openedRef.current) scheduleSave();
  }, [mediaOps.pixelsPerSecond, scheduleSave]);
  const handleTimelineScroll = useCallback(() => {
    updateDrawn();
    scheduleSave();
  }, [updateDrawn, scheduleSave]);

  // A segment's or a proposal's box brought into view, by one fixed rule, when
  // its row is entered (TranscriptList, useMediaOperations): while playback
  // rests and the box is not wholly in view, the view moves so the box's start
  // sits a quarter of the way in, as a seek while paused brings the playhead.
  // A box wider than the view shows its start. While playing, the playhead is
  // followed instead, and this does nothing. Neither playback nor the zoom
  // moves, and the view is kept as a scroll by hand is (handleTimelineScroll).
  const { playingNow } = mediaOps;
  const revealRange = useCallback(
    (range) => {
      const box = timelineContainerRef.current;
      const pps = pixelsPerSecondRef.current;
      if (!range || !openedRef.current || !box || !(pps > 0)) return;
      if (playingNow?.()) return;
      const width = box.clientWidth;
      const from = range.start * pps;
      const to = range.end * pps;
      // A pixel's grace, for a view whose scroll is fractional.
      if (from >= box.scrollLeft - 1 && to <= box.scrollLeft + width + 1) return;
      box.scrollLeft = Math.max(0, from - width * 0.25);
    },
    [playingNow],
  );
  useEffect(() => {
    const container = timelineContainer;
    if (!container || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(updateDrawn);
    observer.observe(container);
    return () => observer.disconnect();
  }, [timelineContainer, updateDrawn]);

  // The segments in the drawn stretch.
  const getVisibleTokens = useCallback(
    () =>
      (doc.alignmentTokens || []).filter((token) => {
        const tokenStart = token.metadata?.timeBegin || 0;
        const tokenEnd = token.metadata?.timeEnd || token.metadata?.timeBegin || 1;
        return tokenEnd >= drawn.from && tokenStart <= drawn.to;
      }),
    [drawn, doc.alignmentTokens],
  );

  const getTimeFromPosition = useCallback(
    (clientX) => {
      if (!timelineRef.current) return 0;
      const rect = timelineRef.current.getBoundingClientRect();
      const clickX = clientX - rect.left;
      const timeAtClick = clickX / mediaOps.pixelsPerSecond;
      // No length yet (the metadata is still on its way) is not a recording
      // 0 s long: pinned to 0 s, a press made before the length arrived and
      // released after it read as a drag from the start.
      const end = mediaOps.duration > 0 ? mediaOps.duration : Infinity;
      return Math.max(0, Math.min(end, timeAtClick));
    },
    [mediaOps.pixelsPerSecond, mediaOps.duration],
  );

  // Helper function to auto-scroll timeline to show current position
  const autoScrollToTime = useCallback(
    (time) => {
      if (timelineContainerRef.current && mediaOps.pixelsPerSecond > 0) {
        const position = time * mediaOps.pixelsPerSecond;
        const containerWidth = timelineContainerRef.current.clientWidth;
        const scrollLeft = position - containerWidth / 2; // Center the position
        timelineContainerRef.current.scrollLeft = Math.max(0, scrollLeft);
      }
    },
    [mediaOps.pixelsPerSecond],
  );

  // A click on the track, not on a segment or a proposal: playback moves
  // there, and leaves running or paused as it was (a transcriber scrubbing
  // back to re-hear a stretch wants it to keep going). Not before the element
  // has read the file: the load would put the playhead back to 0, with the
  // needle left where the click put it. A click outside a dragged stretch lets
  // it go, so the new-segment row goes back to making one up to playback.
  const handleTimelineClick = useCallback(
    (time) => {
      if (!mediaElement || !mediaOps.moveTo(time)) return;
      mediaOps.setPlayingSelection(null);
      const sel = mediaOps.selection;
      if (sel?.free && (time < sel.start || time > sel.end)) mediaOps.setSelection(null);
    },
    [mediaElement, mediaOps],
  );

  // A stretch dragged out on the track is selected, and that is all a drag
  // does: the new-segment row under the transcript takes it (`free`), and
  // nothing is stored until the row is saved.
  const handleSelectionCreate = useCallback(
    (startTime, endTime) => {
      mediaOps.setSelection({ start: startTime, end: endTime, free: true });
    },
    [mediaOps],
  );

  // A click on a segment or a proposal on the track: its id, and where on it
  // the click was.
  const handleBlockClick = useCallback(
    (id, time) => {
      mediaOps.selectBlock?.(id, time);
    },
    [mediaOps],
  );

  // Mouse event handlers for timeline
  const handleMouseDown = useCallback(
    (event) => {
      if (event.button !== 0) return; // Only left mouse button
      if (isResizing) return; // Don't start new drag while resizing
      // A drag selects no text of the page (REV N3: in a History version,
      // with no New segment row to take the caret, it selected the page's
      // text). The caret still leaves the row it was in, as a press on the
      // track would take it, so a single key acts on the block, not the row.
      event.preventDefault();
      leaveTextBox();

      setIsDragging(true);
      setDragStart(getTimeFromPosition(event.clientX));
      setTempSelection(null);
    },
    [isResizing, getTimeFromPosition],
  );

  // An edge of a segment or of a proposal pressed. A proposal's is kept with
  // the proposals (`vad.reshape`), and it stays a proposal.
  const proposalOf = useCallback(
    (id) => (mediaOps.vad?.proposals || []).find((p) => p.id === id) ?? null,
    [mediaOps.vad?.proposals],
  );
  const handleResizeStart = useCallback(
    (event, id, handle) => {
      event.stopPropagation();
      event.preventDefault();
      leaveTextBox();
      const token = (doc.alignmentTokens || []).find((tok) => tok.id === id);
      const proposal = token ? null : proposalOf(id);
      if (!token && !proposal) return;

      const bounds = token
        ? { start: token.metadata?.timeBegin || 0, end: token.metadata?.timeEnd || 0 }
        : { start: proposal.timeBegin, end: proposal.timeEnd };
      const edge = handle === 'left' ? bounds.start : bounds.end;
      const at = getTimeFromPosition(event.clientX);
      const offset = edge - at;
      // `from`: the bounds as pressed, which say whether the pointer moved the
      // edge and whether the segment changed under the drag.
      resizeRef.current = { id, handle, bounds, from: bounds, offset, proposal: !!proposal, at };
      setIsResizing(true);
      setResizingId(id);
      setTempTokenBounds(bounds);
    },
    [getTimeFromPosition, doc, proposalOf],
  );

  const handleResizeMove = useCallback(
    (event) => {
      const { id, handle, bounds, offset, proposal } = resizeRef.current;
      if (!id || !bounds) return;

      const currentTime = getTimeFromPosition(event.clientX) + offset;

      // An edge stops at the recording's ends, 0.1 s short of the segment's
      // other edge, and at any segment it may not overlap (alignmentTimes).
      // A proposal's stops at the next proposal instead.
      const clamped = proposal
        ? clampProposalEdge(mediaOps.vad?.proposals || [], id, handle, currentTime, {
            duration: mediaOps.duration,
            segments: doc.alignmentTokens || [],
          })
        : clampResize(doc.alignmentTokens || [], id, handle, currentTime, {
            duration: mediaOps.duration,
          });
      const next =
        handle === 'left'
          ? { start: clamped, end: bounds.end }
          : handle === 'right'
            ? { start: bounds.start, end: clamped }
            : bounds;

      resizeRef.current = { ...resizeRef.current, bounds: next };
      setTempTokenBoundsInFrame(next);
    },
    [getTimeFromPosition, mediaOps.duration, mediaOps.vad, doc, setTempTokenBoundsInFrame],
  );

  const handleResizeEnd = useCallback(() => {
    const { id, bounds, from, proposal: isProposal, at } = resizeRef.current;
    if (!id || !bounds) return;
    // Taken out of the ref before the write, so a second release during it is
    // a no-op rather than a second write of the same bounds.
    resizeRef.current = { id: null, handle: null, bounds: null, offset: 0 };
    // A click on the grip with no move writes nothing, and nor does a release
    // over a segment deleted meanwhile.
    const token = isProposal ? null : (doc.alignmentTokens || []).find((tok) => tok.id === id);
    const proposal = isProposal ? proposalOf(id) : null;
    const was = token
      ? { start: token.metadata?.timeBegin, end: token.metadata?.timeEnd }
      : proposal && { start: proposal.timeBegin, end: proposal.timeEnd };
    const same = (a, b) => Math.abs(a - (b || 0)) < 0.0005;
    const sameBounds = (a, b) => same(a.start, b.start) && same(a.end, b.end);
    // Moved by the pointer: the dragged bounds against the bounds as pressed,
    // never against the document, which may have changed meanwhile.
    const moved = !sameBounds(bounds, from);

    try {
      if (!was) return;
      // A press on a grip that moved nothing is a click on its block, which
      // the grip, half over the block, half beside it, took. It writes nothing.
      if (!moved) {
        mediaOps.selectBlock?.(id, Math.min(was.end, Math.max(was.start, at)));
        return;
      }
      // The segment changed under the drag (someone else's edit, read in while
      // the edge was held): the drag is dropped, and the block shows the
      // document's bounds.
      if (!sameBounds(was, from)) return;
      if (proposal) {
        // To the millisecond, as a kept proposal is. Still a proposal, and
        // still selected when it was.
        const times = { timeBegin: toMs(bounds.start), timeEnd: toMs(bounds.end) };
        // Its id is its times, so the selection and its play follow it to the new one.
        const retimed = { ...proposal, ...times };
        const now = proposalId(retimed);
        mediaOps.setSelection((sel) =>
          sel?.kind === 'proposal' && sel.id === id
            ? proposalSelection({ ...retimed, id: now })
            : sel,
        );
        mediaOps.playedAs(id, now);
        mediaOps.vad.reshape((regions) => retimeRegion(regions, id, times), 'retime');
        return;
      }
      // A selected segment stays selected at its new times, by its id.
      // The new times show at once, and a refusal reloads the document and
      // says why. Not waited for: until the server answers, the drag would
      // go on holding the timeline's presses and Esc, and its end would cut
      // short the drag of another edge.
      doc.updateAlignmentBounds(id, {
        timeBegin: bounds.start,
        timeEnd: bounds.end,
      });
    } finally {
      // Reset resize state
      setIsResizing(false);
      setResizingId(null);
      cancelTempTokenBounds();
      setTempTokenBounds(null);
    }
  }, [doc, mediaOps, proposalOf, cancelTempTokenBounds]);

  // The stretch the drag from `dragStart` has marked at `time`: exactly the
  // stretch dragged, from anywhere on the track or the ruler, straight over
  // any segment or proposal in it (Luke 2026-12-12). The save checks it, and
  // gives placeholder speakers where needed (placeholderSpeakers.js). Only a
  // dragged edge stops at a neighbour (clampResize).
  const dragRange = useCallback(
    (time) => ({ start: Math.min(dragStart, time), end: Math.max(dragStart, time) }),
    [dragStart],
  );

  const handleMouseMove = useCallback(
    (event) => {
      if (isResizing) {
        handleResizeMove(event);
        return;
      }

      // A reader's press is a click wherever it is released: no stretch to make.
      if (!isDragging || readOnly) return;

      // Create temporary selection for visual feedback
      setTempSelectionInFrame(dragRange(getTimeFromPosition(event.clientX)));
    },
    [
      isResizing,
      isDragging,
      readOnly,
      getTimeFromPosition,
      dragRange,
      handleResizeMove,
      setTempSelectionInFrame,
    ],
  );

  const handleMouseUp = useCallback(
    (event) => {
      // During resize, the global event handler handles mouseup to avoid double calls
      if (isResizing) {
        return;
      }

      if (!isDragging) return;

      const { start, end } = dragRange(getTimeFromPosition(event.clientX));

      setIsDragging(false);
      cancelTempSelection();
      setTempSelection(null);

      // A press that hardly moved is a click: on a segment or a proposal it
      // selects that, and elsewhere it seeks. Measured in pixels, since a
      // tenth of a second is a hundred of them at the closest zoom. Decided
      // here, on the release, and not by the blocks' own click, which the
      // browser also sends at the end of a drag made over one.
      const slop = Math.max(MIN_SEGMENT, CLICK_SLOP_PX / mediaOps.pixelsPerSecond);
      if (readOnly || Math.abs(end - start) < slop) {
        const block = event.target?.closest?.('[data-segment-block], [data-vad-proposal]');
        const id = block?.dataset.segmentBlock ?? block?.dataset.vadProposal;
        if (id) handleBlockClick(id, start);
        else handleTimelineClick(start);
      } else {
        handleSelectionCreate(start, end);
      }

      setDragStart(null);
    },
    [
      isResizing,
      isDragging,
      getTimeFromPosition,
      dragRange,
      readOnly,
      handleTimelineClick,
      handleBlockClick,
      handleSelectionCreate,
      mediaOps.pixelsPerSecond,
      cancelTempSelection,
    ],
  );

  // Global mouse event listeners for resize
  useEffect(() => {
    if (!isResizing) return;

    const handleGlobalMouseMove = (event) => {
      handleResizeMove(event);
    };

    const handleGlobalMouseUp = () => {
      handleResizeEnd();
    };

    // Esc mid-drag puts the edge back and writes nothing (REV N5). Caught
    // before the tab's own Esc, which would clear the selection too.
    const handleEscape = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      resizeRef.current = { id: null, handle: null, bounds: null, offset: 0 };
      setIsResizing(false);
      setResizingId(null);
      cancelTempTokenBounds();
      setTempTokenBounds(null);
    };

    // Add global listeners
    document.addEventListener('mousemove', handleGlobalMouseMove);
    document.addEventListener('mouseup', handleGlobalMouseUp);
    document.addEventListener('keydown', handleEscape, true);

    // Cleanup
    return () => {
      document.removeEventListener('mousemove', handleGlobalMouseMove);
      document.removeEventListener('mouseup', handleGlobalMouseUp);
      document.removeEventListener('keydown', handleEscape, true);
    };
  }, [isResizing, handleResizeMove, handleResizeEnd, cancelTempTokenBounds]);

  // Handle wheel events with proper passive listener setup. Keyed on the
  // scrolling box itself, so a box that mounts after this hook first runs gets
  // the listener when it arrives.
  useEffect(() => {
    const container = timelineContainer;
    if (!container) return;
    const area = wheelArea ?? container;

    const handleWheel = (event) => {
      const zoom = event.ctrlKey || event.metaKey;
      // With nothing to pan (the whole recording fits), a plain wheel is the
      // page's (B5).
      if (!zoom && container.scrollWidth <= container.clientWidth) return;
      event.preventDefault();

      if (zoom) {
        // Ctrl+scroll, or a pinch on a trackpad: a step in or out about the
        // pointer. A wheel that turned sideways only is neither.
        if (!event.deltaY) return;
        // The zoom drawn, which the scroll is in, and the one already asked
        // for, which this step goes on from: a trackpad sends steps faster
        // than they are drawn. Both from refs, since this handler is put on
        // again only some time after a zoom is drawn, and a step in between
        // read the new scroll with the old zoom and the view jumped.
        const drawnAt = pixelsPerSecondRef.current;
        const from = zoomAnchorRef.current?.pixelsPerSecond ?? drawnAt;
        const next = clampZoom(from * wheelZoom(event.deltaY * wheelScale(event, container)));
        if (next === from) return;
        const rect = container.getBoundingClientRect();
        const x = Math.min(
          container.clientWidth,
          Math.max(0, event.clientX - rect.left - container.clientLeft),
        );
        const view = { scrollLeft: container.scrollLeft, pixelsPerSecond: drawnAt };
        const time = anchorTime(view, x, lastAnchorRef.current);
        // Back at the zoom drawn, there is nothing to draw.
        zoomAnchorRef.current = next === drawnAt ? null : { time, x, pixelsPerSecond: next };
        handlePixelsPerSecondChange(next);
      } else {
        // Pan left/right by the distance the gesture reports.
        //
        // A trackpad swipe carries BOTH axes and a mouse wheel only deltaY, so
        // whichever is larger is the one the hand meant. Reading deltaY alone
        // through `deltaY > 0 ? +50 : -50` made every horizontal swipe on a
        // Mac, where deltaY is then 0, take the negative branch: the timeline
        // crawled to 0:00 whichever way the fingers went.
        const raw = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
        container.scrollLeft += raw * wheelScale(event, container);
      }
    };

    area.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      area.removeEventListener('wheel', handleWheel);
    };
  }, [timelineContainer, wheelArea, handlePixelsPerSecondChange]);

  const isPlayingRef = useRef(mediaOps.isPlaying);
  isPlayingRef.current = mediaOps.isPlaying;

  // The scroll of a zoom, once the zoom is on the page. Past either end of the
  // recording it stops at the end, and the next step starts from there.
  useLayoutEffect(() => {
    const anchor = zoomAnchorRef.current;
    if (!anchor) return;
    zoomAnchorRef.current = null;
    const container = timelineContainerRef.current;
    if (!container) return;
    const { time, x } = anchor;
    const pps = mediaOps.pixelsPerSecond;
    const wanted = anchorScroll(time, x, pps);
    container.scrollLeft = wanted;
    const { scrollLeft } = container;
    lastAnchorRef.current =
      Math.abs(scrollLeft - wanted) < 1 ? { time, x, scrollLeft, pixelsPerSecond: pps } : null;
    heldRef.current =
      isPlayingRef.current && !anchor.follow
        ? { seen: inView(container, mediaOps.clock.get() * pps) }
        : null;
    updateDrawn();
  }, [mediaOps.pixelsPerSecond, mediaOps.clock, updateDrawn]);

  // The needle follows the clock, every frame while playing, without a
  // render. It moves by a transform on a layer of its own, so a frame of
  // playback repaints nothing under it: moved by `left`, it had the timeline
  // repainted every frame, a thousand dashed proposal outlines included. React
  // never sets its position, since a render with the tab's
  // few-times-a-second time would pull it back.
  const { clock } = mediaOps;
  useLayoutEffect(() => {
    const place = (time, seeked = true) => {
      const needle = needleRef.current;
      const duration = durationRef.current;
      if (!needle || !duration) return;
      // On a whole device pixel: a 1 px line across two reads dark, not red.
      const dpr = window.devicePixelRatio || 1;
      const x = Math.round(Math.min(time, duration) * pixelsPerSecondRef.current * dpr) / dpr;
      needle.style.transform = `translateX(${x}px)`;
      // While playing, keep the needle on screen, a tenth of the width in
      // from the edge it is heading for. A seek that lands off screen while
      // paused brings it a quarter of the way in, as the transcript brings
      // its row.
      const box = timelineContainerRef.current;
      if (!box || !seeked) return;
      const position = time * pixelsPerSecondRef.current;
      const width = box.clientWidth;
      const held = heldRef.current;
      if (held) {
        const seen = inView(box, position);
        if (seen || !held.seen) {
          held.seen = seen;
          return;
        }
        heldRef.current = null;
      }
      if (!isPlayingRef.current) {
        if (!inView(box, position)) {
          box.scrollLeft = Math.max(0, position - width * 0.25);
        }
        return;
      }
      const padding = width * 0.1;
      if (position < box.scrollLeft + padding) box.scrollLeft = Math.max(0, position - padding);
      else if (position > box.scrollLeft + width - padding)
        box.scrollLeft = position - width + padding;
    };
    // Drawn where the clock is, leaving the view the timeline opened on.
    place(clock.get(), false);
    const unsubscribe = clock.subscribe((time) => place(time));
    // Playback moved: the playhead is followed again.
    const moved = () => {
      if (!heldRef.current) return;
      heldRef.current = null;
      place(mediaElement.currentTime);
    };
    mediaElement?.addEventListener('seeked', moved);
    return () => {
      unsubscribe();
      mediaElement?.removeEventListener('seeked', moved);
    };
  }, [clock, mediaElement, mediaOps.duration, mediaOps.pixelsPerSecond]);
  // Or started.
  useLayoutEffect(() => {
    if (mediaOps.isPlaying) heldRef.current = null;
  }, [mediaOps.isPlaying]);

  // The waveform's envelope: the recording decoded once, by the media hook,
  // which also reads the channel count off it.
  const waveform = mediaOps.waveform ?? { envelope: null, envelopes: null, loading: false };

  return {
    // State
    isDragging,
    tempSelection,
    waveformEnvelope: waveform.envelope,
    waveformEnvelopes: waveform.envelopes,
    isLoadingWaveform: waveform.loading,
    drawn,
    isResizing,
    resizingId,
    tempTokenBounds,
    timelineWidth,

    // Calculations
    getVisibleTokens,
    getTimeFromPosition,
    autoScrollToTime,
    revealRange,

    // Event handlers
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
    handleResizeStart,
    handlePixelsPerSecondChange,
    zoomTo,
    fitToWidth,
    handleTimelineClick,
    handleSelectionCreate,

    // Refs. The scrolling box goes out as its ref CALLBACK: what it is wired
    // to has to re-render the hook, and a ref object never does.
    timelineRef,
    needleRef,
    attachTimelineContainer,
    attachWheelArea,
    timelineContainerRef,
    timelineContainer,

    // State setters for external use
    handleTimelineScroll,
    openView,

    // Constants
    TIMELINE_HEIGHT,
  };
};

// A state setter that sets at the next animation frame, the last value asked
// for before it, and a cancel for a value that must not land (the drag or
// resize has ended and cleared it).
function usePerFrame(set) {
  const frame = useRef(0);
  const latest = useRef(null);
  const cancel = useCallback(() => {
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = 0;
  }, []);
  const schedule = useCallback(
    (value) => {
      latest.current = value;
      if (frame.current) return;
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        set(latest.current);
      });
    },
    [set],
  );
  useEffect(() => cancel, [cancel]);
  return [schedule, cancel];
}
