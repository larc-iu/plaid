import { Label } from '@ui/components/ui/label';
import { Toggle } from './optionControls.jsx';
import { t } from '@ui/lib/i18n.js';
import { exportFormat } from '@/export/presets';

// Step 2 (SubRip and WebVTT): which text the cues show, the speaker, and the
// recording. A cue is one time-aligned segment, and the note at the foot says
// what that leaves out. The speaker, where the preset leaves it unset, shows
// the format's default, which a new preset stores: off for SubRip, on for
// WebVTT.
export const SubtitleOptions = ({ format, options, layers, onChange }) => {
  const set = (patch) => onChange({ ...options, ...patch });
  const field = options.sentField || '';
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="subtitle-text">{t('Cue text')}</Label>
        <select
          id="subtitle-text"
          className="h-8 rounded-md border bg-background px-2 text-sm"
          value={field}
          onChange={(e) => set({ sentField: e.target.value || null })}
        >
          <option value="">{t('Baseline')}</option>
          {/* A field the project no longer has stays listed, so the choice shows. */}
          {[
            ...layers.sentFields,
            ...(field && !layers.sentFields.includes(field) ? [field] : []),
          ].map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-col gap-3 border-t pt-3">
        <Toggle
          label={t('Speaker')}
          description={t('Writes the speaker of each segment before its text.')}
          checked={options.speaker ?? exportFormat(format).options(layers).speaker}
          onChange={(v) => set({ speaker: v })}
        />
        <Toggle
          label={t('Include media files')}
          description={t('Bundles the recording beside the subtitle file, under the same name.')}
          checked={options.includeMedia !== false}
          onChange={(v) => set({ includeMedia: v })}
        />
      </div>
      <p className="border-t pt-3 text-xs text-muted-foreground">
        {t(
          'One cue per time-aligned segment. With a sentence field, each cue shows that field for every sentence its segment overlaps. Segments with no time or no text are left out.',
        )}
      </p>
    </div>
  );
};
