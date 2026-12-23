import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import { Check, Pause, Play, Trash2, X } from 'lucide-react';
import { cpLength, cpSlice, cpSlicer } from '@larc-iu/plaid-client';
import { Button } from '@ui/components/ui/button';
import { Popover, PopoverAnchor, PopoverContent } from '@ui/components/ui/popover';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@ui/components/ui/tooltip';
import { hasLoss, lossWithin } from '@ui/domain/annotationLoss.js';
import { ariaKeys } from './ariaKeys.js';
import { t, tx } from '@ui/lib/i18n.js';
import { Input } from '@ui/components/ui/input';
import { Label } from '@ui/components/ui/label';
import { Switch } from '@ui/components/ui/switch';
import { Textarea } from '@ui/components/ui/textarea';
import { cn } from '@ui/lib/utils';
import { announceCells } from '@ui/lib/cellConflict.js';
import { useCellEngine } from '@ui/hooks/useCellEngine.js';
import { useConflictCell } from '@ui/hooks/useConflictCell.js';
import { ConflictNote } from '@ui/components/shared/conflict-note.jsx';
import { notifyError, notifyWarning } from '@/utils/feedback';
import { PLAYBACK_RATE_STEP } from './useMediaOperations';
import { useDocumentCtx, useUnsavedDraft } from '../contexts/DocumentContext.jsx';
import { useDocumentModel } from '@ui/domain/useDocumentModel.js';
import { formatTime } from '@/domain/media/formatTime.js';
import {
  MIN_SEGMENT,
  mayOverlap,
  rangeProblem,
  timesToStore,
  toMs,
} from '../../../domain/alignmentTimes.js';
import { allAsLabelled } from '../../../domain/placeholderSpeakers.js';
import { TimecodeField } from './TimecodeField.jsx';
import { useRunningTime } from './playbackClock.js';
import { offeredSpeaker, setStickySpeaker, useStickySpeaker } from './stickySpeaker.js';
import { keys } from '@/lib/keymap.js';
import { settledId, stableKey } from '@ui/domain/pendingIds.js';
import { useEditLog } from '@ui/hooks/useEditLog.js';
import { shownOrRefused } from './shownOrRefused.js';
import { segmentTimeIndex } from '../../../domain/media/segmentTimeIndex.js';
import { caretInRow, caretInText } from './segmentCaret.js';
import { playsRange, proposalSelection, segmentSelection } from './selectionRow.js';
import { snapToWords } from './selectWords.js';
import { alignableRange } from '../../../domain/mutations/alignment.js';
import { useSavedOnLeave } from './useSavedOnLeave.js';
import { segmentMark } from './segmentMark.js';
import { isEnter, isImeKey } from '@ui/lib/chords.js';
import { useConfirm } from '@ui/components/shared/ConfirmProvider';
import { baselineLossSentence } from '../baseline/useBaselineOperations.js';
import { WINDOW_FROM, gapHeight, indexAt, offsetsOf, planOf, windowOf } from './rowWindow.js';

// The transcript: every time-aligned segment as a row you can type into, in
// time order, with the recording following your focus. This is the pass a
// linguist makes by ear. The timeline above is for cutting and trimming, and
// the transcription-service card below lets a model take the first pass.
//
// Rows are keyed by the id each segment was first shown under. A row's text
// is saved as the edits typed in it, at the caret (plaid-ui's useEditLog, and
// mutations/alignment.js `editAlignment`), so the segment keeps its id and the
// words inside keep what the text rules keep of them. Enter still moves focus
// on (to the next row, or to the new-segment row). The document queues its
// writes, so a commit made while another is saving is sent after it rather
// than dropped.
//
// A row's text is a cell on plaid-ui's cell engine (Luke's ruling Q1): when
// its edit loses to someone else's change of the same segment, the row shows
// the stored text with "Yours: X · Enter to keep yours" under it, leaving the
// row sends nothing, Enter sends yours over the stored text, and Escape or
// typing lets it go. The cell is named by the segment. A segment deleted
// elsewhere has no row, and an edit refused over it is listed above the rows
// with its times until dismissed. Two speakers over one time span are two
// cells.
//
// Play/pause inside a row is Shift+Space: the one modifier every platform
// leaves alone in a text box (Ctrl+Space and Cmd+Space belong to macOS,
// Alt+Space to Windows and GNOME). Matched on the key code so it holds
// whatever character the layout would have typed. It is the player's own
// Play/Pause button pressed from the row: while anything plays it pauses,
// and while nothing plays it plays the row's stretch on from where playback
// is. The row's play button is the row's own: it pauses only its own
// stretch, and over anything else it plays its own.

const SPEAKER_LIST_ID = 'transcript-speaker-options';
// One frozen array, so "no proposals" is a stable dependency.
const EMPTY = [];

// A row is at least as tall as a one-line row, and does not shrink: the rows
// overflow their column, and a row whose text wraps was squeezed to that
// height, its second line under the next row (REV R2-S1). A long transcript
// draws only the rows near the view (rowWindow.js), so no row is drawn far
// off screen.
const ROW_SIZE = 'min-h-11 shrink-0';
// The list's gap between rows (its gap-1), a one-line row's slot (the row and
// the gap after it) until the row is drawn and measured, how far past the view
// rows are drawn, and the view's height assumed before the box is laid out.
const ROW_GAP = 4;
const ROW_ESTIMATE = 48;
const OVERSCAN = 480;
const FIRST_VIEW = 1000;
// The row of the segment or proposal selected (on the timeline, or by moving
// into the row): a ring, apart from the playback mark, which is its colour.
// Drawn inside the row, its border the ring's outer line: the rows' box
// scrolls, so it cut off a ring drawn outside the row, at the left and at the
// first row's top.
const ROW_SELECTED = 'border-ring/70 ring-1 ring-inset ring-ring/70';
// The check's place on a row that has none, so that the text box keeps its
// width, and its lines their breaks, when a row is accepted.
const CheckSlot = () => <span aria-hidden="true" className="h-8 w-8 shrink-0" />;
// Whether a box holds other than the stored value, spaces at its edges aside.
const differs = (typed, stored) => typed !== stored && typed.trim() !== stored;
const timeBeginOf = (tok) => tok.metadata?.timeBegin ?? 0;
const timeEndOf = (tok) => tok.metadata?.timeEnd ?? timeBeginOf(tok);
const byTime = (a, b) => timeBeginOf(a) - timeBeginOf(b);
// The id of a row's segment or proposal.
const idOfRow = (row) => (row.kind === 'segment' ? row.token.id : row.proposal.id);
// The cell engine's key for a segment's text (see above).
const segmentKey = (tok) => `segment:${settledId(tok.id)}`;
// Whether segment `tok` hides proposal `p`: the two could not stand together
// as segments (useVadProposals shows proposals by the same rule).
const hidesProposal = (p, tok) => !mayOverlap({ metadata: { speaker: p.speaker ?? '' } }, tok);

// Up and Down move between rows, but only from an edge of the text: in the
// middle of a wrapped line they are the caret keys the box is entitled to, and
// a held modifier belongs to the seek chords the tab defines. -1 up, 1 down,
// 0 to leave the key alone.
const leavingBy = (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return 0;
  const el = e.target;
  const collapsed = el.selectionStart === el.selectionEnd;
  if (e.key === 'ArrowUp' && collapsed && el.selectionStart === 0) return -1;
  if (e.key === 'ArrowDown' && collapsed && el.selectionEnd === el.value.length) return 1;
  return 0;
};
// The time column is the same fixed width in every row, so the speaker and
// text columns line up down the list whatever the row shows there: two rows of
// digit boxes, plain times, or an hours box on a long recording.
const TIME_COLUMN =
  'flex w-[5.5rem] shrink-0 flex-col pt-0.5 font-mono text-[11px] leading-4 tabular-nums text-muted-foreground';
// Every row's grid: times, speaker, text, buttons. On a phone the text takes
// a line of its own under the other three, which keep their widths, so the
// buttons stay on screen and the text keeps room to be read.
const ROW_GRID =
  'grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1.5 min-[520px]:grid-cols-[auto_minmax(6rem,8rem)_1fr_auto]';
const ROW_TEXT = 'col-span-full row-start-2 min-[520px]:col-span-1 min-[520px]:row-start-auto';
const ROW_BUTTONS = 'col-start-3 row-start-1 min-[520px]:col-start-auto min-[520px]:row-start-auto';
// A row's start or end at rest: plain text, underlined on hover as the digit
// boxes it opens are, and no Tab stop. Sized and placed as the boxes are
// (TimecodeField), so the row does not move when they open.
const TIME_TEXT =
  'flex h-4 w-fit cursor-text items-center rounded-sm border-b border-transparent hover:border-input focus:outline-none focus-visible:ring-1 focus-visible:ring-ring';

const isPlayChord = (e) => keys.is('media.playSegment', e);
// Shift+Space once per press. The key's repeats, while it is held, do
// nothing (each toggled playback again, so a long press ended wherever the
// count left it), and type nothing either.
const playKeyPressed = (e) => {
  e.preventDefault();
  return !e.repeat;
};

// Slower / faster, without the hand leaving the keyboard. Shift, because on
// this tab Shift is the transport modifier (Shift+Space plays, Shift+Left/Right
// seek), and Ctrl+ArrowUp/Down is taken by the platform besides. Inside the
// textarea it costs select-to-start/end, the same price Shift+Left/Right
// already pays. There is no chord for 1x on purpose: clicking the speed value
// already does that, and the Media help says so.
const rateStepOf = (e) => (keys.is('media.faster', e) ? 1 : keys.is('media.slower', e) ? -1 : 0);

// The row above or below, from anywhere in the row: Alt+Up/Down, the key Praat
// and ELAN both give to "the previous / next unit". The bare arrows do the same
// only from the text's ends (leavingBy), where they are not the caret's.
// -1 up, 1 down, 0 to leave the key alone.
const unitStepOf = (e) => (keys.is('media.prevRow', e) ? -1 : keys.is('media.nextRow', e) ? 1 : 0);

// Split or merge of the row's segment: 'media.split', 'media.merge' or null.
const reshapeOf = (e) => keys.which(['media.split', 'media.merge'], e);

// A textarea that grows with its content, so a long utterance is never a
// one-line slot you scroll inside.
//
// The browser sizes the box itself where it can (`field-sizing: content`, the
// class on each box). Where it cannot, the box is measured, which is a layout
// of the whole page: a recording with a thousand speech-detection proposals
// measured a thousand empty boxes on opening the tab, a second or more of
// nothing on screen. An empty box is one line and is not measured.
const SIZES_ITSELF =
  typeof CSS !== 'undefined' && typeof CSS.supports === 'function'
    ? CSS.supports('field-sizing', 'content')
    : false;
const autoGrow = (el) => {
  if (!el || SIZES_ITSELF) return;
  if (!el.value) {
    el.style.height = '';
    return;
  }
  el.style.height = 'auto';
  // The height includes the border (border-box), which scrollHeight does not:
  // without it the text was clipped by its width and the box shrank as its
  // first letter was typed.
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
};

// The cell engine's outcomes that leave a row's edit waiting to be sent
// again (Enter keeps yours, or taken up again by the row).
const WAITS_TO_RESEND = new Set(['conflict', 'takenUp', 'putBack']);

// What a row's save answers when its question was answered Cancel.
const CANCELLED = 'cancelled';

// Whether a Save anyway given for `answer` covers saving `text` now with
// `loss`: the same text, and no count above the one asked about.
const coveredBy = (answer, text, loss) =>
  !!answer && answer.text === text && lossWithin(loss, answer.loss);

// "3 annotations and 1 vocabulary link on this text." A link or annotation
// the delete only cuts down is named apart: "Shortens 1 vocabulary link."
const goneSentence = ({ annotations = 0, links = 0 } = {}) => {
  if (annotations && links) {
    return t(
      '{annotations, plural, one {# annotation} other {# annotations}} and {links, plural, one {# vocabulary link} other {# vocabulary links}} on this text.',
      { annotations, links },
    );
  }
  if (annotations) {
    return t('{annotations, plural, one {# annotation} other {# annotations}} on this text.', {
      annotations,
    });
  }
  return links
    ? t('{links, plural, one {# vocabulary link} other {# vocabulary links}} on this text.', {
        links,
      })
    : '';
};
const cutSentence = ({ annotations = 0, links = 0 } = {}) => {
  if (annotations && links) {
    return t(
      'Shortens {annotations, plural, one {# annotation} other {# annotations}} and {links, plural, one {# vocabulary link} other {# vocabulary links}}.',
      { annotations, links },
    );
  }
  if (annotations) {
    return t('Shortens {annotations, plural, one {# annotation} other {# annotations}}.', {
      annotations,
    });
  }
  return links
    ? t('Shortens {links, plural, one {# vocabulary link} other {# vocabulary links}}.', { links })
    : '';
};
const lossSentence = (loss) => {
  if (!loss) return '';
  return [goneSentence(loss), cutSentence(loss.shortened)].filter(Boolean).join(' ');
};

// The segments' text cells, as the cell engine reads them: what a cell holds
// is read from the document, by the segment that names it. Made here, out of
// the component, so these functions hold the document and nothing else: the
// engine is the document's and outlives the tab, and functions made in the
// component held its whole render, and through it every row's element, for
// as long as the document stayed open after the tab was left.
const segmentCellOptions = (doc) => {
  const segmentAt = (key) => doc.alignmentTokens.find((tok) => segmentKey(tok) === key);
  const textOf = (token) => cpSlice(doc.body || '', token.begin, token.end);
  // The ids of the segments on either side of `token` in the text.
  const neighboursOf = (token) => {
    const order = [...doc.alignmentTokens].sort((a, b) => a.begin - b.begin || a.end - b.end);
    const at = order.findIndex((tok) => tok.id === token.id);
    return { before: order[at - 1]?.id ?? null, after: order[at + 1]?.id ?? null };
  };
  return {
    read: (key) => {
      const token = segmentAt(key);
      return token ? textOf(token) : undefined;
    },
    // A segment split or merged meanwhile has one of its ends moved, and on
    // that side a new neighbour (the half cut off) or none where the one
    // merged into it was. Its toast says the segment changed ("c changed
    // this segment to …"), and the text typed for it is only shown, never
    // written. A text edit, a boundary dragged (the neighbour stays) or a
    // neighbour's own split or delete (this segment's times stay) is the
    // plain conflict, whose typed text Enter keeps.
    shape: (key) => {
      const token = segmentAt(key);
      return token
        ? {
            text: textOf(token),
            timeBegin: timeBeginOf(token),
            timeEnd: timeEndOf(token),
            ...neighboursOf(token),
          }
        : null;
    },
    recut: (shape, key) => {
      const token = segmentAt(key);
      if (!shape || !token) return null;
      const text = textOf(token);
      const { before, after } = neighboursOf(token);
      const recut =
        (timeBeginOf(token) !== shape.timeBegin && before !== shape.before) ||
        (timeEndOf(token) !== shape.timeEnd && after !== shape.after);
      return recut && text !== shape.text
        ? { unit: 'segment', text, ids: [token.id], reshaped: true }
        : null;
    },
    entityIds: (key) => {
      const token = segmentAt(key);
      return token ? [token.id] : [];
    },
    announce: announceCells({
      get client() {
        return doc.client;
      },
      get documentId() {
        return doc.id;
      },
      get me() {
        return doc.user?.id;
      },
      warn: (message) => notifyWarning(message),
      error: (message, title) => notifyError(message, title),
    }),
  };
};

