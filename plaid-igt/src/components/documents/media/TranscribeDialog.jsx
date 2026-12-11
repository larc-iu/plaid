import { Mic } from 'lucide-react';
import { ServiceSpotDialog } from '@ui/components/services/ServiceSpotDialog.jsx';
import { useDocumentCtx } from '../contexts/DocumentContext.jsx';
import { ChannelChecklist } from './ChannelChecklist.jsx';
import { useChosenChannels } from './useChosenChannels.js';
import { regionCount } from './transcribeRegions.js';
import { t } from '@ui/lib/i18n.js';

// Transcription: the button in the Transcript header and the dialog behind it.
// The dialog closes once the service has taken the request, and the banner
// over the document shows the run. Refused before then (the service is not
// running, the server says no), it stays open and says why.
// Results are segments with text, which is what the transcript itself shows,
// so the dialog carries the method and its options, and, on a recording with
// a speaker on each channel, the channels to transcribe, one request each.
// Speech detection by a service takes no write lock, so its run is said here
// (`isProcessing`) and keeps Run disabled (REV-RUN-5). A method that takes regions fills the proposed
// segments instead, and the dialog says how many (transcribeRegions.js). So
// Run waits for the built-in detector too: while it runs, the proposals are
// half replaced.
export function TranscribeDialog({ mediaOps, readOnly = false }) {
  const { writeLock } = useDocumentCtx();
  const {
    transcribeSpot,
    handleTranscribe,
    showTranscribeRun,
    isUploading,
    isProcessing,
    channelSpeakers,
    channelCount,
    vad,
  } = mediaOps;
  const channels = useChosenChannels(channelSpeakers, channelCount);
  const filled = regionCount(transcribeSpot.service, vad?.proposals, channels.chosen);
  const detecting = isProcessing || vad?.status === 'running';
  return (
    <ServiceSpotDialog
      label={t('Transcribe')}
      icon={Mic}
      size="sm"
      description={
        filled
          ? t(
              'Text is written into the {n, plural, one {# proposed segment} other {# proposed segments}}.',
              { n: filled },
            )
          : t(
              'Segments and their text are written to this document. A new segment replaces a machine segment under it that nobody has checked.',
            )
      }
      spot={transcribeSpot}
      onLaunch={() => handleTranscribe({ channels: channels.chosen })}
      // Closed while the server has not yet taken the run: the document is
      // already held for it, so the banner says so, with its Stop.
      onCloseWhileStarting={showTranscribeRun}
      writeLock={writeLock}
      blockedHint={
        detecting && !writeLock
          ? t('Speech detection is running. One run at a time on a document.')
          : null
      }
      searching={t('Looking for a transcription service.')}
      noneOnline={t('No transcription service is online for this project.')}
      disabled={readOnly || isUploading}
      blocked={
        !transcribeSpot.service || isUploading || detecting || channels.none || channels.waiting
      }
    >
      <ChannelChecklist channels={channels} />
    </ServiceSpotDialog>
  );
}
