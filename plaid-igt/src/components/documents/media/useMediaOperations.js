import {
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import { TASKS, serviceSource } from '@larc-iu/plaid-client';
import { useDocumentCtx } from '../contexts/DocumentContext.jsx';
import { transcribeNotice } from './transcribeNotice.js';
import { regionsFor, regionsOf } from './transcribeRegions.js';
import {
  needsSegments,
  offersSegments,
  offersSpeakers,
  offersTranscript,
  takesSegments,
} from './speechSteps.js';
import { useDocumentModel } from '@ui/domain/useDocumentModel.js';
import {
  notifySuccess,
  notifyError,
  notifyInfo,
  notifyWarning,
  humanizeError,
} from '@/utils/feedback';
import { recordingChangeNotice } from './recordingChange.js';
import { useServiceRequest } from '@ui/hooks/useServiceRequest.js';
import { useServiceSpot } from '@ui/hooks/useServiceSpot.js';
import { transcodeToMp3 } from '../../../domain/media/transcodeToMp3.js';
import { useConfirm } from '@ui/components/shared/ConfirmProvider';
import { hasLoss } from '@ui/domain/annotationLoss.js';
import { t } from '@ui/lib/i18n.js';
import { shownOrRefused } from './shownOrRefused.js';
import { readPlaybackPosition, writePlaybackPosition } from './timelineView.js';
import {
  halfProposal,
  mergePlan,
  mergeRegions,
  previousRowId,
  proposalSplitProblem,
  splitRegion,
  transcriptOrder,
  withRegion,
  withoutRegion,
} from './proposalReshape.js';
import { mayOverlap, toMs } from '../../../domain/alignmentTimes.js';
import { proposalId } from '../../../domain/media/keptProposals.js';
import { segmentTimeIndex } from '../../../domain/media/segmentTimeIndex.js';
import { useVadProposals, VAD_METADATA_KEY } from './useVadProposals.js';
import {
  playsRange,
  proposalSelection,
  resolveSelection,
  rowSelection,
  sameSelection,
} from './selectionRow.js';
import { playFrom } from './playFrom.js';
import { settledId } from '@ui/domain/pendingIds.js';
import { detectionSummary } from './detectionSummary.js';
import { DETECT_SPEECH_BUILTIN, detectSpeechBuiltin } from './detectSpeechBuiltin.js';
import { writeRunRecord, clearRunRecord } from '@ui/domain/runRecord.js';
import { reloadAfterRun } from '@ui/lib/runReload.js';
import { keys } from '@/lib/keymap.js';
import { isEnter } from '@ui/lib/chords.js';
import { createPlaybackClock } from './playbackClock.js';
import { readTimelineView } from './timelineView.js';
import { clampZoom } from './useTimelineOperations.js';
import { useWaveform } from './useWaveform.js';
import { mediaVersionOf } from './serverEnvelope.js';
import { readRecording } from './recordingRead.js';
import { mediaFingerprintByRange } from '../../../domain/media/mediaFingerprint.js';
import { setUpload, subscribeUpload, takeEndedBy, uploadOf } from './uploadUnderWay.js';
import {
  CHANNEL_SPEAKERS_KEY,
  readChannelSpeakers,
  speakersForChannels,
  withChannelSpeaker,
} from '../../../domain/media/channelSpeakers.js';
import { channelGains, createChannelMixer } from '../../../domain/media/channelMixer.js';
import { readWavInfo } from '../../../domain/media/wavAdpcm.js';
import { lengthsDisagree } from '../../../domain/media/soundLength.js';
import { createReadAhead, holds } from './readAhead.js';
import { isVariableMp3At, seekableMp3 } from '../../../domain/media/mp3Seekable.js';

// See readAhead below.
const READ_AHEADS_UNPLAYED = 60;

// Hotkeys ignore key events from form fields, with one exception: the tab's
// own boxes (transcript rows, time boxes, the alignment popover) sit under a
// `data-media-keys` root and take the seek chords, so a transcriber can re-hear
// a stretch without leaving the row. A dialog, and the assistant composer
// (always mounted, on every tab), are text boxes like any other. A box that
// exists to be selected in (aria-readonly) keeps its keys even under the root.
const TAGS_TO_IGNORE = ['INPUT', 'TEXTAREA', 'SELECT'];
export const isTextTarget = (target) =>
  TAGS_TO_IGNORE.includes(target?.tagName) || !!target?.isContentEditable;
const takesMediaKeys = (target) =>
  !!target?.closest?.('[data-media-keys]') && target.getAttribute('aria-readonly') !== 'true';
// Space on a focused button, link or toggle is that control's own activation.
export const isActivatable = (target) =>
  !!target?.closest?.(
    'button, a, [role="button"], [role="checkbox"], [role="switch"], [role="tab"], [role="menuitem"], [role="option"]',
  );

// What a split deletes, by count: "Deletes 2 annotations that cross the
// split."
const splitLossSentence = ({ annotations = 0, links = 0 }) => {
  if (annotations && links) {
    return t(
      'Deletes {annotations, plural, one {# annotation} other {# annotations}} and {links, plural, one {# vocabulary link} other {# vocabulary links}} that cross the split.',
      { annotations, links },
    );
  }
  return links
    ? t(
        'Deletes {links, plural, one {# vocabulary link} other {# vocabulary links}} that cross the split.',
        { links },
      )
    : t(
        'Deletes {annotations, plural, one {# annotation} other {# annotations}} that cross the split.',
        { annotations },
      );
};

// MediaError.MEDIA_ERR_DECODE, named here since jsdom has no MediaError.
const MEDIA_ERR_DECODE = 3;
// A link is renewed by itself at most this often. A link lasts hours, so one
// that stops working is renewed at once, while a recording that fails for
// another reason is not asked for again and again. Measured on the page's own
// clock, which a wrong system clock cannot move.
const RELINK_INTERVAL_MS = 5 * 60 * 1000;
// A recording up to this size is read whole once the player has read its
// header, and played from that copy once it is here (see `fileUrl`). Above
// it, the player streams it by range, and the whole file is read only when
// something needs it. 200 MB is about 20 minutes of CD-quality stereo WAV,
// and the copy is held for as long as the tab shows the recording.
export const PLAY_FROM_FILE_LIMIT = 200_000_000;

// How long an ASR service may say NOTHING before the page gives up waiting.
// Not a cap on the run: the client's clock restarts on every progress event.
// It needs to be this long because a transcriber's model pass is one blocking
// call. Whisper reports "Transcribing audio…" and then says nothing until it
// has the whole transcript, which on a long recording is tens of minutes. The
// five-minute default was shorter than the work, so a working transcription
// was reported as failed and its writes landed on a document the page had
// already handed back as editable, with its baseline wiped ready for them.
const TRANSCRIBE_TIMEOUT_MS = 60 * 60 * 1000;

// The launch of a run, for its dialog (ServiceRunDialog's `onLaunch`):
// `started` settles once, with null when the run has started and with the
// reason when it did not. Settling again does nothing.
const launchOf = () => {
  let resolve;
  const started = new Promise((r) => {
    resolve = r;
  });
  const launch = {
    started,
    settled: false,
    settle: (reason = null) => {
      if (launch.settled) return;
      launch.settled = true;
      resolve(reason);
    },
  };
  return launch;
};

// What a run of each kind says on its banner and in its toasts' titles:
// speech detection, or speaker identification.
const RUN_TEXTS = {
  detect: () => ({
    running: t('Detecting speech…'),
    title: t('Speech detection'),
    complete: t('Speech detection complete'),
    failed: t('Speech detection failed'),
  }),
  speakers: () => ({
    running: t('Identifying speakers…'),
    title: t('Identify speakers'),
    complete: t('Speakers identified'),
    failed: t('Speaker identification failed'),
  }),
};

// What a speech detection stopped by something other than Stop says, so a
// banner that goes is not taken for a run that finished or broke.
const DETECT_STOPPED_ON_LEAVE = () =>
  t('Stopped when the Media tab was left. The proposals on the document are unchanged.');
const DETECT_STOPPED_ON_RESTORE = () =>
  t(
    'Stopped because other proposals are shown now, from a History version or a change made elsewhere.',
  );

// The stretch being played, with the row's id when a row's is played, so the
// row marked as playing is that row and not another speaker's at its times.
const playingOf = (range) => ({
  start: range.start,
  end: range.end,
  ...(range.id != null ? { id: range.id } : {}),
});

// A row's stretch, `range` with an id, at the times the row has now.
const liveRange = (range, tokens, proposals) => {
  if (range?.id == null) return range;
  const row =
    resolveSelection({ ...range, kind: 'segment' }, tokens) ??
    resolveSelection({ ...range, kind: 'proposal' }, tokens, proposals);
  return row ? { ...range, start: row.start, end: row.end } : range;
};

// A Transcribe request let go because it was stopped before the server took it.
const LET_GO = Symbol('let go');

// A channel of a recording with a speaker on each, by its speaker, as a step
// of a run over several.
const channelName = (run) => run?.speaker || t('Channel {n}', { n: (run?.channel ?? 0) + 1 });

// How far playback moves between two keepings of its place while it plays,
// in seconds of the recording.
const POSITION_KEEP_EVERY = 2;

// Per-user listening preferences. They shape how the recording is heard, not
// what is stored, so they live in the browser like the copy-as-IGT favorite.
const RATE_KEY = 'plaid_igt_playback_rate';
const LOOP_KEY = 'plaid_igt_loop_segment';
const AUTOPLAY_KEY = 'plaid_igt_play_on_focus';
// 0.25 is the slowest Firefox will still play audibly (it mutes below), and
// Chrome plays it too.
export const PLAYBACK_RATE_MIN = 0.25;
export const PLAYBACK_RATE_MAX = 5;
export const PLAYBACK_RATE_STEP = 0.05;
// Snap a rate onto the slider's grid and into its range.
const clampRate = (rate) => {
  const n = Number(rate);
  if (!Number.isFinite(n)) return 1;
  const snapped = Math.round(n / PLAYBACK_RATE_STEP) * PLAYBACK_RATE_STEP;
  return Number(Math.min(PLAYBACK_RATE_MAX, Math.max(PLAYBACK_RATE_MIN, snapped)).toFixed(2));
};

const readStored = (key, fallback, parse) => {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const value = parse(raw);
    return value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
};
const writeStored = (key, value) => {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // A full or blocked store only loses the preference for next time.
  }
};
const parseRate = (raw) => {
  const n = Number(raw);
  return Number.isFinite(n) ? clampRate(n) : undefined;
};
const parseBool = (raw) => (raw === 'true' ? true : raw === 'false' ? false : undefined);

