import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { speechProbabilities } from '../../../domain/vad/speechProbabilities.js';
import { speechTimestamps, toSeconds } from '../../../domain/vad/speechTimestamps.js';
import { detectorParams } from './detectSpeechBuiltin.js';
import { humanizeError } from '@ui/lib/errors.js';
import { t } from '@ui/lib/i18n.js';
import { mediaFingerprint } from '../../../domain/media/mediaFingerprint.js';
import { VAD_METADATA_KEY } from '../../../domain/media/speechDetectionKey.js';
import { besideSegments, proposalId, unpackRegions } from '../../../domain/media/keptProposals.js';
import { speechDetectionLabel } from '../../../domain/media/speechDetectionLabel.js';
import { toMs } from '../../../domain/alignmentTimes.js';
import { mediaVersionOf } from './serverEnvelope.js';

// Speech detection as PROPOSALS, not as data.
//
// A cut with no text has nowhere to live: `createAlignment` requires non-empty
// text, because a segment IS a stretch of the baseline (see
// mutations/alignment.js). So a detected region stays here, in the tab's own
// state, until a linguist types into it and presses Enter. Then it becomes an
// ordinary segment by the ordinary path, and nothing downstream (the exports,
// the Analyze grid, the validators) ever sees a segment without text.
//
// The cuts themselves are KEPT, under `speechDetection` in the document's
// metadata, so leaving the tab does not throw the segmentation away and it can
// be transcribed another day, or by somebody else. They are still proposals:
// no segment exists, nothing is exported, and discarding them removes the key.
// Only the regions are kept, never the model's per-frame probabilities, which
// run to megabytes; restored cuts therefore behave like a service's, fixed
// until Detect runs again.
//
// That is also why `detect-speech` is the one task whose services RETURN their
// regions instead of writing them: a service's proposals land here, in the same
// place and under the same rules as the built-in's.
//
// The built-in model runs ONCE per recording. Its per-frame probabilities do
// not depend on any parameter, so moving a slider re-derives the proposals from
// the cached probabilities in well under a frame. Detect is slow, tuning is free.
//
// A recording with a speaker on each channel is listened to channel by
// channel (`detect({ channels })`): one analysis per chosen channel, and each
// of its proposals carries that channel's speaker. Two speakers' proposals may
// overlap in time, as their segments may (alignmentTimes.js).

// How often a run's progress is passed on, in milliseconds. The model
// reports many times a second.
const PROGRESS_MS = 250;

/** Where the cuts are kept on the document. */
export { VAD_METADATA_KEY };

// Long enough that dragging a slider or discarding a run of proposals settles
// into one write, short enough that leaving the tab straight after a detection
// still keeps it.
const PERSIST_DELAY_MS = 1500;

// What is stored, in one shape both the writer and the restore check build, so
// they can be compared as strings. The recording is identified by its print
// (mediaFingerprint.js), read from its bytes: a replacement of the same length
// is another recording, and its cuts are not these.
// The regions go into the document's metadata as one flat list of numbers,
// begin and end in turn, with the speakers (a service may name them) and the
// channels (of a recording with a speaker per channel) in parallel lists only
// when there are any. A proposal's id holds its channel, so a discard is kept
// only when the channel is. The server caps a metadata payload
// at 500 keys counted through every level of nesting, and a list of
// {timeBegin, timeEnd} objects spent two per region: a 39-minute recording's
// 300 cuts could not be saved at all ("Metadata exceeds max key count").
// Numbers in a list cost no keys.
const packRegions = (regions) => {
  const times = [];
  const speakers = [];
  const channels = [];
  for (const r of regions) {
    times.push(Number(r.timeBegin.toFixed(3)), Number(r.timeEnd.toFixed(3)));
    speakers.push(r.speaker ?? null);
    channels.push(Number.isInteger(r.channel) ? r.channel : null);
  }
  return {
    regions: times,
    ...(speakers.some((sp) => sp != null) ? { speakers } : {}),
    ...(channels.some((c) => c != null) ? { channels } : {}),
  };
};