// Whether the recording can be played yet, for the rows' play buttons alone.
// It turns true once the player has read the file's header, and as a prop of
// every row it drew the whole transcript again at that moment, a second or so
// after it first showed: through this, only the buttons are drawn again.
const CanPlay = createContext(false);
// Not a Tab stop where the row has a box to type in, whose Shift+Space plays.
// A reader's row has none, so there it is the row's one stop.
const RowPlayButton = ({ playing, onClick, tabbable = false }) => (
  <Button
    variant="ghost"
    size="icon"
    className="h-8 w-8"
    aria-label={playing ? t('Pause segment') : t('Play segment')}
    aria-keyshortcuts={tabbable ? undefined : ariaKeys('media.playSegment')}
    tabIndex={tabbable ? undefined : -1}
    onClick={onClick}
    disabled={!useContext(CanPlay)}
  >
    {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
  </Button>
);

// A segment row's start and end while they are edited: the digit boxes, opened
// by a click on a time or by F2, one row at a time. Tab goes from the start to
// the end, and Tab from the end, Shift+Tab from the start, Enter (saved) and
// Escape close them and put the focus back where it was in the row. Focus
// moved anywhere else closes them where it went. Each box saves as it is left,
// as it always has.
const RowTimes = ({
  index,
  begin,
  end,
  duration,
  open,
  onCommit,
  onPlayToggle,
  onClose,
  onReshape,
}) => {
  const startRef = useRef(null);
  const close = () => onClose(true);
  return (
    <div
      data-time-editor=""
      className="flex flex-col"
      onKeyDown={(e) => {
        if (e.key !== 'Tab' || e.altKey || e.ctrlKey || e.metaKey) return;
        // Tab from the end, or Shift+Tab from the start, leaves the pair.
        if (e.shiftKey === !!startRef.current?.contains(e.target)) {
          e.preventDefault();
          close();
        }
      }}
      onBlur={(e) => {
        if (e.currentTarget.contains(e.relatedTarget)) return;
        // Another window took the focus: it comes back to the box.
        if (!e.relatedTarget && !document.hasFocus()) return;
        onClose(false);
      }}
    >
      <div ref={startRef}>
        <TimecodeField
          value={begin}
          label={t('Segment {n} start', { n: index + 1 })}
          duration={duration}
          focusAt={open.which === 'begin' ? { x: open.x } : null}
          onCommit={(seconds) => onCommit('begin', seconds)}
          onPlayToggle={onPlayToggle}
          onDone={close}
          onReshape={onReshape}
        />
      </div>
      <div>
        <TimecodeField
          value={end}
          label={t('Segment {n} end', { n: index + 1 })}
          duration={duration}
          focusAt={open.which === 'end' ? { x: open.x } : null}
          onCommit={(seconds) => onCommit('end', seconds)}
          onPlayToggle={onPlayToggle}
          onDone={close}
          onReshape={onReshape}
        />
      </div>
    </div>
  );
};

// A segment row's start or end at rest, a button for a screen reader and the
// mouse, opened by the list's one click handler (data-time-edit).
const TimeText = ({ which, label, time, shortcut }) => (
  <span
    role="button"
    tabIndex={-1}
    data-time-edit={which}
    aria-label={label}
    aria-keyshortcuts={shortcut}
    className={TIME_TEXT}
  >
    {time}
  </span>
);

// A long transcript keeps a row drawn while it holds what only the row has:
// typing not saved, or a question asked. `onKeep` is the list's.
const useKeptDrawn = (id, keep, onKeep) =>
  useEffect(() => {
    if (!keep || !onKeep) return undefined;
    onKeep(id, true);
    return () => onKeep(id, false);
  }, [id, keep, onKeep]);

const SegmentRow = memo(function SegmentRow({
  segmentId,
  metadata,
  index,
  text,
  active,
  selected = false,
  playing,
  playback,
  readOnly,
  editingTimes,
  getDuration,
  onCloseTimes,
  onRefocus,
  onFocusRow,
  onCommit,
  onCommitTime,
  onAccept,
  onAdvance,
  onStep,
  onDelete,
  onKeep,
  onSplit,
  onMerge,
  lossFor,
  onPlayToggle,
  registerText,
  registerRemove,
  registerReshape,
  cells,
  cellKey,
  threshold,
  contributor,
  reviewable,
}) {
  // The row has its segment's id and metadata, never the segment itself, whose
  // offsets a text edit before it would make stale.
  const rowBegin = metadata?.timeBegin ?? 0;
  const rowEnd = metadata?.timeEnd ?? rowBegin;
  const storedSpeaker = metadata?.speaker || '';
  // What deleting this segment's text would take, while the row is asking.
  // Null when it is not: an unannotated segment goes straight through, with
  // its text, since a segment is its utterance. An annotated one asks whether
  // the text goes too, the same gate a word gets on the Tokenize tab.
  const [askText, setAskText] = useState(null);
  // The question asked by the delete key rather than the trash: 'open', then
  // 'chosen' once answered. Focus goes on to the next row after an answer,
  // and back to the text when the question is closed unanswered.
  const keyAsk = useRef(null);
  // The edit state lives in refs mirrored into state: the keydown that commits
  // and the blur that follows it (focus moves on Enter) run before React has
  // re-rendered, so a guard read from a closure would still see the old edit
  // and write it twice. The state copies only drive rendering.
  const [draft, setDraftState] = useState(text);
  const [speaker, setSpeakerState] = useState(storedSpeaker);
  const [dirty, setDirtyState] = useState(false);
  useKeptDrawn(segmentId, dirty || !!askText, onKeep);
  const draftRef = useRef(text);
  const speakerRef = useRef(storedSpeaker);
  const dirtyRef = useRef(false);
  const textRef = useRef(null);
  const inFlight = useRef(null);
  // The text stored now, for a save answered after its question was open.
  const textNow = useRef(text);
  textNow.current = text;
  // Whether the text box has focus, and whether anything was typed into it
  // since it took focus, for the cell engine.
  const editingRef = useRef(false);
  const typedRef = useRef(false);
  // The edits typed in the text box, over the text it was last given, so the
  // save says where each change was made.
  const editLog = useEditLog(text);
  const logBase = useRef(text);
  const resetLog = editLog.reset;

  // The text box given a value that was not typed: the log starts over it.
  const setDraft = useCallback(
    (v) => {
      draftRef.current = v;
      setDraftState(v);
      logBase.current = v;
      resetLog(v);
    },
    [resetLog],
  );
  const setSpeaker = (v) => {
    speakerRef.current = v;
    setSpeakerState(v);
  };
  const setDirty = (v) => {
    dirtyRef.current = v;
    setDirtyState(v);
  };

  // What the engine puts in the text box: the stored text over a lost edit,
  // or a refused edit waiting to be sent again. Neither is typing.
  const cell = useConflictCell(cells, cellKey, {
    stored: text,
    editingRef,
    typedRef,
    setShown: (v) => {
      setDraft(v);
      setDirty(false);
    },
  });
  const { conflict } = cell;

  // A row that is not being edited always shows what is stored, or the
  // refused edit that waits for it. The ref, since something may have been typed
  // after the render this runs for.
  useEffect(() => {
    if (!dirtyRef.current) {
      setDraft(cells.display(cellKey, text));
      setSpeaker(storedSpeaker);
    }
  }, [cells, cellKey, text, storedSpeaker, dirty, setDraft]);

  useLayoutEffect(() => autoGrow(textRef.current), [draft]);
  const attachText = useCallback(
    (el) => {
      textRef.current = el;
      registerText(segmentId, el);
      autoGrow(el);
    },
    [registerText, segmentId],
  );

  const revert = () => {
    setDraft(text);
    setSpeaker(storedSpeaker);
    setDirty(false);
  };

  // Whether the row shows other than what is stored. A stored text or speaker
  // may have a space at its edge (an import's, a Baseline edit's), which left
  // alone is no change.
  const changed = () =>
    differs(draftRef.current, text) || differs(speakerRef.current, storedSpeaker);

  // One commit at a time per row, and never the same edit twice. A refused
  // edit put back in the row and taken up by its focus is sent on leaving,
  // typed over the text it was refused on.
  const commit = () => {
    if (inFlight.current) return inFlight.current;
    const run = async () => {
      const taken = cell.leave();
      if (!dirtyRef.current && !taken) return true;
      const sent = [draftRef.current, speakerRef.current];
      const nextText = draftRef.current.trim();
      const nextSpeaker = speakerRef.current.trim();
      if (!nextText) {
        // An emptied row is put back, and says so (B7): removing a segment is
        // the explicit Delete.
        revert();
        notifyError(t('A segment needs text. Delete it with the bin.'), t('Text not saved'));
        return true;
      }
      if (!changed()) {
        setDirty(false);
        return true;
      }
      // The edits typed, when they were made over the stored text.
      const edits = logBase.current === text ? { over: text, gaps: editLog.gaps() } : null;
      const ok = await onCommit(segmentId, {
        text: nextText,
        speaker: nextSpeaker,
        edits,
        saved: taken?.saved,
        what: `Segment ${index + 1} text`,
      });
      // Cancelled: the row shows what is stored again, and the list keeps the
      // typing under Not saved.
      if (ok === CANCELLED) {
        setDraft(textNow.current);
        setDirty(false);
        return false;
      }
      // On failure the typing stays in the row; the document has already toasted why.
      // Typed since, the row is not saved yet, and is on its next leaving.
      if (ok && draftRef.current === sent[0] && speakerRef.current === sent[1]) setDirty(false);
      return ok;
    };
    inFlight.current = run().finally(() => {
      inFlight.current = null;
    });
    return inFlight.current;
  };
  // An emptied row is put back rather than saved, so it holds nothing to lose.
  useSavedOnLeave(() => dirtyRef.current && draftRef.current.trim() !== '', commit);

  const playToggle = () => onPlayToggle(segmentId);
  const playKey = () => onPlayToggle(segmentId, true);

  // Delete the segment, as its trash does.
  const remove = (opts) => {
    const keyed = keyAsk.current === 'open';
    if (keyed) keyAsk.current = 'chosen';
    setAskText(null);
    onDelete(segmentId, opts);
    if (keyed) onStep(segmentId, 1, rowBegin, null, 'back');
  };
  // The trash pressed: straight through, or the question when the text has
  // annotations. The timeline's ribbon presses it too (registerRemove).
  // `focus: false` (the ribbon's bin, pressed by the pointer): the question
  // opens without the focus, so a key meant for playback answers nothing.
  const askFocus = useRef(true);
  const pressTrash = ({ focus = true } = {}) => {
    keyAsk.current = null;
    askFocus.current = focus;
    const loss = lossFor(segmentId);
    if (!hasLoss(loss)) onDelete(segmentId, { deleteText: true, asked: loss });
    else setAskText(loss);
  };
  const pressTrashRef = useRef(pressTrash);
  pressTrashRef.current = pressTrash;
  useEffect(() => {
    if (readOnly || !registerRemove) return undefined;
    return registerRemove(segmentId, (opts) => pressTrashRef.current(opts));
  }, [segmentId, readOnly, registerRemove]);
  // The same by the delete key, from the text or the speaker. The row is
  // saved first, as for a split, then focus goes on to the next row, or from
  // the last row to the one before it.
  const removeByKey = async () => {
    if (!(await commit())) return;
    const loss = lossFor(segmentId);
    if (hasLoss(loss)) {
      keyAsk.current = 'open';
      setAskText(loss);
      return;
    }
    onDelete(segmentId, { deleteText: true, asked: loss });
    onStep(segmentId, 1, rowBegin, null, 'back');
  };

  // The check on a marked row: accept its text as it stands. A row typed into
  // is saved instead, which settles its mark.
  const pressAccept = () => (changed() ? commit() : onAccept(segmentId));

  // Split at playback, the text cut between the words at the caret (taken
  // before the save, which may trim the text), or merge with the next row.
  // The row is saved first, so what is split is what it shows.
  const reshape = async (which, caret = null) => {
    if (!(await commit())) return;
    if (which === 'media.split') onSplit(segmentId, caret);
    else onMerge(segmentId);
  };
  // The timeline's ribbon splits and merges by this row (registerReshape),
  // the caret taken from the row's text when the focus is in it.
  const reshapeRef = useRef(reshape);
  reshapeRef.current = reshape;
  useEffect(() => {
    if (readOnly || !registerReshape) return undefined;
    return registerReshape(segmentId, (which) =>
      reshapeRef.current(
        which,
        which === 'media.split' ? caretInRow(document.activeElement, segmentId) : null,
      ),
    );
  }, [segmentId, readOnly, registerReshape]);

  const onTextKeyDown = async (e) => {
    // A key pressed while an input method composes is the input method's.
    if (isImeKey(e)) return;
    const step = leavingBy(e) || unitStepOf(e);
    const which = reshapeOf(e);
    if (isPlayChord(e)) {
      if (playKeyPressed(e)) playKey();
    } else if (which) {
      e.preventDefault();
      reshape(which, which === 'media.split' ? caretInRow(e.target) : null);
    } else if (keys.is('media.deleteRow', e)) {
      e.preventDefault();
      removeByKey();
    } else if (isEnter(e)) {
      e.preventDefault();
      // Enter on a row whose edit lost, with nothing typed since, sends that
      // edit over the stored text.
      const mine = typedRef.current || e.ctrlKey || e.metaKey ? null : cell.keepYours();
      if (mine != null) {
        setDraft(mine);
        setDirty(true);
      }
      // On a marked text left as it is, plain Enter accepts it, as in a cell of
      // the Analyze grid. No other way out of the row does.
      const plain = !(e.shiftKey || e.ctrlKey || e.metaKey || e.altKey);
      const accepts = plain && reviewable && !changed();
      if (!(await commit())) return;
      if (accepts && !(await onAccept(segmentId))) return;
      onAdvance(segmentId, rowBegin);
    } else if (step) {
      // Committed first, like Enter, so the move does not race the blur that
      // follows it.
      e.preventDefault();
      if (await commit()) onStep(segmentId, step, rowBegin);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      revert();
      cell.onEscape();
    }
  };

  const onSpeakerKeyDown = async (e) => {
    // A key pressed while an input method composes is the input method's.
    if (isImeKey(e)) return;
    const step = unitStepOf(e);
    const which = reshapeOf(e);
    if (isPlayChord(e)) {
      if (playKeyPressed(e)) playKey();
    } else if (which) {
      e.preventDefault();
      reshape(which);
    } else if (keys.is('media.deleteRow', e)) {
      e.preventDefault();
      removeByKey();
    } else if (isEnter(e)) {
      e.preventDefault();
      if (await commit()) textRef.current?.focus({ preventScroll: true });
    } else if (step) {
      e.preventDefault();
      if (await commit()) onStep(segmentId, step, rowBegin);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      revert();
    }
  };

  const noteId = `transcript-conflict-${index}`;

  // A segment somebody else made and nobody has checked: a transcriber
  // service's (machine) or a contributor's. Its words wear the Analyze grid's
  // mark (segmentMark.js). A verifier's rewrite of its text makes it theirs,
  // and an accept, a trim or a speaker change confirms it. Either way the mark
  // goes.
  const mark = segmentMark(metadata, text, { threshold, contributor, readOnly });

  return (
    <div
      data-segment-id={segmentId}
      data-row-time={rowBegin}
      data-selected={selected ? '' : undefined}
      className={cn(
        ROW_GRID,
        'rounded-md border px-2 py-1',
        ROW_SIZE,
        active && 'border-primary/60 bg-primary/5',
        selected && ROW_SELECTED,
      )}
    >
      <div className={TIME_COLUMN}>
        {readOnly ? (
          <>
            <span>{formatTime(rowBegin)}</span>
            <span>{formatTime(rowEnd)}</span>
          </>
        ) : editingTimes ? (
          <RowTimes
            index={index}
            begin={rowBegin}
            end={rowEnd}
            duration={getDuration()}
            open={editingTimes}
            onCommit={(which, seconds) => onCommitTime(segmentId, which, seconds)}
            onPlayToggle={playKey}
            onClose={onCloseTimes}
            // Alt+Enter and Alt+M from a time: the time is saved, the boxes
            // close, and the row is split or merged.
            onReshape={(which) => {
              onCloseTimes(true);
              reshape(which);
            }}
          />
        ) : (
          <>
            <TimeText
              which="begin"
              label={t('Segment {n} start, {time}', {
                n: index + 1,
                time: formatTime(rowBegin),
              })}
              time={formatTime(rowBegin)}
              shortcut={ariaKeys('media.editTimes')}
            />
            <TimeText
              which="end"
              label={t('Segment {n} end, {time}', { n: index + 1, time: formatTime(rowEnd) })}
              time={formatTime(rowEnd)}
            />
          </>
        )}
      </div>

      {readOnly ? (
        <span className="pt-1.5 text-xs text-muted-foreground">{storedSpeaker}</span>
      ) : (
        <Input
          value={speaker}
          list={SPEAKER_LIST_ID}
          placeholder={t('Speaker')}
          compose
          aria-label={t('Segment {n} speaker', { n: index + 1 })}
          autoComplete="off"
          className="h-8 text-xs"
          onChange={(e) => {
            setSpeaker(e.target.value);
            setDirty(true);
          }}
          onKeyDown={onSpeakerKeyDown}
          // The speaker and the text are the row's boxes, and focus in
          // either is the row entered (handleFocusRow), once for both. Its
          // buttons are not: a click on play or the trash enters nothing.
          onFocus={() => onFocusRow(segmentId)}
          onBlur={commit}
        />
      )}

      {readOnly ? (
        <p
          dir="auto"
          className={cn(ROW_TEXT, 'whitespace-pre-wrap py-1.5 font-text text-sm', mark?.className)}
          title={mark?.title}
        >
          {text}
        </p>
      ) : (
        <div className={cn(ROW_TEXT, 'flex flex-col gap-0.5')}>
          <Textarea
            ref={attachText}
            value={draft}
            rows={1}
            spellCheck={false}
            compose
            aria-label={t('Segment {n} text', { n: index + 1 })}
            aria-describedby={conflict ? noteId : undefined}
            title={mark?.title}
            className={cn(
              'min-h-8 resize-none py-1.5 font-text text-sm [field-sizing:content]',
              mark?.className,
              conflict && 'border-warning focus-visible:ring-warning',
            )}
            onChange={(e) => {
              editLog.onChange(e);
              // A refused undo puts the box back as it was: no typing.
              if (e.target.value === draftRef.current) return;
              draftRef.current = e.target.value;
              setDraftState(e.target.value);
              setDirty(true);
              typedRef.current = true;
              cell.onTyped();
            }}
            onFocus={(e) => {
              editLog.capture(e);
              editingRef.current = true;
              typedRef.current = false;
              cell.onFocus();
              onFocusRow(segmentId);
            }}
            onSelect={editLog.capture}
            onMouseUp={editLog.capture}
            onKeyDown={(e) => {
              editLog.capture(e);
              onTextKeyDown(e);
            }}
            onBlur={() => {
              editingRef.current = false;
              commit();
            }}
          />
          {conflict && (
            <ConflictNote
              id={noteId}
              className="text-xs text-warning-foreground"
              typed={conflict.typed}
              recut={conflict.recut}
            />
          )}
        </div>
      )}

      <div className={cn(ROW_BUTTONS, 'flex items-center gap-0.5')}>
        {reviewable ? (
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            title={t('Accept')}
            aria-label={t('Accept')}
            tabIndex={-1}
            // The button goes as it is pressed: the focus stays where it was.
            onMouseDown={(e) => e.preventDefault()}
            onClick={pressAccept}
          >
            <Check className="h-4 w-4" />
          </Button>
        ) : (
          !readOnly && <CheckSlot />
        )}
        {playback && <RowPlayButton playing={playing} onClick={playToggle} tabbable={readOnly} />}
        {!readOnly && (
          <Popover
            open={!!askText}
            onOpenChange={(o) => {
              if (!o) setAskText(null);
            }}
          >
            <PopoverAnchor asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 hover:text-destructive"
                aria-label={t('Delete segment')}
                aria-keyshortcuts={ariaKeys('media.deleteRow')}
                tabIndex={-1}
                onClick={() => pressTrash()}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </PopoverAnchor>
            <PopoverContent
              align="end"
              className="w-72 text-sm"
              onOpenAutoFocus={(e) => {
                if (!askFocus.current) e.preventDefault();
              }}
              onCloseAutoFocus={(e) => {
                if (!keyAsk.current) return;
                e.preventDefault();
                if (keyAsk.current === 'open') onRefocus(textRef.current);
                keyAsk.current = null;
              }}
            >
              <p>{lossSentence(askText)}</p>
              <div className="mt-2 flex justify-end gap-2">
                <Button size="sm" variant="outline" onClick={() => remove({ deleteText: false })}>
                  {t('Keep text')}
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => remove({ deleteText: true, asked: askText })}
                >
                  {t('Delete text')}
                </Button>
              </div>
            </PopoverContent>
          </Popover>
        )}
      </div>
    </div>
  );
});

