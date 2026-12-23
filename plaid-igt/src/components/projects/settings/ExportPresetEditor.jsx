import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { TYPE } from '@ui/lib/typeScale.js';
import { Input } from '@ui/components/ui/input';
import { Label } from '@ui/components/ui/label';
import { Switch } from '@ui/components/ui/switch';
import { useUnsavedDraft, useUnsavedGuard } from '@ui/hooks/useUnsavedDraft.js';
import { notifySuccess, notifyError } from '@/utils/feedback';
import { discoverExportLayers } from '@/export/exportLayers';
import { readLanguages } from '@/domain/igtConfig';
import {
  readExportPresets,
  updateExportPresets,
  EXPORT_FORMATS,
  exportFormat,
} from '@/export/presets';
import { isConfigConflict, sameConfig } from '@ui/domain/configCells.js';
import { ExportRunner } from '@/components/export/ExportRunner.jsx';
import { PlainTextOptions } from '@/components/export/PlainTextOptions.jsx';
import { CldfOptions } from '@/components/export/CldfOptions.jsx';
import { FlextextOptions } from '@/components/export/FlextextOptions.jsx';
import { ElanOptions } from '@/components/export/ElanOptions.jsx';
import { TextGridOptions } from '@/components/export/TextGridOptions.jsx';
import { SubtitleOptions } from '@/components/export/SubtitleOptions.jsx';
import { NativeOptions } from '@/components/export/NativeOptions.jsx';
import { LatexOptions } from '@/components/export/LatexOptions.jsx';
import { t } from '@ui/lib/i18n.js';

const formatLabel = (id) => {
  const label = EXPORT_FORMATS.find((f) => f.id === id)?.label;
  return label ? t(label) : id;
};

// Each format's options editor. A format with no entry edits plain text's.
const OPTIONS_EDITORS = {
  flextext: ({ options, layers, onChange }) => (
    <FlextextOptions options={options} layers={layers} onChange={onChange} />
  ),
  cldf: ({ options, layers, project, projectId, onChange }) => (
    <CldfOptions
      options={options}
      layers={layers}
      languages={readLanguages(project.config)}
      projectId={projectId}
      onChange={onChange}
    />
  ),
  elan: ({ options, layers, onChange }) => (
    <ElanOptions options={options} layers={layers} onChange={onChange} />
  ),
  textgrid: ({ options, layers, onChange }) => (
    <TextGridOptions options={options} layers={layers} onChange={onChange} />
  ),
  srt: ({ options, layers, onChange }) => (
    <SubtitleOptions format="srt" options={options} layers={layers} onChange={onChange} />
  ),
  vtt: ({ options, layers, onChange }) => (
    <SubtitleOptions format="vtt" options={options} layers={layers} onChange={onChange} />
  ),
  latex: ({ options, layers, project, onChange }) => (
    <LatexOptions
      options={options}
      layers={layers}
      vocabularies={project.vocabs || []}
      onChange={onChange}
    />
  ),
  'plaid-igt-json': ({ options, onChange }) => (
    <NativeOptions options={options} onChange={onChange} />
  ),
  plaintext: ({ options, layers, onChange }) => (
    <PlainTextOptions options={options} layers={layers} onChange={onChange} />
  ),
};

