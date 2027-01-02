import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Check, ChevronLeft, ChevronRight, Pause, Play, ZoomIn, ZoomOut } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@ui/components/ui/tooltip';
import { settledId } from '@ui/domain/pendingIds.js';
import { useDetailParam } from '@ui/hooks/useDetailParam.js';
import { isEnter } from '@ui/lib/chords.js';
import { t, tx } from '@ui/lib/i18n.js';
import { cn } from '@ui/lib/utils';
import { formatTime } from '@/domain/media/formatTime.js';
import { keys } from '@/lib/keymap.js';
import { layoutWords, moveEdge, segmentWork } from '../../../../domain/alignRow.js';
import { wordTimeProblem } from '../../../../domain/mutations/wordTiming.js';
import { placedTiming } from '../../../../domain/wordTimes.js';
import { speakerHue } from '../../../../domain/speakerHue.js';
import { useDocumentCtx } from '../../contexts/DocumentContext.jsx';
import { ariaKeys } from '../ariaKeys.js';
import { CLICK_SLOP_PX, leaveTextBox, useDragListeners } from '../edgeDrag.js';
import { segmentMark } from '../segmentMark.js';
import { SoundSwitches } from '../SoundSwitches.jsx';
import { soundRefusal } from '../useSoundView.js';
import { readAlignSegment, writeAlignSegment } from '../timelineView.js';
import { isActivatable, isTextTarget } from '../useMediaOperations.js';
import { AlignRow } from './AlignRow.jsx';
import { ALIGN_SOUND_MIN_ZOOM, AlignScale, AlignSound } from './AlignSound.jsx';
import { useAlignAxis } from './useAlignAxis.js';

// What a press of a nudge key moves an edge by, in seconds.
const NUDGE = 0.01;
const NUDGES = {
  'align.startEarlier': ['begin', -NUDGE],
  'align.startLater': ['begin', NUDGE],
  'align.endEarlier': ['end', -NUDGE],
  'align.endLater': ['end', NUDGE],
};
const ROW_HEIGHT = 44;
const HALF = 0.5;

const sameId = (a, b) => a != null && b != null && settledId(a) === settledId(b);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The Align view of the Media tab: one segment across the width, its sound,
 * and under it rows of what is timed in it, each block at its time. Which
 * segment is in the address. Transcript | Align is the tab's own switch
 * (DocumentMedia).
 */
export function AlignView({ mediaOps, sound, readOnly }) {
  const { doc } = useDocumentCtx();
  const segments = doc.alignSegments;
  const [param, setParam, hrefFor] = useDetailParam('segment');
  const { pathname } = useLocation();

  // With none named, or one that is gone: the one selected in the transcript,
  // else the one shown here last, else the first.
  const wanted = [param, mediaOps.selection?.id, readAlignSegment(doc.id)];
  const index = Math.max(
    0,
    wanted.map((id) => segments.findIndex((s) => sameId(s.id, id))).find((i) => i >= 0) ?? 0,
  );
  const entry = segments[index] ?? null;
  const shownId = entry?.id ?? null;
  React.useEffect(() => {
    if (shownId && !sameId(param, shownId)) setParam(settledId(shownId), { replace: true });
  }, [param, shownId, setParam]);
  const { setSelection } = mediaOps;
  const timeBegin = entry?.segment.timeBegin;
  const timeEnd = entry?.segment.timeEnd;
  React.useEffect(() => {
    if (!shownId) return;
    writeAlignSegment(doc.id, settledId(shownId));
    // So that Transcript is at the same segment.
    setSelection({ start: timeBegin, end: timeEnd, kind: 'segment', id: shownId });
  }, [doc.id, shownId, timeBegin, timeEnd, setSelection]);

  if (!entry) {
    return (
      <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
        {t('No segments.')}
      </p>
    );
  }
  return (
    <AlignSegment
      {...{ mediaOps, sound, readOnly, doc, segments, index, entry, hrefFor }}
      documentPath={pathname}
      onShow={(id) => setParam(settledId(id))}
    />
  );
}