// A proposal's row, dashed because it is not data yet, and its times.
const ProposalFrame = ({ proposal, active, selected, children }) => (
  <div
    data-segment-id={proposal.id}
    data-vad-proposal-row={proposal.id}
    data-row-time={proposal.timeBegin}
    data-selected={selected ? '' : undefined}
    className={cn(
      ROW_GRID,
      'rounded-md border border-dashed px-2 py-1',
      ROW_SIZE,
      active && 'bg-muted/60',
      selected && ROW_SELECTED,
    )}
  >
    <div className={TIME_COLUMN}>
      <span>{formatTime(proposal.timeBegin)}</span>
      <span>{formatTime(proposal.timeEnd)}</span>
    </div>
    {children}
  </div>
);

// The row that adds a segment by ear: it runs from the end of the last
// segment to wherever playback is when Enter is pressed. Adding a segment
// earlier in the recording is the timeline's job (drag over the stretch).
// A region speech detection proposed. It holds times and nothing else: no
// token, no text, nothing on the server. Typing into it and pressing Enter
// runs the ordinary createAlignment with these times, at which point it stops
// being a proposal and the row becomes a segment row. Discarding it just
// forgets it. Dashed, like the new-segment row, because neither is data yet.
const ProposalRow = memo(function ProposalRow({
  proposal,
  active,
  selected = false,
  playing,
  onFocusRow,
  onAccept,
  onAdvance,
  onStep,
  onDiscard,
  onKeep,
  onPlayToggle,
  onReshape,
  registerText,
  registerRemove,
  registerReshape,
  documentId,
  rowsNow,
}) {
  const [draft, setDraftState] = useState('');
  // A proposal with a speaker (a channel's, or a service's) makes a segment
  // with that speaker. One from a channel with no speaker starts with none.
  // Any other takes the last speaker saved in this document, as a new segment
  // does, and follows it when another save changes it, until a person types
  // into its speaker box. What they typed is theirs, and is what the segment
  // is saved with. Until then the box also follows the proposal's own
  // speaker, which a later run (Identify speakers, a merge) can give it while
  // its row stays mounted.
  const sticky = useStickySpeaker(documentId);
  const own = proposal.speaker || Number.isInteger(proposal.channel);
  const [speaker, setSpeakerState] = useState(() => (own ? proposal.speaker || '' : sticky));
  const ref = useRef(null);
  // Mirrored into refs for the same reason the segment row does it: the blur
  // that follows a keystroke runs before React re-renders, so a guard read
  // from a closure would still see the old draft.
  const draftRef = useRef('');
  const speakerRef = useRef(speaker);
  const inFlight = useRef(null);
  // A ref, read by the saves, and state, for the list, as in NewSegmentRow.
  const speakerTyped = useRef(false);
  const [speakerHeld, setSpeakerHeld] = useState(false);
  const setTyped = (typed) => {
    speakerTyped.current = typed;
    setSpeakerHeld(typed);
  };
  useKeptDrawn(proposal.id, draft !== '' || speakerHeld, onKeep);

  const setDraft = (value) => {
    draftRef.current = value;
    setDraftState(value);
  };
  const setSpeaker = (value) => {
    speakerRef.current = value;
    setSpeakerState(value);
  };
  useEffect(() => {
    if (speakerTyped.current) return;
    const next = own ? proposal.speaker || '' : sticky;
    speakerRef.current = next;
    setSpeakerState(next);
  }, [own, proposal.speaker, sticky]);

  useLayoutEffect(() => autoGrow(ref.current), [draft]);

  // Typing into a proposal is what makes it a segment. It used to take Enter,
  // and anything typed without one was thrown away the moment focus moved or
  // the tab was left — silently, since a proposal is not data and nothing was
  // there to warn about. Now it saves the way every other row does.
  const commit = () => {
    if (inFlight.current) return inFlight.current;
    const run = async () => {
      const text = draftRef.current.trim();
      // Nothing typed: still a proposal, and a segment cannot exist without
      // text anyway. A speaker on its own has nothing to attach to.
      if (!text) return false;
      const ok = await onAccept(proposal.id, {
        text,
        timeBegin: proposal.timeBegin,
        timeEnd: proposal.timeEnd,
        speaker: speakerRef.current.trim(),
      });
      // Made: the row is emptied, as a fresh proposal row. Most often it goes
      // (its segment hides it), and the blur on its way out then has nothing
      // to make a second segment of. One that stays (its segment has another
      // speaker than the proposal) takes what is typed next as a new segment.
      if (ok) {
        setStickySpeaker(documentId, speakerRef.current);
        setDraft('');
        setTyped(false);
        setSpeaker(own ? proposal.speaker || '' : speakerRef.current);
      }
      return ok;
    };
    inFlight.current = run().finally(() => {
      inFlight.current = null;
    });
    return inFlight.current;
  };
  useSavedOnLeave(() => draftRef.current.trim() !== '', commit);
  // Left for the row's other box, the row is still being filled in: saved now,
  // its segment would have no speaker, or not the one about to be typed.
  const onBoxBlur = (e) => {
    const row = e.currentTarget.closest('[data-segment-id]');
    const to = e.relatedTarget;
    if (to?.matches?.('input, textarea') && row.contains(to)) return;
    commit();
  };

  // Split at playback or merge with the next row. With text typed, the row
  // is saved first, as a segment row is, and the segment it makes is what is
  // split (its text at the caret) or merged.
  const reshape = async (which, el) => {
    const typed = draftRef.current.trim() !== '';
    if (!typed) {
      onReshape(which, proposal, { typed: false });
      return;
    }
    const caret = el?.tagName === 'TEXTAREA' ? caretInText(el) : null;
    const speaker = speakerRef.current.trim();
    if (await commit()) onReshape(which, proposal, { typed: true, caret, speaker });
  };
  // The timeline's ribbon splits and merges by this row, as for a segment.
  const reshapeRef = useRef(reshape);
  reshapeRef.current = reshape;
  useEffect(() => {
    if (!registerReshape) return undefined;
    return registerReshape(proposal.id, (which) =>
      reshapeRef.current(which, document.activeElement === ref.current ? ref.current : null),
    );
  }, [proposal.id, registerReshape]);

  // A discard drops the proposal and whatever was typed into it, by the ×
  // and by the key alike. The draft is emptied first, so the blur that
  // follows the row's unmount saves nothing. To keep typed text, press Enter
  // or move on.
  const discard = () => {
    draftRef.current = '';
    onDiscard(proposal.id);
  };
  // The timeline's ribbon discards by this row, so what was typed goes too.
  const discardRef = useRef(discard);
  discardRef.current = discard;
  useEffect(() => {
    if (!registerRemove) return undefined;
    return registerRemove(proposal.id, () => discardRef.current());
  }, [proposal.id, registerRemove]);

  const onKeyDown = (e) => {
    // A key pressed while an input method composes is the input method's.
    if (isImeKey(e)) return;
    const step = leavingBy(e) || unitStepOf(e);
    const which = reshapeOf(e);
    if (isPlayChord(e)) {
      if (playKeyPressed(e)) onPlayToggle(proposal, true);
    } else if (which) {
      e.preventDefault();
      reshape(which, e.target);
    } else if (keys.is('media.deleteRow', e)) {
      // Discarded, and focus goes on to the next row, or from the last row to
      // the one before it. The × is not a Tab stop.
      e.preventDefault();
      discard();
      onStep?.(proposal.id, 1, proposal.timeBegin, null, 'back');
    } else if (isEnter(e)) {
      e.preventDefault();
      // This row is about to unmount, so focus has to move before it does,
      // exactly as it does after a segment-text commit. The rows as they are
      // now, before the save redraws them, say which row is below: one
      // starting at the same time as this one is not passed over.
      const before = rowsNow?.();
      commit().then((ok) => ok && onAdvance(proposal.id, proposal.timeBegin, before));
    } else if (step && onStep) {
      e.preventDefault();
      onStep(proposal.id, step, proposal.timeBegin);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setDraft('');
    }
  };

  return (
    <ProposalFrame proposal={proposal} active={active} selected={selected}>
      <Input
        value={speaker}
        list={SPEAKER_LIST_ID}
        placeholder={t('Speaker')}
        compose
        aria-label={t('Proposed segment at {time}, speaker', {
          time: formatTime(proposal.timeBegin),
        })}
        autoComplete="off"
        className="h-8 text-xs"
        onChange={(e) => {
          setTyped(true);
          setSpeaker(e.target.value);
        }}
        onKeyDown={onKeyDown}
        // Focus in the speaker or the text is the row entered, as in a
        // segment's row. Its buttons enter nothing.
        onFocus={() => onFocusRow(proposal)}
        onBlur={onBoxBlur}
      />
      <Textarea
        ref={(el) => {
          ref.current = el;
          registerText(proposal.id, el);
          // No autoGrow here: the layout effect below already sizes the box on
          // mount and on every keystroke. Calling it from the ref as well cost
          // a forced reflow per row on every render, which a long recording's
          // worth of proposals turns into seconds.
        }}
        value={draft}
        rows={1}
        spellCheck={false}
        placeholder={t('Proposed segment')}
        compose
        aria-label={t('Proposed segment at {time}, text', { time: formatTime(proposal.timeBegin) })}
        // Grey italic, as the Analyze grid draws a guess: nothing is stored
        // until someone types into it.
        className={cn(
          ROW_TEXT,
          'min-h-8 resize-none py-1.5 font-text text-sm [field-sizing:content] placeholder:italic',
        )}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKeyDown}
        onFocus={() => onFocusRow(proposal)}
        onBlur={onBoxBlur}
      />
      <div className={cn(ROW_BUTTONS, 'flex items-center gap-0.5')}>
        <CheckSlot />
        <RowPlayButton playing={playing} onClick={() => onPlayToggle(proposal)} />
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          aria-label={t('Discard proposed segment')}
          aria-keyshortcuts={ariaKeys('media.deleteRow')}
          tabIndex={-1}
          // The press must not take the focus: the blur would save what was
          // typed as a segment before the click discards.
          onMouseDown={(e) => e.preventDefault()}
          onClick={discard}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
    </ProposalFrame>
  );
});

