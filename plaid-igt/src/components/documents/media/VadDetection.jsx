import { useState } from 'react';
import { AudioLines } from 'lucide-react';
import { ServiceRunDialog } from '@ui/components/services/ServiceRunDialog.jsx';
import { ServiceMethodRow } from '@ui/components/services/ServiceMethodRow.jsx';
import { ServiceRunButton } from '@ui/components/services/ServiceRunButton.jsx';
import { ChannelChecklist } from './ChannelChecklist.jsx';
import { useChosenChannels } from './useChosenChannels.js';
import { detectionSummary } from './detectionSummary.js';
import { t } from '@ui/lib/i18n.js';

// Speech detection: the button in the Recording header and the dialog behind
// it. Only the controls live here. What detection produces is shown where it
// is used, as outlined blocks on the timeline and as rows in the transcript,
// so the dialog can be closed and the proposals typed into.
//
// Detect closes the dialog once the run has started, as every run's does: at
// once for the built-in with the recording loaded (the model loads on the
// banner), and once the server has taken the request for a service. The
// banner over the document shows the run, with Stop, and a toast says how it
// ended. A run that did not start leaves the dialog open, saying why. While a
// run goes on, the button turns and does not open the dialog.
//
// With the built-in model every control re-derives the proposals from
// probabilities already produced, so tuning is instant after the one slow pass.
// Only Detect runs the model.
//
// A recording with a speaker on each channel lists the channels, each with a
// box, and the detector listens to each chosen channel on its own.
export function VadDetection({ mediaOps, readOnly = false, disabled = false }) {
  const [open, setOpen] = useState(false);
  const { vad, detectSpot, handleDetectSpeech, channelSpeakers, channelCount } = mediaOps;
  const { foundCount, discardedCount, status, error, hasAnalysis } = vad;
  const running = status === 'running';
  const channels = useChosenChannels(channelSpeakers, channelCount);

  return (
    <>
      <ServiceRunButton
        label={t('Detect speech')}
        icon={AudioLines}
        iconOnly
        variant="ghost"
        onClick={() => setOpen(true)}
        running={running}
        disabled={readOnly || disabled || running}
      />

      <ServiceRunDialog
        open={open}
        onOpenChange={setOpen}
        title={t('Speech detection')}
        description={t(
          'Proposals show on the timeline and in the transcript, dashed. Type into one to make it a segment.',
        )}
        className="sm:max-w-md"
        error={status === 'error' ? error : null}
        result={status === 'ready' ? detectionSummary(vad, detectSpot.options).text : null}
        runLabel={t('Detect')}
        onLaunch={() => handleDetectSpeech({ channels: channels.chosen })}
        runDisabled={readOnly || disabled || running || channels.none || channels.waiting}
        // A run that found no speech left nothing to discard.
        secondary={
          hasAnalysis && !running && foundCount !== 0
            ? { label: t('Discard'), onClick: vad.clear }
            : undefined
        }
      >
        <ServiceMethodRow spot={detectSpot} disabled={running} />
        <ChannelChecklist channels={channels} disabled={running} />
        {/* Detect starts fresh: what was discarded is proposed again. */}
        {discardedCount > 0 && !running && (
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