function AlignSegment({
  mediaOps,
  sound,
  readOnly,
  doc,
  segments,
  index,
  entry,
  hrefFor,
  documentPath,
  onShow,
}) {
  const { segment, speaker, words } = entry;
  const { isPlaying, playingSelection, playbackRate } = mediaOps;
  const reviewable = doc.writer.reviewable;

  // The word chosen, which goes with its segment.
  const [choice, setChoice] = React.useState({ segmentId: null, wordId: null });
  const chosen = sameId(choice.segmentId, entry.id)
    ? (words.find((w) => sameId(w.id, choice.wordId))?.id ?? null)
    : null;
  // Whether this segment was just refused as checked, which says why louder.
  const [refusedId, setRefusedId] = React.useState(null);

  // An edge on its way, from the mouse or a held key: `{ segmentId, wordId,
  // side, changes, was }`, `changes` what moveEdge places and `was` the times
  // it was worked out on. Nothing is stored until it is let go.
  const [edit, setEdit] = React.useState(null);
  const standing = React.useMemo(() => layoutWords(words, segment), [words, segment]);
  const live = edit && sameId(edit.segmentId, entry.id) ? edit : null;
  const blocks = React.useMemo(() => {
    if (!live?.changes.length) return standing;
    const moved = new Map(live.changes.map((c) => [c.index, c]));
    return layoutWords(
      words.map((word, i) => {
        const place = moved.get(i);
        if (!place) return word;
        const { begin, end } = place;
        const timing = placedTiming(
          standing[i].timing,
          { begin, end, text: word.text },
          doc.writer,
        );
        return { ...word, metadata: { ...word.metadata, timing } };
      }),
      segment,
    );
  }, [live, standing, words, segment, doc.writer]);
  const work = React.useMemo(() => segmentWork(standing, reviewable), [standing, reviewable]);

  const axis = useAlignAxis({
    id: entry.id,
    timeBegin: segment.timeBegin,
    timeEnd: segment.timeEnd,
    duration: mediaOps.duration,
    clock: mediaOps.clock,
    playing: isPlaying,
  });
  const { from, pixelsPerSecond, reveal } = axis;
  const x = (time) => (time - from) * pixelsPerSecond;

  // The height left for the sound, up to one that is still easy to take in.
  const [height, setHeight] = React.useState(0);
  const attachRoom = React.useCallback((el) => {
    if (!el) return undefined;
    const measure = () => setHeight(Math.min(640, Math.max(120, el.clientHeight)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // What the handlers read, as of the last render.
  const now = React.useRef({});
  now.current = { entry, standing, chosen, work, edit, x, pixelsPerSecond, index };

  const play = (block) => mediaOps.playRange({ start: block.begin, end: block.end });
  // A time nobody trusts is not played.
  const playable = (block) => block.state === 'firm' || (block.state === 'guess' && !block.cramped);
  const choose = (wordId) => setChoice({ segmentId: now.current.entry.id, wordId });
  const pressWord = (wordId) => {
    const block = now.current.standing.find((b) => b.id === wordId);
    if (!block) return;
    choose(wordId);
    if (playable(block)) play(block);
  };

  // ----- moving an edge -----
  // What an edit was made on, to drop it when somebody changed that since:
  // the segment's times, and each word's letters and time.
  const madeOn = (changes) => [
    now.current.entry.segment.timeBegin,
    now.current.entry.segment.timeEnd,
    changes.map(({ index: i }) => {
      const word = now.current.entry.words[i];
      return word ? [settledId(word.id), word.text, word.metadata?.timing ?? null] : null;
    }),
  ];
  const moveTo = (wordId, side, time, alone) => {
    const at = now.current.standing.findIndex((b) => b.id === wordId);
    const changes = moveEdge(now.current.standing, now.current.entry.segment, {
      index: at,
      side,
      time,
      alone,
    });
    const next = {
      segmentId: now.current.entry.id,
      wordId,
      side,
      changes,
      was: madeOn(changes),
    };
    now.current.edit = next;
    setEdit(next);
  };
  const letGo = () => {
    now.current.edit = null;
    setEdit(null);
  };
  const store = () => {
    const done = now.current.edit;
    if (!done) return;
    letGo();
    if (!done.changes.length || !sameId(done.segmentId, now.current.entry.id)) return;
    if (!same(done.was, madeOn(done.changes))) return;
    doc.placeWordTimes(
      done.segmentId,
      done.changes.map(({ index: i, begin, end }) => ({
        id: now.current.entry.words[i].id,
        begin,
        end,
      })),
    );
  };

  // The mouse's hold on an edge, null once it is let go.
  const dragRef = React.useRef(null);
  const [dragging, setDragging] = React.useState(false);
  const startDrag = (e, wordId, side) => {
    e.preventDefault();
    e.stopPropagation();
    leaveTextBox();
    store();
    const block = now.current.standing.find((b) => b.id === wordId);
    dragRef.current = { wordId, side, edge: block[side], x: e.clientX, moved: false };
    choose(wordId);
    setDragging(true);
  };
  const drag = {
    onMove: (e) => {
      const held = dragRef.current;
      const by = e.clientX - held.x;
      if (!held.moved && Math.abs(by) < CLICK_SLOP_PX) return;
      held.moved = true;
      moveTo(held.wordId, held.side, held.edge + by / now.current.pixelsPerSecond, e.shiftKey);
    },
    onEnd: () => {
      const held = dragRef.current;
      dragRef.current = null;
      setDragging(false);
      // A press on the grip that did not move is a click on the word.
      if (held.moved) store();
      else pressWord(held.wordId);
    },
    onCancel: () => {
      dragRef.current = null;
      setDragging(false);
      letGo();
    },
  };
  const dragNow = React.useRef(drag);
  dragNow.current = drag;
  const listeners = React.useMemo(
    () => ({
      onMove: (e) => dragNow.current.onMove(e),
      onEnd: (e) => dragNow.current.onEnd(e),
      onCancel: () => dragNow.current.onCancel(),
    }),
    [],
  );
  useDragListeners(dragging, listeners);

  // ----- what is done with a word or the segment -----
  const block = blocks.find((b) => b.id === chosen) ?? null;
  const place = ({ id, begin, end }) => doc.placeWordTimes(entry.id, [{ id, begin, end }]);

  const accept = () => {
    const { work: left, standing: all, entry: shown } = now.current;
    if (left.loose) {
      const first = all.find((b) => b.state !== 'firm');
      choose(first.id);
      reveal(first.begin, first.end);
      setRefusedId(shown.id);
      return false;
    }
    if (left.mine) doc.confirmWordTimes(shown.id);
    return true;
  };
  // The next segment with something to do for this person, in the order of
  // the recording, from the start again after the last.
  const showNext = () => {
    const at = now.current.index;
    const order = [...segments.slice(at + 1), ...segments.slice(0, at)];
    const next = order.find((s) => segmentWork(layoutWords(s.words, s.segment), reviewable).mine);
    if (next) onShow(next.id);
  };

  const playChosen = () => {
    if (mediaOps.playingNow()) mediaOps.pausePlayback();
    else {
      const picked = now.current.standing.find((b) => b.id === now.current.chosen);
      if (!picked) play({ begin: segment.timeBegin, end: segment.timeEnd });
      else if (playable(picked)) play(picked);
    }
  };
  const step = (by) => {
    const all = now.current.standing;
    const at = all.findIndex((b) => b.id === now.current.chosen);
    const next = at < 0 ? (by > 0 ? 0 : all.length - 1) : at + by;
    if (!all[next]) return;
    choose(all[next].id);
    reveal(all[next].begin, all[next].end);
  };

  const onKey = (e) => {
    const { target } = e;
    const ours =
      target === document.body ||
      target === document.documentElement ||
      !!target?.closest?.('[data-media-keys]');
    if (!ours || isTextTarget(target) || target.closest('[role="dialog"], [role="alertdialog"]')) {
      return;
    }
    const plain = !(e.ctrlKey || e.metaKey || e.altKey || e.shiftKey);
    const nudge = keys.which(Object.keys(NUDGES), e);
    const row = keys.is('media.nextRow', e) ? 1 : keys.is('media.prevRow', e) ? -1 : 0;
    if (keys.is('media.playSegment', e)) {
      e.preventDefault();
      if (!e.repeat) playChosen();
    } else if (dragRef.current) {
      // The mouse holds an edge: what it does ends first.
    } else if (nudge && !readOnly) {
      e.preventDefault();
      const [side, by] = NUDGES[nudge];
      const held = now.current.edit;
      const wordId = now.current.chosen;
      if (!wordId) return;
      const going = held && held.wordId === wordId && held.side === side;
      if (!going) store();
      const all = now.current.standing;
      const at = all.findIndex((b) => b.id === wordId);
      const edge = (going && held.changes.find((c) => c.index === at)?.[side]) ?? all[at][side];
      moveTo(wordId, side, edge + by, false);
    } else if (row) {
      e.preventDefault();
      store();
      const next = segments[now.current.index + row];
      if (next) onShow(next.id);
    } else if (plain && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      // A slider and the tab's switch take the arrows themselves.
      if (target.closest('[role="slider"], [role="tab"]')) return;
      e.preventDefault();
      step(e.key === 'ArrowRight' ? 1 : -1);
    } else if (plain && isEnter(e)) {
      if (readOnly || e.repeat || isActivatable(target)) return;
      e.preventDefault();
      store();
      if (accept()) showNext();
    } else if (plain && e.key === 'Escape') {
      if (now.current.edit) letGo();
      else choose(null);
    }
  };
  const handlers = React.useRef({});
  handlers.current = { onKey, store };
  React.useLayoutEffect(() => {
    const down = (e) => handlers.current.onKey(e);
    // A held key's move is stored when it is let go, in one write. Also when
    // the page is left with it down, which sends no release. What the mouse
    // holds is stored at its own release.
    const up = () => {
      if (!dragRef.current) handlers.current.store();
    };
    const keyUp = (e) => {
      if (e.key !== 'Shift') up();
    };
    document.addEventListener('keydown', down);
    document.addEventListener('keyup', keyUp);
    window.addEventListener('blur', up);
    return () => {
      document.removeEventListener('keydown', down);
      document.removeEventListener('keyup', keyUp);
      window.removeEventListener('blur', up);
      up();
    };
  }, []);

  // ----- what is drawn -----
  const row = {
    id: 'words',
    label: t('Words'),
    height: ROW_HEIGHT,
    blocks: blocks.map((b) => ({
      ...b,
      mark:
        b.state === 'firm'
          ? segmentMark(b.timing, b.text, {
              threshold: doc.confidenceThreshold,
              contributor: doc.isContributor,
              readOnly: true,
            })
          : null,
      notes: blockNotes(b),
    })),
  };
  const rows = [row];
  const moving = live ? new Set(live.changes.map((c) => blocks[c.index].id)) : null;
  const playingThis = (b) =>
    isPlaying &&
    !!playingSelection &&
    playingSelection.start === b.begin &&
    playingSelection.end === b.end;
  const segmentPlaying = playingThis({ begin: segment.timeBegin, end: segment.timeEnd });
  const noSound = soundRefusal(sound, readOnly);
  const soundOn = sound.switches.spectrogram || sound.switches.pitch;
  const soundHint = !soundOn
    ? null
    : (noSound ??
      (pixelsPerSecond > 0 && pixelsPerSecond < ALIGN_SOUND_MIN_ZOOM
        ? t('Zoom in to {zoom}px/s for pitch and spectrogram', { zoom: ALIGN_SOUND_MIN_ZOOM })
        : sound.decoding
          ? t('Loading pitch and spectrogram…')
          : null));

  return (
    <TooltipProvider>
      <div
        data-align-segment={settledId(entry.id)}
        className="flex h-full min-h-0 flex-col gap-1 rounded-lg border bg-card px-2 pb-2 pt-1"
      >
        <div className="flex min-h-8 items-center gap-1">
          <SegmentLink
            to={segments[index - 1] && hrefFor(settledId(segments[index - 1].id))}
            label={t('Previous segment')}
            hint={t('Previous segment · {keys}', { keys: keys.words('media.prevRow') })}
            action="media.prevRow"
            icon={ChevronLeft}
          />
          <SegmentLink
            to={segments[index + 1] && hrefFor(settledId(segments[index + 1].id))}
            label={t('Next segment')}
            hint={t('Next segment · {keys}', { keys: keys.words('media.nextRow') })}
            action="media.nextRow"
            icon={ChevronRight}
          />
          <span className="shrink-0 px-1 text-sm font-medium tabular-nums">
            {t('Segment {n} of {total}', { n: index + 1, total: segments.length })}
          </span>
          {speaker && (
            <span
              className="max-w-40 shrink-0 truncate rounded px-1.5 text-xs font-bold leading-5 text-white"
              style={{
                backgroundColor: `hsl(${speakerHue(speaker, doc.knownSpeakers)}, 60%, 40%)`,
              }}
              title={speaker}
            >
              {speaker}
            </span>
          )}
          <Hint label={segmentPlaying ? t('Pause') : t('Play segment')}>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 shrink-0"
              aria-label={segmentPlaying ? t('Pause segment') : t('Play segment')}
              disabled={!mediaOps.mediaReady && !mediaOps.mediaSwapping}
              onClick={() =>
                segmentPlaying
                  ? mediaOps.pausePlayback()
                  : play({ begin: segment.timeBegin, end: segment.timeEnd })
              }
            >
              {segmentPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </Button>
          </Hint>
          <Hint label={t('Half speed')}>
            <Button
              variant="ghost"
              size="sm"
              className={cn(
                'h-8 shrink-0 px-2 text-sm font-normal tabular-nums',
                playbackRate === HALF && 'bg-accent text-accent-foreground',
              )}
              aria-label={t('Half speed')}
              aria-pressed={playbackRate === HALF}
              onClick={() => mediaOps.handlePlaybackRateChange(playbackRate === HALF ? 1 : HALF)}
            >
              ½×{/* i18n-ignore: a number */}
            </Button>
          </Hint>
          <span
            dir="auto"
            className="min-w-0 flex-1 truncate px-1 text-left font-text text-base"
            title={entry.text}
          >
            {entry.text}
          </span>
          {soundHint && (
            <span className="max-w-72 truncate text-xs text-muted-foreground" title={soundHint}>
              {soundHint}
            </span>
          )}
          <SoundSwitches {...sound.switches} reason={noSound} />
          <Hint label={t('Zoom out')}>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 shrink-0"
              aria-label={t('Zoom out')}
              disabled={axis.isFit}
              onClick={() => axis.zoomTo(pixelsPerSecond / 2)}
            >
              <ZoomOut className="h-4 w-4" />
            </Button>
          </Hint>
          <Hint label={t('Zoom in')}>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 shrink-0"
              aria-label={t('Zoom in')}
              disabled={axis.isClosest}
              onClick={() => axis.zoomTo(pixelsPerSecond * 2)}
            >
              <ZoomIn className="h-4 w-4" />
            </Button>
          </Hint>
          <Hint label={t('Fit the segment to the width')}>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 shrink-0 px-2 text-sm font-normal"
              disabled={axis.isFit}
              onClick={axis.fitWidth}
            >
              {t('Fit')}
            </Button>
          </Hint>
        </div>

        {/* The room the sound may take. What is in it is as tall as that. */}
        <div className="relative min-h-[196px] flex-1">
          <div
            ref={attachRoom}
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0"
            // The ruler, the rows and the scrollbar's place.
            style={{ bottom: `${16 + 4 + rows.length * (ROW_HEIGHT + 4) + 14}px` }}
          />
          <div className="absolute inset-x-0 top-0 flex">
            <div
              ref={axis.attach}
              data-align-scroll=""
              className="min-w-0 flex-1 overflow-x-auto overflow-y-hidden"
            >
              <div
                className="relative flex flex-col gap-1 pb-1"
                style={{ width: axis.isFit ? '100%' : `${axis.width}px` }}
                data-align-track={`${from} ${pixelsPerSecond}`}
              >
                <AlignSound
                  mediaOps={mediaOps}
                  sound={sound}
                  speaker={speaker}
                  speakers={doc.knownSpeakers}
                  segment={segment}
                  axis={axis}
                  height={height}
                  mark={block}
                  onSeek={(time) => {
                    if (mediaOps.moveTo(time)) mediaOps.setPlayingSelection(null);
                  }}
                />
                {words.length > 0 &&
                  rows.map((r) => (
                    <AlignRow
                      key={r.id}
                      {...r}
                      x={x}
                      chosen={chosen}
                      moving={moving}
                      isPlaying={playingThis}
                      onPress={pressWord}
                      onEdge={readOnly ? null : startDrag}
                    />
                  ))}
                <div
                  ref={axis.needleRef}
                  data-align-playhead=""
                  className="pointer-events-none absolute bottom-0 left-0 top-4 z-10 w-px bg-destructive"
                />
              </div>
            </div>
            <AlignScale
              sound={sound}
              speaker={speaker}
              pixelsPerSecond={pixelsPerSecond}
              height={height}
            />
          </div>
        </div>

        <div className="flex min-h-8 items-center gap-2 text-sm">
          {words.length === 0 ? (
            <span className="text-muted-foreground">
              {tx('This segment has no words. <a>Tokenize</a>', {
                a: (c) => (
                  <Link className="text-foreground underline" to={`${documentPath}?tab=tokenize`}>
                    {c}
                  </Link>
                ),
              })}
            </span>
          ) : (
            <>
              <WordLine
                block={block}
                readOnly={readOnly}
                onPlace={place}
                onKeep={(b) => place({ id: b.id, begin: b.timing.begin, end: b.timing.end })}
                onClear={(b) => doc.clearWordTime(entry.id, b.id)}
              />
              <span
                role="status"
                data-align-status={work.checked ? 'checked' : 'open'}
                className={cn(
                  'ml-auto shrink-0',
                  work.loose && sameId(refusedId, entry.id)
                    ? 'font-medium text-foreground'
                    : 'text-muted-foreground',
                )}
              >
                {workText(work)}
              </span>
              {!readOnly && (
                <Hint label={t('Enter to mark as checked and go to the next')}>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 shrink-0 gap-1"
                    disabled={!work.mine}
                    onClick={accept}
                  >
                    <Check className="h-4 w-4" aria-hidden="true" />
                    {t('Mark as checked')}
                  </Button>
                </Hint>
              )}
            </>
          )}
        </div>
      </div>
    </TooltipProvider>
  );
}

const Hint = ({ label, children }) => (
  <Tooltip>
    <TooltipTrigger asChild>{children}</TooltipTrigger>
    <TooltipContent>{label}</TooltipContent>
  </Tooltip>
);

function SegmentLink({ to, label, hint, action, icon: Icon }) {
  const inside = <Icon className="h-4 w-4" aria-hidden="true" />;
  const shape = { variant: 'ghost', size: 'icon', className: 'h-8 w-8 shrink-0' };
  if (!to) {
    return (
      <Button {...shape} disabled aria-label={label}>
        {inside}
      </Button>
    );
  }
  return (
    <Hint label={hint}>
      <Button {...shape} asChild>
        <Link to={to} aria-label={label} aria-keyshortcuts={ariaKeys(action)} draggable={false}>
          {inside}
        </Link>
      </Button>
    </Hint>
  );
}

// What is said of a word whose time does not stand, a list.
const blockNotes = ({ state, timing, problem, cramped }) =>
  [
    state === 'guess' && t('No time'),
    state === 'outOfDate' &&
      t('Out of date, set when the word was “{text}”', { text: timing.of ?? '' }),
    wordTimeProblem(problem),
    cramped && t('No room between the words beside it'),
  ].filter(Boolean);

const workText = (work) => {
  if (work.checked) return t('Checked');
  if (work.guesses) {
    return t('{n, plural, one {# word has} other {# words have}} no time', { n: work.guesses });
  }
  if (work.outOfDate) {
    return t('{n, plural, one {# time is} other {# times are}} out of date', { n: work.outOfDate });
  }
  if (work.broken) {
    return t(
      '{n, plural, one {# time does} other {# times do}} not fit the segment or the words beside it',
      { n: work.broken },
    );
  }
  return t('{n, plural, one {# time} other {# times}} to check', { n: work.unchecked });
};

// The line under the rows: the word chosen, its time, and what can be done
// with it. Always there, so nothing moves when a word is chosen.
function WordLine({ block, readOnly, onPlace, onKeep, onClear }) {
  if (!block) {
    return (
      <span className="min-w-0 truncate text-muted-foreground">
        {readOnly
          ? t('Click a word to play it')
          : t('Click a word to play it, drag an edge to move it')}
      </span>
    );
  }
  const { state, timing, cramped, problem } = block;
  const times = state === 'guess' ? null : state === 'firm' ? block : timing;
  const action = (label, onClick, disabled = false) => (
    <Button
      variant="outline"
      size="sm"
      className="h-8 shrink-0"
      disabled={disabled}
      onClick={() => onClick(block)}
    >
      {label}
    </Button>
  );
  return (
    <span className="flex min-w-0 items-center gap-2" data-align-line="">
      <bdi className="max-w-60 truncate font-text text-base font-medium">{block.text}</bdi>
      {times && (
        <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
          {formatTime(times.begin)} – {formatTime(times.end)}
        </span>
      )}
      {blockNotes(block).map((note) => (
        <span key={note} className="min-w-0 truncate text-muted-foreground" title={note}>
          {note}
        </span>
      ))}
      {!readOnly && state === 'outOfDate' && action(t('Still right'), onKeep, !!problem)}
      {!readOnly &&
        (state === 'guess' || state === 'broken' || problem) &&
        action(t('Place here'), onPlace, cramped)}
      {!readOnly && timing && action(t('Clear time'), onClear)}
    </span>
  );
}