// Media tab operations, backed by the shared IgtDocument. This hook OWNS all
// transient media UI state (playback position, selection, popover, ASR options)
// as local React state, and delegates every mutation to the domain model
// (doc.uploadMedia/deleteMedia/clearAlignments/etc., each queued behind the
// write in flight, with a toast and a reload on error). The returned object is the
// single source the timeline + player read from.
// `transcriptKeys`: whether the transcript and the timeline are on the page, and
// the keys that act on their selection with them. The Align view has keys of
// its own.
export const useMediaOperations = ({ transcriptKeys = true } = {}) => {
  const { doc, client, acquireWriteLock, runSlot, canWrite, readOnly } = useDocumentCtx();
  useDocumentModel(doc);
  const confirm = useConfirm();

  const project = doc.project;

  const mediaElementRef = useRef(null);
  const autoScrollToTimeRef = useRef(null);

  // The player's element, in state as well as in the ref. The ref is for the
  // imperative work here (seek, play, pause), which always runs after the
  // element has registered. The state is for everything downstream: the
  // timeline derives its needle and its click target from the element, and a
  // ref re-renders nothing, so the timeline was blind to the element until
  // some unrelated change happened to re-render it.
  const [mediaElement, setMediaElementState] = useState(null);

  // Local media UI state. The position is `clock`, exact and updated every
  // frame while playing, outside React (playbackClock.js). What draws it reads
  // it there: the needle and the seek bar every frame or nearly, the readouts
  // and the transcript's playing row a few times a second while playing
  // (useRunningTime), so the tab as a whole does not re-render as it plays.
  const [clock] = useState(createPlaybackClock);
  const setCurrentTime = useCallback((time) => clock.set(time), [clock]);
  // The recording's length: the element's once it has read the file's header,
  // and until then the length the server read from it at upload (the
  // document's mediaDuration, when the format is one it reads). So the
  // timeline lays out its segments from the document alone and never waits on
  // the recording's first bytes, which on a slow line share it with the
  // whole-file read for the waveform.
  const [elementDuration, setDuration] = useState(0);
  const storedDuration = doc.document?.mediaDuration;
  const duration = elementDuration > 0 ? elementDuration : storedDuration > 0 ? storedDuration : 0;
  const [isPlaying, setIsPlaying] = useState(false);
  const [volume, setVolume] = useState(0.8);
  // Always-current mirror of `volume` so the (deps-`[]`) media-element
  // registration callback can apply the latest value without a stale closure.
  const volumeRef = useRef(0.8);
  // As set: a row's kind and id with its times, or a stretch (selectionRow.js).
  // What the tab reads is `selection`, below, the row's as it stands now.
  const [rawSelection, setSelection] = useState(null);
  // Let the selection go when it is this row (by id) or this stretch: its
  // segment or proposal was deleted.
  const letGoOf = useCallback((start, end, id = null) => {
    setSelection((sel) => {
      if (!sel) return sel;
      const mine = sel.id != null ? sel.id === id : sel.start === start && sel.end === end;
      return mine ? null : sel;
    });
  }, []);
  const [playingSelection, setPlayingSelection] = useState(null);
  // `{ start, end }` of the segment or proposal picked, or `{ start, end,
  // free: true }` for a stretch dragged out on the timeline, which the
  // new-segment row takes.
  // A click on a timeline segment asks the transcript to focus that row. A
  // fresh object per request, so the same segment can be asked for twice.
  const [segmentFocusRequest, setSegmentFocusRequest] = useState(null);
  const requestSegmentFocus = useCallback(
    (id) => setSegmentFocusRequest({ id, at: Date.now() }),
    [],
  );
  // The zoom this document's timeline was left at, so the first frame is
  // drawn at it (the timeline puts its scroll back once the length is known).
  const [pixelsPerSecond, setPixelsPerSecond] = useState(() => {
    const view = readTimelineView(doc.document.id);
    return view ? clampZoom(view.pixelsPerSecond) : 25;
  });
  // `{ name, loaded, total, perSpeaker, abort, model }` while a file is going up,
  // else null, kept with the document so a tab mounted while it goes shows it
  // (uploadUnderWay.js). `total` is the request body (the file plus a few
  // bytes of multipart framing), `abort` the upload's AbortController.
  const subscribeToUpload = useCallback((listener) => subscribeUpload(doc, listener), [doc]);
  const underWay = useSyncExternalStore(subscribeToUpload, () => uploadOf(doc));
  const uploadProgress = underWay && !underWay.converting ? underWay : null;
  const isUploading = !!uploadProgress;
  // `{ name, fraction }` while a recording is being converted for its upload,
  // else null, kept with the document as the upload is.
  const convertProgress = underWay?.converting ? underWay : null;
  // An upload another model of this document sent (the document was left and
  // opened again while it went) wrote the recording there: once it has ended,
  // this one reads the document, now or when its Media tab is next open.
  useEffect(() => {
    if (underWay) return;
    const sender = takeEndedBy(doc);
    if (sender && sender !== doc) doc.reload();
  }, [underWay, doc]);

  // Listening preferences (see the *_KEY constants). `playbackRateRef` mirrors
  // the state for the deps-`[]` element registration, like `volumeRef`.
  const [playbackRate, setPlaybackRate] = useState(() => readStored(RATE_KEY, 1, parseRate));
  const playbackRateRef = useRef(playbackRate);
  const [loopSegment, setLoopSegmentState] = useState(() => readStored(LOOP_KEY, false, parseBool));
  const [autoPlayOnFocus, setAutoPlayOnFocusState] = useState(() =>
    readStored(AUTOPLAY_KEY, false, parseBool),
  );

  // ASR service hook
  const {
    availableServices,
    isDiscovering,
    discoverServices,
    isProcessing,
    requestService,
    cancelRequest,
    hasServices,
  } = useServiceRequest(client);

  // The three integration spots on this tab, the three steps of its one
  // dialog (speechSteps.js). Each offers the services online for its task
  // whose last written product is its step's, and speech detection also
  // offers the in-browser model. Speaker identification is a detect-speech
  // service that writes speakers.
  const transcribeSpot = useServiceSpot({
    task: TASKS.TRANSCRIBE,
    include: offersTranscript,
    project,
    services: availableServices,
    storageId: 'transcribe',
  });
  // In the interface's language, which holds for the page's life.
  const detectBuiltins = useMemo(() => [detectSpeechBuiltin()], []);
  const detectSpot = useServiceSpot({
    task: TASKS.DETECT_SPEECH,
    include: offersSegments,
    project,
    services: availableServices,
    builtins: detectBuiltins,
    storageId: 'detect_speech',
  });
  const speakersSpot = useServiceSpot({
    task: TASKS.DETECT_SPEECH,
    include: offersSpeakers,
    project,
    services: availableServices,
    storageId: 'identify_speakers',
  });

  // The media endpoint needs auth, and a <video src> can't carry an
  // Authorization header. A login token in the URL (`?token=`) put a 30-day
  // credential in proxy logs and in "Copy video address", and handing the
  // element a blob: URL of the whole file instead meant nothing played until
  // every byte had arrived. So the element gets a media LINK
  // (`documents.mediaLink`): the recording's URL with a token that opens that
  // one recording, for a few hours, and nothing else. The element streams it
  // and seeks by range at once.
  //
  // The waveform and speech detection may still read the whole file, so it is
  // fetched as well, through the same link (this page's own session, never
  // whichever login another tab left in storage), behind the player and never
  // holding it up: it starts once the element has read the file's header, or
  // has failed for good. Started with the link, on a slow line it took most of
  // the bandwidth from the element's first read, and the player waited seconds
  // for it.
  //
  // A recording of up to PLAY_FROM_FILE_LIMIT is read whole in any case, and
  // the element plays that copy once it is here: streamed, every seek to a
  // stretch the element has not read waits a round trip or more before it
  // plays (the owner, 2026-12-13: "that pause also happens if i just seek
  // somewhere and hit play"). A longer one is read whole only once something
  // needs it (`wantWhole`): the waveform when neither the browser's cache nor
  // core has its envelope (core keeps one for a PCM WAV), speech detection
  // when it runs, and the recording's print when the document keeps proposals
  // and a read by range gave none. An hour of WAV is 700 MB, which the
  // waveform no longer waits on and a reader who only reads the transcript
  // never fetches.
  //
  // An MP3 of variable bitrate is the exception: the element seeks wrong in it
  // by seconds, so it is always read whole and nothing plays until it is here
  // and the element has it in a form it seeks right in (mp3Seekable.js).
  const mediaSrcUrl = doc.document.mediaUrl;
  const documentId = doc.document.id;
  // `url` is the link the element plays. `key` is the versioned media URL,
  // which names the recording for anything cached per recording (the
  // waveform). `blob` is the whole file, once it has arrived, and `reading`
  // the read of it under way (recordingRead.js), which the waveform draws
  // from as it comes. `print` is the recording's print (mediaFingerprint.js),
  // read from the link by range as the whole-file read starts. `variable` is
  // whether it is an MP3 of variable bitrate, undefined until known, and
  // `readError` why the whole file could not be read.
  const [media, setMedia] = useState({ url: null, blob: null, key: null });
  const [isLoadingMedia, setIsLoadingMedia] = useState(false);
  const [mediaLoadError, setMediaLoadError] = useState(null);
  // A link that stopped working is asked for again (see relinkMedia).
  // `renewedAt` is when that last happened by itself, so it cannot become a
  // loop over a file that fails for some other reason.
  const relinkRef = useRef({ key: null, renewedAt: null, resume: null });
  // The whole-file read of the recording on screen, for a renewal to start
  // when the first link never arrived and so never started it.
  const readWholeRef = useRef(null);
  // The whole-file read waiting for the element to have its header (above).
  const waitingWholeRef = useRef(null);
  const mediaBlobRef = useRef(null);
  mediaBlobRef.current = media.blob;
  // The length and lanes the waveform is drawn at, for the whole-file read to
  // compute a WAV's envelope as it comes (set below, once they are known).
  const envelopeAskRef = useRef(null);
  // Whether the element is done with its first read of this recording
  // (`ready`), and whether anything has asked for the whole file (`wanted`).
  const wholeGateRef = useRef({ ready: false, wanted: false });
  // The print by range of the recording on screen, waiting for the element.
  const printByRangeRef = useRef(null);
  // Those waiting on the whole file (loadMediaBlob), told when it comes or
  // its read fails.
  const blobWaitersRef = useRef([]);

  useEffect(() => {
    // Clear eagerly so a stale recording never shows under a new (or deleted)
    // media file while the requests below are still in flight.
    setMedia({ url: null, blob: null, key: null });
    setMediaLoadError(null);
    // Another recording's length is not this one's: the stored one stands in
    // until the element reads it.
    setDuration(0);
    relinkRef.current = { key: mediaSrcUrl, renewedAt: null, resume: null };
    readWholeRef.current = null;
    waitingWholeRef.current = null;
    wholeGateRef.current = { ready: false, wanted: false };
    printByRangeRef.current = null;
    for (const resolve of blobWaitersRef.current.splice(0)) resolve(null);
    // The element may still be reading the old link, and an error from it is
    // not this recording's. Another recording starts at its start, and so does
    // the needle.
    mediaElementRef.current?.pause();
    setCurrentTime(0);
    if (!mediaSrcUrl) {
      setIsLoadingMedia(false);
      return undefined;
    }

    let cancelled = false;
    const reading = new AbortController();
    setIsLoadingMedia(true);

    // `limit`: read it only if it is no longer than that (the read nothing
    // asked for, above).
    const readWhole = async (url, limit = null) => {
      readWholeRef.current = null;
      try {
        const ask = envelopeAskRef.current;
        const read = readRecording(url, {
          key: mediaSrcUrl,
          envelope: ask?.duration > 0 ? ask : null,
          signal: reading.signal,
          limit,
        });
        setMedia((m) => ({ ...m, reading: read, readError: null }));
        const blob = await read.blob;
        if (!cancelled) setMedia((m) => ({ ...m, blob }));
      } catch (error) {
        if (cancelled) return;
        // Too long to read unasked: streamed it stays, and read whole once
        // something asks, at once if something asked meanwhile.
        if (error?.overLimit) {
          setMedia((m) => ({ ...m, reading: null }));
          if (wholeGateRef.current.wanted) readWhole(url);
          else readWholeRef.current = readWhole;
          return;
        }
        // The waveform draws a flat line and detection stays off, which say
        // enough, until a renewed link reads it again. Only an MP3 of
        // variable bitrate does not play without it, and says so.
        readWholeRef.current = readWhole;
        const readError = humanizeError(error, t('The media could not be loaded.'));
        setMedia((m) => ({ ...m, readError }));
        for (const resolve of blobWaitersRef.current.splice(0)) resolve(null);
        console.error('Failed to read the whole recording:', error);
      }
    };
    // The print by range, read once the element has its header (below):
    // `printDone` once it has answered, with a print or with none.
    printByRangeRef.current = (url) => {
      printByRangeRef.current = null;
      mediaFingerprintByRange(url, { signal: reading.signal })
        .catch(() => null)
        .then((print) => {
          if (!cancelled) setMedia((m) => ({ ...m, print: print ?? null, printDone: true }));
        });
    };

    (async () => {
      try {
        const link = await client.documents.mediaLink(documentId);
        if (cancelled) return;
        setMedia((m) => ({ ...m, url: link.url, key: mediaSrcUrl }));
        waitingWholeRef.current = readWhole;
      } catch (error) {
        if (cancelled) return;
        readWholeRef.current = readWhole;
        console.error('Failed to load media:', error);
        setMediaLoadError(humanizeError(error, t('The media could not be loaded.')));
      } finally {
        if (!cancelled) setIsLoadingMedia(false);
      }
    })();

    return () => {
      cancelled = true;
      waitingWholeRef.current = null;
      reading.abort();
    };
  }, [client, documentId, mediaSrcUrl, setCurrentTime]);

  // Asked of every link, beside the element's own first read, so nothing waits
  // longer for it: the first may never have come, or have stopped working
  // before it answered.
  useEffect(() => {
    if (!media.url) return undefined;
    const reading = new AbortController();
    isVariableMp3At(media.url, { signal: reading.signal }).then((variable) => {
      if (!reading.signal.aborted) {
        setMedia((m) => ({ ...m, variable: m.variable || variable }));
      }
    });
    return () => reading.abort();
  }, [media.url]);

  // The whole-file read, once the element is done with its first one, up to
  // PLAY_FROM_FILE_LIMIT when nothing has asked for it.
  const startWaitingWhole = useCallback(() => {
    const readWhole = waitingWholeRef.current;
    waitingWholeRef.current = null;
    if (readWhole && mediaUrlRef.current) {
      readWhole(mediaUrlRef.current, wholeGateRef.current.wanted ? null : PLAY_FROM_FILE_LIMIT);
    }
  }, []);
  // The element is done with its first read of this recording: the print by
  // range may start, and the whole-file read.
  const elementDone = useCallback(() => {
    wholeGateRef.current.ready = true;
    startWaitingWhole();
    if (printByRangeRef.current && mediaUrlRef.current) {
      printByRangeRef.current(mediaUrlRef.current);
    }
  }, [startWaitingWhole]);
  // Ask for the whole file. A read that failed is tried again.
  const wantWhole = useCallback(() => {
    wholeGateRef.current.wanted = true;
    if (wholeGateRef.current.ready) startWaitingWhole();
    if (!mediaBlobRef.current && readWholeRef.current && mediaUrlRef.current) {
      readWholeRef.current(mediaUrlRef.current);
    }
  }, [startWaitingWhole]);
  useEffect(() => {
    if (media.variable) wantWhole();
  }, [media.variable, wantWhole]);
  // The whole file, read for whoever asks: null when its read fails or the
  // recording changes first.
  const loadMediaBlob = useCallback(() => {
    if (mediaBlobRef.current) return Promise.resolve(mediaBlobRef.current);
    const waiting = new Promise((resolve) => blobWaitersRef.current.push(resolve));
    wantWhole();
    return waiting;
  }, [wantWhole]);

  // The URL the element has loaded, null from the moment another is on its way
  // to it (see `mediaReady`).
  const loadedUrlRef = useRef(null);
  // The version of the recording that URL is of, which a place in it is kept
  // with (timelineView.js). The document may name another by then, one put in
  // its place while this one is still in the element.
  const loadedVersionRef = useRef(null);
  // The URL the element is given (`srcUrl` below, set at each render).
  const srcUrlRef = useRef(null);
  // Whether the element seeks right in what it is given (`seeksRight` below).
  const seeksRightRef = useRef(false);
  // The element, only once it has its file and seeks right in it.
  const playableElement = useCallback(() => {
    const el = mediaElementRef.current;
    const url = srcUrlRef.current;
    return el && url && loadedUrlRef.current === url && seeksRightRef.current ? el : null;
  }, []);

  // Ask for a new link and carry on from where playback was. `force` is the
  // person asking (Try again), which is always honoured.
  const renewLink = useCallback(
    ({ force = false } = {}) => {
      const relink = relinkRef.current;
      if (!relink.key) return false;
      const now = performance.now();
      if (!force && relink.renewedAt !== null && now - relink.renewedAt < RELINK_INTERVAL_MS) {
        return false;
      }
      if (!force) relink.renewedAt = now;
      // Read off an element that has its file. One whose last link never
      // loaded is at 0, and the place kept for that link stands.
      const el = playableElement();
      if (el) relink.resume = { time: el.currentTime, playing: !el.paused };
      const key = relink.key;
      setMediaLoadError(null);
      client.documents
        .mediaLink(documentId)
        .then((link) => {
          if (relinkRef.current.key !== key) return;
          // The same link again (it cannot be, as core mints them, but a
          // player handed the src it has does nothing at all) is reloaded.
          if (link.url === mediaUrlRef.current) mediaElementRef.current?.load();
          setMedia((m) => ({ ...m, url: link.url, key }));
          // A whole-file read that never started or failed goes behind the
          // element again.
          if (!mediaBlobRef.current && readWholeRef.current) {
            waitingWholeRef.current = readWholeRef.current;
            readWholeRef.current = null;
          }
        })
        .catch((error) => {
          if (relinkRef.current.key !== key) return;
          console.error('Failed to load media:', error);
          setMediaLoadError(humanizeError(error, t('The media could not be loaded.')));
        });
      return true;
    },
    [client, documentId, playableElement],
  );

  // The element could not read its link. A link stops working when it
  // expires or the session ends, and the element says only that it failed,
  // with a code: a file that does not decode is the file's fault, and a new
  // link would fail the same way. Returns whether a new link is on its way,
  // so the player says nothing until it is not.
  // A failure for good starts the whole-file read all the same: a file the
  // element cannot play may still decode for the waveform.
  const relinkMedia = useCallback(
    (code) => {
      // No link for this recording has been handed over yet: the error is
      // the old recording's.
      if (!mediaUrlRef.current) return false;
      const renewing = code !== MEDIA_ERR_DECODE && renewLink();
      if (!renewing) elementDone();
      return renewing;
    },
    [renewLink, elementDone],
  );
  const retryMedia = useCallback(() => renewLink({ force: true }), [renewLink]);

  // A recording deleted or replaced by someone else is said so once the
  // document is read again (recordingChange.js), with what a write refused
  // for it left unsaved. This page's own delete is not: it shows at once,
  // and the flag is up while it does.
  const ownDeleteRef = useRef(false);
  // While this tab is shown, a write refused for a change to the recording
  // is this notice's to say (mutations/alignment.js).
  useEffect(() => doc.watchRecording?.(), [doc]);
  const seenMediaRef = useRef({ id: doc.document.id, url: mediaSrcUrl });
  useEffect(() => {
    const seen = seenMediaRef.current;
    seenMediaRef.current = { id: doc.document.id, url: mediaSrcUrl };
    if (seen.id !== doc.document.id) return;
    const notice = recordingChangeNotice(seen.url, mediaSrcUrl, {
      ownDelete: ownDeleteRef.current,
      notSaved: seen.url !== mediaSrcUrl ? doc.takeRecordingRefusal?.(mediaSrcUrl) : null,
    });
    if (notice) notifyWarning(notice.message, notice.title);
  }, [doc, doc.document.id, mediaSrcUrl]);

  // The whole file, once it is here and no longer than PLAY_FROM_FILE_LIMIT,
  // is what the element plays (`fileUrl`, a blob: URL of it), so that a seek
  // anywhere plays at once. An MP3 is handed over in a form the element seeks
  // right in (mp3Seekable.js), one of variable bitrate whatever its length.
  // The element is handed it at its next pause, never in the middle of a play,
  // and goes on from where it was (handleMediaLoaded).
  // The URL is let go with the file: another recording, or the tab left.
  // Kept with the file it is a URL of, and used only while that file is the
  // one on screen: the render after another recording comes in, before the
  // effect below lets the URL go, would otherwise still hand the element the
  // old one.
  const [file, setFile] = useState(null); // { blob, url }
  const variableMp3 = media.variable;
  const playsFile = !!media.blob && (media.blob.size <= PLAY_FROM_FILE_LIMIT || !!variableMp3);
  useEffect(() => {
    const blob = media.blob;
    if (!playsFile) return undefined;
    let url = null;
    const el = mediaElementRef.current;
    // The recording this file is. A pause that comes once another recording
    // is on its way (the replace pauses the element) is not this file's
    // moment, and its position is not the new recording's.
    const key = relinkRef.current.key;
    // The element drops where it is with its old source, so its place is read
    // and the file handed to it in one go. Rendered later, a seek made in
    // between (a click on the seek bar as the file arrives) was lost.
    const swap = () => {
      if (relinkRef.current.key !== key) return;
      if (el) {
        relinkRef.current.resume = { time: el.currentTime, playing: false };
        loadedUrlRef.current = null;
      }
      flushSync(() => setFile({ blob, url }));
    };
    // Its pause is told a moment after it was made. An element played again
    // by then is in the middle of a play, and is left to its next pause.
    const onPause = () => {
      if (!el.paused) return;
      el.removeEventListener('pause', onPause);
      swap();
    };
    // After this effect: nothing can be rendered at once inside one.
    let gone = false;
    const seekable = seekableMp3(blob).catch((error) => {
      console.error('Could not list the frames of the recording:', error);
      return null;
    });
    seekable.then((mp4) => {
      if (gone) return;
      url = URL.createObjectURL(mp4 ?? blob);
      if (!el || el.paused) swap();
      else el.addEventListener('pause', onPause);
    });
    return () => {
      gone = true;
      el?.removeEventListener('pause', onPause);
      if (!url) return;
      setFile((f) => (f?.url === url ? null : f));
      URL.revokeObjectURL(url);
    };
  }, [media.blob, playsFile]);
  const fileUrl = file && file.blob === media.blob ? file.url : null;
  const srcUrl = fileUrl ?? media.url;
  // Whether the element plays from the time it is sent to in `srcUrl`: not
  // known for the link until a short read of it has answered, and never in an
  // MP3 of variable bitrate, which waits for its file.
  const seeksRight = !!fileUrl || variableMp3 === false;
  seeksRightRef.current = seeksRight;
  const waitingForFile = !!media.url && !!variableMp3 && !fileUrl;
  const authenticatedMediaUrl = srcUrl;
  const mediaBlob = media.blob;
  const mediaBlobKey = media.key;

  // The list as stored (channelSpeakers.js). The speaker on each channel is
  // read from it below, once the channel count is known.
  const storedChannelSpeakers = doc.storedMetadata[CHANNEL_SPEAKERS_KEY];
  const storedSpeakers = useMemo(
    () => readChannelSpeakers({ [CHANNEL_SPEAKERS_KEY]: storedChannelSpeakers }),
    [storedChannelSpeakers],
  );

  // The waveform's envelope, decoded once per recording, with an envelope per
  // channel when the channels are speakers. The decode is also where the
  // channel count comes from for anything but a WAV.
  envelopeAskRef.current = { duration, perChannel: !!storedSpeakers };
  // Core's envelope of the recording, at the version on screen.
  const fetchEnvelope = useCallback(
    (perChannel, { onChunk, signal } = {}) =>
      client.documents.mediaEnvelope
        ? client.documents.mediaEnvelope(documentId, {
            version: mediaVersionOf(mediaSrcUrl) ?? undefined,
            lanes: perChannel,
            // An hour's is 7 MB gzipped, a minute on a slow line. It is drawn
            // as it comes, and the rest waits for it as long as it takes.
            timeout: 0,
            onChunk,
            signal,
          })
        : Promise.resolve(null),
    [client, documentId, mediaSrcUrl],
  );
  const waveform = useWaveform({
    mediaBlob,
    mediaKey: mediaBlobKey ?? null,
    duration,
    perChannel: !!storedSpeakers,
    reading: media.reading ?? null,
    fetchEnvelope,
  });
  // The waveform reads the whole file only when nothing else had its
  // envelope.
  useEffect(() => {
    if (waveform.needsFile) wantWhole();
  }, [waveform.needsFile, wantWhole]);
  // `{ sound, length }` when the recording's decoded sound and the player's
  // length for it disagree (soundLength.js), else null: the player's clock
  // then is not the sound's, and the player says so.
  const soundLength = waveform.sound;
  const lengthMismatch = useMemo(
    () =>
      lengthsDisagree(elementDuration, soundLength)
        ? { sound: soundLength, length: elementDuration }
        : null,
    [elementDuration, soundLength],
  );
  // Whoever waits on the whole file has it.
  useEffect(() => {
    if (mediaBlob) for (const resolve of blobWaitersRef.current.splice(0)) resolve(mediaBlob);
  }, [mediaBlob]);

  // How many channels the recording has: off a WAV's header the moment the
  // file is here, else from the decode. Null until known.
  const [headerChannels, setHeaderChannels] = useState(null);
  useEffect(() => {
    setHeaderChannels(null);
    if (!mediaBlob || typeof mediaBlob.slice !== 'function') return undefined;
    let live = true;
    const read = async (from, to) =>
      new Uint8Array(await mediaBlob.slice(from, Math.min(to, mediaBlob.size)).arrayBuffer());
    readWavInfo(read, mediaBlob.size).then(
      (info) => {
        if (live && info?.channels > 0) setHeaderChannels(info.channels);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [mediaBlob]);
  const channelCount = waveform.channelCount ?? headerChannels;
  const channelCountRef = useRef(channelCount);
  channelCountRef.current = channelCount;

  // The speaker on each channel, when the document says. Null for a recording
  // uploaded plainly, and for a list sized for another recording (one a
  // History restore brought back, say): its channels are not speakers, and
  // the tab treats it as it always did. Everything per channel reads this.
  const channelSpeakers = useMemo(
    () => speakersForChannels(storedSpeakers, channelCount),
    [storedSpeakers, channelCount],
  );
  const channelSpeakersRef = useRef(channelSpeakers);
  channelSpeakersRef.current = channelSpeakers;

  // Which channels are heard: a view setting, kept nowhere, and back to all
  // of them with another recording.
  const [channelMix, setChannelMix] = useState(() => ({ muted: new Set(), solo: new Set() }));
  useEffect(() => setChannelMix({ muted: new Set(), solo: new Set() }), [mediaSrcUrl]);
  const toggledIn = (mix, key, i) => {
    const next = new Set(mix[key]);
    if (next.has(i)) next.delete(i);
    else next.add(i);
    return { ...mix, [key]: next };
  };
  const toggleChannelMute = useCallback((i) => setChannelMix((m) => toggledIn(m, 'muted', i)), []);
  const toggleChannelSolo = useCallback((i) => setChannelMix((m) => toggledIn(m, 'solo', i)), []);
  // The channels are not speakers after all: the recording then plays and
  // shows as any other. It asks first, as nothing puts the speakers back.
  const removeChannelSpeakers = useCallback(async () => {
    if (
      !(await confirm({
        title: t('Remove speakers per channel?'),
        description: t('Removes the speaker from every channel. This cannot be undone.'),
        confirmLabel: t('Remove'),
        destructive: true,
      }))
    ) {
      return;
    }
    doc
      .setMetadataKeys({ [CHANNEL_SPEAKERS_KEY]: null }, 'Remove speakers per channel') // i18n-ignore: an audit label
      .catch((err) => console.error('Could not remove the channel speakers:', err));
  }, [doc, confirm]);

  // Whether the element has read the file it was handed. The file arrives
  // whole after the tab opens, and the transcript rows and the keys are live
  // before it does. A seek or a play made on an element with no file yet is
  // lost: the load puts the playhead back to 0 and aborts the play. So every
  // path that moves or plays the element waits for this, keyed to the URL so
  // that a new file loading in place of the old one waits again. The player
  // reports it from `loadedmetadata`. The ref is for the callbacks below, which
  // keep their identity across renders.
  const [loadedUrl, setLoadedUrl] = useState(null);
  const mediaReady = !!srcUrl && loadedUrl === srcUrl && seeksRight;
  // Whether the element is taking the whole file in place of the link it has
  // loaded. A play can be asked for then: it is kept until the file has loaded
  // (`swapping`).
  const mediaSwapping = !!fileUrl && !!loadedUrl && loadedUrl === media.url;
  const waitError = waitingForFile ? (media.readError ?? null) : null;
  // The link, for what reads the recording over the network. The element
  // plays `srcUrl`, the link or the file once it is here.
  const mediaUrlRef = useRef(media.url);
  mediaUrlRef.current = media.url;
  srcUrlRef.current = srcUrl;
  const fileUrlRef = useRef(fileUrl);
  fileUrlRef.current = fileUrl;
  const handleMediaLoaded = useCallback(
    (url) => {
      loadedUrlRef.current = url;
      loadedVersionRef.current = mediaVersionOf(relinkRef.current.key);
      setLoadedUrl(url);
      setMediaLoadError(null);
      elementDone();
      // A new link for the same recording goes on from where the old one was.
      const resume = relinkRef.current.resume;
      const el = mediaElementRef.current;
      if (resume && el) {
        relinkRef.current.resume = null;
        // A place asked for since the new link was set (the element holds it
        // until it has loaded) stands.
        if (!(el.currentTime > 0)) el.currentTime = resume.time;
        if (resume.playing) el.play().catch(() => {});
        return;
      }
      // A recording opened again goes on from where this browser left it.
      const kept = readPlaybackPosition(doc.id, loadedVersionRef.current);
      if (el && kept > 0 && !(el.currentTime > 0) && kept < el.duration) {
        el.currentTime = kept;
        setCurrentTime(kept);
      }
    },
    [elementDone, doc, setCurrentTime],
  );
  // What a play or a pause asked for while the element takes another source of
  // this recording (the whole file in place of the link, or a renewed link) is
  // kept in, `{ time, playing }`, and done from once that has loaded
  // (handleMediaLoaded). Null when the element has its file, and before the
  // first load, when there is nothing to go on from and the ask is dropped.
  const swapping = useCallback(
    () => (playableElement() ? null : relinkRef.current.resume),
    [playableElement],
  );

  // Get alignment token layer and tokens
  const alignmentTokenLayer = doc.layerInfo.alignmentTokenLayer;
  const alignmentTokens = doc.alignmentTokens || [];

  // Speech detection. Proposals live in the tab, never on the server, until
  // someone types into one. See useVadProposals.js for why.
  // The cuts ride on the document so they outlive the tab. A reader cannot
  // write them, and a failed write is not worth interrupting anyone over: the
  // proposals are still on screen either way.
  const persistCuts = useCallback(
    (payload, operation) => {
      doc.setMetadataKeys({ [VAD_METADATA_KEY]: payload ?? null }, operation).catch((err) => {
        console.error('Could not keep the detected cuts:', err);
      });
    },
    [doc],
  );
  const vad = useVadProposals({
    mediaBlob,
    loadMediaBlob,
    mediaPrint: media.print ?? null,
    mediaKey: mediaSrcUrl,
    alignmentTokens,
    params: detectSpot.params.coercedValues,
    methodKey: detectSpot.selection,
    // Kept on the document, so the built-in's name goes in English, as data.
    methodName: (() => {
      const chosen = detectSpot.options.find((o) => o.value === detectSpot.selection);
      return chosen?.builtin ? DETECT_SPEECH_BUILTIN.label : (chosen?.label ?? null);
    })(),
    saved: doc.storedMetadata[VAD_METADATA_KEY] ?? null,
    onPersist: canWrite ? persistCuts : null,
  });
  // The speaker on a channel, written to the document and shown at once. The
  // channel's proposals in its name, or in none, are the new one's: typed
  // into, they would bring the old name back. One a segment hides stays as it
  // is: in another name than the segment's it would come back over it.
  const { reshape: reshapeProposals } = vad;
  const setChannelSpeaker = useCallback(
    (i, name) => {
      const was = channelSpeakersRef.current?.[i] ?? '';
      const next = withChannelSpeaker(
        channelSpeakersRef.current,
        i,
        name,
        channelCountRef.current ?? 0,
      );
      const operation = `${next[i] ? 'Set' : 'Clear'} speaker of channel ${i + 1}`; // i18n-ignore: an audit label
      doc.setMetadataKeys({ [CHANNEL_SPEAKERS_KEY]: next }, operation).catch((err) => {
        console.error('Could not save the channel speaker:', err);
      });
      const speaker = next[i] || undefined;
      const segments = segmentTimeIndex(doc.alignmentTokens);
      const hidden = (r) =>
        segments.some(
          r.timeBegin,
          r.timeEnd,
          (tok) => !mayOverlap({ metadata: { speaker: r.speaker ?? '' } }, tok),
        );
      const theirs = (r) =>
        r.channel === i && (!r.speaker || r.speaker === was) && r.speaker !== speaker && !hidden(r);
      reshapeProposals(
        (regions) =>
          regions.some(theirs) ? regions.map((r) => (theirs(r) ? { ...r, speaker } : r)) : regions,
        speaker ? 'speaker' : 'clearSpeaker',
      );
    },
    [doc, reshapeProposals],
  );
  // Proposals kept on the document are shown at once, and dropped if the
  // recording's print, when it lands, says they are another recording's.
  // Proposals to keep (a service's, a split's other half) are kept once the
  // print is known. A recording too small to print by range is printed from
  // the whole file, read for that alone, in either case.
  const keptProposals = !!doc.storedMetadata[VAD_METADATA_KEY];
  const proposalsShown = vad.hasAnalysis;
  useEffect(() => {
    if ((keptProposals || proposalsShown) && media.printDone && !media.print) wantWhole();
  }, [keptProposals, proposalsShown, media.printDone, media.print, wantWhole]);

  // The selection as it stands: a row's takes the row's current times, and
  // goes with the row. The same object while nothing in it changes, so what
  // reads it is not drawn again for a write elsewhere.
  const resolvedSelection = resolveSelection(rawSelection, alignmentTokens, vad.proposals);
  const selectionRef = useRef(resolvedSelection);
  if (!sameSelection(selectionRef.current, resolvedSelection)) {
    selectionRef.current = resolvedSelection;
  }
  const selection = selectionRef.current;
  // What a run of speech detection found, said once its proposals are drawn:
  // a run lands them in one update, and its count is what the transcript
  // shows. Nothing found, or nothing left to propose, warns.
  // A detection run with a step after it (`landingRef`) is handed the
  // proposals instead, and the last step's toast says how it went: only
  // finding nothing is said here.
  const landedSeen = useRef(vad.landed);
  const landingRef = useRef(null);
  // The kind of the run whose proposals landed last (RUN_TEXTS).
  const landedKindRef = useRef('detect');
  useEffect(() => {
    if (vad.landed === landedSeen.current) return;
    landedSeen.current = vad.landed;
    const landing = landingRef.current;
    landingRef.current = null;
    const { found, text } = detectionSummary(vad, detectSpot.options);
    const said = RUN_TEXTS[landedKindRef.current]();
    // As a step of Transcribe over a document whose segments already
    // cover all it found, what is said is that there is nothing to transcribe.
    if (!found && landing?.transcribing && vad.foundCount > 0) {
      notifyWarning(
        t('Nothing left to transcribe. Every stretch speech detection found has a segment.'),
        t('Transcribe'),
      );
    } else if (!found) notifyWarning(text, said.title);
    else if (!landing) notifySuccess(text, said.complete);
    landing?.onEnded(vad.proposals);
  }, [vad, detectSpot.options]);

  // Media playback operations. This is the player's ref callback, so it runs
  // at commit with the element, and again with null when the element goes.
  const setMediaElement = useCallback((element) => {
    mediaElementRef.current = element;
    setMediaElementState(element);
    // Apply the current volume to a freshly-registered element. This covers the
    // element mounting after the initial 0.8 (or a later value) was set, since
    // the `[volume]` effect below won't re-run just because the ref changed.
    if (element) {
      element.volume = volumeRef.current;
      // `defaultPlaybackRate` as well as `playbackRate`: the media load
      // algorithm resets `playbackRate` to the default when `src` is applied,
      // and never touches `volume`, which is why a remounted player came back
      // at 1× while the slider still read 0.50×. It recovered from
      // `loadedmetadata`, so this assignment was doing nothing whenever that
      // event did fire and nothing at all whenever it did not.
      element.defaultPlaybackRate = playbackRateRef.current;
      element.playbackRate = playbackRateRef.current;
    }
  }, []);

  const setAutoScrollToTime = useCallback((fn) => {
    autoScrollToTimeRef.current = fn;
  }, []);
  // The timeline's rule for bringing a segment's box into view (revealRange
  // in useTimelineOperations), called with its stretch when its row is
  // entered. Not when a block is clicked on the timeline (selectBlock), nor
  // when a split, a merge or an edge drag reshapes the one selected: the
  // view stays under the pointer and the work.
  const revealOnTimelineRef = useRef(null);
  const setRevealOnTimeline = useCallback((fn) => {
    revealOnTimelineRef.current = fn;
  }, []);
  const revealOnTimeline = useCallback((range) => revealOnTimelineRef.current?.(range), []);
  // The transcript row's own delete, by its id: a segment row's trash, with
  // its question when the text has annotations, or a proposal row's ×. Put
  // here by the TranscriptList, so the timeline's ribbon does just what the
  // row does. False when no such row is there.
  const removeRowRef = useRef(null);
  const setRemoveRow = useCallback((fn) => {
    removeRowRef.current = fn;
  }, []);
  const removeRow = useCallback((id, opts) => removeRowRef.current?.(id, opts) ?? false, []);
  // The transcript row's own split or merge, by its id ('media.split' or
  // 'media.merge'), for the timeline's ribbon: the row saves what it shows
  // first, as its Alt+Enter and Alt+M do, and the split cuts that text at its
  // caret. False when no such row is there.
  const reshapeRowRef = useRef(null);
  const setReshapeRow = useCallback((fn) => {
    reshapeRowRef.current = fn;
  }, []);
  const reshapeRow = useCallback((id, which) => reshapeRowRef.current?.(id, which) ?? false, []);

  const handleTimeUpdate = setCurrentTime;
  // The document whose playback position is kept, read when it is written.
  const docIdRef = useRef(doc.id);
  docIdRef.current = doc.id;
  const playingSelectionRef = useRef(playingSelection);
  // A row's stretch at the row's times now: an edge moved while it plays is
  // where it ends or loops back to. Gone, the times it was played at.
  playingSelectionRef.current = liveRange(playingSelection, alignmentTokens, vad.proposals);
  // The last stretch played to its end, and where: `{ at, range }` (playFrom.js).
  const endedRef = useRef(null);
  const loopSegmentRef = useRef(loopSegment);
  loopSegmentRef.current = loopSegment;

  // While playing, one loop reads the element's clock every frame into `clock`,
  // and ends a stretch being played at its end. A seek made any
  // other way (a loop back to a segment's start, a keyboard seek) shows the
  // moment it lands, playing or not.
  useEffect(() => {
    const el = mediaElement;
    if (!el) return undefined;
    // Where playback rests, after a seek or a pause, is kept for the next
    // time the document opens (timelineView.js), the start too. An element
    // with no file yet is at 0 and rests nowhere.
    const sync = () => {
      setCurrentTime(el.currentTime);
      if (el.paused && playableElement() === el) {
        writePlaybackPosition(docIdRef.current, loadedVersionRef.current, el.currentTime);
      }
    };
    el.addEventListener('seeked', sync);
    if (!isPlaying) {
      sync();
      return () => el.removeEventListener('seeked', sync);
    }
    let frame = null;
    const tick = () => {
      // A stretch being played ends at its end: back to its start when
      // looping, else snapped to the end and paused.
      const range = playingSelectionRef.current;
      if (range && el.currentTime >= range.end) {
        if (loopSegmentRef.current) {
          el.currentTime = range.start;
        } else {
          el.currentTime = range.end;
          el.pause();
          endedRef.current = { at: range.end, range };
          setPlayingSelection(null);
          setCurrentTime(range.end);
          return;
        }
      }
      clock.set(el.currentTime);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('seeked', sync);
    };
  }, [mediaElement, isPlaying, clock, setCurrentTime, playableElement]);

  // Where playback is while it plays is kept too: every POSITION_KEEP_EVERY
  // seconds of the recording, and
  // when the player goes (the tab or the document left) or the page is hidden
  // or left. Kept only at a pause or a seek, leaving mid-play came back to the
  // last of those, or to the start. One small write to this browser's store
  // every few seconds, nothing to the server.
  const mediaDocumentId = doc.id;
  useEffect(() => {
    const el = mediaElement;
    if (!el) return undefined;
    let keptAt = -Infinity;
    const keep = () => {
      // While the element takes another source of the recording it is at 0,
      // and the place it goes on from stands in for its own.
      const { resume } = relinkRef.current;
      const taking = resume && loadedUrlRef.current !== srcUrlRef.current;
      const at = taking ? resume.time : el.currentTime;
      if (taking || (loadedUrlRef.current && at > 0)) {
        keptAt = at;
        writePlaybackPosition(mediaDocumentId, loadedVersionRef.current, at);
      }
    };
    const onTimeUpdate = () => {
      if (!el.paused && Math.abs(el.currentTime - keptAt) >= POSITION_KEEP_EVERY) keep();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') keep();
    };
    el.addEventListener('timeupdate', onTimeUpdate);
    window.addEventListener('pagehide', keep);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      el.removeEventListener('timeupdate', onTimeUpdate);
      window.removeEventListener('pagehide', keep);
      document.removeEventListener('visibilitychange', onVisibility);
      keep();
    };
  }, [mediaElement, mediaDocumentId]);

  // The recording's own clock, for a write that must not use a displayed
  // (throttled) time: the element is the truth, the state is a picture of it.
  // While the element takes another source it is at 0, and the place kept is.
  const getCurrentTime = useCallback(() => {
    const swap = swapping();
    const at = swap ? swap.time : mediaElementRef.current?.currentTime;
    return Number.isFinite(at) ? at : null;
  }, [swapping]);

  const handleDurationChange = useCallback((d) => {
    setDuration(d);
  }, []);

  const handlePlayingChange = useCallback((playing) => {
    setIsPlaying(playing);
  }, []);

  const handleVolumeChange = useCallback((v) => {
    setVolume(v);
    // Apply immediately to the DOM media element (state alone never reaches it).
    if (mediaElementRef.current) mediaElementRef.current.volume = v;
  }, []);

  const handleSeek = useCallback((time) => {
    setPlayingSelection(null); // Clear any playing selection
    // Auto-scroll timeline to show the seek position
    if (autoScrollToTimeRef.current) {
      autoScrollToTimeRef.current(time);
    }
  }, []);

  // Play one stretch of the recording and stop (or loop) at its end. Setting
  // currentTime moves the official playback position at once, so play() picks
  // up from the new position without waiting for `seeked`. The returned
  // promise is ignored: a rejection here is the browser's autoplay policy, and
  // every caller runs from a user gesture.
  const playRange = useCallback(
    (range, { fromHere = false } = {}) => {
      const el = playableElement();
      const swap = swapping();
      if (!range || !(el || swap)) return;
      const at = el ? el.currentTime : swap.time;
      const from = fromHere
        ? playFrom(range, { at, played: playingSelectionRef.current, ended: endedRef.current })
        : range.start;
      if (!fromHere || from !== at) {
        if (el) el.currentTime = from;
        else swap.time = from;
        setCurrentTime(from);
      }
      setPlayingSelection(playingOf(range));
      if (el) el.play().catch(() => {});
      else swap.playing = true;
    },
    [playableElement, swapping, setCurrentTime],
  );

  // A stretch that reaches the end of the recording ends with it: the element
  // stops by itself, at or before the stretch's end, and no frame sees the
  // end passed.
  useEffect(() => {
    const el = mediaElement;
    if (!el) return undefined;
    const onEnded = () => {
      const range = playingSelectionRef.current;
      if (!range) return;
      if (loopSegmentRef.current) {
        playRange(range);
      } else {
        endedRef.current = { at: el.currentTime, range };
        setPlayingSelection(null);
      }
    };
    el.addEventListener('ended', onEnded);
    return () => el.removeEventListener('ended', onEnded);
  }, [mediaElement, playRange]);

  // Play a stretch the way a transcriber expects of a segment they paused in:
  // on from the pause, or from its start (playFrom.js has the rule). Stops at
  // the end either way.
  const playRangeFromHere = useCallback(
    (range) => playRange(range, { fromHere: true }),
    [playRange],
  );

  // A row played before goes on as another: a proposal made a segment, moved
  // (its id is its times), or a row merged into the one before it. What it was
  // paused in or ended in is the new row's then, which plays on from there.
  const playedAs = useCallback((id, now) => {
    if (id == null || now == null || id === now) return;
    const was = settledId(id);
    const handed = (range) =>
      range?.id != null && settledId(range.id) === was ? { ...range, id: now } : range;
    if (endedRef.current) {
      endedRef.current = { ...endedRef.current, range: handed(endedRef.current.range) };
    }
    setPlayingSelection(handed);
  }, []);

  // The start of a stretch about to be played, read while paused
  // (readAhead.js) when a row is entered: the play then starts from bytes in
  // hand, not one round trip later. Playback does not move. Nothing is read
  // while the recording plays, nor what is already held, and one read ahead
  // at a time, the newest.
  //
  // What was read ahead and never played stays in the page's memory until the
  // tab is left, about 2 MB a stretch, while a stretch played after its read
  // adds nothing. So a read is counted once it has finished, a play within
  // 2 s of the last one counted gives it back, and once READ_AHEADS_UNPLAYED
  // are counted, about 120 MB, nothing more is read ahead in this visit.
  const readAheadRef = useRef(null);
  const readAheadsRef = useRef({ unplayed: 0, at: null });
  const countFinished = useCallback(() => {
    const at = readAheadRef.current?.finished() ?? null;
    if (at === null) return;
    readAheadsRef.current.unplayed += 1;
    readAheadsRef.current.at = at;
  }, []);
  const readAhead = useCallback(
    (time) => {
      const el = playableElement();
      // Nothing to read ahead once the element plays the whole file.
      if (!el || !el.paused || !Number.isFinite(time) || fileUrlRef.current) return;
      const ahead = (readAheadRef.current ??= createReadAhead());
      countFinished();
      // Two seconds are enough for a play to start.
      if (ahead.has(time)) return;
      if (holds(el.buffered, time, Math.min(time + 2, el.duration || Infinity))) return;
      if (readAheadsRef.current.unplayed >= READ_AHEADS_UNPLAYED) return;
      ahead.start(mediaUrlRef.current, time);
    },
    [playableElement, countFinished],
  );
  useEffect(() => {
    readAheadsRef.current = { unplayed: 0, at: null };
    return () => readAheadRef.current?.stop();
  }, [media.url, fileUrl]);
  // The player sent elsewhere lets the read ahead go, which would otherwise
  // share the line with the player's own read. A play inside the stretch
  // still joins it, and is not counted.
  useEffect(() => {
    const el = mediaElement;
    if (!el) return undefined;
    const near = (at) => at != null && Math.abs(el.currentTime - at) <= 2;
    const onSeeking = () => {
      countFinished();
      const at = readAheadRef.current?.target();
      if (at != null && !near(at)) readAheadRef.current.halt();
    };
    const onPlaying = () => {
      const ahead = readAheadRef.current;
      const reads = readAheadsRef.current;
      if (near(ahead?.target())) {
        ahead.forget();
      } else {
        countFinished();
        if (near(reads.at)) reads.unplayed -= 1;
      }
      reads.at = null;
    };
    el.addEventListener('seeking', onSeeking);
    el.addEventListener('playing', onPlaying);
    return () => {
      el.removeEventListener('seeking', onSeeking);
      el.removeEventListener('playing', onPlaying);
    };
  }, [mediaElement, countFinished]);

  const pausePlayback = useCallback(() => {
    const swap = swapping();
    if (swap) swap.playing = false;
    else mediaElementRef.current?.pause();
  }, [swapping]);

  // Whether the recording is playing now, read from the element. Every choice
  // between play and pause reads this and not `isPlaying`, which is drawn from
  // the element's events on the next render: a key pressed between a pause
  // and that render paused a paused recording, and nothing played.
  const playingNow = useCallback(() => {
    const swap = swapping();
    if (swap) return swap.playing;
    const el = mediaElementRef.current;
    return !!el && !el.paused;
  }, [swapping]);

  // The timeline's play button for the selection: pause while it plays,
  // otherwise play on from where it stopped, as a transcript row's button and
  // Shift+Space do.
  const handlePlaySelection = useCallback(() => {
    if (!selection) return;
    if (playingNow() && playsRange(playingSelection, selection)) pausePlayback();
    else playRangeFromHere(selection);
  }, [selection, playingSelection, playingNow, pausePlayback, playRangeFromHere]);

  // Play on from the playhead.
  const playOn = useCallback(() => {
    const swap = swapping();
    // Swallowed like every other play() here: a rejection is the browser's
    // autoplay policy.
    if (swap) swap.playing = true;
    else
      playableElement()
        ?.play()
        .catch(() => {});
  }, [playableElement, swapping]);

  // Play from the playhead, or pause. Free playback (no range) never auto-stops.
  const togglePlayback = useCallback(() => {
    if (playingNow()) {
      pausePlayback();
    } else {
      setPlayingSelection(null);
      playOn();
    }
  }, [playingNow, pausePlayback, playOn]);

  // The player's own Play button, which drives the element itself: true when
  // the press was kept for a source on its way to the element.
  const keepWhileSwapping = useCallback(() => {
    if (!swapping()) return false;
    togglePlayback();
    return true;
  }, [swapping, togglePlayback]);

  // Playback moves to `time`. An element that has not read its file takes no
  // place (the load would put it back to 0), except one taking a new link for
  // the recording it already played: the place is kept for it and set once it
  // has loaded, so a click made in that moment is not lost. False when nothing
  // moved.
  const moveTo = useCallback(
    (time) => {
      const el = playableElement();
      if (el) el.currentTime = time;
      else if (relinkRef.current.resume) relinkRef.current.resume.time = time;
      else return false;
      setCurrentTime(time);
      return true;
    },
    [playableElement, setCurrentTime],
  );

  // Move playback by `delta` seconds, keeping it in the recording. Any range
  // being played is dropped: after a seek the user is listening freely.
  const seekBy = useCallback(
    (delta) => {
      const el = playableElement();
      const from = el ? el.currentTime : swapping()?.time;
      if (!Number.isFinite(from)) return;
      const max = Number.isFinite(el?.duration) && el.duration > 0 ? el.duration : duration;
      const at = Math.max(0, Math.min(max || 0, from + delta));
      moveTo(at);
      setPlayingSelection(null);
      if (autoScrollToTimeRef.current) autoScrollToTimeRef.current(at);
    },
    [duration, playableElement, swapping, moveTo],
  );

  const handlePlaybackRateChange = useCallback((rate) => {
    const value = clampRate(rate);
    playbackRateRef.current = value;
    setPlaybackRate(value);
    if (mediaElementRef.current) {
      mediaElementRef.current.defaultPlaybackRate = value;
      mediaElementRef.current.playbackRate = value;
    }
    writeStored(RATE_KEY, value);
  }, []);

  const setLoopSegment = useCallback((on) => {
    setLoopSegmentState(!!on);
    writeStored(LOOP_KEY, !!on);
  }, []);

  const setAutoPlayOnFocus = useCallback((on) => {
    setAutoPlayOnFocusState(!!on);
    writeStored(AUTOPLAY_KEY, !!on);
  }, []);

  const handleClearSelection = useCallback(() => setSelection(null), []);

  // Media upload operations
  // `convert` sends the recording as mono 16 kHz MP3 instead of itself: a
  // recording too large for the server becomes one that fits, and its timeline
  // is unchanged, so segments made against either line up with the other.
  // `channelSpeakers` comes with a mix of several files, one per channel, and
  // is written to the document with the recording (mutations/document.js).
  // `cancelUpload` aborts the upload, or the conversion before it, and puts
  // the card back at once. The document drops the send and reads itself
  // again, so a file the server stored all the same shows up as the recording.
  const handleMediaUpload = useCallback(
    async (file, { convert = false, channelSpeakers = null } = {}) => {
      // One at a time: nothing starts while a file converts or goes up.
      if (!file || uploadOf(doc)) return;

      const abort = new AbortController();
      // Only this upload's own entry is changed: a cancelled one has put the
      // card back already, and another may be under way by now.
      const ours = () => uploadOf(doc)?.abort === abort;
      const model = doc;

      let sending = file;
      if (convert) {
        const converting = { converting: true, name: file.name, fraction: 0, abort, model };
        setUpload(doc, converting);
        try {
          sending = await transcodeToMp3(file, {
            signal: abort.signal,
            onProgress: (fraction) => {
              if (ours()) setUpload(doc, { ...converting, fraction });
            },
          });
        } catch (error) {
          // Cancelled: the card is back already, and nothing is said.
          if (abort.signal.aborted) return;
          console.error('Converting the recording failed:', error);
          if (ours()) setUpload(doc, null);
          notifyError(
            error?.message || t('This file could not be converted. Upload it as it is.'),
            t('Failed to convert'),
          );
          return;
        }
        if (!sending || !ours()) {
          if (ours()) setUpload(doc, null);
          return;
        }
      }

      setUpload(doc, {
        name: sending.name,
        loaded: 0,
        total: sending.size,
        perSpeaker: !!channelSpeakers,
        abort,
        model,
      });
      try {
        const ok = await doc.uploadMedia(sending, {
          channelSpeakers,
          signal: abort.signal,
          onProgress: ({ loaded, total }) => {
            const p = uploadOf(doc);
            if (ours()) setUpload(doc, { ...p, loaded, total: total ?? p.total });
          },
        });
        if (ok) {
          notifySuccess(t('Media file uploaded'));
        }
      } finally {
        if (ours()) setUpload(doc, null);
      }
    },
    [doc],
  );

  const cancelUpload = useCallback(() => {
    const upload = uploadOf(doc);
    if (!upload) return;
    setUpload(doc, null);
    upload.abort.abort();
  }, [doc]);

  const handleDeleteMedia = useCallback(async () => {
    if (!doc.document.id) return;

    if (
      !(await confirm({
        title: t('Delete media file?'),
        description: t('Removes the recording from this document. This cannot be undone.'),
        confirmLabel: t('Delete'),
        destructive: true,
      }))
    ) {
      return;
    }

    ownDeleteRef.current = true;
    const ok = await doc.deleteMedia().finally(() => {
      ownDeleteRef.current = false;
    });
    if (ok) {
      notifySuccess(t('Media file deleted'));
    }
  }, [doc, confirm]);

  // Stop for a transcription, from the banner. The run's first
  // phases have no request to cancel: the wait for the edits made before it,
  // and the clearing of the old transcript. A Stop there ends the run before
  // the service is asked. Once it is asked, Stop asks the service to stop.
  const transcribeStopRef = useRef(null);
  // The banner of a Transcribe still waiting for the server to take it, put
  // up when its dialog is closed meanwhile: the document is read-only from
  // the lock, and the banner says why and has the Stop.
  const transcribeShowRef = useRef(null);
  // Speech detection, for Transcribe to run as its first step (defined below).
  const detectSpeechRef = useRef(null);
  const showTranscribeRun = useCallback(() => transcribeShowRef.current?.(), []);
  const stopTranscribe = useCallback(async () => {
    const stop = transcribeStopRef.current;
    if (!stop) return;
    stop();
    await cancelRequest();
  }, [cancelRequest]);

  // ASR operations. `channels` (`[{ channel, speaker }]`) is the chosen
  // channels of a recording with a speaker on each: one request per channel,
  // carrying `channel` and `speaker` beside the ids, so the service hears
  // that channel alone and writes the speaker on every segment. Null runs
  // the whole recording as it always did.
  // A service that needs or accepts segments is sent the run's proposals as
  // `regions` (transcribeRegions.js), and fills them at their own times.
  //
  // `detectWith` (a spot) runs speech detection as the run's first step,
  // with the method and options chosen for it, over the same channels.
  // `labelWith` (a spot) then has a speaker identification service name the
  // speaker of each proposal, those detection made or else those on the
  // document. Each step is sent what the one before it replied, and the
  // transcription service what the last one did. The document is held from
  // the start, and the banner lists the steps. A step that is stopped, fails
  // or proposes nothing ends the run there, and says so itself.
  const proposals = vad.proposals;
  const handleTranscribe = useCallback(
    ({ channels = null, detectWith = null, labelWith = null } = {}) => {
      const service = transcribeSpot.service;
      if (!service)
        return Promise.resolve(t('No transcription service is online for this project.'));
      const runs = channels?.length ? channels : [null];
      // Read once, as the run starts: the proposals it fills. Detection
      // first puts its own in their place.
      let filling = proposals;
      const regionsOf = (run) => regionsFor(service, filling, run);
      // A channel with no proposals is heard whole, except by a service that
      // hears only inside segments, and after speech was detected in this run:
      // no speech was found on it. Such a channel is not asked about.
      const onlySegments = needsSegments(service) || (!!detectWith && takesSegments(service));
      const isAsked = (run) => !onlySegments || regionsOf(run).length > 0;
      if (needsSegments(service) && !detectWith && !runs.some(isAsked))
        return Promise.resolve(t('The channels chosen have no proposed segments.'));

      const serviceId = service.serviceId;
      const documentId = doc.document.id;

      if (!documentId) return Promise.resolve(t('This document could not be found.'));

      // One service run at a time. `requestService` refuses a second one and
      // returns nothing, and it used to do so AFTER the baseline had been wiped
      // to make room for a transcript that was never asked for. Speech detection
      // by a service is the run this one can collide with: it takes no write
      // lock, so the lock is not what keeps the two apart.
      if (isProcessing) return Promise.resolve(t('Another service run is in progress.'));

      // Block on unmet required service arguments before doing any work.
      const missing = Object.values(transcribeSpot.params.errors);
      if (missing.length) return Promise.resolve(missing[0]);

      // The request goes on the document as it is: the service puts each new
      // segment into the text in time order, skips a segment whose times
      // another already holds, and deletes nothing (N2-SERVICES-1). A fresh
      // transcript is the person's to make, by clearing the text first.

      // Find text, alignment token, and sentence token layers
      const primaryTextLayer = doc.layerInfo.primaryTextLayer;
      const alignmentTokenLayer = doc.layerInfo.alignmentTokenLayer;
      const sentenceTokenLayer = doc.layerInfo.sentenceTokenLayer;

      // Held for the whole run: the service writes into the document.
      // The banner over the document shows the run, a step per channel, once
      // the service has taken it and the dialog has closed: up before then,
      // behind the open dialog, its Stop could not be reached.
      const channelSteps = runs.length > 1 ? runs.map(channelName) : null;
      // The steps before transcription, each a detect-speech run.
      const before = [
        ...(detectWith ? [{ spot: detectWith, label: t('Detect speech'), labels: false }] : []),
        ...(labelWith ? [{ spot: labelWith, label: t('Identify speakers'), labels: true }] : []),
      ];
      const detectFirst = before.length > 0;
      // The step a channel's request is, after the steps before it.
      const firstChannelStep = before.length;
      // Set when the document is left inside the app. The run goes on, and
      // the app's shell says how each request went (useAwayRuns).
      let left = false;
      const lock = acquireWriteLock(t('Transcribe'), {
        onCancel: stopTranscribe,
        onLeave: () => {
          left = true;
        },
        steps: detectFirst
          ? [...before.map((step) => step.label), ...(channelSteps ?? [t('Transcribe')])]
          : channelSteps,
        shown: false,
      });
      if (!lock) return Promise.resolve(t('Another service run is in progress.'));
      transcribeShowRef.current = lock.show;
      // The run has started once the service has taken its first request. A
      // request refused before then is the launch's to say, in the dialog, so
      // it says nothing itself.
      const launch = launchOf();
      let accepted = false;
      const run = async () => {
        let stillOut = false; // the request survived our giving up on it
        let stopped = false;
        let asked = false; // the service was asked, so its answer ends the run
        let onStop;
        const stopping = new Promise((resolve) => {
          onStop = resolve;
        });
        transcribeStopRef.current = () => {
          stopped = true;
          onStop();
        };
        try {
          if (detectFirst) {
            // Started once the first step has: the dialog closes, and the
            // banner shows the run. Not started, the dialog says why. Stop
            // stops the step going on, which says so.
            transcribeStopRef.current = () => {
              stopped = true;
              onStop();
              vad.cancel();
            };
            let handed = filling;
            for (const [k, step] of before.entries()) {
              lock.step(k);
              // Stop ends the run at once, whether or not the step has
              // answered yet: a service slow to honour the stop, or a landing
              // the tab went before drawing, must not keep the document held
              // behind a Stop that does nothing.
              const found = await Promise.race([
                new Promise((resolve) => {
                  detectSpeechRef
                    .current({
                      channels,
                      holder: lock,
                      onEnded: resolve,
                      spot: step.spot,
                      regions: step.labels ? handed : null,
                      label: step.label,
                      kind: step.labels ? 'speakers' : 'detect',
                    })
                    .then((reason) => {
                      // A later step refused: the dialog has closed.
                      if (launch.settled && reason) notifyError(reason, step.label);
                      else launch.settle(reason);
                    });
                }),
                stopping.then(() => null),
              ]);
              if (!found?.length) return;
              if (stopped) {
                notifyInfo(t('Stopped. The transcript is unchanged.'), t('Transcribe'));
                return;
              }
              handed = found;
            }
            transcribeStopRef.current = () => {
              stopped = true;
              onStop();
            };
            filling = handed;
            lock.step(firstChannelStep);
            // The banner is up, and a new step starts with a blank line.
            lock.report({ message: t('Starting the service…') });
            // Its proposals are kept on the document now, not after their
            // usual delay: that write would land while the service holds
            // the document, and move the version its writes are checked
            // against. The wait for edits below waits for this one too.
            vad.flush();
            if (!runs.some(isAsked)) {
              notifyInfo(t('The channels chosen have no proposed segments.'), t('Transcribe'));
              return;
            }
          }
          // Every write the ASR service makes is ONE logical operation in the
          // audit log: the open operation propagates to the service via the
          // request.
          // It is a service run naming the service, which the service's writes
          // keep when they join it.
          // i18n-ignore: the audit label, sent to the server
          const label = `Transcribe audio (${service.serviceName || serviceId})`;
          // The client holds one open operation, and an edit still saving holds
          // one: opened now, this run's would join it and be recorded as that
          // edit. The lock keeps new edits out, so the wait is for those already
          // made.
          await Promise.race([doc.whenSaved(), stopping]);
          if (stopped) {
            launch.settle();
            notifyInfo(t('Stopped. The transcript is unchanged.'), t('Transcribe'));
            return;
          }
          await doc.client.withOperation(
            label,
            async () => {
              if (stopped) return;
              lock.report({ message: t('Starting the service…') });
              asked = true;

              for (const [i, run] of runs.entries()) {
                if (stopped) return;
                if (!isAsked(run)) continue;
                if (runs.length > 1) lock.step(firstChannelStep + i);
                // A channel's notice names its speaker, since each channel is a
                // run of its own and says its own counts.
                const notice = (result) => {
                  const said = transcribeNotice(result);
                  return said && run
                    ? {
                        ...said,
                        message: t('{name}: {message}', {
                          name: channelName(run),
                          message: said.message,
                        }),
                      }
                    : said;
                };
                const regions = regionsOf(run);
                const asking = requestService(
                  project.id,
                  documentId,
                  serviceId,
                  {
                    // User-controlled arguments declared by the service, spread FIRST so
                    // the fixed layer/doc params below always win over any same-named arg.
                    ...transcribeSpot.params.coerced(),
                    documentId: documentId,
                    textLayerId: primaryTextLayer.id,
                    alignmentTokenLayerId: alignmentTokenLayer.id,
                    sentenceTokenLayerId: sentenceTokenLayer.id,
                    ...(run ? { channel: run.channel, speaker: run.speaker || '' } : {}),
                    ...(regions.length ? { regions } : {}),
                  },
                  {
                    successMessage: t('Transcription complete'),
                    // A stop during one long proposal can lose what was heard
                    // before it, so only what was written is promised.
                    stoppedMessage: t(
                      'Stopped partway. Segments written before the stop are in the document.',
                    ),
                    notice,
                    errorTitle: t('Failed to transcribe'),
                    stoppedTitle: t('Transcribe'),
                    // Written down before submitting, so a reload can still find it.
                    onRequestId: (requestId) =>
                      writeRunRecord(documentId, {
                        requestId,
                        projectId: project.id,
                        label: t('Transcribe'),
                        task: TASKS.TRANSCRIBE,
                        part: run ? channelName(run) : null,
                      }),
                    onAccepted: () => {
                      accepted = true;
                      lock.show();
                      launch.settle();
                    },
                    // After detection the dialog has closed, so a refusal is
                    // said here.
                    quiet: () => left || (!accepted && !detectFirst),
                    timeout: TRANSCRIBE_TIMEOUT_MS,
                    // The operation opened above, for this run.
                    inOperation: true,
                    onProgress: lock.onProgress,
                  },
                );
                asking.catch(() => {});
                // Stopped from the banner before the server has taken the run
                // (the dialog was closed while it waited): the request is let
                // go, and the run ends here. Once taken, a stop goes to the
                // service, and the run ends with its answer.
                const result = await Promise.race([
                  asking,
                  stopping.then(() => (accepted ? asking : LET_GO)),
                ]);
                if (result === LET_GO) {
                  asked = false;
                  return;
                }
                // Refused by the request hook, which runs one request at a time.
                if (!result && !accepted) {
                  if (detectFirst)
                    notifyError(t('Another service run is in progress.'), t('Transcribe'));
                  else launch.settle(t('Another service run is in progress.'));
                  asked = false;
                  return;
                }
                // Said on this page, so not still to be said by another one if
                // the document is left while the transcript loads.
                if (!left) clearRunRecord(documentId);
                // A stopped channel ends the run: the channels after it are not asked.
                if (!result || result.stopped === true) return;
              }
            },
            { kind: 'service-run', ref: serviceSource(serviceId) },
          );
          if (!asked) {
            if (launch.settled && !(detectFirst && stopped)) return;
            launch.settle();
            notifyInfo(t('Stopped. The transcript is unchanged.'), t('Transcribe'));
            return;
          }

          if (left) return;
          // A full reload of a freshly transcribed document is seconds of work
          // with nothing else on screen to show for it, so it is named like any
          // other step rather than left as dead air.
          lock.report({ percent: null, message: t('Loading the transcript…') });
          await reloadAfterRun(() => doc.reload());
        } catch (error) {
          console.error('Transcription failed:', error);
          // `pending` means the request may still be out there: the client
          // stopped waiting, and the service may not have stopped working. The
          // record is kept for a reload to rejoin, as a run the server took is
          // (a reload that finds no such request forgets it). That holds too
          // for a request whose acceptance was lost with every rejoin: the
          // server may have taken it, and its service may write later.
          stillOut = error?.pending === true;
          // Refused or lost before the service took it: the dialog, if still
          // open, says why, in what the network did.
          if (!accepted) {
            launch.settle(
              error?.pending ? humanizeError(error) : error?.said || humanizeError(error),
            );
            return;
          }
          // A run that failed partway may have written what it did before the
          // failure (the proposed segments transcribed so far, or the channels
          // before the one that failed), so the document is read again.
          if (asked && !stillOut && !left) {
            clearRunRecord(documentId);
            lock.report({ percent: null, message: t('Loading the transcript…') });
            await doc.reload().catch((e) => console.error('Could not reload after a run:', e));
          }
        } finally {
          if (!stillOut && !left) clearRunRecord(documentId);
          transcribeStopRef.current = null;
          transcribeShowRef.current = null;
          lock.release();
          launch.settle();
        }
      };
      run();
      return launch.started;
    },
    [
      doc,
      project,
      requestService,
      isProcessing,
      transcribeSpot,
      acquireWriteLock,
      stopTranscribe,
      proposals,
      vad,
    ],
  );

  // Speech detection: the built-in runs in this tab, a service returns regions
  // that land in the same proposal list. Either way nothing is written until
  // somebody types into a proposal, so this run takes NO write lock: typing
  // into a proposal IS how it is accepted, and locking would break the gesture
  // the feature exists for. Its banner is the run slot's, which leaves the
  // document editable.
  // `channels` (`[{ channel, speaker }]`) is the chosen channels of a
  // recording with a speaker on each: the built-in listens to each on its
  // own, and a service is asked once per channel, with `channel` and
  // `speaker` beside the ids, and its regions take that speaker. Null runs
  // the whole recording as it always did.
  //
  // The built-in has started as soon as Detect is pressed with the recording
  // loaded: loading the model is its first stretch, on the banner with its
  // clock and Stop. A service's run has started once the server has taken the
  // request. Answers a promise of that, for the dialog (`launchOf`). How the
  // run ended is said here, in one toast, whichever method ran: what it found
  // (the effect on `vad.landed` above), that it stopped and why, or why it
  // failed.
  //
  // A run stops when the tab is left, by either method (the built-in's worker
  // goes with the tab, and a service's regions would have nowhere to land),
  // and when the document's kept proposals change under it (a History version
  // opened), since what it found would be dropped. Each says so.
  //
  // As a step of Transcribe it is given the run's lock as `holder`: its
  // progress goes on Transcribe's banner, under that run's steps, and its
  // stop is that run's Stop. `onEnded` is handed the proposals it landed,
  // once they are drawn, or null when it stopped, failed or did not start,
  // for the step after it. Its stops and failures are said here as ever.
  //
  // `spot` is the method's spot, speech detection's unless another is named.
  // `regions` are proposals to hand the service, which a speaker
  // identification service that needs segments replies to with each one's
  // speaker. Its reply takes their place. `label` names the run on its
  // banner.
  const detection = useRef(null); // { holder, left, service } of the run going on
  const cancelRef = useRef(cancelRequest);
  cancelRef.current = cancelRequest;
  useEffect(
    () => () => {
      // A Transcribe waiting on proposals that landed but were never drawn
      // (the tab went first) is handed none, so its run ends.
      const landing = landingRef.current;
      landingRef.current = null;
      landing?.onEnded(null);
      const run = detection.current;
      if (!run) return;
      run.left = true;
      // As Transcribe's first step, the whole run ends with it, which is
      // what is said: a Transcribe on its own goes on when the tab is left.
      if (run.holder && run.step) {
        notifyInfo(
          t(
            'Stopped when the Media tab was left, before transcribing. The transcript is unchanged.',
          ),
          t('Transcribe'),
        );
      } else if (run.holder) notifyInfo(DETECT_STOPPED_ON_LEAVE(), t('Speech detection'));
      run.holder?.end();
      // Taken by the service, the run is stopped through useVadProposals,
      // which stops with the tab. Not yet taken, it is asked here.
      if (run.service && !run.holder) cancelRef.current();
    },
    [],
  );
  const handleDetectSpeech = useCallback(
    ({
      channels = null,
      holder = null,
      onEnded = null,
      spot = detectSpot,
      regions: handed = null,
      label = t('Detect speech'),
      kind = 'detect',
    } = {}) => {
      const service = spot.service;
      const texts = RUN_TEXTS[kind]();
      const runs = channels?.length ? channels : [null];
      const launch = launchOf();
      const run = { holder: null, left: false, service: !!service, ended: false, step: !!holder };
      // On the banner once started, with Stop, a step per channel. As a
      // step of Transcribe, on that run's banner, whose steps are its own.
      const show = (onCancel, message) => {
        if (holder) {
          run.holder = {
            step: () => {},
            report: holder.report,
            onProgress: holder.onProgress,
            end: () => {},
          };
          holder.show();
        } else {
          run.holder = runSlot.show(label, {
            onCancel,
            steps: runs.length > 1 ? runs.map(channelName) : null,
          });
        }
        run.holder?.report({ message });
        launch.settle();
      };
      // What it landed is handed on by the effect on `vad.landed`, once
      // drawn. Every other ending hands on nothing.
      if (onEnded) landingRef.current = { onEnded, transcribing: !!holder };
      const handOnNothing = () => {
        if (!onEnded) return;
        if (landingRef.current?.onEnded === onEnded) landingRef.current = null;
        onEnded(null);
      };
      const end = () => {
        run.ended = true;
        run.holder?.end();
        if (detection.current === run) detection.current = null;
        launch.settle();
      };
      // A stop, said with why when nobody pressed Stop. The tab going says it
      // as it goes (above), and Discard and a second Detect need no word.
      const stoppedNotice = (reason) => {
        if (run.left) return;
        const said = {
          asked: () => t('Stopped. The proposals on the document are unchanged.'),
          recording: () =>
            t(
              'Stopped because the recording changed. The proposals on the document are unchanged.',
            ),
          proposals: () => DETECT_STOPPED_ON_RESTORE(),
        }[reason];
        if (said) notifyInfo(said(), texts.title);
      };
      const failed = (said) => notifyError(said, texts.failed);

      if (!service) {
        detection.current = run;
        landedKindRef.current = 'detect';
        const loading = t('Loading the speech model…');
        vad
          .detect({
            channels,
            onStarted: () => show(vad.cancel, loading),
            // Each channel has a worker of its own, which loads the model again.
            onStep: (i) => {
              run.holder?.step(i);
              run.holder?.report({ message: loading });
            },
            onModelReady: () => run.holder?.report({ message: texts.running }),
            onProgress: (fraction) => run.holder?.report({ percent: fraction * 100 }),
          })
          .then(({ started, outcome, error, reason }) => {
            // Not started: the dialog says why, and nothing changed.
            if (!started) launch.settle(error ?? null);
            end();
            if (outcome !== 'done' || run.left) handOnNothing();
            if (!started || run.left) return;
            if (outcome === 'stopped') stoppedNotice(reason);
            else if (outcome === 'failed') failed(error);
          });
        return launch.started;
      }

      // One service run at a time, the same guard Transcribe carries.
      const refuse = (reason) => {
        handOnNothing();
        return Promise.resolve(reason);
      };
      if (isProcessing) return refuse(t('Another service run is in progress.'));
      const missing = Object.values(spot.params.errors);
      if (missing.length) return refuse(missing[0]);
      // Handed segments, a channel with none is not asked, and a run with
      // none at all is not started.
      const givenTo = (channel) => (handed ? regionsOf(handed, channel) : null);
      if (handed && runs.every((channel) => !givenTo(channel).length))
        return refuse(t('The channels chosen have no proposed segments.'));

      detection.current = run;
      let accepted = false;
      // Why the run was stopped, once it was: the service is asked to stop,
      // and what it answers after is not taken.
      let stopReason = null;
      let landing = false; // its regions were taken, to be handed on once drawn
      let unanswered = false; // handed segments, it answered none
      const ask = async () => {
        try {
          const regions = [];
          // Handed segments, a channel whose reply has none keeps what it was
          // handed, and a reply with none at all changes nothing.
          let answered = false;
          for (const [i, channel] of runs.entries()) {
            if (runs.length > 1) run.holder?.step(i);
            const given = givenTo(channel);
            const own = (r) => ({ ...r, ...(channel ? { channel: channel.channel } : {}) });
            if (given && !given.length) continue;
            const result = await requestService(
              project.id,
              doc.document.id,
              service.serviceId,
              {
                ...spot.params.coerced(),
                documentId: doc.document.id,
                projectId: project.id,
                ...(channel ? { channel: channel.channel, speaker: channel.speaker || '' } : {}),
                ...(given ? { regions: given } : {}),
              },
              {
                errorMessage: t('{name} reported an error.', { name: service.serviceName }),
                // Detection writes nothing, and writes down no run, so a reload
                // would find nothing to rejoin.
                lostMessage: t('Lost contact with the service.'),
                // Said here, as the built-in's ending is.
                quiet: () => true,
                onAccepted: () => {
                  if (accepted) return;
                  accepted = true;
                  vad.beginServiceRun((reason) => {
                    if (run.ended) return;
                    stopReason = reason;
                    cancelRequest();
                  });
                  show(vad.cancel, texts.running);
                },
                onProgress: (event) => run.holder?.onProgress(event),
              },
            );
            // A stopped run carries no regions, and a refused one is not a result at
            // all. Either taken as an empty list would read as "no speech found" and
            // wipe the proposals the document already had.
            if (!result || result.stopped === true || stopReason) {
              // Refused by the request hook, which runs one request at a time.
              if (!accepted) launch.settle(t('Another service run is in progress.'));
              vad.abandonServiceRun();
              if (accepted) stoppedNotice(stopReason ?? 'asked');
              return;
            }
            // A detect-speech service RETURNS its regions and writes nothing: a
            // segment is a stretch of the baseline and cannot exist without text.
            // A channel's regions take the channel's speaker unless the service
            // named one, and the channel itself, as the built-in's do: one from
            // a channel with no speaker then starts with none (H2-3-2).
            if (given && !result.segments?.length) {
              regions.push(...given.map(own));
              continue;
            }
            answered = true;
            for (const s of result.segments ?? []) {
              regions.push({
                timeBegin: s.timeBegin,
                timeEnd: s.timeEnd,
                speaker: s.speaker || channel?.speaker || undefined,
                ...(channel ? { channel: channel.channel } : {}),
              });
            }
          }
          if (handed && !answered) {
            vad.abandonServiceRun();
            // The step after it is handed what this one was, and goes on.
            if (!run.left) unanswered = true;
            if (!run.left)
              notifyInfo(
                t('No speakers were identified. The proposals on the document are unchanged.'),
                texts.title,
              );
            return;
          }
          // Proposals on no channel this run asked about stay as they are.
          if (handed)
            regions.push(
              ...handed
                .filter((p) => !runs.some((c) => c == null || p.channel === c.channel))
                .map((p) => ({ ...regionsOf([p], null)[0], channel: p.channel })),
            );
          if (!run.left) {
            landing = true;
            landedKindRef.current = kind;
            vad.acceptServiceRegions(regions, {
              key: spot.selection,
              name: service.serviceName || service.serviceId,
            });
          }
        } catch (error) {
          // Refused or lost before the service took it: nothing started, and
          // the dialog says why. A lost request is said as what the network
          // did. It never began when the client's rejoin was answered 404.
          // When every rejoin lost its answer too, the server may still have
          // it, which is rare enough to say the same.
          if (!accepted) {
            launch.settle(
              error?.pending ? humanizeError(error) : error?.said || humanizeError(error),
            );
            return;
          }
          const said = error?.said || humanizeError(error);
          // Stopped, and the stop came back as an error: the stop is said.
          if (stopReason) {
            vad.abandonServiceRun();
            stoppedNotice(stopReason);
            return;
          }
          // A lost connection is not a failed detection: the run may still be
          // out there, and the proposals already on the document are untouched
          // either way.
          if (error?.pending) vad.abandonServiceRun();
          else vad.failRun(said);
          if (run.left) return;
          if (error?.pending) notifyWarning(said, texts.title);
          else failed(said);
        } finally {
          end();
          if (unanswered && onEnded) {
            if (landingRef.current?.onEnded === onEnded) landingRef.current = null;
            onEnded(handed);
          } else if (!landing) handOnNothing();
        }
      };
      ask();
      return launch.started;
    },
    [detectSpot, vad, runSlot, requestService, cancelRequest, isProcessing, project, doc],
  );
  // Transcribe's steps before it, read when its run gets there, and a step
  // after detection.
  detectSpeechRef.current = handleDetectSpeech;

  // The dialog's run with no transcription: speech detection by `detectWith`
  // (a spot), speaker identification by `labelWith` (a spot), or the one
  // then the other, which is handed what the first landed. Each is a run of
  // its own on the banner. With identification alone, it is handed the
  // proposals on the document.
  const handleFindSpeech = useCallback(
    ({ channels = null, detectWith = null, labelWith = null } = {}) => {
      const label = (handed) =>
        detectSpeechRef.current({
          channels,
          spot: labelWith,
          regions: handed,
          label: t('Identify speakers'),
          kind: 'speakers',
        });
      if (!labelWith) return handleDetectSpeech({ channels, spot: detectWith ?? detectSpot });
      if (!detectWith) return label(proposals);
      return handleDetectSpeech({
        channels,
        spot: detectWith,
        onEnded: (found) => {
          if (!found?.length) return;
          label(found).then((reason) => reason && notifyError(reason, t('Identify speakers')));
        },
      });
    },
    [handleDetectSpeech, detectSpot, proposals],
  );

  // Deleting a segment takes its text with it by default: a segment IS its
  // utterance, and the row asks first only when annotations are built on that
  // text (see SegmentRow). Keeping the text is the row's other answer.
  const handleDeleteAlignment = useCallback(
    async (alignmentId, { deleteText = true, asked = null } = {}) => {
      // Selected, it is let go with it, so no stretch is left selected where
      // it was (the ribbon goes with its box).
      const tok = (doc.alignmentTokens || []).find((x) => x.id === alignmentId);
      if (tok) letGoOf(tok.metadata?.timeBegin, tok.metadata?.timeEnd, alignmentId);
      const ok = await doc.deleteAlignment(alignmentId, { deleteText, asked });
      return ok;
    },
    [doc, letGoOf],
  );

  // The row a split or a merge acts on when none is named, a segment or a
  // speech-detection proposal. A split is at playback, so it takes the row
  // playback is in, and of two (cross-talk) the selected one. A merge takes
  // the selected row, else the one playback is in. Null when there is none
  // to take. A segment and a proposal over the same stretch: the segment.
  const rowsNow = useCallback(
    () => transcriptOrder(doc.alignmentTokens || [], proposals),
    [doc, proposals],
  );
  const underPlayback = useCallback(() => {
    const at = getCurrentTime() ?? clock.get();
    return rowsNow().filter((row) => row.timeBegin <= at && at < row.timeEnd);
  }, [rowsNow, getCurrentTime, clock]);
  const segmentAtHand = useCallback(
    (which) => {
      const isSelected = (row) => selection?.id != null && row.id === selection.id;
      const under = underPlayback();
      const selected = (which === 'split' ? under : rowsNow()).find(isSelected);
      if (selected) return selected.id;
      return under.length === 1 ? under[0].id : null;
    },
    [selection, underPlayback, rowsNow],
  );
  const proposalOf = useCallback((id) => proposals.find((p) => p.id === id) ?? null, [proposals]);

  // The segment playing stops at a split, where its left half ends. One kept
  // over a pause is let go instead: the split is at playback, so its left
  // half would end where playback rests, and the Play button or Space would
  // play, stop at once and snap back, the button flipping with nothing heard.
  const stopPlayingAt = useCallback((range, time) => {
    const playing = playingSelectionRef.current;
    if (
      playing &&
      playing.start === range.timeBegin &&
      playing.end === range.timeEnd &&
      time > playing.start &&
      time < playing.end
    ) {
      const el = mediaElementRef.current;
      setPlayingSelection(el && !el.paused ? { ...playing, end: time } : null);
    }
  }, []);

  // Split a segment or a proposal at playback, from the timeline's card, the
  // keyboard or a row. `offset` is the caret in the segment's text (code
  // points), where the text is cut, between words; without one the text is
  // cut in proportion to the time. A segment with no cut between words, or
  // with the caret at the very start or end of its text, is split in time
  // only: it keeps its text, with the first half unless the caret is at its
  // start, and the other half becomes a proposal, on the channel of the
  // segment's speaker in a per-speaker recording. A proposal has no text, so
  // it becomes two. Asks first only when the split would delete
  // annotations. The left half stays selected.
  const handleSplitSegment = useCallback(
    async (id = null, { offset = null } = {}) => {
      const target = id ?? segmentAtHand('split');
      if (!target) {
        notifyError(
          underPlayback().length < 2
            ? t('Playback must be inside a segment.')
            : underPlayback().every((row) => row.kind === 'segment')
              ? t('Playback is in two segments. Select one.')
              : t('Playback is in more than one segment or proposed segment. Select one.'),
          t('Not split'),
        );
        return false;
      }
      // To the millisecond, as a kept proposal is, so a segment and the
      // proposal beside it meet at one number.
      const time = toMs(getCurrentTime() ?? clock.get());
      const proposal = proposalOf(target);
      if (proposal) {
        const problem = proposalSplitProblem(proposal, time);
        if (problem) {
          notifyError(problem, t('Not split'));
          return false;
        }
        stopPlayingAt(proposal, time);
        vad.reshape((regions) => splitRegion(regions, target, time), 'split');
        const left = { ...proposal, timeEnd: time };
        const leftId = proposalId(left);
        playedAs(target, leftId);
        setSelection(proposalSelection({ ...left, id: leftId }));
        return true;
      }
      const token = (doc.alignmentTokens || []).find((tok) => tok.id === target);
      const length = token ? token.end - token.begin : 0;
      const at =
        token && Number.isFinite(offset) && offset >= 0 && offset <= length
          ? token.begin + offset
          : null;
      const plan = doc.segmentSplitPlan(target, { time, at });
      if (plan.error) {
        notifyError(plan.error, t('Not split'));
        return false;
      }
      if (
        hasLoss(plan.loss) &&
        !(await confirm({
          title: t('Split segment?'),
          description: splitLossSentence(plan.loss),
          confirmLabel: t('Split'),
          destructive: true,
        }))
      ) {
        return false;
      }
      const begin = plan.segment.metadata?.timeBegin ?? 0;
      stopPlayingAt({ timeBegin: begin, timeEnd: plan.segment.metadata?.timeEnd ?? 0 }, time);
      // The caret as it was, when there is one, not the plan's cut: with the
      // caret at an end of the text the plan cuts no words, and the split,
      // planning again from no caret, cut them in proportion to the time.
      const ok = await shownOrRefused(doc, () =>
        doc.splitSegment(target, { time, at: at ?? plan.at }),
      );
      if (!ok) return false;
      // Proposed once the segment's new times show: a refusal before then
      // leaves no proposal. One refused by the server later is under the
      // segment again, which hides it. It is kept on the document once the
      // recording's print is known (read now if it was not).
      if (plan.proposal) {
        const half = halfProposal(plan.proposal, plan.segment.metadata?.speaker, channelSpeakers);
        vad.reshape((regions) => withRegion(regions, half), 'add');
      }
      setSelection({ start: begin, end: time, kind: 'segment', id: target });
      return ok;
    },
    [
      doc,
      vad,
      confirm,
      segmentAtHand,
      underPlayback,
      proposalOf,
      stopPlayingAt,
      playedAs,
      getCurrentTime,
      clock,
      channelSpeakers,
    ],
  );

  // Merge a segment or a proposal with the next row in the transcript. Two
  // segments: the document's merge, which asks first only when the next
  // one's speaker or another of its values would go. Two proposals: one
  // proposal over both. A segment and a proposal: the segment's time
  // stretched over the proposal's, and the proposal gone. The merged row is
  // selected.
  const handleMergeSegment = useCallback(
    async (id = null) => {
      const target = id ?? segmentAtHand('merge');
      if (!target) {
        notifyError(t('Select a segment.'), t('Not merged'));
        return false;
      }
      const reshaped = mergePlan(doc.alignmentTokens || [], proposals, target);
      if (reshaped.error) {
        notifyError(reshaped.error, t('Not merged'));
        return false;
      }
      if (reshaped.kind === 'proposals') {
        const { first, next, merged } = reshaped;
        const id = proposalId(merged);
        vad.reshape((regions) => mergeRegions(regions, first.id, next.id, merged), 'merge');
        playedAs(first.id, id);
        playedAs(next.id, id);
        setSelection(proposalSelection({ ...merged, id }));
        return true;
      }
      if (reshaped.kind === 'stretch') {
        // One write: the segment's times. The proposal goes once the write is
        // shown, so no copy of it stays under the segment to come back when
        // the segment is split again (REV S1). A refusal leaves both.
        const { segment, times } = reshaped;
        const problem = doc.segmentTimesProblem(segment.id, times);
        if (problem) {
          notifyError(problem, t('Not merged'));
          return false;
        }
        const ok = await shownOrRefused(doc, () => doc.updateAlignmentBounds(segment.id, times));
        if (ok) {
          vad.reshape(
            (regions) => withoutRegion(regions, reshaped.proposal.id),
            'mergeIntoSegment',
          );
          playedAs(reshaped.proposal.id, segment.id);
          setSelection({
            start: times.timeBegin,
            end: times.timeEnd,
            kind: 'segment',
            id: segment.id,
          });
        }
        return ok;
      }
      const plan = doc.segmentMergePlan(target, { nextId: reshaped.nextId });
      if (plan.error) {
        notifyError(plan.error, t('Not merged'));
        return false;
      }
      const { speaker, keys: dropped } = plan.loss;
      const lost = [
        speaker &&
          t("Removes speaker {name}. The merged segment is {kept}'s.", {
            name: speaker,
            kept: plan.speaker,
          }),
        dropped.length &&
          t('Removes {n, plural, one {# value} other {# values}} of the next segment.', {
            n: dropped.length,
          }),
      ].filter(Boolean);
      if (
        lost.length &&
        !(await confirm({
          title: t('Merge segments?'),
          description: lost.join(' '),
          confirmLabel: t('Merge'),
          destructive: true,
        }))
      ) {
        return false;
      }
      const ok = await shownOrRefused(doc, () =>
        doc.mergeSegment(target, { nextId: reshaped.nextId }),
      );
      if (ok) {
        playedAs(plan.next.id, target);
        setSelection({
          start: plan.times.timeBegin,
          end: plan.times.timeEnd,
          kind: 'segment',
          id: target,
        });
      }
      return ok;
    },
    [doc, vad, proposals, confirm, segmentAtHand, playedAs],
  );

  // Merge a segment or a proposal with the row before it: that row's merge
  // with its next, which is this one. The merged row is selected.
  const handleMergePrevious = useCallback(
    (id) => {
      const before = previousRowId(doc.alignmentTokens || [], proposals, id);
      if (!before) {
        notifyError(t('This is the first segment.'), t('Not merged'));
        return Promise.resolve(false);
      }
      return handleMergeSegment(before);
    },
    [doc, proposals, handleMergeSegment],
  );

  // The segment or proposal selected, as a transcript row, or null: the row
  // with its id. A stretch dragged out on the timeline is no row.
  const selectedRow = useCallback(() => {
    if (selection?.id == null) return null;
    return rowsNow().find((r) => r.id === selection.id) ?? null;
  }, [selection, rowsNow]);

  // A segment or a proposal clicked on the timeline, by id, at `time`: it is
  // selected, its row is marked and scrolled to, and the caret stays where it
  // was. With Play segment on entry it plays from its start, as moving into
  // its row does, and otherwise playback moves to where it was clicked. The
  // timeline's view stays where it is, even for a block partly out of it:
  // brought in, the block jumped away from the pointer that clicked it.
  const selectBlock = useCallback(
    (id, time) => {
      const row = rowsNow().find((r) => r.id === id);
      if (!row) return;
      const range = { start: row.timeBegin, end: row.timeEnd, id: row.id };
      setSelection(rowSelection(row));
      if (autoPlayOnFocus) {
        playRange(range);
        return;
      }
      if (!Number.isFinite(time) || !moveTo(time)) return;
      setPlayingSelection(null);
    },
    [rowsNow, autoPlayOnFocus, playRange, moveTo],
  );

  // Mute and Solo need the element's sound in Web Audio (channelMixer.js):
  // the element itself plays a third channel to a centre speaker and a fourth
  // nowhere. Only a recording whose channels are speakers (channelSpeakers)
  // with two or more channels is routed there. Any other plays on the element
  // alone, a stereo one in stereo. One whose speakers are taken away again
  // goes straight to the output, since an element cannot leave the graph.
  const perSpeaker = !!channelSpeakers && channelCount >= 2;
  const mixerRef = useRef(null);
  useEffect(() => {
    if (!perSpeaker) {
      mixerRef.current?.plain();
      return;
    }
    if (!mediaElement) return;
    if (!mixerRef.current) mixerRef.current = createChannelMixer();
    mixerRef.current.attach(mediaElement, channelCount);
  }, [mediaElement, channelCount, perSpeaker]);
  useEffect(() => {
    const mixer = mixerRef.current;
    if (!mixer?.attached || !perSpeaker) return;
    mixer.setGains(channelGains(channelCount, channelMix.muted, channelMix.solo));
  }, [channelCount, channelMix, perSpeaker]);
  useEffect(() => () => mixerRef.current?.dispose(), []);

  // Keep the DOM media element's volume in sync with `volume`. Covers the
  // initial 0.8, any volume set before the element mounted, and element swaps.
  useEffect(() => {
    volumeRef.current = volume;
    if (mediaElementRef.current) mediaElementRef.current.volume = volume;
  }, [volume]);

  useEffect(() => {
    playbackRateRef.current = playbackRate;
    if (mediaElementRef.current) {
      mediaElementRef.current.defaultPlaybackRate = playbackRate;
      mediaElementRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  // Hotkeys, ignoring events from form fields. Attached before the browser
  // paints, so a key pressed as soon as the page shows a new selection acts
  // on that selection and not on the one before it.
  useLayoutEffect(() => {
    const onKeyDown = (e) => {
      // Every key here acts only from the tab's own area or the page itself,
      // never from the app's header, the assistant's panel, a menu or another
      // tab's chrome (REV M2). Dialogs and popovers are portalled out of the
      // tab, so they are left alone too.
      const target = e.target;
      const ours =
        target === document.body ||
        target === document.documentElement ||
        !!target?.closest?.('[data-media-keys]');
      if (!ours) return;
      // Shift+Left / Shift+Right seek one second, in a text box or out of one,
      // so a transcriber can re-hear a stretch without leaving the row. Shift
      // for the same reason as Shift+Space: Ctrl+Arrow is Mission Control on a
      // Mac and Cmd+Arrow is line start/end in every text box, while Shift is
      // the one modifier every platform leaves alone. Inside a row this costs
      // extending a selection by one character, and nothing else. Only the
      // tab's own boxes pay that (see takesMediaKeys): this listener is on the
      // document, and a Shift+Arrow typed into a dialog or the assistant was
      // seeking the recording instead of selecting.
      const seek = keys.which(['media.seekBack', 'media.seekForward'], e);
      if (seek && (!isTextTarget(e.target) || takesMediaKeys(e.target))) {
        e.preventDefault();
        seekBy(seek === 'media.seekBack' ? -1 : 1);
        return;
      }
      if (isTextTarget(e.target)) return;
      if (!transcriptKeys) {
        if (!keys.is('media.playPause', e)) return;
        if (e.target?.closest?.('[role="dialog"], [role="alertdialog"]')) return;
        e.preventDefault();
        if (!e.repeat) togglePlayback();
        return;
      }
      // Shift+Space pauses, or plays the selected stretch on from where it
      // stopped, outside a text box, on one of the tab's buttons too, which it
      // would otherwise press. (Inside a text box, the row handles it for its
      // own segment.) Shift because it is the one modifier every platform
      // leaves alone: Ctrl+Space and Cmd+Space belong to macOS, Alt+Space to
      // Windows and GNOME.
      if (keys.is('media.playSegment', e)) {
        e.preventDefault();
        // Once per press: each repeat of a held key toggled again, so a long
        // press ended wherever the count left it.
        if (e.repeat) return;
        if (playingNow()) pausePlayback();
        else if (selection) playRangeFromHere(selection);
        else playOn();
        return;
      }
      const inDialog = !!e.target?.closest?.('[role="dialog"], [role="alertdialog"]');
      // Alt+Delete outside a row: the selected segment or proposal goes as by
      // its row's trash or × (removeRow), the ribbon's last button.
      if (keys.is('media.deleteRow', e) && !readOnly && !inDialog) {
        const row = selectedRow();
        if (!row) return;
        e.preventDefault();
        removeRow(row.id, { focus: true });
        return;
      }
      // S, M and Shift+M: the selected segment or proposal split at playback,
      // merged with the next, merged with the previous. With nothing selected
      // the letter is left alone.
      const command = keys.which(
        ['media.splitSelected', 'media.mergeNext', 'media.mergePrevious'],
        e,
      );
      if (command && !readOnly && !inDialog) {
        const row = selectedRow();
        if (!row) return;
        e.preventDefault();
        if (command === 'media.splitSelected') handleSplitSegment(row.id);
        else if (command === 'media.mergeNext') handleMergeSegment(row.id);
        else handleMergePrevious(row.id);
        return;
      }
      // Alt+Up and Alt+Down from outside a row go into the row before or
      // after the selected one, or the one playback is in. With neither, the
      // first row after playback or the last before it (B4: the page scrolled).
      const step = keys.is('media.nextRow', e) ? 1 : keys.is('media.prevRow', e) ? -1 : 0;
      if (step && !inDialog) {
        e.preventDefault();
        const rows = rowsNow();
        const base = [selectedRow(), ...underPlayback()].find(Boolean) ?? null;
        const i = base ? rows.findIndex((r) => r.id === base.id) : -1;
        const at = getCurrentTime() ?? clock.get();
        const target =
          i >= 0
            ? (rows[i + step] ?? rows[i])
            : step > 0
              ? rows.find((r) => r.timeBegin >= at)
              : rows.findLast((r) => r.timeEnd <= at);
        if (target) requestSegmentFocus(target.id);
        return;
      }
      // Enter goes into the text of the selected segment's or proposal's row.
      if (
        isEnter(e) &&
        !(e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) &&
        !inDialog &&
        !isActivatable(e.target)
      ) {
        const row = selectedRow();
        if (row) {
          e.preventDefault();
          requestSegmentFocus(row.id);
          return;
        }
      }
      // Split and merge, of the selected segment or the one playback is in.
      // A transcript row takes them itself, with its caret. A focused button
      // (Play, Skip) does not stop them, as they activate nothing, but one in
      // a dialog does.
      const reshape = keys.which(['media.split', 'media.merge'], e);
      if (reshape && !readOnly && !e.target?.closest?.('[role="dialog"], [role="alertdialog"]')) {
        e.preventDefault();
        if (reshape === 'media.split') handleSplitSegment();
        else handleMergeSegment();
        return;
      }
      // Space plays and pauses on one of the tab's own buttons too, which
      // otherwise it would press again: the one clicked last, or one the
      // focus came back to from a dialog. Enter still presses it.
      const ownControl =
        !!e.target?.closest?.('[data-media-keys]') && !inDialog && keys.is('media.playPause', e);
      if (isActivatable(e.target) && !ownControl) return;
      // Chords match their modifiers exactly, so one carrying a modifier that
      // is somebody else's (Ctrl+Space is input-source switching on a Mac,
      // Alt+Space a window menu) never toggles playback on the way through.
      // ESC key to clear selection
      if (e.key === 'Escape' && !(e.ctrlKey || e.metaKey || e.altKey || e.shiftKey)) {
        if (selection) setSelection(null);
      } else if (keys.is('media.playPause', e)) {
        // Space key to toggle playback, once per press, as Shift+Space.
        e.preventDefault();
        if (e.repeat) return;
        if (playingNow()) pausePlayback();
        else playOn();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [
    transcriptKeys,
    togglePlayback,
    selection,
    playRangeFromHere,
    seekBy,
    playingNow,
    pausePlayback,
    playOn,
    readOnly,
    handleSplitSegment,
    handleMergeSegment,
    handleMergePrevious,
    selectedRow,
    requestSegmentFocus,
    rowsNow,
    underPlayback,
    getCurrentTime,
    clock,
    removeRow,
  ]);

  // Trigger service discovery on component mount
  useEffect(() => {
    if (project.id) {
      discoverServices(project.id);
    }
  }, [project.id, discoverServices]);

  return useSameWhileEqual({
    // Shared model
    doc,

    // State
    document: doc.document,
    project,
    authenticatedMediaUrl,
    relinkMedia,
    retryMedia,
    mediaBlob,
    mediaBlobKey,
    isLoadingMedia: isLoadingMedia || (waitingForFile && !waitError),
    mediaLoadError: mediaLoadError ?? waitError,
    lengthMismatch,
    alignmentTokenLayer,
    alignmentTokens,

    // The recording's channels: the speaker on each, how many there are, and
    // which are heard.
    channelSpeakers,
    channelCount,
    channelMix,
    toggleChannelMute,
    toggleChannelSolo,
    setChannelSpeaker,
    removeChannelSpeakers,
    waveform,

    // Media state
    mediaElement,
    mediaReady,
    mediaSwapping,
    moveTo,
    setCurrentTime,
    clock,
    duration,
    isPlaying,
    volume,
    selection,
    setSelection,
    playingSelection,
    setPlayingSelection,
    segmentFocusRequest,
    requestSegmentFocus,
    selectBlock,
    handleMergePrevious,
    pixelsPerSecond,
    setPixelsPerSecond,

    // Service spots (method + options)
    transcribeSpot,
    detectSpot,
    speakersSpot,
    isProcessing,

    // Upload state
    isUploading,
    uploadProgress,

    // Media operations
    setMediaElement,
    handleMediaLoaded,
    setAutoScrollToTime,
    setRevealOnTimeline,
    revealOnTimeline,
    setRemoveRow,
    removeRow,
    setReshapeRow,
    reshapeRow,
    letGoOf,
    readAhead,
    handleTimeUpdate,
    handleDurationChange,
    handlePlayingChange,
    handleVolumeChange,
    handleSeek,
    handlePlaySelection,
    handleClearSelection,
    getCurrentTime,
    playRange,
    playRangeFromHere,
    playedAs,
    pausePlayback,
    playingNow,
    togglePlayback,
    keepWhileSwapping,
    seekBy,

    // Listening preferences
    playbackRate,
    handlePlaybackRateChange,
    loopSegment,
    setLoopSegment,
    autoPlayOnFocus,
    setAutoPlayOnFocus,

    // Media file operations
    handleMediaUpload,
    cancelUpload,
    convertProgress,
    handleDeleteMedia,

    // Segment operations
    handleDeleteAlignment,
    handleSplitSegment,
    handleMergeSegment,

    // Speech detection (proposals, not data)
    vad,

    // ASR + speech detection
    cancelRequest,
    handleTranscribe,
    showTranscribeRun,
    handleDetectSpeech,
    handleFindSpeech,

    // Service discovery
    discoverServices,
    isDiscovering,
    availableServices,
    hasServices,

    // Refs
    mediaElementRef,
  });
};

// `next`, or the object returned last time when every value in it is the same
// one. The tab hands this object to the player, the timeline and the
// transcript, so a render that changed none of it re-renders none of them.
function useSameWhileEqual(next) {
  const held = useRef(next);
  const prev = held.current;
  if (prev !== next) {
    const keys = Object.keys(next);
    const same =
      keys.length === Object.keys(prev).length && keys.every((k) => Object.is(prev[k], next[k]));
    if (!same) held.current = next;
  }
  return held.current;
}