// The project's Export tab → one preset (/projects/:projectId/export/:presetId).
// Rendered in place of the preset list inside the Settings section, so the
// project's tab structure stays put. Name and options are edited here; the
// format is fixed at creation. Saving rewrites the project's whole preset list
// (config.igt.export.presets).
export const ExportPresetEditor = ({ projectId, client, documents, presetId, onProjectUpdate }) => {
  const navigate = useNavigate();
  const guardLeaving = useUnsavedGuard();
  const [project, setProject] = useState(null);
  const [presets, setPresets] = useState(null);
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // A new value reads the preset again.
  const [reloads, setReloads] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const p = await client.projects.get(projectId);
        if (cancelled) return;
        const list = readExportPresets(p);
        const found = list.find((x) => x.id === presetId) ?? null;
        setProject(p);
        setPresets(list);
        setDraft(found ? JSON.parse(JSON.stringify(found)) : null);
        setError(found ? '' : t('This export preset no longer exists.'));
      } catch (err) {
        console.error('Failed to load export preset:', err);
        if (!cancelled) setError(t('Failed to load the export preset.'));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, projectId, presetId, reloads]);

  const layers = useMemo(() => (project ? discoverExportLayers(project) : null), [project]);
  const saved = presets?.find((p) => p.id === presetId) ?? null;
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(saved);
  useUnsavedDraft(dirty ? 'The change to this export preset' : null, null, {
    one: t('The change to this export preset is not saved. Leaving loses it.'),
  });
  const listUrl = `/projects/${projectId}/export`;

  const update = (patch) => setDraft((d) => ({ ...d, ...patch }));

  const save = async () => {
    if (!draft || !draft.name.trim()) return;
    setSaving(true);
    try {
      const edited = { ...draft, name: draft.name.trim() };
      // Only this preset is written. Another maintainer's save of the list
      // meanwhile stays, unless it changed or removed this preset, which
      // refuses the save.
      const stored = await updateExportPresets(
        client,
        project,
        (list) => {
          const now = list.find((p) => p.id === presetId);
          if (!sameConfig(now, saved)) {
            throw Object.assign(new Error(t('Changed elsewhere')), { status: 409 });
          }
          return list.map((p) => (p.id === presetId ? edited : p));
        },
        `Edit export preset “${edited.name}”`, // i18n-ignore: an audit label, stored on the server
      );
      setPresets(stored.presets);
      // What was changed while the save ran stays, as a change not yet saved.
      const next = stored.presets.find((p) => p.id === presetId);
      setDraft((d) => (d === draft ? next : d));
      // The page's own project object holds the presets too, and the runner
      // below reads the preset it runs out of THAT. Left stale, saving and
      // running in one sitting exported the settings from before the save.
      setProject(stored.project);
      // See ExportPresetsSettings: the containing page holds one as well.
      onProjectUpdate?.();
      notifySuccess(t('Preset “{name}” saved', { name: draft.name.trim() }));
    } catch (err) {
      console.error('Failed to save export preset:', err);
      notifyError(err, t('Failed to save the preset'));
      // This preset changed or went meanwhile: show it as it is stored now.
      if (isConfigConflict(err)) setReloads((n) => n + 1);
    } finally {
      setSaving(false);
    }
  };

  const back = async () => {
    if (await guardLeaving()) navigate(listUrl);
  };

  const backButton = (
    <Button variant="ghost" size="sm" className="-ml-2" onClick={back}>
      <ArrowLeft className="h-4 w-4" /> {t('Back to export presets')}
    </Button>
  );

  if (error) {
    return (
      <div className="flex flex-col gap-4">
        <div>{backButton}</div>
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {error}
        </div>
      </div>
    );
  }
  if (!project || !draft || !layers) return null;

  const hasVocabularies = (project.vocabs?.length ?? 0) > 0;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <div>{backButton}</div>
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className={TYPE.section}>{saved?.name ?? draft.name}</h2>
            <p className="text-sm text-muted-foreground">{formatLabel(draft.format)}</p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={back}>
              {dirty ? t('Cancel') : t('Done')}
            </Button>
            <Button onClick={save} disabled={!dirty || saving || !draft.name.trim()}>
              {saving ? t('Saving…') : t('Save')}
            </Button>
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="preset-name">{t('Name')}</Label>
        <Input
          id="preset-name"
          value={draft.name}
          onChange={(e) => update({ name: e.target.value })}
          className="max-w-md"
        />
      </div>

      <div className="flex flex-col gap-4 border-t pt-4">
        <div>
          <h3 className="text-lg font-semibold">{t('Contents')}</h3>
          <p className="text-sm text-muted-foreground">{t('Included when this preset runs.')}</p>
        </div>
        {(OPTIONS_EDITORS[draft.format] ?? OPTIONS_EDITORS.plaintext)({
          options: draft.options || {},
          layers,
          project,
          projectId,
          onChange: (options) => update({ options }),
        })}
        {exportFormat(draft.format).vocabularyTsvs && hasVocabularies && (
          <label className="flex cursor-pointer items-center justify-between gap-2 border-t pt-3 text-sm">
            <span>
              <span className="font-medium">{t('Include vocabularies as TSV files')}</span>
              <span className="block text-xs text-muted-foreground">
                {t('Added to the .zip that a project-wide or multi-document export produces.')}
              </span>
            </span>
            <Switch
              checked={!!draft.includeVocabularies}
              onCheckedChange={(v) => update({ includeVocabularies: v })}
            />
          </label>
        )}
      </div>

      <div className="rounded-md border bg-muted/20 p-4">
        <ExportRunner
          client={client}
          project={project}
          documents={documents}
          canManage
          presetId={presetId}
          blocked={dirty ? t('Save to run this preset.') : null}
          showPresetsLink={false}
        />
      </div>
    </div>
  );
};
