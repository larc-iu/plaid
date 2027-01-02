import React from 'react';
import { AudioWaveform, SlidersHorizontal, Spline } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Input } from '@ui/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@ui/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@ui/components/ui/tooltip';
import { isPitchRange, rangeOf, PITCH_LIMITS } from '../../../domain/sound/pitchRange.js';
import { isEnter } from '@ui/lib/chords.js';
import { t } from '@ui/lib/i18n.js';
import { cn } from '@ui/lib/utils';

// One of the two switches. One that is not available stays reachable by the
// keyboard, so its reason is too: aria-disabled, and a press does nothing.
const SoundSwitch = ({ label, icon: Icon, on, onChange, reason }) => (
  <Tooltip>
    <TooltipTrigger asChild>
      <Button
        variant="ghost"
        size="sm"
        className={cn(
          'h-8 gap-1.5 px-2 text-sm font-normal aria-disabled:cursor-not-allowed aria-disabled:opacity-50',
          on && !reason && 'bg-accent text-accent-foreground',
        )}
        aria-pressed={on && !reason}
        aria-disabled={!!reason || undefined}
        aria-description={reason ?? undefined}
        onClick={() => !reason && onChange(!on)}
      >
        <Icon className="h-4 w-4" aria-hidden="true" />
        {label}
      </Button>
    </TooltipTrigger>
    <TooltipContent className="max-w-xs">{reason ?? label}</TooltipContent>
  </Tooltip>
);

// One end of a speaker's range. Kept when the box is left or on Enter, and
// put back when the two do not make a range.
const RangeBox = ({ label, value, onSave }) => {
  const [typed, setTyped] = React.useState(null);
  const save = () => {
    if (typed !== null && typed.trim() !== '') onSave(Math.round(Number(typed)));
    setTyped(null);
  };
  return (
    <Input
      dir="ltr"
      inputMode="numeric"
      className="h-8 w-16 text-right tabular-nums"
      aria-label={label}
      value={typed ?? String(value)}
      onChange={(e) => setTyped(e.target.value.replace(/\D/g, ''))}
      onBlur={save}
      onKeyDown={(e) => {
        if (isEnter(e)) save();
      }}
    />
  );
};

function PitchRanges({ speakers, ranges, onChange }) {
  const save = (speaker, next) => {
    if (isPitchRange(next)) onChange({ ...ranges, [speaker]: next });
  };
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t('Pitch range')}>
              <SlidersHorizontal className="h-4 w-4" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>{t('Pitch range')}</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-auto p-3" aria-label={t('Pitch range')}>
        <div className="mb-2 text-sm font-medium">{t('Pitch range (Hz)')}</div>
        <div className="flex max-h-64 flex-col gap-1.5 overflow-y-auto p-0.5">
          {speakers.map((speaker) => {
            const range = rangeOf(ranges, speaker);
            const name = speaker || t('No speaker');
            return (
              <div key={speaker} className="flex items-center gap-2">
                <span className="w-32 truncate text-sm" title={name}>
                  {name}
                </span>
                <RangeBox
                  label={t('{speaker}, lowest pitch', { speaker: name })}
                  value={range.floor}
                  onSave={(floor) => save(speaker, { ...range, floor })}
                />
                <span aria-hidden="true" className="text-muted-foreground">
                  –
                </span>
                <RangeBox
                  label={t('{speaker}, highest pitch', { speaker: name })}
                  value={range.ceiling}
                  onSave={(ceiling) => save(speaker, { ...range, ceiling })}
                />
              </div>
            );
          })}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          {t('From {low} to {high} Hz.', { low: PITCH_LIMITS.floor, high: PITCH_LIMITS.ceiling })}
        </p>
      </PopoverContent>
    </Popover>
  );
}

/**
 * The switches for the spectrogram and the pitch line, and the pitch range of
 * each of `speakers` ('' for none). `reason` is why neither is available for
 * the recording, or null.
 */
export const SoundSwitches = React.memo(function SoundSwitches({
  spectrogram,
  onSpectrogram,
  pitch,
  onPitch,
  reason = null,
  speakers,
  ranges,
  onRanges,
}) {
  return (
    <div className="flex shrink-0 items-center gap-1" role="group" aria-label={t('Sound')}>
      <SoundSwitch
        label={t('Spectrogram')}
        icon={AudioWaveform}
        on={spectrogram}
        onChange={onSpectrogram}
        reason={reason}
      />
      <SoundSwitch label={t('Pitch')} icon={Spline} on={pitch} onChange={onPitch} reason={reason} />
      {!reason && <PitchRanges speakers={speakers} ranges={ranges} onChange={onRanges} />}
      <span aria-hidden="true" className="mx-1 h-5 w-px bg-border" />
    </div>
  );
});