// `madeBy` is the method that made the regions, `{ key, name }`: its name is
// kept so it can be said while the method is not on offer (a service offline).
const payloadOf = (media, madeBy, regions, dismissed) =>
  media && regions && regions.length
    ? {
        media,
        method: madeBy?.key ?? null,
        ...(madeBy?.name ? { methodName: madeBy.name } : {}),
        ...packRegions(regions),
        dismissed: [...dismissed].sort(),
      }
    : null;

// Whether a print can be of the recording at `mediaUrl`: false only when the
// two name different byte lengths, the print as `<length>:` and the URL's
// version as `-<length>`. A recording replaced elsewhere is nearly always of
// another length, so its kept proposals are not even shown for a moment.
const sameLength = (print, mediaUrl) => {
  const printed = /^(\d+):/.exec(print ?? '')?.[1];
  const stored = /-(\d+)$/.exec(mediaVersionOf(mediaUrl) ?? '')?.[1];
  return !printed || !stored || printed === stored;
};

/**
 * @param {Blob|null} mediaBlob    the recording, once the whole file is here
 * @param {Function|null} loadMediaBlob  reads the whole file when it is not:
 *                                  a Promise of the Blob, or of null when the
 *                                  read fails
 * @param {string|null} mediaPrint  the recording's print when it was read
 *                                  before the whole file came, else null
 * @param {string|null} mediaKey    changes when the recording does, to drop the analysis:
 *                                  the media URL, whose version names the length
 * @param {Array} alignmentTokens   existing segments, which proposals never overlap
 * @param {Object} params           the built-in detector's coerced options
 * @param {string} methodKey        the chosen method, which a new run's
 *                                  proposals are kept under
 * @param {string} methodName       its name, kept with them
 * @param {Object|null} saved       what an earlier session left on the document
 * @param {Function} onPersist      given the payload to keep, or null to drop it, and the
 *                                  audit log's name for the write
 */
