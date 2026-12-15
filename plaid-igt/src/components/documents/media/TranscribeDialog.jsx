import { useEffect, useRef, useState } from 'react';
import { Mic } from 'lucide-react';
import { ServiceRunDialog } from '@ui/components/services/ServiceRunDialog.jsx';
import { ServiceSteps } from '@ui/components/services/ServiceSteps.jsx';
import { ServiceRunButton } from '@ui/components/services/ServiceRunButton.jsx';
import { heldBy, runHeldNotice } from '@ui/components/services/runHeld.js';
import { useDocumentCtx } from '../contexts/DocumentContext.jsx';
import { ChannelChecklist } from './ChannelChecklist.jsx';
import { useChosenChannels } from './useChosenChannels.js';
import { regionCount } from './transcribeRegions.js';
import { detectionSummary } from './detectionSummary.js';
import { methodOf, needsSegments, speechSteps, takesSegments } from './speechSteps.js';
import { t } from '@ui/lib/i18n.js';

const TRANSCRIBE_STORAGE_KEY = 'plaid_igt_speech_to_text_transcribe';
const SPEAKERS_STORAGE_KEY = 'plaid_igt_speech_to_text_speakers';
// Whether this user left a box ticked last, ticked when they never touched
// it. Detect speech is never stored: see where it starts below.
const readBox = (key) => {
  try {
    return localStorage.getItem(key) !== 'false';
  } catch {
    return true;
  }
};
const storeBox = (key, on) => {
  try {
    localStorage.setItem(key, String(on));
  } catch {
    /* a blocked store only loses the choice for next time */
  }
};

// Each line's key, and the product its step makes (speechSteps.js).
const PRODUCT = { detect: 'segments', speakers: 'speakers', transcribe: 'transcript' };
const KEY = { segments: 'detect', speakers: 'speakers', transcript: 'transcribe' };

