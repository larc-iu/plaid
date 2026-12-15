import { useEffect, useState } from 'react';
import { Mic } from 'lucide-react';
import { prefersDetectionFirst, takesRegions } from '@larc-iu/plaid-client';
import { ServiceRunDialog } from '@ui/components/services/ServiceRunDialog.jsx';
import { ServiceSteps } from '@ui/components/services/ServiceSteps.jsx';
import { ServiceRunButton } from '@ui/components/services/ServiceRunButton.jsx';
import { heldBy, runHeldNotice } from '@ui/components/services/runHeld.js';
import { useDocumentCtx } from '../contexts/DocumentContext.jsx';
import { ChannelChecklist } from './ChannelChecklist.jsx';
import { useChosenChannels } from './useChosenChannels.js';
import { regionCount } from './transcribeRegions.js';
import { detectionSummary } from './detectionSummary.js';
import { t } from '@ui/lib/i18n.js';

const TRANSCRIBE_STORAGE_KEY = 'plaid_igt_speech_to_text_transcribe';
// Whether this user left Transcribe ticked last, ticked when they never
// touched it. Detect speech is never stored: see where it starts below.
const readTranscribe = () => {
  try {
    return localStorage.getItem(TRANSCRIBE_STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
};

// The tab's one run of a model on the recording: the Speech-to-text button at
// the end of the player row and the dialog behind it. The dialog has two
// steps, drawn as Auto-analyze draws its own (ServiceSteps), in the order they
// run: Detect speech, by the method chosen for it, and Transcribe, by one of
// the transcription services online for the project. Transcribe with no
// service online cannot be ticked and says so. Detect speech alone proposes
// segments with no text (Detect). Both is a transcription with detection as
// its first step. A service that finds its own segments declares no
// `takesRegions`, and while it transcribes, Detect speech cannot be ticked.
// The app knows a service only by what it declares.
//
// The dialog closes once the run has started, and the banner over the
// document shows it with its Stop. Refused before then (no recording loaded,
// the service is not running, the server says no), it stays open and says
// why. Speech detection alone writes nothing and holds nothing: its run is
// on the banner with the document still editable, and its proposals show on
// the timeline and in the transcript. Transcription holds the document, with
// detection as its first step when it goes first (useMediaOperations).
//
// On a recording with a speaker on each channel, the channels to run are
// listed, and each is a run of its own.
export function TranscribeDialog({ mediaOps }) {
  const { writeLock } = useDocumentCtx();
  const [open, setOpen] = useState(false);
  const {
    transcribeSpot,
    detectSpot,
    isDiscovering,
    handleTranscribe,
    handleDetectSpeech,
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

  const service = transcribeSpot.service;
  // Transcribe is remembered per user, as Auto-analyze's steps are. A box
  // that cannot run is shown unticked, and what is stored stays.
  const [transcribeOn, setTranscribeOn] = useState(true);
  useEffect(() => {
    if (open) setTranscribeOn(readTranscribe());
  }, [open]);
  const transcribes = !!service && transcribeOn;

  // One fixed rule for where Detect speech starts, each time the dialog
  // opens, another service is chosen or Transcribe is ticked or unticked.
  // With Transcribe off, detection is the only thing to run, so on. With
  // Transcribe on, on only when the service asks for it and the document has
  // no segment and no proposal yet. Detection replaces proposals, hand edits
  // and all, and proposes nothing over a segment, so on a document already
  // worked on a run with it on would throw the proposals away and fill only
  // the gaps. Off, a second run is the rerun it always was. A tick or untick
  // of it holds for this opening alone.
  const onDocument = vad.proposals.length;
  const segmentCount = alignmentTokens?.length ?? 0;
  const asks = prefersDetectionFirst(service) && onDocument === 0 && segmentCount === 0;
  const detectStart = !transcribes || asks;
  const [detectOn, setDetectOn] = useState(detectStart);
  useEffect(() => {
    if (open) setDetectOn(detectStart);
  }, [open, service?.serviceId, detectStart]);

  const toggle = (key, on) => {
    if (key !== 'transcribe') return setDetectOn(on);
    setTranscribeOn(on);
    try {
      localStorage.setItem(TRANSCRIBE_STORAGE_KEY, String(on));
    } catch {
      /* a blocked store only loses the choice for next time */
    }
  };

  // A service that finds its own segments takes no proposals.
  const detectBarred = transcribes && !takesRegions(service);
  const detects = !detectBarred && detectOn;
  // Transcribe off: the run is speech detection alone.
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
    ...(detects ? Object.values(detectSpot.params.errors) : []),
  ];
  const runDisabled =
    (!transcribes && !detects) ||
    channels.none ||
    channels.waiting ||
    errors.length > 0 ||
    (detects && (detectRunning || recordingMissing)) ||
    (transcribes && (!!notice || isUploading));

  const filled = transcribes ? regionCount(service, vad.proposals, channels.chosen) : 0;
  const description = !transcribes
    ? detects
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

  const steps = [
    {
      stepKey: 'detect',
      label: t('Detect speech'),
      on: detects,
      disabled: detectBarred,
      spot: detectSpot,
      unavailable: detectBarred ? t('The speech-to-text service finds its own segments.') : null,
      help: t('Proposes segments where there is speech, with no text.'),
    },
    {
      stepKey: 'transcribe',
      label,
      on: transcribes,
      disabled: !service,
      spot: transcribeSpot,
      unavailable: service
        ? null
        : isDiscovering
          ? t('Discovering services…')
          : t('No speech-to-text service is online.'),
      help: t('A speech-to-text service writes segments and their text.'),
      replace: t('Replace segments a person made, checked or annotated'),
      replaces: t('Replaces segments a person made, checked or annotated.'),
    },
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
        runLabel={!transcribes && !detects ? t('Run') : detectOnly ? t('Detect') : label}
        onLaunch={() =>
          detectOnly
            ? handleDetectSpeech({ channels: channels.chosen })
            : handleTranscribe({ channels: channels.chosen, detectFirst: detects })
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
        <ServiceSteps lines={steps} onToggle={toggle} idPrefix="speech-to-text" />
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