// A proposal's row for someone who cannot write: its times, its speaker and
// its play button, and nothing that accepts, discards or reshapes it.
const ReadOnlyProposalRow = memo(function ReadOnlyProposalRow({
  proposal,
  active,
  selected = false,
  playing,
  onPlayToggle,
}) {
  return (
    <ProposalFrame proposal={proposal} active={active} selected={selected}>
      <span className="pt-1.5 text-xs text-muted-foreground">{proposal.speaker}</span>
      <p className={cn(ROW_TEXT, 'py-1.5 font-text text-sm italic text-muted-foreground')}>
        {t('Proposed segment')}
      </p>
      <div className={ROW_BUTTONS}>
        <RowPlayButton playing={playing} onClick={() => onPlayToggle(proposal)} tabbable />
      </div>
    </ProposalFrame>
  );
});

// The row under the transcript that makes a new segment. It makes one over
// the stretch selected on the timeline when there is one (`stretch`, which a
// drag there marks), else from the end of the last segment to playback. Its
// text is typed fresh, or, with Existing text pressed, is words already in
// the baseline and not yet in a segment, selected in a box that cannot be
// typed into. Enter saves. Escape clears what was typed and the stretch, and
// goes back to the last row. The list draws it only while a new segment is being made
// (`showNew` in TranscriptList).
const NewSegmentRow = memo(function NewSegmentRow({
  prevEnd,
  clock,
  playing,
  readCurrentTime,
  onCreate,
  onMake,
  onAlign,
  availableAt,
  stretch = null,
  onClearStretch,
  onToggle,
  onStep,
  textRef,
  documentId,
  onFocusRow,
  onHolds,
  kept,
  segments,
}) {
  // What is typed, text and speaker (null when not typed), is the list's to
  // hold (`kept`, a ref): the row is not drawn while the document is held for
  // a service's run, and has it again after.
  const [draft, showDraft] = useState(kept.current.text);
  const setDraft = (text) => {
    kept.current.text = text;
    showDraft(text);
  };
  // 'new' or 'align' (Existing text).
  const [mode, setMode] = useState('new');
  // A speaker typed into the box, held until the row makes its segment or is
  // emptied with Escape. A ref, read by the saves, and state, for `holds`.
  const speakerTyped = useRef(kept.current.speaker !== null);
  const [speakerHeld, setSpeakerHeld] = useState(speakerTyped.current);
  const setTyped = (typed, name = '') => {
    speakerTyped.current = typed;
    kept.current.speaker = typed ? name : null;
    setSpeakerHeld(typed);
  };
  // Whether the row holds typed text, a typed speaker, or Existing text
  // pressed (with the words picked in it), for the list, which draws it
  // while it does, and asks before typed text is left ('text'). What it holds
  // stands while the row is not drawn.
  const holds = draft.trim()
    ? 'text'
    : draft !== '' || speakerHeld || mode === 'align'
      ? 'held'
      : '';
  useEffect(() => onHolds(holds), [onHolds, holds]);
  // Existing text: the part of the free text picked so far, UTF-16 offsets
  // into it, as the box reports them.
  const [picked, setPicked] = useState(null);
  const [saving, setSaving] = useState(false);
  // Where playback is, a few times a second while the recording plays, and
  // exact the moment it pauses. Read here, so only this row redraws with it.
  const currentTime = useRunningTime(clock, playing);
  // The speaker of the segment saved last in this document, here or anywhere
  // else on the tab (a proposal, the timeline). A speaker typed into the box
  // stays, whatever is saved elsewhere, until this row makes its segment.
  // None over a stretch on a segment of that speaker (offeredSpeaker).
  const remembered = useStickySpeaker(documentId);
  const sticky = offeredSpeaker(remembered, segments, stretch);
  const [speaker, setSpeaker] = useState(kept.current.speaker ?? sticky);
  useEffect(() => {
    if (!speakerTyped.current) setSpeaker(sticky);
  }, [sticky]);
  const ref = useRef(null);
  const from = stretch ? stretch.start : prevEnd;
  const ready = stretch ? true : currentTime > prevEnd + MIN_SEGMENT;
  const to = stretch ? stretch.end : currentTime;
  // The baseline text a segment starting here may take, worked out again only
  // when the document or where the segment starts changes, not with the clock.
  const available = useMemo(() => availableAt(from), [availableAt, from]);
  const canAlign = available.text.trim().length > 0;
  const aligning = mode === 'align' && canAlign;
  const pickedText = aligning && picked ? available.text.slice(picked.start, picked.end) : '';
  const holdsText = aligning ? !!picked : draft.trim().length > 0;

  useLayoutEffect(() => autoGrow(ref.current), [draft, mode]);
  // Stable, so the running clock's re-renders do not hand the box over again
  // and measure it each time, which is a layout of the whole tab.
  const attachText = useCallback(
    (el) => {
      ref.current = el;
      if (textRef) textRef.current = el;
      autoGrow(el);
    },
    [textRef],
  );

  // A stretch marked on the timeline puts the caret here, at the end of
  // whatever is typed, for its text. The row is pinned under the rows, so it
  // is in view already.
  useEffect(() => {
    if (!stretch) return;
    const el = ref.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    if (mode === 'new') el.setSelectionRange(el.value.length, el.value.length);
    // Once per stretch marked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stretch]);

  // A stretch that has moved since the words were picked picks again.
  useEffect(() => setPicked(null), [available.text]);

  // What the row holds only because a refused segment put it back, so a
  // second refusal can tell it from text the user typed.
  const restored = useRef('');
  const draftNow = useRef(draft);
  draftNow.current = draft;

  const leaveAlign = () => {
    setMode('new');
    setPicked(null);
  };

  // Words already in the baseline, between the segments either side.
  const submitAlign = async () => {
    // The free text may have moved under the row (a save in another row);
    // the words picked only mean something against the text they were picked in.
    const now = availableAt(from);
    if (now.text !== available.text) {
      setPicked(null);
      return;
    }
    const begin = available.leftBoundary + cpLength(available.text.slice(0, picked.start));
    const end = available.leftBoundary + cpLength(available.text.slice(0, picked.end));
    const exact = readCurrentTime?.();
    const sp = speaker.trim();
    setSaving(true);
    try {
      const ok = await onAlign({
        begin,
        end,
        timeBegin: from,
        timeEnd: stretch ? to : Math.max(currentTime, Number.isFinite(exact) ? exact : currentTime),
        speaker: sp,
      });
      if (!ok) return; // the document said why
      // A speaker left out over a segment of the same one stays remembered.
      if (sp || speakerTyped.current) setStickySpeaker(documentId, sp);
      setTyped(false);
      // The caret, in the box of words, goes on to the typed box that takes
      // its place: a removed box has no blur, and the list would go on
      // drawing the row as if it had the focus.
      const hadCaret = ref.current && ref.current === document.activeElement;
      leaveAlign();
      if (hadCaret) requestAnimationFrame(() => ref.current?.focus({ preventScroll: true }));
    } finally {
      setSaving(false);
    }
  };

  // Over a stretch marked on the timeline: the row empties once the segment
  // shows (selected then in the stretch's place), and keeps the text and the stretch when it is refused.
  const submitStretch = async () => {
    const text = draft.trim();
    const sp = speaker.trim();
    setSaving(true);
    try {
      const ok = await onMake({
        text,
        timeBegin: stretch.start,
        timeEnd: stretch.end,
        speaker: sp,
      });
      if (!ok) return;
      if (sp || speakerTyped.current) setStickySpeaker(documentId, sp);
      setTyped(false);
      if (draftNow.current === draft) setDraft('');
    } finally {
      setSaving(false);
    }
  };

  // The new segment shows as soon as it is made, so the row empties at once
  // for the next one; a segment refused (a check, or the server) puts the
  // text back unless something else has been typed since. Two segments made
  // before the first was refused both come back, in order: the second is not
  // sent once the first fails.
  const submit = async () => {
    if (saving || !holdsText) return;
    // `currentTime` is the displayed clock, which redraws a few times a
    // second; the recording's own clock is the one that gets saved. While
    // playing it can only be ahead of the display, never behind `prevEnd`.
    const exact = readCurrentTime?.();
    // Playback has not passed the row's start, so there is no segment to
    // make: the text stays, and Enter says why.
    if (!ready && !(exact > prevEnd + MIN_SEGMENT)) {
      notifyError(
        t('Playback must be past {time}.', { time: formatTime(prevEnd) }),
        t('Segment not saved'),
      );
      return;
    }
    if (aligning) return submitAlign();
    if (stretch) return submitStretch();
    const text = draft.trim();
    setDraft('');
    setTyped(false);
    setStickySpeaker(documentId, speaker);
    const ok = await onCreate({
      text,
      timeBegin: prevEnd,
      timeEnd: Math.max(currentTime, Number.isFinite(exact) ? exact : currentTime),
      speaker: speaker.trim(),
    });
    if (ok) return;
    const typed = draftNow.current;
    if (typed && typed !== restored.current) return;
    restored.current = typed ? `${typed} ${text}` : text;
    draftNow.current = restored.current;
    setDraft(restored.current);
  };

  const onKeyDown = (e) => {
    // A key pressed while an input method composes is the input method's.
    if (isImeKey(e)) return;
    if (isPlayChord(e)) {
      if (playKeyPressed(e)) onToggle(prevEnd);
    } else if (isEnter(e)) {
      e.preventDefault();
      submit();
    } else if (
      onStep &&
      (unitStepOf(e) < 0 ||
        (e.key === 'ArrowUp' &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          !e.shiftKey &&
          e.target.selectionStart === 0 &&
          e.target.selectionEnd === 0))
    ) {
      // This row is after every segment, so up from its start is the last one,
      // and Alt+Up from anywhere in it.
      e.preventDefault();
      onStep(null, -1);
    } else if (e.key === 'Escape') {
      // Empties the row, lets the stretch go, and goes back where Alt+Up
      // goes, the last row, so the row goes and the keys still act on a row.
      // With no rows the caret stays in it.
      e.preventDefault();
      setDraft('');
      setTyped(false);
      setSpeaker(sticky);
      leaveAlign();
      if (stretch) onClearStretch?.();
      onStep?.(null, -1);
    }
  };

  // What the box has selected, snapped to whole words. Read on every
  // selection change, mouse-up and key-up, since the `select` event alone
  // does not report a selection collapsing back to a caret everywhere.
  const readSelection = (e) => {
    const el = e.currentTarget;
    setPicked(snapToWords(available.text, el.selectionStart, el.selectionEnd));
  };

  const hint = !ready
    ? prevEnd > 0
      ? t('A new segment starts at {time}. Drag on the timeline for an earlier one.', {
          time: formatTime(prevEnd),
        })
      : t('Play the recording or drag on the timeline.')
    : aligning
      ? picked
        ? t('Segment: “{text}”', { text: pickedText })
        : t('Select the words this segment covers.')
      : stretch
        ? t('{from} to {to} (selected). Enter to save, Esc to clear.', {
            from: formatTime(from),
            to: formatTime(to),
          })
        : t('{from} to {to} (playback). Enter to save.', {
            from: formatTime(from),
            to: formatTime(to),
          });

  return (
    <div
      data-row-time="Infinity"
      data-new-segment={stretch ? 'stretch' : 'playback'}
      onFocus={onFocusRow}
      className={cn(
        ROW_GRID,
        'rounded-md border border-dashed px-2 py-1',
        stretch && 'border-primary/60 bg-primary/5',
      )}
    >
      <div className={TIME_COLUMN}>
        <span>{formatTime(from)}</span>
        <span>{ready ? formatTime(to) : '…'}</span>
      </div>
      <Input
        value={speaker}
        list={SPEAKER_LIST_ID}
        placeholder={t('Speaker')}
        compose
        aria-label={t('New segment speaker')}
        autoComplete="off"
        className="h-8 text-xs"
        onChange={(e) => {
          setTyped(true, e.target.value);
          setSpeaker(e.target.value);
        }}
        onKeyDown={onKeyDown}
      />
      <div className={cn(ROW_TEXT, 'flex flex-col gap-0.5')}>
        {aligning ? (
          // Not `readOnly`: Chromium then ignores the caret keys, and
          // Shift+Arrow could not select. Every edit is refused at
          // `beforeinput` instead (typing, paste, drop, IME), which keeps the
          // caret and the selection keys alive, and aria-readonly keeps the
          // tab's seek chords off them.
          <Textarea
            ref={attachText}
            aria-readonly="true"
            aria-label={t('Baseline text')}
            value={available.text}
            onChange={() => {}}
            onBeforeInput={(e) => e.preventDefault()}
            rows={3}
            spellCheck={false}
            className="max-h-28 resize-none py-1.5 font-text text-sm"
            onSelect={readSelection}
            onMouseUp={readSelection}
            onKeyUp={readSelection}
            onKeyDown={onKeyDown}
          />
        ) : (
          <Textarea
            ref={attachText}
            value={draft}
            rows={1}
            spellCheck={false}
            placeholder={t('New segment')}
            compose
            aria-label={t('New segment text')}
            className="min-h-8 resize-none py-1.5 font-text text-sm [field-sizing:content]"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
          />
        )}
        <p className="line-clamp-2 text-xs text-muted-foreground" data-new-segment-hint="">
          {hint}
        </p>
      </div>
      <div className={cn(ROW_BUTTONS, 'flex items-center')}>
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              {/* A wrapper, so the tooltip shows on the button disabled too. */}
              <span className="inline-flex">
                <Button
                  variant={aligning ? 'secondary' : 'ghost'}
                  size="sm"
                  className="h-8 px-2 text-xs"
                  aria-pressed={aligning}
                  disabled={!canAlign}
                  onClick={() => {
                    if (aligning) leaveAlign();
                    else setMode('align');
                    // The box the row now shows takes the caret: the existing
                    // text at its start, where the next words usually are.
                    requestAnimationFrame(() => {
                      const el = ref.current;
                      if (!el) return;
                      el.focus({ preventScroll: true });
                      const n = aligning ? el.value.length : 0;
                      el.setSelectionRange(n, n);
                    });
                  }}
                >
                  {t('Existing text')}
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {canAlign
                ? t('Make the segment from words already in the baseline')
                : t('No unaligned text here.')}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>
    </div>
  );
});

export const TranscriptList = memo(function TranscriptList({
  mediaOps,
  readOnly = false,
  // False on a document with timed rows and no recording: no play controls.
  playback = true,
  headerActions = null,
}) {
  const { doc } = useDocumentCtx();
  useDocumentModel(doc);

  // `mediaOps` is a fresh object every render; callbacks read it through a ref
  // so the memoized rows keep their identity while the playhead moves.
  const opsRef = useRef(mediaOps);
  opsRef.current = mediaOps;

  const containerRef = useRef(null);
  const listRef = useRef(null);
  const textRefs = useRef(new Map());
  const newTextRef = useRef(null);

  const segments = useMemo(() => [...doc.alignmentTokens].sort(byTime), [doc.alignmentTokens]);
  const body = doc.body || '';
  // The body spread into code points once, and every row's text cut from
  // that: `cpSlice` per row spread the whole body once per row.
  const sliceBody = useMemo(() => cpSlicer(body), [body]);
  const { clock, isPlaying, playingSelection, selection, segmentFocusRequest } = mediaOps;
  // The rows draw before the recording has loaded, and their play waits for
  // it, as the player's Play does.
  const canPlay = !!(mediaOps.mediaReady || mediaOps.mediaSwapping);
  const readCurrentTime = useCallback(() => opsRef.current.getCurrentTime?.() ?? null, []);

  // Speech detection's proposals sit in this list among the real segments, in
  // time order, because that is the order somebody transcribing works in. A
  // reader sees them too, as the timeline shows them. They are of a recording,
  // so a document with none lists none.
  const proposals = (playback && mediaOps.vad?.proposals) || EMPTY;

  // One list, both kinds, by time. `index` counts real segments only, so the
  // spoken row labels stay "Segment 1, 2, 3" whatever is proposed between them.
  const rows = useMemo(() => {
    let index = 0;
    const items = segments.map((token) => ({
      kind: 'segment',
      // The id the row was first shown under, so it is not remounted, and
      // what is being typed into it lost, when the server's id arrives.
      key: stableKey(token.id),
      time: timeBeginOf(token),
      token,
      index: index++,
    }));
    // A proposal's row is keyed by where it starts, so a split or a merge
    // keeps the row of the half that starts there, and its focus. Two
    // proposals starting together (a service may give them) take their ids.
    const used = new Set();
    for (const proposal of proposals) {
      const at = `vad-row-${proposal.channel ?? ''}-${proposal.timeBegin.toFixed(3)}`;
      const key = used.has(at) ? proposal.id : at;
      used.add(key);
      items.push({ kind: 'proposal', key, time: proposal.timeBegin, proposal });
    }
    return items.sort((a, b) => a.time - b.time);
  }, [segments, proposals]);

  // A long transcript draws only the rows near the view of its scroll box,
  // with a block of the right height for the rest (rowWindow.js). The row
  // last entered with the rows beside it, the one selected, the one whose
  // times are open, those holding typing not saved or asking before a delete,
  // and one being scrolled to or moved into are drawn wherever they are, so
  // what is typed, a question asked, or the timeline's buttons keep their
  // row, and Tab goes to the row beside.
  const windowed = rows.length > WINDOW_FROM;
  const indexOfId = useMemo(() => {
    const at = new Map();
    rows.forEach((row, i) => at.set(settledId(idOfRow(row)), i));
    return at;
  }, [rows]);
  const indexOfIdRef = useRef(indexOfId);
  indexOfIdRef.current = indexOfId;
  // Each row's measured slot, by its segment's or proposal's id.
  const heights = useRef(new Map());
  const [measured, setMeasured] = useState(0);
  // Kept under 100 rows too, with the window, so the row that makes the
  // transcript long draws the rows in view, not the first ones.
  const offsets = useMemo(
    () =>
      offsetsOf(rows.map((row) => heights.current.get(settledId(idOfRow(row))) ?? ROW_ESTIMATE)),
    // `measured` counts the measures that changed a height.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, measured],
  );
  const offsetsRef = useRef(offsets);
  offsetsRef.current = offsets;
  // Empty on the first render: the rows come in the layout effect below,
  // before anything is painted. Drawn in the tab's first render, they made
  // opening the tab take seconds longer.
  const [range, setRange] = useState({ start: 0, end: 0 });
  const rangeRef = useRef(range);
  rangeRef.current = range;
  const updateWindow = useCallback(() => {
    const box = listRef.current;
    const at = offsetsRef.current;
    const next = windowOf(at, box?.scrollTop ?? 0, box?.clientHeight || FIRST_VIEW, OVERSCAN);
    setRange((was) => (was.start === next.start && was.end === next.end ? was : next));
  }, []);
  useLayoutEffect(() => updateWindow(), [offsets, updateWindow]);
  // The rows drawn are measured as they change size. A row above the view
  // that grows or shrinks moves the box's scroll by as much, so the rows in
  // view stay where they are.
  const resizes = useRef(null);
  useLayoutEffect(() => {
    const box = listRef.current;
    if (!windowed || !box || typeof ResizeObserver === 'undefined') return undefined;
    const watched = new WeakSet();
    const observer = new ResizeObserver((entries) => {
      const anchor = indexAt(offsetsRef.current, box.scrollTop);
      let changed = false;
      let shift = 0;
      let resized = false;
      for (const entry of entries) {
        const el = entry.target;
        if (el === box) {
          resized = true;
          continue;
        }
        if (!el.isConnected) {
          observer.unobserve(el);
          continue;
        }
        const id = settledId(el.dataset.segmentId);
        const size = entry.borderBoxSize?.[0]?.blockSize ?? el.offsetHeight;
        const slot = size + ROW_GAP;
        const was = heights.current.get(id) ?? ROW_ESTIMATE;
        if (Math.abs(slot - was) < 0.5) continue;
        heights.current.set(id, slot);
        changed = true;
        const i = indexOfIdRef.current.get(id);
        if (i != null && i < anchor) shift += slot - was;
      }
      if (shift) box.scrollTop += shift;
      if (changed) setMeasured((n) => n + 1);
      else if (resized) updateWindow();
    });
    observer.observe(box);
    resizes.current = { observer, watched };
    return () => {
      observer.disconnect();
      resizes.current = null;
    };
  }, [windowed, updateWindow]);
  useLayoutEffect(() => {
    const box = listRef.current;
    const watch = resizes.current;
    if (!box || !watch) return;
    for (const el of box.children) {
      if (el.dataset.segmentId && !watch.watched.has(el)) {
        watch.watched.add(el);
        watch.observer.observe(el);
      }
    }
  });
  const [held, setHeld] = useState(null);
  const [forced, setForced] = useState(null);
  // The rows holding typing not saved, or a delete question (useKeptDrawn).
  const [kept, setKept] = useState(EMPTY);
  const handleKeep = useCallback(
    (id, keep) => setKept((was) => (keep ? [...was, id] : was.filter((k) => k !== id))),
    [],
  );

  // The row playback is in. Read from the clock, and drawn again only when
  // playback moves into another row, not on every tick while it plays.
  const activeAt = useCallback(
    (time) => {
      const hit = segments.find((tok) => timeBeginOf(tok) <= time && time < timeEndOf(tok));
      if (hit) return hit.id;
      const proposal = proposals.find((p) => p.timeBegin <= time && time < p.timeEnd);
      return proposal?.id ?? null;
    },
    [segments, proposals],
  );
  const activeId = useSyncExternalStore(clock.subscribe, () => activeAt(clock.get()));

  const playingId = useMemo(() => {
    if (!isPlaying || !playingSelection) return null;
    if (playingSelection.id != null) return playingSelection.id;
    const hit = segments.find(
      (tok) =>
        timeBeginOf(tok) === playingSelection.start && timeEndOf(tok) === playingSelection.end,
    );
    if (hit) return hit.id;
    const proposal = proposals.find(
      (p) => p.timeBegin === playingSelection.start && p.timeEnd === playingSelection.end,
    );
    return proposal?.id ?? null;
  }, [segments, proposals, isPlaying, playingSelection]);

  const registerText = useCallback((id, el) => {
    if (el) textRefs.current.set(id, el);
    else textRefs.current.delete(id);
  }, []);

  // The caret put in a row's text, the caret at its end with `toEnd`. A row a
  // long transcript does not draw is drawn first, and given the caret once it
  // is: entering it then scrolls it into view as any entry does.
  const pendingFocus = useRef(null);
  const focusText = useCallback((id, toEnd = false) => {
    const go = (el) => {
      el.focus({ preventScroll: true });
      if (toEnd) el.setSelectionRange(el.value.length, el.value.length);
    };
    const el = textRefs.current.get(id);
    if (el) {
      pendingFocus.current = null;
      go(el);
      return;
    }
    pendingFocus.current = { id, go };
    setForced(id);
  }, []);
  useLayoutEffect(() => {
    const wanted = pendingFocus.current;
    const el = wanted && textRefs.current.get(wanted.id);
    if (!el) return;
    pendingFocus.current = null;
    wanted.go(el);
  });

  // Focus put back in a row it never left (after its times were edited, or a
  // delete's question closed) is no entry, and plays nothing.
  const quietFocus = useRef(false);
  const handleRefocus = useCallback((el) => {
    if (!el?.isConnected) return;
    quietFocus.current = true;
    try {
      el.focus({ preventScroll: true });
    } finally {
      quietFocus.current = false;
    }
  }, []);

  // The one row whose times are open for editing, `{ id, which, x, back }`:
  // the start or end the boxes open on, where it was clicked (null from the
  // keyboard), and the speaker or text box focus goes back to.
  const [timeEdit, setTimeEdit] = useState(null);
  const timeEditRef = useRef(null);
  timeEditRef.current = timeEdit;
  const openTimes = useCallback((row, which, from, x = null) => {
    const id = row.dataset.segmentId;
    const back = from && row.contains(from) ? from : textRefs.current.get(id);
    setTimeEdit({ id, which, x, back: back ?? null });
  }, []);
  const handleCloseTimes = useCallback(
    (refocus) => {
      const edit = timeEditRef.current;
      if (!edit) return;
      timeEditRef.current = null;
      if (refocus) handleRefocus(edit.back);
      setTimeEdit(null);
    },
    [handleRefocus],
  );
  // The boxes need the recording's length (an hours box past an hour), read
  // as they open: as a prop of every row, its arrival drew every row again.
  const getDuration = useCallback(() => opsRef.current.duration ?? 0, []);
  // Where a press on a time found the focus, for the click that follows it.
  const pressedFrom = useRef(null);

  // Bring a row to a quarter of the way down the transcript's own scroll box.
  // Only that box moves: scrolling the page as well (what scrollIntoView does)
  // dragged the recording controls and the timeline out of the viewport.
  // `onlyIfHidden`: a row already wholly in view stays where it is.
  // A row a quarter of the way down the box. Rows off screen are laid out at
  // an estimated height until they are first drawn, so the first scroll on a
  // long transcript lands short (REV M4): the place is measured again on the
  // next four frames, once the rows around it have their real height. The box
  // does no scroll anchoring, which moved the rows again after the last
  // measure as the rows drawn changed height.
  // `then` runs once the row has settled where it goes (or at once when it
  // does not move), and a reveal that takes over from this one runs it at its
  // own end, so it is never lost.
  const revealFrame = useRef(0);
  const revealThen = useRef([]);
  // A row a long transcript does not draw is scrolled to where it would be,
  // and drawn there, then placed as a drawn row is.
  const revealRow = useCallback(
    (id, { onlyIfHidden = false, then = null } = {}) => {
      const box = listRef.current;
      const find = () => box?.querySelector(`[data-segment-id="${id}"]`);
      const row = find();
      const done = () => {
        const fns = revealThen.current;
        revealThen.current = [];
        for (const fn of fns) fn();
      };
      if (then) revealThen.current.push(then);
      const at = !row ? (indexOfIdRef.current.get(settledId(id)) ?? -1) : -1;
      if (!box || (!row && at < 0)) return done();
      const offsetOf = (r) => r.getBoundingClientRect().top - box.getBoundingClientRect().top;
      if (row) {
        const offset = offsetOf(row);
        if (onlyIfHidden && offset >= 0 && offset + row.offsetHeight <= box.clientHeight) {
          return done();
        }
      }
      const place = (r) => {
        box.scrollTop = Math.max(0, offsetOf(r) + box.scrollTop - box.clientHeight * 0.25);
      };
      if (row) place(row);
      else {
        box.scrollTop = Math.max(0, offsetsRef.current[at] - box.clientHeight * 0.25);
        setForced(id);
        updateWindow();
      }
      cancelAnimationFrame(revealFrame.current);
      let left = row ? 4 : 6;
      const settle = () => {
        const r = find();
        if (!listRef.current || (!r && at < 0)) return done();
        if (r) place(r);
        if (--left > 0) revealFrame.current = requestAnimationFrame(settle);
        else done();
      };
      revealFrame.current = requestAnimationFrame(settle);
    },
    [updateWindow],
  );
  useEffect(() => () => cancelAnimationFrame(revealFrame.current), []);
  // A row entered stays where it is when it is wholly in view, and wherever
  // it is when a press of the pointer on it is what entered it: moved to its
  // quarter under the pointer, the row left the press behind, so a click on
  // its play button played nothing and the rows jumped.
  const pressedRow = useRef(null);
  const handlePressRow = useCallback((e) => {
    pressedRow.current = e.target.closest?.('[data-segment-id]')?.dataset.segmentId ?? null;
    // The focus the press gives comes in this same turn, before any timer.
    setTimeout(() => {
      pressedRow.current = null;
    }, 0);
  }, []);
  const revealEntered = useCallback(
    (id) => {
      if (pressedRow.current !== id) revealRow(id, { onlyIfHidden: true });
    },
    [revealRow],
  );

  // The rows follow playback, playing or seeking, while the caret is in none
  // of them: a row being typed in stays put. A scroll of the rows by hand
  // (the wheel, a finger, the scroll bar) stops the following until the next
  // seek or the next press of play (REV M5), so what the person scrolled to
  // stays.
  const handScrolled = useRef(false);
  useEffect(() => {
    const box = listRef.current;
    if (!box) return undefined;
    const byHand = () => {
      handScrolled.current = true;
    };
    // A press on the box's scroll bar: on the box itself, outside its client
    // area. One in the gap between rows or on the padding is not (R2-N1).
    const onDown = (e) => {
      if (e.target !== box) return;
      const x = e.clientX - box.getBoundingClientRect().left - box.clientLeft;
      if (x < 0 || x >= box.clientWidth) byHand();
    };
    const resume = (e) => {
      if (e.target instanceof HTMLMediaElement) handScrolled.current = false;
    };
    box.addEventListener('wheel', byHand, { passive: true });
    box.addEventListener('touchmove', byHand, { passive: true });
    box.addEventListener('mousedown', onDown);
    // Media events do not bubble, but they pass the document on capture.
    document.addEventListener('play', resume, true);
    document.addEventListener('seeking', resume, true);
    return () => {
      box.removeEventListener('wheel', byHand);
      box.removeEventListener('touchmove', byHand);
      box.removeEventListener('mousedown', onDown);
      document.removeEventListener('play', resume, true);
      document.removeEventListener('seeking', resume, true);
    };
  }, []);
  useEffect(() => {
    if (!activeId || handScrolled.current) return;
    if (document.activeElement?.closest?.('[data-segment-id]')) return;
    revealRow(activeId, { onlyIfHidden: true });
  }, [activeId, revealRow]);

  // Entering a row selects it, plays it with Play segment on entry, and
  // brings its box into view on the timeline too, while nothing plays
  // (revealRange in useTimelineOperations). An entry is focus arriving in
  // another row than the last one that had it, or arriving in a row after the
  // focus was elsewhere on the page: focus moved inside a row (speaker to
  // text), put back into it after a time edit or a dialog, or back with the
  // window or the tab, is none, and a scroll by hand stays.
  const lastRow = useRef(null);
  const handleListBlur = useCallback((e) => {
    if (e.currentTarget.contains(e.relatedTarget)) return;
    // Another window took the focus: coming back is no entry.
    if (!e.relatedTarget && !document.hasFocus()) return;
    lastRow.current = null;
  }, []);
  const enters = useCallback((id) => {
    const entered = lastRow.current !== id;
    lastRow.current = id;
    return entered;
  }, []);
  // The New segment row is a row too: back from it, the row left is entered.
  const handleFocusNew = useCallback(() => {
    lastRow.current = null;
  }, []);
  const handleFocusRow = useCallback(
    (id) => {
      const entered = enters(id);
      setHeld(id);
      const ops = opsRef.current;
      const live = doc.alignmentTokens.find((tok) => tok.id === id);
      if (!live) return;
      const range = { start: timeBeginOf(live), end: timeEndOf(live), id: live.id };
      ops.setSelection(segmentSelection(live));
      if (entered && !quietFocus.current) {
        if (ops.autoPlayOnFocus) ops.playRange(range);
        ops.revealOnTimeline?.(range);
        ops.readAhead?.(range.start);
      }
      revealEntered(id);
    },
    [doc, revealEntered, enters],
  );

  const handlePlayToggle = useCallback(
    (id, byKey = false) => {
      const ops = opsRef.current;
      const live = doc.alignmentTokens.find((tok) => tok.id === id);
      if (!live) return;
      const range = { start: timeBeginOf(live), end: timeEndOf(live), id: live.id };
      const isThis = playsRange(ops.playingSelection, range);
      // Pause, or play on: from where playback stopped when that is inside
      // the segment (a transcriber pauses to type and picks up where they
      // left off), from the segment's start when playback is elsewhere.
      // The key pauses whatever plays (see the note at the top).
      if (ops.playingNow() && (byKey || isThis)) ops.pausePlayback();
      else ops.playRangeFromHere(range);
    },
    [doc],
  );

  const cellOptions = useMemo(() => segmentCellOptions(doc), [doc]);
  const cells = useCellEngine(doc, cellOptions);

  // Row edits refused after their segment was deleted elsewhere, and the text
  // of segments refused, with no row to hold them, kept on the document so a switch of view keeps them
  // (`IgtDocument.keepUnsavedRow`).
  const unsaved = doc.unsavedRows ?? EMPTY;
  // Leaving the document by an in-app link asks first while they are shown.
  useUnsavedDraft(
    unsaved.length
      ? t(
          '{n, plural, one {The text of a transcript line} other {The text of {n} transcript lines}}',
          { n: unsaved.length },
        )
      : null,
    null,
    {
      one: t(
        '{n, plural, one {The text of a transcript line is not saved. Leaving loses it.} other {The text of {n} transcript lines is not saved. Leaving loses it.}}',
        { n: unsaved.length },
      ),
    },
  );

  // Text listed there that has been saved since, for its segment or over its
  // times, is no longer listed.
  const dismissSaved = useCallback(
    (typed, { id = null, timeBegin, timeEnd }) => {
      for (const u of doc.unsavedRows ?? EMPTY) {
        const same =
          (id != null && settledId(u.segmentId) === settledId(id)) ||
          (u.timeBegin === timeBegin && u.timeEnd === timeEnd);
        if (same && u.typed === typed) doc.dismissUnsavedRow(u.id);
      }
    },
    [doc],
  );

  const confirm = useConfirm();
  // What each segment's question was answered Save anyway for, `{ text,
  // loss }`, so a save the server refused for a change elsewhere, sent again
  // by Enter, asks once and not twice. It covers that text and no more loss
  // than was asked about, and only while the edit waits for Enter.
  const answered = useRef(new Map());
  // A segment of `token`'s times given another speaker, or none, no longer
  // hides the proposals kept under it: the ones it was made from, by the
  // speaker it had, are let go, or they would come back over it.
  const letGoUnder = useCallback((token, speaker) => {
    const was = token.metadata?.speaker || '';
    if (!was || speaker === was) return;
    const from = timeBeginOf(token);
    const to = timeEndOf(token);
    const under = (r) => r.speaker === was && r.timeBegin < to && r.timeEnd > from;
    opsRef.current.vad?.reshape?.((regions) =>
      regions.some(under) ? regions.filter((r) => !under(r)) : regions,
    );
  }, []);

  const handleCommit = useCallback(
    async (id, { text, speaker, edits, saved, what }) => {
      let token = doc.alignmentTokens.find((tok) => tok.id === id);
      if (!token) return false;
      let storedText = cpSlice(doc.body || '', token.begin, token.end);
      const storedSpeaker = token.metadata?.speaker || '';
      // The row moves on once the edit shows, not when the server has it.
      // What becomes of it if the server refuses it is the cell engine's.
      if (text !== storedText) {
        // A row's text is saved as the Baseline tab saves it, and asks in the
        // Baseline tab's words when it deletes annotations or links, as the
        // row's trash asks only then.
        const { stretches, loss } = doc.segmentEditLoss(id, { text, edits });
        const loses =
          hasLoss(loss) && !coveredBy(answered.current.get(id), text, loss)
            ? baselineLossSentence(doc, stretches)
            : '';
        if (loses) {
          const times = { timeBegin: timeBeginOf(token), timeEnd: timeEndOf(token) };
          const yes = await confirm({
            title: t('Save text of segment at {time}?', { time: formatTime(times.timeBegin) }),
            description: loses,
            confirmLabel: t('Save anyway'),
            destructive: true,
          });
          // The segment as it is now: a time or text changed while the
          // question was open is not written back.
          token = doc.alignmentTokens.find((tok) => tok.id === id);
          if (!yes || !token) {
            // The row goes back to the text stored, and what was typed is
            // listed under Not saved, so no row shows text that is not stored
            // and leaving the row asks nothing again. A row no longer on
            // screen (the person left the tab, or another question answered
            // this one) has no list beside it, so it is said too.
            const at = token ? { timeBegin: timeBeginOf(token), timeEnd: timeEndOf(token) } : times;
            doc.keepUnsavedRow({ typed: text, segmentId: id, ...at });
            if (!textRefs.current.get(id)?.isConnected) {
              notifyWarning(
                t('Not saved, {from} to {to}: {typed}', {
                  from: formatTime(at.timeBegin),
                  to: formatTime(at.timeEnd),
                  typed: text,
                }),
              );
            }
            // A speaker typed with the text is no part of the question.
            if (token && speaker !== (token.metadata?.speaker || '')) {
              shownOrRefused(doc, () => doc.updateAlignmentSpeaker(id, speaker)).then((shown) => {
                if (shown) letGoUnder(token, speaker);
              });
            }
            return CANCELLED;
          }
          answered.current.set(id, { text, loss });
          storedText = cpSlice(doc.body || '', token.begin, token.end);
        }
        // What the person agreed to lose: the answer that covers this text,
        // or what was found and asked nothing about. The write goes only
        // while it deletes no more than that (REV-G1-1).
        const answer = answered.current.get(id);
        const asked = answer?.text === text ? answer.loss : loss;
        const before = doc.dataVersion;
        const outcome = doc.cellWrite(
          () =>
            doc.editAlignment(id, {
              text,
              timeBegin: timeBeginOf(token),
              timeEnd: timeEndOf(token),
              speaker,
              edits,
              asked,
            }),
          { engine: true },
        );
        // Refused by a check before it showed: nothing went out.
        if (doc.dataVersion === before) {
          answered.current.delete(id);
          return (await outcome).landed;
        }
        letGoUnder(token, speaker);
        const ticket = cells.sending(segmentKey(token), {
          saved: saved ?? storedText,
          typed: text,
          entityIds: [token.id],
          field: 'segment text',
          what,
        });
        const times = { timeBegin: timeBeginOf(token), timeEnd: timeEndOf(token) };
        outcome.then((o) => {
          const { kind } = cells.settle(ticket, o);
          // The answer stands only for the edit put back to be sent again.
          if (!WAITS_TO_RESEND.has(kind)) answered.current.delete(id);
          // Refused, and its segment is gone: the text stays on screen until
          // dismissed.
          if (kind === 'gone') doc.keepUnsavedRow({ typed: text, ...times });
          if (o.landed) dismissSaved(text, { id, ...times });
        });
        return true;
      }
      if (speaker !== storedSpeaker) {
        const shown = await shownOrRefused(doc, () => doc.updateAlignmentSpeaker(id, speaker));
        if (shown) letGoUnder(token, speaker);
        return shown;
      }
      return true;
    },
    [doc, cells, confirm, dismissSaved, letGoUnder],
  );

  // A typed or nudged boundary. Legal when the segment keeps a positive length,
  // stays inside the recording, and does not run into a segment with the same
  // speaker. Anything else is refused with the reason, and the field goes
  // back. An unlabelled segment it comes to overlap, or this one, is given a
  // placeholder speaker by the write (placeholderSpeakers.js). True once the
  // time shows, so an Enter closes the boxes without waiting for the server,
  // whose refusal reloads the document and says why.
  const handleCommitTime = useCallback(
    async (id, which, seconds) => {
      const sorted = [...doc.alignmentTokens].sort(byTime);
      const i = sorted.findIndex((tok) => tok.id === id);
      if (i < 0) return false;
      const token = sorted[i];
      const { timeBegin, timeEnd } = timesToStore(doc.alignmentTokens, id, {
        timeBegin: which === 'begin' ? seconds : timeBeginOf(token),
        timeEnd: which === 'end' ? seconds : timeEndOf(token),
      });
      const problem = rangeProblem(allAsLabelled(doc.alignmentTokens), id, timeBegin, timeEnd, {
        duration: opsRef.current.duration,
        minWidth: MIN_SEGMENT,
        format: formatTime,
      });
      if (problem) {
        notifyError(problem, t('Time not saved'));
        return false;
      }
      return shownOrRefused(doc, () => doc.updateAlignmentBounds(id, { timeBegin, timeEnd }));
    },
    [doc],
  );

  // Used by the new-segment row and by accepting a proposal: a detected region
  // becomes a segment by exactly the path a hand-drawn one does, and the
  // proposal then falls out of the list because a real segment now covers that
  // stretch of time.
  //
  // `then` is given the segment `write` makes, as it shows.
  const withMade = useCallback(
    (write, then) => {
      const had = new Set((doc.alignmentTokens || []).map((tok) => tok.id));
      const saving = write();
      const made = (doc.alignmentTokens || []).find((tok) => !had.has(tok.id));
      if (made) then(made);
      return saving;
    },
    [doc],
  );
  // The New segment row's: the segment it makes is selected as it shows, which
  // brings its row into view (below), moves the timeline's buttons to it from
  // the segment selected before, and lets the stretch marked for it go.
  const selectMade = useCallback(
    (write) => withMade(write, (made) => opsRef.current.setSelection(segmentSelection(made))),
    [withMade],
  );
  const handleCreate = useCallback(
    async (args) => {
      const ok = await selectMade(() => doc.createAlignment(args));
      if (ok) dismissSaved(args.text, args);
      return ok;
    },
    [doc, selectMade, dismissSaved],
  );
  // A segment whose row empties once it shows. Refused by the server after
  // that, its text is listed under Not saved, as no row holds it.
  const makeShown = useCallback(
    (args, then) =>
      shownOrRefused(doc, () => {
        const before = doc.dataVersion;
        const saving = withMade(() => doc.createAlignment(args), then);
        const { text, timeBegin, timeEnd } = args;
        const shown = doc.dataVersion !== before;
        saving.then((ok) => {
          if (ok) dismissSaved(text, args);
          else if (shown) doc.keepUnsavedRow({ typed: text, timeBegin, timeEnd });
        });
        return saving;
      }),
    [doc, withMade, dismissSaved],
  );
  const handleMake = useCallback(
    (args) => makeShown(args, (made) => opsRef.current.setSelection(segmentSelection(made))),
    [makeShown],
  );
  // A proposal typed into is gone once its segment shows, so its row moves on
  // then. The new-segment row stays, and waits for the answer only to put
  // refused text back.
  // The segment is what the proposal was played as, so it plays on from where
  // the proposal was paused.
  const handleAccept = useCallback(
    (id, args) => makeShown(args, (made) => opsRef.current.playedAs?.(id, made.id)),
    [makeShown],
  );
  // The new-segment row's Existing text: words of the baseline not yet in a
  // segment become one, over the row's stretch of time.
  const handleAlign = useCallback(
    (args) => shownOrRefused(doc, () => selectMade(() => doc.alignBaseline(args))),
    [doc, selectMade],
  );
  // The baseline text a segment starting at `time` may take: whatever lies
  // between the segments that start before it and those that start after.
  // `leftBoundary` is in code points.
  const tokensNow = doc.alignmentTokens;
  const availableAt = useCallback(
    (time) => {
      const { leftBoundary, rightBoundary } = alignableRange(tokensNow || [], cpLength(body), time);
      return { leftBoundary, text: cpSlice(body, leftBoundary, rightBoundary) };
    },
    [tokensNow, body],
  );
  const stretch = selection?.free ? selection : null;
  const handleClearStretch = useCallback(() => opsRef.current.handleClearSelection(), []);

  const handleDelete = useCallback(
    (id, opts) => opsRef.current.handleDeleteAlignment(id, opts),
    [],
  );
  const handleConfirm = useCallback(
    (id) => shownOrRefused(doc, () => doc.confirmAlignment(id)),
    [doc],
  );
  // Whether this writer has the segment's mark to accept.
  const reviewable = useCallback((metadata) => doc.reviewable(metadata), [doc]);
  const lossFor = useCallback((id) => doc.segmentDeleteLoss(id), [doc]);
  const handleSplit = useCallback(
    (id, offset) => opsRef.current.handleSplitSegment(id, { offset }),
    [],
  );
  const handleMerge = useCallback((id) => opsRef.current.handleMergeSegment(id), []);
  // A proposal's split or merge. One typed into is a segment by now, shown
  // over the proposal's times, and that segment is split or merged.
  const handleReshapeProposal = useCallback(
    (which, proposal, { typed, caret = null, speaker = '' }) => {
      const ops = opsRef.current;
      let id = proposal.id;
      if (typed) {
        // The one it made: its times and its speaker, as another speaker's
        // segment may stand over the same times (else the one at its times).
        const same = (doc.alignmentTokens || []).filter(
          (tok) =>
            toMs(timeBeginOf(tok)) === proposal.timeBegin &&
            toMs(timeEndOf(tok)) === proposal.timeEnd,
        );
        const made =
          same.find((tok) => (tok.metadata?.speaker || '') === speaker) ??
          (same.length === 1 ? same[0] : null);
        if (!made) return;
        id = made.id;
      }
      if (which === 'media.split') ops.handleSplitSegment(id, { offset: typed ? caret : null });
      else ops.handleMergeSegment(id);
    },
    [doc],
  );

  // Entering a proposal selects and (by preference) plays its stretch, the
  // same as entering a segment row.
  const handleFocusProposal = useCallback(
    (proposal) => {
      const entered = enters(proposal.id);
      setHeld(proposal.id);
      const ops = opsRef.current;
      const range = { start: proposal.timeBegin, end: proposal.timeEnd, id: proposal.id };
      ops.setSelection(proposalSelection(proposal));
      if (entered && !quietFocus.current) {
        if (ops.autoPlayOnFocus) ops.playRange(range);
        ops.revealOnTimeline?.(range);
        ops.readAhead?.(range.start);
      }
      revealEntered(proposal.id);
    },
    [revealEntered, enters],
  );

  const handlePlayToggleProposal = useCallback((proposal, byKey = false) => {
    const ops = opsRef.current;
    const range = { start: proposal.timeBegin, end: proposal.timeEnd, id: proposal.id };
    const isThis = playsRange(ops.playingSelection, range);
    if (ops.playingNow() && (byKey || isThis)) ops.pausePlayback();
    else ops.playRangeFromHere(range);
  }, []);

  const handleDiscardProposal = useCallback((id) => {
    const ops = opsRef.current;
    const proposal = ops.vad?.proposals?.find((p) => p.id === id);
    if (proposal) ops.letGoOf?.(proposal.timeBegin, proposal.timeEnd, proposal.id);
    ops.vad?.dismiss(id);
  }, []);
  // Each row's own delete, by its id, for the timeline's ribbon
  // (ops.removeRow): the segment row's trash, the proposal row's ×.
  const removers = useRef(new Map());
  const registerRemove = useCallback((id, fn) => {
    removers.current.set(id, fn);
    return () => {
      if (removers.current.get(id) === fn) removers.current.delete(id);
    };
  }, []);
  // Each row's own split and merge, by its id, for the ribbon
  // (ops.reshapeRow).
  const reshapers = useRef(new Map());
  const registerReshape = useCallback((id, fn) => {
    reshapers.current.set(id, fn);
    return () => {
      if (reshapers.current.get(id) === fn) reshapers.current.delete(id);
    };
  }, []);
  useEffect(() => {
    const ops = opsRef.current;
    ops.setReshapeRow?.((id, which) => {
      const fn = reshapers.current.get(id);
      if (!fn) return false;
      fn(which);
      return true;
    });
    return () => ops.setReshapeRow?.(null);
  }, []);
  useEffect(() => {
    const ops = opsRef.current;
    // The row is brought into view first and pressed once it has settled
    // there, so a question it asks opens on screen, at the row.
    ops.setRemoveRow?.((id, opts) => {
      if (!removers.current.has(id)) return false;
      revealRow(id, { then: () => removers.current.get(id)?.(opts) });
      return true;
    });
    return () => ops.setRemoveRow?.(null);
  }, [revealRow]);

  // Move focus to the row before or after row `fromId` (null: the
  // new-segment row, after the last), by the rows as they are shown, so rows
  // that start together (cross-talk) are each a step. Proposals are rows too.
  // There is nothing before the first. Past the last row, `pastEnd` says what
  // happens: 'stay' (the arrows) leaves the caret where it is, or enters the
  // New segment row if it is drawn already, 'new' (Enter) goes to the New
  // segment row, drawing it, and 'back' (a delete or discard of the row by
  // key) goes to the live row before it, or with none to the New segment row
  // (Luke 2026-12-12: the arrows do not reach a row that is not drawn). A row
  // gone since it was shown (deleted, or a proposal just made a segment) is
  // passed over, by the document as it is now: a segment no longer in it, a
  // proposal a segment now hides by the rule the list shows proposals by. A
  // row no longer shown at all (a proposal whose accept has already drawn it
  // as a segment) steps by `fromTime`, its start, as the list did before it
  // stepped by row: to the first row starting after it, or the last starting
  // before it.
  // The New segment row shows only while a new segment is being made (Luke
  // 2026-12-12): while a stretch is marked on the timeline, while the focus
  // is in the row, and while it holds typed text. Else it is not drawn. In a
  // document with no rows at all it always shows, as the way to start.
  const [newFocused, setNewFocused] = useState(false);
  const [newHolds, setNewHolds] = useState('');
  const newKept = useRef({ text: '', speaker: null });
  // Only Enter saves that row, so what it holds is asked about on every way
  // out, as Baseline's edit box is.
  useUnsavedDraft(newHolds === 'text' ? 'The new segment you have typed' : null, null, {
    one: t('The new segment you have typed is not saved. Leaving loses it.'),
  });
  const showNew = !readOnly && (!!stretch || newFocused || newHolds || rows.length === 0);
  // Reached by Enter in the last row while not drawn: drawn, then given the
  // caret once it is.
  const focusNewWhenShown = useRef(false);
  const goToNew = useCallback(() => {
    const el = newTextRef.current;
    if (el) {
      el.focus({ preventScroll: true });
      return;
    }
    focusNewWhenShown.current = true;
    setNewFocused(true);
  }, []);
  useLayoutEffect(() => {
    if (!showNew || !focusNewWhenShown.current) return;
    focusNewWhenShown.current = false;
    newTextRef.current?.focus({ preventScroll: true });
  }, [showNew]);
  const handleNewBlur = useCallback((e) => {
    if (e.currentTarget.contains(e.relatedTarget)) return;
    // Another window took the focus: it comes back to the row.
    if (!e.relatedTarget && !document.hasFocus()) return;
    setNewFocused(false);
  }, []);
  // The row's going makes the rows' box taller. Scrolled to its end, the box
  // would scroll back by up to the row's height, and the rows would move
  // under the pointer: the box is padded at its end by what that takes, until
  // the row shows again.
  const listScroll = useRef(0);
  const handleListScroll = useCallback(
    (e) => {
      const box = e.currentTarget;
      listScroll.current = box.scrollTop;
      // A view that reaches past the rows drawn is drawn in the scroll event
      // itself: a drag of the scroll bar moves that far in one frame, and rows
      // drawn after the frame left the box blank. Otherwise after the frame,
      // which keeps the wheel's frames short.
      const at = offsetsRef.current;
      const seen = windowOf(at, box.scrollTop, box.clientHeight, 0);
      const { start, end } = rangeRef.current;
      const long = at.length - 1 > WINDOW_FROM;
      if (long && (seen.start < start || seen.end > end)) flushSync(updateWindow);
      else updateWindow();
    },
    [updateWindow],
  );
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    if (showNew) {
      list.style.paddingBottom = '';
      return;
    }
    const was = listScroll.current;
    const most = list.scrollHeight - list.clientHeight;
    if (was > most + 0.5) {
      list.style.paddingBottom = `${was - most}px`;
      list.scrollTop = was;
    }
  }, [showNew]);

  const shownRef = useRef(rows);
  shownRef.current = rows;
  const rowsNow = useCallback(() => shownRef.current, []);
  // `before`: the rows as shown when the key was pressed, for a row the key's
  // save has since taken out of the list (a proposal accepted). The next row
  // is then the first after it in that order still shown and live.
  const handleStep = useCallback(
    (fromId, direction, fromTime = null, before = null, pastEnd = 'stay') => {
      const shown = shownRef.current;
      const tokens = doc.alignmentTokens || [];
      const liveIds = new Set(tokens.map((tok) => settledId(tok.id)));
      const segments = segmentTimeIndex(tokens);
      const idOf = idOfRow;
      const live = (row) =>
        row.kind === 'segment'
          ? liveIds.has(settledId(row.token.id))
          : !segments.some(row.proposal.timeBegin, row.proposal.timeEnd, (tok) =>
              hidesProposal(row.proposal, tok),
            );
      const timeOf = (row) =>
        row.kind === 'segment' ? timeBeginOf(row.token) : row.proposal.timeBegin;
      // No row after: by `pastEnd`. The row just deleted or discarded is
      // passed over by its id, since `doc` here is from before the delete.
      const atEnd = (last) => {
        if (pastEnd === 'new') goToNew();
        else if (pastEnd === 'stay') newTextRef.current?.focus({ preventScroll: true });
        else {
          for (let i = last; i >= 0; i--) {
            const row = shown[i];
            if (settledId(idOf(row)) !== settledId(fromId) && live(row)) {
              focusText(idOf(row));
              return;
            }
          }
          goToNew();
        }
      };
      let from =
        fromId == null
          ? shown.length
          : shown.findIndex((row) => settledId(idOf(row)) === settledId(fromId));
      if (from < 0 && before) {
        const was = before.findIndex((row) => settledId(idOf(row)) === settledId(fromId));
        if (was >= 0) {
          for (let i = was + direction; i >= 0 && i < before.length; i += direction) {
            const id = settledId(idOf(before[i]));
            const now = shown.find((row) => settledId(idOf(row)) === id);
            if (now && live(now)) {
              focusText(idOf(now));
              return;
            }
          }
          if (direction > 0) atEnd(shown.length - 1);
          return;
        }
      }
      if (from < 0 && fromTime != null) {
        const at = shown.findIndex((row) =>
          direction > 0 ? timeOf(row) > fromTime : timeOf(row) >= fromTime,
        );
        const end = at < 0 ? shown.length : at;
        from = direction > 0 ? end - 1 : end;
      }
      if (from < 0 && fromTime == null) return;
      let target = null;
      for (let i = from + direction; i >= 0 && i < shown.length; i += direction) {
        if (live(shown[i])) {
          target = shown[i];
          break;
        }
      }
      if (!target) {
        if (direction > 0) atEnd(Math.min(from, shown.length - 1));
        return;
      }
      // The row's own scroll box follows; the page does not.
      focusText(idOf(target));
    },
    [doc, goToNew, focusText],
  );

  const handleAdvance = useCallback(
    (fromId, fromTime, before) => handleStep(fromId, 1, fromTime, before, 'new'),
    [handleStep],
  );

  // Shift+Space in the New segment row pauses whatever plays. Paused, it
  // plays the stretch marked on the timeline on from where playback is, as a
  // segment's row does (REV M1), and with none the recording, from where it
  // is, or from the row's start (`from`) when playback is before that. A row
  // that starts at the recording's end has nothing to play from there.
  const handleToggleFree = useCallback((from) => {
    const ops = opsRef.current;
    const sel = ops.selection;
    if (ops.playingNow()) ops.pausePlayback();
    else if (sel?.free) ops.playRangeFromHere({ start: sel.start, end: sel.end });
    else {
      const at = ops.getCurrentTime?.();
      const before = Number.isFinite(at) && at < from;
      if (before && from + MIN_SEGMENT < ops.duration) ops.seekBy(from - at);
      ops.togglePlayback();
    }
  }, []);

  // The row of the segment or proposal selected, by its id: one picked on
  // the timeline, or the row moved into.
  const selectedId = selection?.id ?? null;

  // A segment or a proposal picked on the timeline scrolls its row into view,
  // without taking focus: Enter, or a click on the row, goes into its text.
  useEffect(() => {
    if (selectedId) revealRow(selectedId, { onlyIfHidden: true });
  }, [selectedId, revealRow]);

  // Enter on a selected segment or proposal, outside a text box, lands in its
  // row, caret at the end; the focus itself selects the segment and plays it
  // on entry. With no row to focus (read-only), the segment is selected and
  // played directly.
  useEffect(() => {
    if (!segmentFocusRequest) return;
    const token = doc.alignmentTokens.find((tok) => tok.id === segmentFocusRequest.id);
    // A proposal block on the timeline asks for its row the same way a segment
    // does, so the id may name either kind.
    const proposal = token ? null : proposals.find((p) => p.id === segmentFocusRequest.id);
    if (!token && !proposal) return;
    if (!readOnly) {
      focusText(segmentFocusRequest.id, true);
    } else if (token) {
      handleFocusRow(token.id);
    } else {
      handleFocusProposal(proposal);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [segmentFocusRequest]);

  const prevEnd = segments.reduce((max, tok) => Math.max(max, timeEndOf(tok)), 0);

  // The rows as elements, built again only when a row's own props change. The
  // list re-renders with the tab's running clock, and walking a thousand rows
  // of speech detection's proposals to find each one unchanged was most of
  // what a frame of playback cost.
  // A long transcript's rows are those of the window and the pinned ones, in
  // order, with a block standing in for each run of rows left out.
  const pinKey = [held, forced, selectedId, timeEdit?.id, ...kept].map((id) => id ?? '').join('\n');
  const plan = useMemo(() => {
    if (!windowed) return null;
    const pins = pinKey.split('\n').map((id) => (id ? (indexOfId.get(settledId(id)) ?? -1) : -1));
    // The browser's Tab goes to the next box in the page.
    if (pins[0] >= 0) pins.push(pins[0] - 1, pins[0] + 1);
    return planOf(rows.length, range.start, range.end, pins);
  }, [windowed, rows.length, range, indexOfId, pinKey]);
  const rowElements = useMemo(() => {
    const elementOf = (row) =>
      row.kind === 'segment' ? (
        <SegmentRow
          key={row.key}
          segmentId={row.token.id}
          metadata={row.token.metadata}
          index={row.index}
          text={sliceBody(row.token.begin, row.token.end)}
          active={row.token.id === activeId}
          selected={row.token.id === selectedId}
          playing={row.token.id === playingId}
          playback={playback}
          readOnly={readOnly}
          editingTimes={
            timeEdit && settledId(timeEdit.id) === settledId(row.token.id) ? timeEdit : null
          }
          getDuration={getDuration}
          onCloseTimes={handleCloseTimes}
          onRefocus={handleRefocus}
          onFocusRow={handleFocusRow}
          onCommit={handleCommit}
          onCommitTime={handleCommitTime}
          onAccept={handleConfirm}
          onAdvance={handleAdvance}
          onStep={handleStep}
          onDelete={handleDelete}
          onKeep={handleKeep}
          registerRemove={registerRemove}
          registerReshape={registerReshape}
          onSplit={handleSplit}
          onMerge={handleMerge}
          lossFor={lossFor}
          onPlayToggle={handlePlayToggle}
          registerText={registerText}
          cells={cells}
          cellKey={segmentKey(row.token)}
          threshold={doc.confidenceThreshold}
          contributor={doc.isContributor}
          reviewable={!readOnly && reviewable(row.token.metadata)}
        />
      ) : readOnly ? (
        <ReadOnlyProposalRow
          key={row.key}
          proposal={row.proposal}
          active={row.proposal.id === activeId}
          selected={row.proposal.id === selectedId}
          playing={row.proposal.id === playingId}
          onPlayToggle={handlePlayToggleProposal}
        />
      ) : (
        <ProposalRow
          key={row.key}
          proposal={row.proposal}
          active={row.proposal.id === activeId}
          selected={row.proposal.id === selectedId}
          playing={row.proposal.id === playingId}
          onFocusRow={handleFocusProposal}
          onAccept={handleAccept}
          onAdvance={handleAdvance}
          onStep={handleStep}
          onDiscard={handleDiscardProposal}
          onKeep={handleKeep}
          registerRemove={registerRemove}
          registerReshape={registerReshape}
          onPlayToggle={handlePlayToggleProposal}
          onReshape={handleReshapeProposal}
          registerText={registerText}
          documentId={doc.id}
          rowsNow={rowsNow}
        />
      );
    if (!plan) return rows.map(elementOf);
    return plan.map((item, k) =>
      item.gap ? (
        <div
          key={`gap-${k}`}
          aria-hidden="true"
          className="shrink-0"
          style={{ height: gapHeight(offsets, item.gap[0], item.gap[1], ROW_GAP) }}
        />
      ) : (
        elementOf(rows[item.index])
      ),
    );
  }, [
    plan,
    offsets,
    rows,
    sliceBody,
    activeId,
    selectedId,
    playingId,
    playback,
    readOnly,
    timeEdit,
    getDuration,
    handleCloseTimes,
    handleRefocus,
    handleFocusRow,
    handleCommit,
    handleCommitTime,
    handleConfirm,
    handleAdvance,
    handleStep,
    rowsNow,
    handleDelete,
    handleKeep,
    handleSplit,
    handleMerge,
    lossFor,
    handlePlayToggle,
    registerText,
    cells,
    handleFocusProposal,
    handleAccept,
    handleDiscardProposal,
    registerRemove,
    registerReshape,
    handlePlayToggleProposal,
    handleReshapeProposal,
    doc.id,
    doc.confidenceThreshold,
    doc.isContributor,
    reviewable,
  ]);

  return (
    // A column the height it is given: the rows' box takes what the header
    // and the new-segment row leave, and scrolls inside itself.
    <div
      className="flex h-full max-h-full min-h-0 flex-col rounded-lg border bg-card px-3 pb-2 pt-1"
      ref={containerRef}
    >
      <div className="mb-1 flex min-h-8 shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div className="flex items-baseline gap-2">
          <span className="text-sm font-medium">{t('Transcript')}</span>
          <span className="text-xs text-muted-foreground">
            {t('{n, plural, one {# segment} other {# segments}}', { n: segments.length })}
          </span>
        </div>
        {/* Wraps on a phone: the switch and its label stay together, and the
            buttons go to a line of their own. */}
        <div className="flex flex-wrap items-center gap-2">
          {playback && (
            <div className="flex items-center gap-2 whitespace-nowrap">
              <Switch
                id="transcript-play-on-focus"
                checked={!!mediaOps.autoPlayOnFocus}
                onCheckedChange={(on) => mediaOps.setAutoPlayOnFocus(on)}
              />
              <Label htmlFor="transcript-play-on-focus" className="text-xs font-normal">
                {t('Play segment on entry')}
              </Label>
            </div>
          )}
          {/* Transcribe and Clear segments, passed in by the tab: they belong
              beside what they change, but this list stays presentational. */}
          {headerActions && (
            <>
              <span className="mx-1 hidden h-5 w-px bg-border min-[520px]:block" />
              <div className="flex flex-wrap items-center gap-2">{headerActions}</div>
            </>
          )}
        </div>
      </div>

      {unsaved.length > 0 && (
        <ul
          className="mb-2 flex max-h-24 shrink-0 flex-col gap-1 overflow-y-auto"
          aria-label={t('Not saved')}
        >
          {unsaved.map((u) => (
            <li
              key={u.id}
              className="flex items-start gap-2 rounded-md border border-warning px-2 py-1 text-xs text-warning-foreground"
            >
              <span className="min-w-0 flex-1 select-text">
                {tx('Not saved, {from} to {to}: {typed}', {
                  from: formatTime(u.timeBegin),
                  to: formatTime(u.timeEnd),
                  typed: <bdi className="whitespace-pre-wrap">{u.typed}</bdi>,
                })}
              </span>
              <Button
                variant="ghost"
                size="icon"
                className="h-5 w-5 shrink-0"
                aria-label={t('Dismiss')}
                onClick={() => doc.dismissUnsavedRow(u.id)}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      )}

      {!readOnly && (
        <datalist id={SPEAKER_LIST_ID}>
          {doc.knownSpeakers.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      )}

      {/* The rows scroll inside their own box, which fills the height the tab
          gives the transcript, so a long transcript never pushes the player,
          the timeline, or the new-segment row out of reach. Focus and
          timeline picks scroll their row into view. */}
      <div
        ref={listRef}
        className="flex min-h-[6rem] flex-1 flex-col gap-1 overflow-y-auto pr-1 [overflow-anchor:none]"
        onScroll={handleListScroll}
        onPointerDownCapture={handlePressRow}
        onBlur={handleListBlur}
        // Caught here rather than in each row's own handler: keydown bubbles,
        // so one listener covers the text, the speaker and both time boxes of
        // every row, present and proposed, and adding a row cannot forget it.
        // The row move is the same, for the boxes whose own handler did not
        // claim it (a text box commits first, so it claims its own).
        onKeyDown={(e) => {
          if (e.defaultPrevented || isImeKey(e)) return;
          // F2 in a segment row opens its start for editing. A time itself,
          // reached by a screen reader, opens on Enter or Space.
          const timeText = e.target.dataset?.timeEdit;
          const opens =
            keys.is('media.editTimes', e) ||
            (timeText && !e.altKey && !e.ctrlKey && !e.metaKey && /^(Enter| )$/.test(e.key));
          if (opens) {
            const row = e.target.closest?.('[data-segment-id]');
            if (readOnly || !row || 'vadProposalRow' in row.dataset) return;
            if (e.target.closest('[data-time-editor]')) return;
            e.preventDefault();
            openTimes(row, timeText || 'begin', e.target);
            return;
          }
          const unit = unitStepOf(e);
          if (unit) {
            const row = e.target.closest?.('[data-segment-id]');
            if (!row) return;
            e.preventDefault();
            handleStep(row.dataset.segmentId, unit);
            return;
          }
          const step = rateStepOf(e);
          if (!step) return;
          e.preventDefault();
          mediaOps.handlePlaybackRateChange(mediaOps.playbackRate + step * PLAYBACK_RATE_STEP * 5);
        }}
        // A row's times open on a click, through these two for every row. The
        // press leaves the focus where it was, in the row's text or speaker,
        // which is where it goes back to when the times close.
        onMouseDown={(e) => {
          if (e.button !== 0 || !e.target.closest?.('[data-time-edit]')) return;
          e.preventDefault();
          pressedFrom.current = document.activeElement;
        }}
        onClick={(e) => {
          const time = e.target.closest?.('[data-time-edit]');
          const row = time?.closest('[data-segment-id]');
          const from = pressedFrom.current;
          pressedFrom.current = null;
          if (row && !readOnly) {
            openTimes(row, time.dataset.timeEdit, from, e.detail > 0 ? e.clientX : null);
            return;
          }
          // A click on a row's own ground, not on one of its boxes or
          // buttons, goes into its text, the caret at the end.
          const ground = e.target.closest?.('[data-segment-id]');
          if (!ground || readOnly) return;
          if (e.target.closest('input, textarea, button, [role="button"], [data-time-editor]'))
            return;
          const el = textRefs.current.get(ground.dataset.segmentId);
          if (!el || document.activeElement === el) return;
          el.focus({ preventScroll: true });
          el.setSelectionRange(el.value.length, el.value.length);
        }}
      >
        {rows.length === 0 && (
          <p className="py-2 text-sm text-muted-foreground">
            {readOnly
              ? t('No segments.')
              : t(
                  'No segments yet. Add one below, drag on the timeline, detect speech, or run a transcription service.',
                )}
          </p>
        )}
        <CanPlay.Provider value={canPlay}>{rowElements}</CanPlay.Provider>
      </div>
      {showNew && (
        <div className="mt-1 shrink-0" onFocus={() => setNewFocused(true)} onBlur={handleNewBlur}>
          <NewSegmentRow
            prevEnd={prevEnd}
            clock={clock}
            playing={isPlaying}
            readCurrentTime={readCurrentTime}
            onCreate={handleCreate}
            onMake={handleMake}
            onAlign={handleAlign}
            availableAt={availableAt}
            stretch={stretch}
            onClearStretch={handleClearStretch}
            onToggle={handleToggleFree}
            onStep={handleStep}
            onFocusRow={handleFocusNew}
            onHolds={setNewHolds}
            kept={newKept}
            textRef={newTextRef}
            documentId={doc.id}
            segments={doc.alignmentTokens}
          />
        </div>
      )}
    </div>
  );
});