// The tab's one run of a model on the recording: the Speech-to-text button at
// the end of the player row and the dialog behind it. The dialog has three
// steps, drawn as Auto-analyze draws its own (ServiceSteps), in the order they
// run: Detect speech, by the method chosen for it, Identify speakers and
// Transcribe, each by one of the services online for the project that makes
// what the step makes. Identify speakers is drawn only while a service for
// it is online, and Transcribe with none online cannot be ticked and says
// so. Which steps can run together follows fixed rules on what each
// service declares (speechSteps.js), and nothing else: a service that also
// makes an earlier step's product holds that step, and one that needs a
// product runs only after a step that makes it, or on a document that has it.
// Each step is handed what the one before it replied.
//
// Without Transcribe the run writes nothing: Detect speech proposes
// segments with no text (Detect), and Identify speakers names the speaker of
// each. With it, the steps before it are its first steps.
//
// The dialog closes once the run has started, and the banner over the
// document shows it with its Stop. Refused before then (no recording loaded,
// the service is not running, the server says no), it stays open and says
// why. A run with no transcription holds nothing: its run is on the banner
// with the document still editable, and its proposals show on the timeline
// and in the transcript. Transcription holds the document, with the steps
// before it as its first steps (useMediaOperations).
//
// On a recording with a speaker on each channel, the channels to run are
// listed, and each is a run of its own.
export function TranscribeDialog({ mediaOps }) {
  const { writeLock } = useDocumentCtx();
  const [open, setOpen] = useState(false);
  const {
    transcribeSpot,
    detectSpot,
    speakersSpot,
    isDiscovering,
    handleTranscribe,
    handleFindSpeech,
    showTranscribeRun,
    isUploading,
    isProcessing,
    isLoadingMedia,
    authenticatedMediaUrl,
    channelSpeakers,
    channelCount,
    vad,
    alignmentTokens,
  } = mediaOps;
  const channels = useChosenChannels(channelSpeakers, channelCount);
  // The page's button and the dialog are named for all they do, which
  // includes proposing segments alone. The steps are named as the banner
  // names their runs.
  const label = t('Transcribe');
  const name = t('Speech-to-text');
  const names = {
    segments: t('Detect speech'),
    speakers: t('Identify speakers'),
    transcript: label,
  };

  const service = transcribeSpot.service;
  const onDocument = vad.proposals.length;
  // Proposals a person discarded count too: detection would bring them back.
  const proposed = onDocument + (vad.discardedCount ?? 0);
  const segmentCount = alignmentTokens?.length ?? 0;
  // One fixed rule for where Detect speech starts, each time the dialog
  // opens, another service is chosen or Transcribe is ticked or unticked.
  // With Transcribe off or with no service, detection is the only thing to
  // run, so on. With it on, on when its service hears inside segments and
  // the document has no segment and no proposal yet, and on when its
  // service hears only inside proposals and there are none. Detection
  // replaces proposals, hand edits and all, and proposes nothing over a
  // segment, so on a document with proposals a run with it on would throw
  // them away, and bring back the ones a person discarded, which count as
  // proposals here. Off, a second run is the rerun it always was. A tick or
  // untick of it holds for this opening alone. A speaker step that finds
  // segments itself starts by the same rule, since it replaces them too.
  const detectRule = (transcribeTicked) =>
    !(service && transcribeTicked) ||
    (takesSegments(service) && proposed === 0 && segmentCount === 0) ||
    (needsSegments(service) && proposed === 0);
  const ruleRef = useRef(detectRule);
  ruleRef.current = detectRule;

  // Transcribe and Identify speakers are remembered per user, as
  // Auto-analyze's steps are. A box that cannot run is shown unticked, and
  // what is stored stays. A speaker step whose method finds segments is not
  // remembered: it starts by Detect speech's rule.
  const speakersFind = !!methodOf(speakersSpot)?.writes.includes('segments');
  const speakersFindRef = useRef(speakersFind);
  speakersFindRef.current = speakersFind;
  const [transcribeOn, setTranscribeOn] = useState(true);
  const [speakersOn, setSpeakersOn] = useState(true);
  const [detectOn, setDetectOn] = useState(true);
  useEffect(() => {
    if (!open) return;
    const transcribeTicked = readBox(TRANSCRIBE_STORAGE_KEY);
    setTranscribeOn(transcribeTicked);
    setSpeakersOn(
      speakersFindRef.current ? ruleRef.current(transcribeTicked) : readBox(SPEAKERS_STORAGE_KEY),
    );
    setDetectOn(ruleRef.current(transcribeTicked));
    // A speaker service coming or going leaves this opening's ticks alone.
  }, [open, service?.serviceId]);

  const steps = speechSteps({
    methods: {
      segments: methodOf(detectSpot),
      speakers: methodOf(speakersSpot),
      transcript: methodOf(transcribeSpot),
    },
    ticks: { segments: detectOn, speakers: speakersOn, transcript: transcribeOn },
    has: { segments: onDocument > 0 },
  });

  const setTranscribe = (on) => {
    setTranscribeOn(on);
    storeBox(TRANSCRIBE_STORAGE_KEY, on);
  };
  const setSpeakers = (on) => {
    setSpeakersOn(on);
    if (!speakersFind) storeBox(SPEAKERS_STORAGE_KEY, on);
  };
  const toggle = (key, on) => {
    const held = steps[PRODUCT[key]].held;
    // A held step and the step holding it are one choice: unticked
    // together, with every other step it holds. Detect speech then stays
    // off, whatever its rule says.
    if (held) {
      if (steps.segments.held === held) setDetectOn(false);
      if (steps.speakers.held === held || held === 'speakers') setSpeakers(false);
      if (held === 'transcript') setTranscribe(false);
      return;
    }
    if (key === 'transcribe') {
      setTranscribe(on);
      setDetectOn(detectRule(on));
      if (speakersFind) setSpeakersOn(detectRule(on));
    } else if (key === 'speakers') setSpeakers(on);
    else setDetectOn(on);
  };

  // What runs: detection by its own method, or by the speaker step's when
  // that holds it, and speaker identification on its own when it does not.
  const transcribes = steps.transcript.on;
  const bySpeakers = steps.segments.held === 'speakers';
  const detectWith =
    steps.segments.on && steps.segments.held !== 'transcript'
      ? bySpeakers
        ? speakersSpot
        : detectSpot
      : null;
  const labelWith = steps.speakers.on && !steps.speakers.held && !bySpeakers ? speakersSpot : null;
  const detects = !!detectWith;
  // Transcribe off: the run writes nothing.
  const detectOnly = !transcribes;

  const detectRunning = vad.status === 'running';
  const transcribing = heldBy(writeLock, label);
  const recordingMissing = isLoadingMedia || !authenticatedMediaUrl;

  // Why Transcribe cannot run: a detection by a service going on, or another
  // run holding the document. Detection alone holds nothing, so neither
  // stops it.
  const notice = detectOnly
    ? null
    : (isProcessing || detectRunning) && !writeLock
      ? t('Speech detection is running. One run at a time on a document.')
      : transcribing
        ? null
        : runHeldNotice(writeLock);
  const errors = [
    ...(transcribes ? Object.values(transcribeSpot.params.errors) : []),
    ...(detectWith ? Object.values(detectWith.params.errors) : []),
    ...(labelWith ? Object.values(labelWith.params.errors) : []),
  ];
  const runDisabled =
    (!transcribes && !detectWith && !labelWith) ||
    channels.none ||
    channels.waiting ||
    errors.length > 0 ||
    (detects && (detectRunning || recordingMissing)) ||
    (!!labelWith && detectRunning) ||
    (transcribes && (!!notice || isUploading));

  const filled = transcribes ? regionCount(service, vad.proposals, channels.chosen) : 0;
  const description = !transcribes
    ? detects || labelWith
      ? t(
          'Proposals show on the timeline and in the transcript, dashed. Type into one to make it a segment.',
        )
      : null
    : detects
      ? [
          onDocument
            ? t(
                '{n, plural, one {Speech detection runs again and replaces the proposed segment. Text is written into what it proposes.} other {Speech detection runs again and replaces the # proposed segments. Text is written into what it proposes.}}',
                { n: onDocument },
              )
            : t('Text is written into the segments speech detection proposes.'),
          segmentCount
            ? t(
                'Only the stretches between segments are transcribed, and the segments are left as they are.',
              )
            : null,
        ]
          .filter(Boolean)
          .join(' ')
      : filled
        ? t(
            'Text is written into the {n, plural, one {# proposed segment} other {# proposed segments}}.',
            { n: filled },
          )
        : t(
            'Segments and their text are written to this document. A new segment replaces a machine segment under it that nobody has checked.',
          );

  // Why a step that needs a product cannot run.
  const missingText = {
    segments: t('Works only inside proposed segments. Tick Detect speech.'),
    speakers: t('Works only on segments with speakers. Tick Identify speakers.'),
  };
  // A held step's method, shown at the step holding it.
  const sameMethod = {
    speakers: t('By the same method as Identify speakers.'),
    transcript: t('By the same method as Transcribe.'),
  };
  const noService = (none) => (isDiscovering ? t('Discovering services…') : none);
  // One line per step. A held step shows its holder's method once, there.
  const line = (product, own) => {
    const step = steps[product];
    const base = { stepKey: KEY[product], label: names[product], help: own.help };
    if (step.held)
      return {
        ...base,
        on: step.on,
        disabled: !step.on,
        unavailable: sameMethod[step.held],
      };
    if (!own.spot.options.length)
      return { ...base, on: false, disabled: true, unavailable: noService(own.none) };
    if (step.taken)
      return {
        ...base,
        on: false,
        disabled: true,
        unavailable: t('The speech-to-text service finds its own segments.'),
      };
    // Its picker stays, so a method that can run may be chosen.
    if (step.missing)
      return {
        ...base,
        on: false,
        disabled: true,
        spot: own.spot,
        note: missingText[step.missing] ?? null,
      };
    return { ...base, ...own.extra, on: step.on, spot: own.spot };
  };
  const lines = [
    line('segments', {
      spot: detectSpot,
      help: t('Proposes segments where there is speech, with no text.'),
    }),
    // Drawn only while a speaker identification service is online.
    ...(speakersSpot.options.length
      ? [
          line('speakers', {
            spot: speakersSpot,
            help: t('Names the speaker of each segment.'),
          }),
        ]
      : []),
    line('transcript', {
      spot: transcribeSpot,
      none: t('No speech-to-text service is online.'),
      help: t('A speech-to-text service writes segments and their text.'),
      extra: {
        replace: t('Replace segments a person made, checked or annotated'),
        replaces: t('Replaces segments a person made, checked or annotated.'),
      },
    }),
  ];

  const { foundCount, discardedCount, hasAnalysis } = vad;
  return (
    <>
      <ServiceRunButton
        label={name}
        icon={Mic}
        size="sm"
        onClick={() => setOpen(true)}
        running={transcribing || detectRunning}
        disabled={isUploading || transcribing || detectRunning}
      />

      <ServiceRunDialog
        open={open}
        onOpenChange={setOpen}
        title={name}
        icon={Mic}
        description={description}
        className="sm:max-w-xl"
        notice={notice}
        error={detectOnly && vad.status === 'error' ? vad.error : null}
        result={
          detectOnly && vad.status === 'ready'
            ? detectionSummary(vad, detectSpot.options).text
            : null
        }
        runLabel={
          transcribes ? label : detects ? t('Detect') : labelWith ? names.speakers : t('Run')
        }
        onLaunch={() =>
          detectOnly
            ? handleFindSpeech({ channels: channels.chosen, detectWith, labelWith })
            : handleTranscribe({ channels: channels.chosen, detectWith, labelWith })
        }
        // Transcription holds the document while the server has not yet
        // taken it, so closed meanwhile, the banner says so, with its Stop.
        onCloseWhileStarting={detectOnly ? null : showTranscribeRun}
        runDisabled={runDisabled}
        // A run that found no speech left nothing to discard.
        secondary={
          detectOnly && hasAnalysis && !detectRunning && foundCount !== 0
            ? { label: t('Discard'), onClick: vad.clear }
            : undefined
        }
      >
        <ServiceSteps lines={lines} onToggle={toggle} idPrefix="speech-to-text" />
        <ChannelChecklist channels={channels} disabled={detectRunning} />
        {/* Detect starts fresh: what was discarded is proposed again. */}
        {detectOnly && discardedCount > 0 && !detectRunning && (
          <p className="text-xs text-muted-foreground">
            {t(
              '{n, plural, one {# discarded proposal comes back on Detect.} other {# discarded proposals come back on Detect.}}',
              { n: discardedCount },
            )}
          </p>
        )}
      </ServiceRunDialog>
    </>
  );
}
