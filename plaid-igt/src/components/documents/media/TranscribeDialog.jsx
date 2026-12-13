import { useEffect, useState } from 'react';
import { Mic } from 'lucide-react';
import { prefersDetectionFirst, takesRegions } from '@larc-iu/plaid-client';
import { ServiceRunDialog } from '@ui/components/services/ServiceRunDialog.jsx';
import { ServiceMethodRow } from '@ui/components/services/ServiceMethodRow.jsx';
import { ServiceRunButton } from '@ui/components/services/ServiceRunButton.jsx';
import { heldBy, runHeldNotice } from '@ui/components/services/runHeld.js';
import { useDocumentCtx } from '../contexts/DocumentContext.jsx';
import { ChannelChecklist } from './ChannelChecklist.jsx';
import { useChosenChannels } from './useChosenChannels.js';
import { regionCount } from './transcribeRegions.js';
import { detectionSummary } from './detectionSummary.js';
import { t } from '@ui/lib/i18n.js';

// The tab's one run of a model on the recording: the Transcribe button at the
// end of the player row and the dialog behind it. Its Method lists the
// transcription services online for the project and "Proposed segments
// only", which runs speech detection alone. A service that takes proposed
// segments (`takesRegions`) is offered "Detect speech first", on when the
// service asks for it (`prefersDetectionFirst`). A service that finds its own
// segments declares neither and is offered no such choice. The app knows a
// service only by what it declares. When detection runs, its own method and
// options are shown under the box.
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
  // The run and its button are Transcribe. The page's button and the dialog
  // are named for all they do, which includes proposing segments alone.
  const label = t('Transcribe');
  const name = t('Speech-to-text');

  const segmentsOnly = transcribeSpot.isBuiltin;
  const service = transcribeSpot.service;
  const offersDetectFirst = takesRegions(service);
  // One fixed rule for where the box starts, each time the dialog opens and
  // each time another service is chosen: on only when the service asks for
  // it and the document has no segment and no proposal yet. Detection
  // replaces proposals, hand edits and all, and proposes nothing over a
  // segment, so on a document already worked on a run with it on would throw
  // the proposals away and fill only the gaps. Off, a second run is the
  // rerun it always was.
  const onDocument = vad.proposals.length;
  const segmentCount = alignmentTokens?.length ?? 0;
  const asks = prefersDetectionFirst(service) && onDocument === 0 && segmentCount === 0;
  const [detectFirst, setDetectFirst] = useState(asks);
  useEffect(() => {
    if (open) setDetectFirst(asks);
  }, [open, service?.serviceId, asks]);
  const detects = segmentsOnly || (offersDetectFirst && detectFirst);

  const detectRunning = vad.status === 'running';
  const transcribing = heldBy(writeLock, label);
  const recordingMissing = isLoadingMedia || !authenticatedMediaUrl;

  // Why Transcribe cannot run: a detection by a service going on, or another
  // run holding the document. Detection alone holds nothing, so neither
  // stops it.
  const notice = segmentsOnly
    ? null
    : (isProcessing || detectRunning) && !writeLock
      ? t('Speech detection is running. One run at a time on a document.')
      : transcribing
        ? null
        : runHeldNotice(writeLock);
  const errors = [
    ...Object.values(transcribeSpot.params.errors),
    ...(detects ? Object.values(detectSpot.params.errors) : []),
  ];
  const runDisabled =
    channels.none ||
    channels.waiting ||
    errors.length > 0 ||
    (detects && (detectRunning || recordingMissing)) ||
    (!segmentsOnly && (!!notice || isUploading));

  const filled = segmentsOnly ? 0 : regionCount(service, vad.proposals, channels.chosen);
  const description = segmentsOnly
    ? t(
        'Proposals show on the timeline and in the transcript, dashed. Type into one to make it a segment.',
      )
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
        className="sm:max-w-md"
        notice={notice}
        error={segmentsOnly && vad.status === 'error' ? vad.error : null}
        result={
          segmentsOnly && vad.status === 'ready'
            ? detectionSummary(vad, detectSpot.options).text
            : null
        }
        runLabel={segmentsOnly ? t('Detect') : label}
        onLaunch={() =>
          segmentsOnly
            ? handleDetectSpeech({ channels: channels.chosen })
            : handleTranscribe({ channels: channels.chosen, detectFirst: detects })
        }
        // Transcription holds the document while the server has not yet
        // taken it, so closed meanwhile, the banner says so, with its Stop.
        onCloseWhileStarting={segmentsOnly ? null : showTranscribeRun}
        runDisabled={runDisabled}
        // A run that found no speech left nothing to discard.
        secondary={
          segmentsOnly && hasAnalysis && !detectRunning && foundCount !== 0
            ? { label: t('Discard'), onClick: vad.clear }
            : undefined
        }
      >
        <ServiceMethodRow spot={transcribeSpot} />
        {offersDetectFirst && (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="h-4 w-4 accent-primary"
              checked={detectFirst}
              onChange={(e) => setDetectFirst(e.target.checked)}
            />
            {t('Detect speech first')}
          </label>
        )}
        {detects && <ServiceMethodRow spot={detectSpot} label={t('Speech detection')} />}
        <ChannelChecklist channels={channels} disabled={detectRunning} />
        {/* Detect starts fresh: what was discarded is proposed again. */}
        {segmentsOnly && discardedCount > 0 && !detectRunning && (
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
