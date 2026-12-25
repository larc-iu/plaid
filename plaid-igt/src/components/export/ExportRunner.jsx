import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, Settings, X } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Label } from '@ui/components/ui/label';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { notifyError, notifySuccess, notifyWarning, humanizeError } from '@/utils/feedback';
import { readExportPresets, EXPORT_FORMATS, exportFormat } from '@/export/presets';
import { runExport, ExportCancelled } from '@/export/runExport';
import { byFolded } from '@/view/order';
import { saveBlob } from '@ui/lib/download.js';
import { ScopeStep } from './ScopeStep.jsx';
import { FlexImportSteps } from './FlexImportSteps.jsx';
import { TYPE } from '@ui/lib/typeScale.js';
import { cn } from '@ui/lib/utils';
import { t, tm } from '@ui/lib/i18n.js';
import { holdReload } from '@ui/lib/holdReload.js';

const formatLabel = (id) => {
  const label = EXPORT_FORMATS.find((f) => f.id === id)?.label;
  return label ? t(label) : id;
};

// Run an export with one of the project's saved presets. Presets themselves
// (format, layers, options) are configured by ExportPresetsSettings, which sits
// directly below this on the project's Export tab. This surface only picks one
// and runs it.
//
// Two homes: a document's Export tab (defaultScope given: the scope is that
// document, no scope step) and the project's Export tab (scope step: whole
// project / selected documents, from the page's `documents`). `onDone` runs
// after a successful export. asOf exports a historical state of the document.
// `blocked` says why nothing can be run right now, in place of the controls: a
// run under way, or how the last one ended, still shows.
export const ExportRunner = ({
  client,
  project,
  documents = [],
  defaultScope = null,
  asOf = null,
  canManage = false,
  showPresetsLink = true,
  presetId = null,
  initialPresetId = null,
  blocked = null,
  onDone = null,
  onClose = null,
}) => {
  const presets = readExportPresets(project);
  // `presetId` pins the run to one preset and hides the picker: that is how the
  // preset editor runs the preset being edited, so the page never lists the
  // presets twice. `initialPresetId`, from a link to one preset, is only where
  // the picker starts.
  const [selectedId, setSelectedId] = useState(
    presetId ?? initialPresetId ?? presets[0]?.id ?? null,
  );
  const [scope, setScope] = useState(defaultScope ? 'document' : 'project');
  const [selectedDocIds, setSelectedDocIds] = useState(() => new Set());
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(null);
  // How the last run ended, when there is more to say than a toast holds: a
  // failure, or a file downloaded with warnings. It stays until dismissed or
  // the next run.
  const [outcome, setOutcome] = useState(null);
  const stopRef = useRef(false);
  // A run goes on when its panel goes away (another tab, another page), and
  // then a toast says how it ended.
  const shownRef = useRef(true);
  useEffect(() => {
    shownRef.current = true;
    return () => {
      shownRef.current = false;
    };
  }, []);

  const preset = presets.find((p) => p.id === selectedId) ?? null;
  // A preset deleted/added elsewhere: keep the selection valid. A pinned preset
  // follows the pin, including after a save changes the stored object.
  useEffect(() => {
    if (presetId) {
      if (selectedId !== presetId) setSelectedId(presetId);
      return;
    }
    if (!preset && presets.length) setSelectedId(presets[0].id);
  }, [preset, presets, presetId, selectedId]);

  const scopeStep = !defaultScope;

  const run = async () => {
    if (!preset || running) return;
    const scopeArg =
      scope === 'document'
        ? { type: 'document', id: defaultScope.id }
        : scope === 'documents'
          ? {
              type: 'documents',
              // In the order a whole project is exported in (writeExport.js).
              ids: documents
                .filter((d) => selectedDocIds.has(d.id))
                .sort((a, b) => byFolded(a.name, b.name))
                .map((d) => d.id),
            }
          : { type: 'project' };
    // The new-version dialog waits while the export runs.
    const release = holdReload();
    setRunning(true);
    setOutcome(null);
    stopRef.current = false;
    setProgress({ done: 0, total: 0, name: null });
    try {
      const result = await runExport({
        client,
        project,
        preset,
        scope: scopeArg,
        asOf,
        onProgress: setProgress,
        shouldStop: () => stopRef.current,
      });
      // Cancel pressed while the file was being written, after the last
      // check inside the run: nothing is saved (SCL5-2).
      if (stopRef.current) throw new ExportCancelled();
      saveBlob(result.blob, result.filename);
      if (result.warnings.length) {
        const title = t(
          'Downloaded {filename} with {n, plural, one {# warning} other {# warnings}}',
          { filename: result.filename, n: result.warnings.length },
        );
        if (shownRef.current) {
          setOutcome({ tone: 'warning', title, lines: result.warnings.map(tm) });
        } else {
          notifyWarning(title);
        }
      } else {
        notifySuccess(
          t('Downloaded {filename}', { filename: result.filename }),
          t('Export complete'),
        );
      }
      if (onDone) onDone();
    } catch (err) {
      if (err instanceof ExportCancelled) {
        notifyWarning(t('Nothing was downloaded.'), t('Export cancelled'));
      } else {
        console.error('Export failed:', err);
        if (shownRef.current) {
          setOutcome({
            tone: 'error',
            title: t('Failed to export'),
            lines: [humanizeError(err), t('Nothing was downloaded.')],
          });
        } else {
          notifyError(err, t('Failed to export'));
        }
      }
    } finally {
      release();
      setRunning(false);
      setProgress(null);
    }
  };

  const zipNote = preset ? exportFormat(preset.format).zipNote : null;
  const canRun = !!preset && (scope !== 'documents' || selectedDocIds.size > 0);
  // On the project's own Export tab the presets are managed right below this,
  // so neither the link nor the explanation belongs there.
  const settingsLink = !showPresetsLink ? null : canManage ? (
    <Link
      to={`/projects/${project?.id}/export`}
      className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
    >
      <Settings className="h-3.5 w-3.5" /> {t('Manage export presets')}
    </Link>
  ) : (
    <span className="text-xs text-muted-foreground">
      {t("Presets are managed by project maintainers on the project's Export tab.")}
    </span>
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <h2 className={cn('flex items-center gap-2', TYPE.card)}>
          <Download className="h-4 w-4" />
          <span>{presetId ? t('Run this export') : defaultScope ? t('Export:') : t('Export')}</span>
          {defaultScope && (
            <span className="text-sm font-normal text-muted-foreground">{defaultScope.name}</span>
          )}
        </h2>
        {settingsLink}
      </div>

      {running ? (
        <div className="flex flex-col gap-2 py-4">
          <div className="h-2 w-full rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary transition-all"
              style={{
                width: progress?.total ? `${(progress.done / progress.total) * 100}%` : '5%',
              }}
            />
          </div>
          <span className="text-sm text-muted-foreground">
            {progress?.writing
              ? t('Writing the file…')
              : progress?.total
                ? progress.name
                  ? t('Document {i, number} of {n, number}: {name}', {
                      i: Math.min(progress.done + 1, progress.total),
                      n: progress.total,
                      name: progress.name,
                    })
                  : t('Document {i, number} of {n, number}', {
                      i: Math.min(progress.done + 1, progress.total),
                      n: progress.total,
                    })
                : t('Preparing…')}
          </span>
        </div>
      ) : blocked ? (
        <p className="text-sm text-muted-foreground">{blocked}</p>
      ) : presets.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t(
            'This project has no export presets yet. A preset fixes the format (plain text, FLEx, CLDF, ELAN, Praat, subtitles, a LaTeX book, or a lossless Plaid IGT archive) and the fields to include. A maintainer creates one on the project’s Export tab.',
          )}
        </p>
      ) : (
        <>
          {!presetId && (
            <div className="flex flex-col gap-2">
              <Label>{t('Preset')}</Label>
              <div className="flex max-h-64 flex-col gap-1 overflow-y-auto">
                {presets.map((p) => (
                  <label
                    key={p.id}
                    className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm ${
                      p.id === selectedId ? 'border-primary bg-accent/40' : 'hover:bg-muted/50'
                    }`}
                  >
                    <input
                      type="radio"
                      name="export-preset"
                      checked={p.id === selectedId}
                      onChange={() => setSelectedId(p.id)}
                    />
                    <span className="font-medium">{p.name}</span>
                    <span className="text-xs text-muted-foreground">{formatLabel(p.format)}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {scopeStep && preset && (
            <div className={presetId ? '' : 'border-t pt-4'}>
              <ScopeStep
                scope={scope}
                onScopeChange={setScope}
                documents={documents}
                defaultDocument={null}
                historicalOnly={!!asOf}
                selectedDocIds={selectedDocIds}
                onSelectedDocIdsChange={setSelectedDocIds}
                includeVocabularies={preset.includeVocabularies}
                hasVocabularies={(project?.vocabs?.length ?? 0) > 0}
                zipNote={zipNote && t(zipNote)}
              />
            </div>
          )}
        </>
      )}

      {outcome && !running && (
        <Notice tone={outcome.tone} role="alert" data-testid="export-outcome">
          <div className="flex items-start gap-2">
            <p className="flex-1 font-medium">{outcome.title}</p>
            <button
              type="button"
              aria-label={t('Dismiss')}
              className="rounded-md p-0.5 hover:bg-background/60"
              onClick={() => setOutcome(null)}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <ul className="mt-1 max-h-64 list-inside list-disc overflow-y-auto">
            {outcome.lines.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </Notice>
      )}

      {preset?.format === 'flextext' && !blocked && (
        <FlexImportSteps lexicon={preset.options?.lexicon !== false} />
      )}

      <div className="flex items-center justify-end gap-2">
        {running ? (
          <Button
            variant="outline"
            onClick={() => {
              stopRef.current = true;
            }}
          >
            {t('Cancel')}
          </Button>
        ) : (
          <>
            {onClose && (
              <Button variant="outline" onClick={onClose}>
                {t('Close')}
              </Button>
            )}
            {presets.length > 0 && !blocked && (
              <Button onClick={run} disabled={!canRun}>
                <Download className="h-4 w-4" /> {t('Export')}
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
};