export function useVadProposals({
  mediaBlob,
  loadMediaBlob = null,
  mediaPrint = null,
  mediaKey,
  alignmentTokens,
  params,
  methodKey,
  methodName = null,
  saved = null,
  onPersist = null,
}) {
  // [{ probs, lengthSamples, channel?, speaker? }], one per channel listened
  // to, built-in only.
  const [analysis, setAnalysis] = useState(null);
  const [serviceRegions, setServiceRegions] = useState(null); // [{timeBegin,timeEnd,speaker?}]
  const [status, setStatus] = useState('idle'); // idle | running | ready | error
  // How many runs have landed their proposals, so the tab can say what one
  // found once its proposals are drawn.
  const [landed, setLanded] = useState(0);
  const [error, setError] = useState(null);
  const [dismissed, setDismissed] = useState(() => new Set());
  // The method that made what is shown, `{ key, name }`, or null.
  const [madeBy, setMadeBy] = useState(null);
  const methodRef = useRef(null);
  methodRef.current = { key: methodKey ?? null, name: methodName || null };
  const abortRef = useRef(null);
  // The print of the recording on screen, once read, with the blob it was
  // read from so a print of the one before is never taken for it.
  const [print, setPrint] = useState({ blob: null, media: null });
  useEffect(() => {
    let live = true;
    setPrint({ blob: null, media: null });
    if (!mediaBlob) return undefined;
    mediaFingerprint(mediaBlob).then(
      (media) => live && setPrint({ blob: mediaBlob, media }),
      (e) => console.error('Could not read the recording:', e),
    );
    return () => {
      live = false;
    };
  }, [mediaBlob]);
  // The print read ahead of the file (by range, mediaFingerprint.js) when
  // there is one: the same bytes give the same print, and the proposals then
  // show without waiting for the whole file.
  const media = mediaPrint ?? (print.blob === mediaBlob ? print.media : null);
  const mediaRef = useRef(media);
  mediaRef.current = media;
  // The print of the recording the proposals on screen were kept for, while
  // the recording's own print is still being read: they are shown at once,
  // and dropped if the two turn out to differ. Null once they agree, and when
  // what is shown came from anywhere else.
  const [unchecked, setUnchecked] = useState(null);

  // Read when the recording changes, and when the document holds other cuts
  // than the ones this hook last read or wrote: a History version and the
  // document now each hold their own, and so does a document restored or
  // changed elsewhere. Compared in the one shape the writer builds, so this
  // hook's own write, read back, is not taken for a change.
  const savedRef = useRef(saved);
  savedRef.current = saved;
  const savedEncoded = JSON.stringify(
    saved
      ? payloadOf(
          saved.media ?? null,
          { key: saved.method ?? null, name: saved.methodName || null },
          unpackRegions(saved),
          new Set(saved.dismissed ?? []),
        )
      : null,
  );
  const persistRef = useRef(onPersist);
  persistRef.current = onPersist;
  // The payload the document already holds, so an unchanged one is not written
  // back. Set at restore, and again after every write.
  const writtenRef = useRef(null);
  // What this hook last read from the document or wrote to it, in the shape
  // of `savedEncoded`.
  const knownRef = useRef(savedEncoded);
  // A write waiting out its delay, kept so leaving the tab can send it.
  const pendingRef = useRef(null);
  // What was done to the proposals since the last write, which names the next
  // one in the audit log (speechDetectionLabel.js).
  const actionsRef = useRef([]);
  // How many proposals the tab shows, which that name counts.
  const shownCountRef = useRef(0);
  const flush = useCallback(() => {
    const next = pendingRef.current;
    if (!next) return;
    pendingRef.current = null;
    writtenRef.current = next.encoded;
    knownRef.current = next.encoded;
    // What was done since this payload was worked out names the next write.
    actionsRef.current = actionsRef.current.slice(next.actions.length);
    const label = speechDetectionLabel(next.actions, next.payload, shownCountRef.current);
    persistRef.current?.(next.payload, label);
  }, []);

  // A replaced recording invalidates everything measured from the old one.
  // What the document kept for THIS recording is restored instead, whatever
  // method is chosen now, under the method that made it, until a new run
  // replaces it (the owner's ruling of 2026-11-18: a service's proposals show
  // with the service offline, and to someone whose browser chose another).
  //
  // A run going on is stopped, and told why (`stop`): 'recording' when the
  // recording changed, 'proposals' when the document's kept proposals did (a
  // History version opened or closed, a change made elsewhere).
  //
  // The kept proposals show at once, before the recording's print is read
  // (a network read by range, seconds on a slow line), and the print checks
  // them when it lands (the effect after the write's, below). Only when the
  // print's length differs from the recording's, which the media URL's
  // version names, are they not shown at all. Until the print agrees nothing
  // is written: the write needs the print. On a recording just replaced the
  // print in hand may still be the old one's, so it is trusted only when the
  // recording has not changed ('proposals').
  const restore = useCallback(
    (stop) => {
      const kept = savedRef.current;
      const known = stop === 'proposals' ? mediaRef.current : null;
      const mine =
        kept && (known ? kept.media === known : sameLength(kept.media, mediaKey)) ? kept : null;
      const restored = mine ? unpackRegions(mine) : null;
      const by = mine ? { key: mine.method ?? null, name: mine.methodName || null } : null;
      abortRef.current?.abort(stop);
      setAnalysis(null);
      setServiceRegions(restored);
      setMadeBy(by);
      setStatus(restored ? 'ready' : 'idle');
      setError(null);
      setDismissed(new Set(mine?.dismissed ?? []));
      setUnchecked(restored && !known ? mine.media : null);
      pendingRef.current = null;
      actionsRef.current = [];
      writtenRef.current = JSON.stringify(
        payloadOf(mine?.media ?? null, by, restored, new Set(mine?.dismissed ?? [])),
      );
    },
    [mediaKey],
  );
  // A print that lands while a run goes on leaves the run alone: speech
  // detection reads the whole file it needs and the print comes from that
  // same file, mid-run, and the run's proposals replace the kept ones anyway.
  // Another recording always stops it.
  const statusRef = useRef(status);
  statusRef.current = status;
  const restoredKeyRef = useRef(null);
  useEffect(() => {
    const sameRecording = restoredKeyRef.current === mediaKey;
    restoredKeyRef.current = mediaKey;
    if (sameRecording && statusRef.current === 'running') return;
    knownRef.current = savedEncoded;
    restore('recording');
    // savedEncoded is read through knownRef: it is the effect below's. Not
    // on the print's arrival, which only checks what is shown (below):
    // a restore then would undo what was done to the proposals meanwhile.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaKey, restore]);
  // Other cuts on the document than these: a History version's, the
  // document's again on leaving it, or a restore's.
  useEffect(() => {
    if (savedEncoded === knownRef.current) return;
    knownRef.current = savedEncoded;
    restore('proposals');
  }, [savedEncoded, restore]);

  useEffect(() => () => abortRef.current?.abort('left'), []);

  // Back to whatever is actually on screen, for a run that ended without
  // proposals of its own: they are the ones there before it. Read through a
  // ref, not from state: a run's closure holds the render it started in.
  const foundRef = useRef(false);
  const settleToWhatIsThere = useCallback(() => {
    setStatus(foundRef.current ? 'ready' : 'idle');
  }, []);

  // The built-in: decode, run the model, keep the probabilities. With
  // `channels` (`[{ channel, speaker }]`) the model listens to each chosen
  // channel in turn, and each one's proposals carry its speaker.
  //
  // The run has started at once (`onStarted`): the whole file, when it is not
  // here yet (loadMediaBlob), and the model load as part of it, so a wait for
  // either has the banner's clock and Stop, and a recording that cannot be read
  // or a model that does not load is a failed run. Only a recording that
  // cannot be read at all is a launch that did not start, `{ started: false,
  // error }`.
  // The proposals on screen stay until the run lands its own, so a run stopped
  // or failed leaves them as they were. `onStep(i)` names the channel a run
  // over several is on, `onModelReady` says the model has loaded for it, and
  // `onProgress` gets that channel's fraction, at most every PROGRESS_MS: they
  // go to the banner, never into this hook's state, so the tab is not drawn
  // again for them. Answers `{ started, outcome, error, reason }`, the outcome
  // being done, stopped or failed, and a stop's `reason` being why: 'asked'
  // (Stop), 'left' (the tab went), 'cleared' (Discard), 'replaced' (another
  // Detect), or restore's.
  const detect = useCallback(
    async ({ channels = null, onStarted, onStep, onModelReady, onProgress } = {}) => {
      if (!mediaBlob && !loadMediaBlob) {
        return { started: false, outcome: 'failed', error: t('The recording has not loaded.') };
      }
      abortRef.current?.abort('replaced');
      const controller = new AbortController();
      abortRef.current = controller;
      const started = true;
      setStatus('running');
      setError(null);
      onStarted?.();
      const stopped = () => ({ started, outcome: 'stopped', reason: controller.signal.reason });
      let shownAt = 0;
      const progress = (fraction) => {
        const now = performance.now();
        if (fraction < 1 && now - shownAt < PROGRESS_MS) return;
        shownAt = now;
        onProgress?.(fraction);
      };
      const runs = channels?.length ? channels : [{ channel: null, speaker: undefined }];
      try {
        // The whole file, read now if nothing has read it yet.
        const blob =
          mediaBlob ??
          (await Promise.race([
            loadMediaBlob(),
            new Promise((resolve) =>
              controller.signal.addEventListener('abort', () => resolve(null), { once: true }),
            ),
          ]));
        if (controller.signal.aborted) {
          if (abortRef.current === controller) settleToWhatIsThere();
          return stopped();
        }
        if (!blob) throw new Error(t('The recording has not loaded.'));
        const results = [];
        for (const [i, run] of runs.entries()) {
          if (runs.length > 1) onStep?.(i);
          shownAt = 0;
          const result = await speechProbabilities(blob, {
            onReady: onModelReady,
            onProgress: progress,
            signal: controller.signal,
            channel: run.channel,
          });
          // Stopped, replaced, or nothing found: the tab keeps whatever is on it.
          if (controller.signal.aborted || !result) {
            if (abortRef.current === controller) settleToWhatIsThere();
            return stopped();
          }
          results.push({ ...result, channel: run.channel, speaker: run.speaker || undefined });
        }
        // An ordinary update, not a transition, long as it is to draw a
        // thousand rows: while a transition waits, the old proposals are on
        // screen, and a split or merge of one (reshape) would keep a list over
        // this run's, as leaving the tab would drop this run's unsaved.
        // Detect starts fresh: what was found before, and what was discarded
        // of it, give way to this run's.
        actionsRef.current.push('detect');
        setAnalysis(results);
        setServiceRegions(null);
        setUnchecked(null);
        setDismissed(new Set());
        setMadeBy(methodRef.current);
        setStatus('ready');
        setLanded((n) => n + 1);
        return { started, outcome: 'done' };
      } catch (e) {
        console.error('Speech detection failed:', e);
        // A run another run replaced does not get to speak: the tab belongs to
        // the one that replaced it, whichever of them lands first.
        if (abortRef.current !== controller) return stopped();
        // A run the reader stopped does not either. Tearing a worker down
        // mid-run can come back as an error rather than as a cancellation, and
        // that is not a failure anybody needs to hear about.
        if (controller.signal.aborted) {
          settleToWhatIsThere();
          return stopped();
        }
        const said = humanizeError(e);
        setError(said);
        setStatus('error');
        return { started, outcome: 'failed', error: said };
      }
    },
    [mediaBlob, loadMediaBlob, settleToWhatIsThere],
  );

  // A `detect-speech` service's regions, taken as proposals like the model's.
  // Times are seconds; a region without a usable pair is dropped rather than
  // becoming a zero-length proposal nobody can type into. `madeBy` is
  // `{key, name}` of the method that made them, the chosen one unless named.
  const acceptServiceRegions = useCallback((segments, madeBy = null) => {
    const regions = (segments || [])
      .map((s) => ({
        timeBegin: toMs(Number(s.timeBegin)),
        timeEnd: toMs(Number(s.timeEnd)),
        speaker: s.speaker ?? undefined,
        ...(Number.isInteger(s.channel) ? { channel: s.channel } : {}),
      }))
      .filter((r) => Number.isFinite(r.timeBegin) && Number.isFinite(r.timeEnd))
      .filter((r) => r.timeEnd > r.timeBegin)
      .sort((a, b) => a.timeBegin - b.timeBegin);
    actionsRef.current.push('detect');
    setAnalysis(null);
    setDismissed(new Set());
    setServiceRegions(regions);
    setUnchecked(null);
    setMadeBy(madeBy ?? methodRef.current);
    setStatus('ready');
    setError(null);
    setLanded((n) => n + 1);
  }, []);

  // A service has taken the request: the run has started. It is stopped the
  // way the built-in's is (Stop, the tab going, Discard, restore), and
  // `onStop(reason)` asks the service to stop. Answers the run's signal, whose
  // `reason` says why it was stopped.
  const beginServiceRun = useCallback((onStop) => {
    abortRef.current?.abort('replaced');
    const controller = new AbortController();
    abortRef.current = controller;
    controller.signal.addEventListener('abort', () => onStop?.(controller.signal.reason), {
      once: true,
    });
    setStatus('running');
    setError(null);
    return controller.signal;
  }, []);

  const failRun = useCallback((message) => {
    setError(message);
    setStatus('error');
  }, []);

  // A service run that produced nothing to take: it was stopped, or it never
  // started. NOT the same as finding no speech: `acceptServiceRegions([])`
  // would replace the proposals already on the document with an empty list and
  // then say "No speech found". The run just ends and everything stays put.
  const abandonServiceRun = useCallback(() => {
    setError(null);
    settleToWhatIsThere();
  }, [settleToWhatIsThere]);

  const cancel = useCallback(() => abortRef.current?.abort('asked'), []);

  const clear = useCallback(() => {
    abortRef.current?.abort('cleared');
    if (foundRef.current) actionsRef.current.push('clear');
    setAnalysis(null);
    setServiceRegions(null);
    setUnchecked(null);
    setMadeBy(null);
    setStatus('idle');
    setError(null);
    setDismissed(new Set());
  }, []);

  const dismiss = useCallback((id) => {
    actionsRef.current.push('dismiss');
    setDismissed((prev) => new Set(prev).add(id));
  }, []);

  // A hand edit of the proposals (a split, a merge, one made or taken away):
  // `edit` is given every region found, covered ones and discarded ones too,
  // and answers the new list. The list is fixed from then on, as kept cuts
  // are, until Detect runs again, and it is kept at once rather than after
  // the delay a slider's drag needs. `action` is which edit it is, a key of
  // speechDetectionLabel's EDITS.
  const regionsRef = useRef(null);
  const soonRef = useRef(false);
  const reshape = useCallback((edit, action) => {
    const was = regionsRef.current ?? [];
    const next = edit(was);
    // The same list back: nothing to change, so nothing is kept anew.
    if (next === was) return;
    actionsRef.current.push(action);
    soonRef.current = true;
    setAnalysis(null);
    setServiceRegions(next.length ? next : null);
    // A run going on goes on: its proposals replace these when they land.
    setStatus((now) => (now === 'running' ? now : next.length ? 'ready' : 'idle'));
    setError(null);
  }, []);

  // Derived on every parameter change, which is why the model's output is kept
  // rather than its verdict. An accepted proposal disappears here for free: it
  // became a segment covering the same stretch of time, and a proposal that
  // meets a segment is dropped.
  // Re-deriving is cheap, but re-rendering several hundred proposal rows is
  // not, and a slider drag fires a change per pointer move. Deferring the
  // parameters the derivation reads keeps the control itself at full speed and
  // lets React abandon a list render the next move has already superseded.
  // The built-in's options re-derive its proposals only while it is the
  // method chosen: another method's options are not its own.
  const ownParamsRef = useRef(params);
  if (!madeBy || madeBy.key === (methodKey ?? null)) ownParamsRef.current = params;
  const derivedFrom = useDeferredValue(ownParamsRef.current);

  // What detection found, as proposal objects made once per run or parameter
  // change: a write to the document makes none of them anew, so no proposal
  // row is drawn again for it.
  // The run's own boundaries, worked out again when the parameters change;
  // what a service gave or the document kept takes their place.
  const detected = useMemo(
    () =>
      analysis
        ? analysis
            .flatMap((a) =>
              toSeconds(
                speechTimestamps(a.probs, a.lengthSamples, detectorParams(derivedFrom)),
              ).map((r) => ({
                ...r,
                timeBegin: toMs(r.timeBegin),
                timeEnd: toMs(r.timeEnd),
                ...(a.speaker ? { speaker: a.speaker } : {}),
                ...(Number.isInteger(a.channel) ? { channel: a.channel } : {}),
              })),
            )
            .sort((a, b) => a.timeBegin - b.timeBegin)
        : null,
    [analysis, derivedFrom],
  );
  const found = useMemo(() => {
    const regions = serviceRegions ?? detected;
    return regions ? { regions, all: regions.map((r) => ({ id: proposalId(r), ...r })) } : null;
  }, [serviceRegions, detected]);
  const { proposals, foundCount, discardedCount, regions } = useMemo(() => {
    if (!found) return { proposals: [], foundCount: 0, discardedCount: 0, regions: null };
    // A proposal that meets a segment is dropped.
    const open = besideSegments(found.all, alignmentTokens);
    const proposals = open.filter((p) => !dismissed.has(p.id));
    return {
      regions: found.regions,
      foundCount: found.regions.length,
      // The discarded ones a new run, which starts fresh, would bring back.
      discardedCount: open.length - proposals.length,
      proposals,
    };
  }, [found, dismissed, alignmentTokens]);

  regionsRef.current = regions;
  shownCountRef.current = proposals.length;
  foundRef.current = !!found;

  // A change of the options is one of the things done, when proposals are
  // worked out from them. Before the write's effect, which reads the list.
  const derivedRef = useRef(derivedFrom);
  useEffect(() => {
    if (derivedRef.current === derivedFrom) return;
    derivedRef.current = derivedFrom;
    if (analysis) actionsRef.current.push('options');
  }, [derivedFrom, analysis]);

  // Keep what was found, so leaving the tab is not the end of the segmentation.
  // A proposal that has BECOME a segment is not filtered out here: the segment
  // covers its stretch of time, so the filter above drops it again on the way
  // back in, and nothing has to be rewritten each time one is typed into.
  useEffect(() => {
    // Nothing is kept, or dropped, until the recording is known: an empty
    // payload here would erase cuts the restore has not looked at yet.
    if (!onPersist || !media) {
      // A write still waiting was about a recording that is gone.
      pendingRef.current = null;
      return undefined;
    }
    // Kept for another recording after all: the check below drops them.
    if (unchecked && unchecked !== media) return undefined;
    const payload = payloadOf(media, madeBy, regions, dismissed);
    const encoded = JSON.stringify(payload);
    if (encoded === writtenRef.current) {
      pendingRef.current = null;
      actionsRef.current = [];
      return undefined;
    }
    pendingRef.current = { encoded, payload, actions: [...actionsRef.current] };
    const timer = setTimeout(flush, soonRef.current ? 0 : PERSIST_DELAY_MS);
    soonRef.current = false;
    return () => clearTimeout(timer);
    // persistRef and writtenRef are refs; onPersist is read only for its presence.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [regions, dismissed, madeBy, media, unchecked, !!onPersist, flush]);

  // The recording's print has landed: the kept proposals shown before it stay
  // when they were kept for it, with whatever was done to them meanwhile, and
  // go when they were kept for another recording of the same length. After
  // the write's effect, so that one has already declined to keep them. A run
  // going on is left alone, as its proposals replace them.
  useEffect(() => {
    if (!unchecked || !media) return;
    setUnchecked(null);
    if (unchecked === media) return;
    setServiceRegions(null);
    setMadeBy(null);
    setDismissed(new Set());
    setStatus((now) => (now === 'running' ? now : 'idle'));
    pendingRef.current = null;
    writtenRef.current = JSON.stringify(null);
  }, [unchecked, media]);

  // Leaving the tab is exactly the moment the cuts used to be lost, so a write
  // still inside its delay goes out on the way rather than being cancelled.
  useEffect(() => () => flush(), [flush]);

  const hasAnalysis = !!analysis || !!serviceRegions;
  // One object while nothing in it changes, so what depends on it (the tab's
  // operations, and every row and block drawn from them) is not drawn again
  // for a render of the tab that changed nothing here.
  return useMemo(
    () => ({
      proposals,
      // What detection found before anything was accepted or discarded, so the
      // dialog can tell an empty recording from one whose proposals are all used up.
      foundCount,
      discardedCount,
      hasAnalysis,
      // The method that made what is shown, `{ key, name }`, or null.
      madeBy,
      status,
      landed,
      error,
      detect,
      acceptServiceRegions,
      beginServiceRun,
      abandonServiceRun,
      failRun,
      cancel,
      clear,
      dismiss,
      reshape,
      flush,
    }),
    [
      proposals,
      foundCount,
      discardedCount,
      hasAnalysis,
      madeBy,
      status,
      landed,
      error,
      detect,
      acceptServiceRegions,
      beginServiceRun,
      abandonServiceRun,
      failRun,
      cancel,
      clear,
      dismiss,
      reshape,
      flush,
    ],
  );
}
