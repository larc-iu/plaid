// "Import archive" — recreate a project from a Plaid IGT JSON export
// (docs/native-format.md). Flow: pick file → read + validate client-side →
// review (project name, archive contents) → run (the archive planned as the
// project it makes, then sent one document a request) → done. A run that
// stops part way leaves a project that is only deleted (useProjectImportRun).

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@ui/components/ui/button';
import {
  FileDropZone,
  FinishPending,
  ImportFailures,
  ImportHeader,
  ImportRunPanel,
  ProjectNameField,
  ReadingPanel,
} from './ImportPanels';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { useAuth } from '../../contexts/AuthContext';
import { useClientApart } from '@/hooks/useClientApart';
import { notifyError, humanizeError } from '@/utils/feedback';
import { readNativeArchive } from '../../import/native/readArchive';
import { NATIVE_OPERATION, nativeProjectName, nativeSource } from '../../import/native/plan';
import { planArchiveImport } from '../../import/native/run';
import { defaultLinkLabels } from '../../domain/sentenceLinks';
import { ingestLimitsFor } from '../../import/ingest';
import { useProjectImportRun } from '@/hooks/useProjectImportRun';
import { useServerLimits } from '@/hooks/useServerLimits';
import { t, tm } from '@ui/lib/i18n.js';

import { plannedImportProgress } from '../../import/progress';
import { dateTime } from '@ui/lib/formatTime.js';
import { useDocumentTitle } from '@ui/hooks/useDocumentTitle.js';
import { FORM_PAGE_WIDTH } from '@ui/lib/pageWidth.js';
import { NATIVE_IMPORT_KIND } from '@/domain/importFinish';

// When the archive was exported, and the past state it holds if it holds one.
const exportedLine = (manifest) => {
  const when = dateTime(manifest.exportedAt);
  const asOf = dateTime(manifest.asOf);
  if (when && asOf) return t('exported {when} (as of {asOf})', { when, asOf });
  if (when) return t('exported {when}', { when });
  if (asOf) return t('exported unknown (as of {asOf})', { asOf });
  return t('exported unknown');
};

export const ImportNativeProject = () => {
  useDocumentTitle(t('Import archive'));
  const { client: session } = useAuth();
  // The run's own client, so a write made elsewhere in the tab meanwhile is
  // neither stamped with its document version nor filed under its operation.
  const client = useClientApart(session);
  const [archive, setArchive] = useState(null);
  const [projectName, setProjectName] = useState('');

  const {
    stage,
    setStage,
    progress,
    stopping,
    runError,
    stopped,
    results,
    projectIdRef,
    unfinished,
    clearUnfinished,
    finishPending,
    retryFinish,
    stop,
    start,
  } = useProjectImportRun({ client, kind: NATIVE_IMPORT_KIND });
  const limits = useServerLimits();

  const handleFile = async (file) => {
    if (!file) return;
    setStage('parsing');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const parsed = readNativeArchive(bytes);
      setArchive(parsed);
      setProjectName(nativeProjectName(parsed.manifest, file.name));
      setStage('review');
    } catch (e) {
      console.error('Archive read failed:', e);
      notifyError(humanizeError(e), t('Failed to read the archive'));
      setStage('pick');
    }
  };

  const startImport = () =>
    start({
      source: nativeSource(archive.manifest),
      planned: () =>
        planArchiveImport(client, archive, projectName.trim(), {
          sentenceLinks: { labels: defaultLinkLabels() },
        }),
      operation: NATIVE_OPERATION,
      limits: ingestLimitsFor(limits),
      onProgress: (p, setProgress) => plannedImportProgress(setProgress)(p),
    });

  const manifest = archive?.manifest;
  const itemCount = archive?.vocabularies.reduce((n, v) => n + (v.data.items?.length ?? 0), 0) ?? 0;
  const mediaCount = archive?.documents.filter((d) => d.mediaBytes).length ?? 0;
  const fileCount = archive?.files.filter((f) => f.bytes).length ?? 0;
  const fieldCount = manifest
    ? ['sentence', 'word', 'morpheme'].reduce(
        (n, k) => n + (manifest.schema?.fields?.[k]?.length ?? 0),
        0,
      )
    : 0;

  return (
    <div className={FORM_PAGE_WIDTH}>
      <div className="flex flex-col gap-6">
        <ImportHeader title={t('Import a Plaid IGT archive')}>
          {t(
            'Recreate a project from a “Plaid IGT JSON” export: texts, analyses, vocabularies, time alignment, media, files, and provenance.',
          )}
        </ImportHeader>

        {stage === 'pick' && (
          <FileDropZone
            onFiles={(files) => handleFile(files?.[0])}
            title={t('Drop an exported .zip archive here, or click to choose')}
            hint={t('Produced by Export → “Plaid IGT JSON (lossless .zip archive)”')}
            accept=".zip,application/zip"
          />
        )}

        {stage === 'parsing' && <ReadingPanel label={t('Reading archive…')} />}

        {(stage === 'review' || stage === 'running' || stage === 'done') && archive && (
          <div className="flex flex-col gap-4">
            <div className="rounded-lg border bg-card p-4">
              <p className="mb-2 font-medium">
                {t('Contents of “{name}”', { name: manifest.project?.name ?? t('archive') })}
                <span className="ml-2 text-xs font-normal text-muted-foreground">
                  {exportedLine(manifest)}
                </span>
              </p>
              <div className="grid grid-cols-2 gap-x-8 gap-y-1 text-sm sm:grid-cols-3">
                <p>
                  {t('{n, plural, one {# document} other {# documents}}', {
                    n: archive.documents.length,
                  })}
                </p>
                <p>
                  {t('{n, plural, one {# vocabulary} other {# vocabularies}}', {
                    n: archive.vocabularies.length,
                  })}
                </p>
                <p>{t('{n, plural, one {# entry} other {# entries}}', { n: itemCount })}</p>
                <p>
                  {t('{n, plural, one {# annotation field} other {# annotation fields}}', {
                    n: fieldCount,
                  })}
                </p>
                <p>
                  {t('{n, plural, one {# orthography} other {# orthographies}}', {
                    n: manifest.schema?.orthographies?.length ?? 0,
                  })}
                </p>
                <p>
                  {t('{n, plural, one {# media file} other {# media files}}', { n: mediaCount })}
                </p>
                <p>
                  {t('{n, plural, one {# project file} other {# project files}}', { n: fileCount })}
                </p>
              </div>
            </div>

            <ProjectNameField
              id="native-project-name"
              value={projectName}
              onChange={setProjectName}
              disabled={stage !== 'review' || !!unfinished}
            />

            <ImportRunPanel
              stage={stage}
              runError={runError}
              stopped={stopped}
              unfinished={unfinished}
              client={client}
              onDeleted={clearUnfinished}
              progress={progress}
              onStop={stop}
              stopping={stopping}
            />

            {stage === 'done' && finishPending && <FinishPending onRetry={retryFinish} />}

            {stage === 'done' && results && <ImportFailures failures={results.failures} />}

            {stage === 'done' && results && (
              <Notice tone="success" className="p-4">
                <p className="font-medium">
                  {t('Imported {n, plural, one {# document} other {# documents}}', {
                    n: results.imported,
                  })}
                </p>
                {results.warnings.length > 0 && (
                  <ul className="mt-2 max-h-64 list-disc overflow-y-auto ps-5">
                    {results.warnings.map((w, i) => (
                      <li key={i}>{tm(w)}</li>
                    ))}
                  </ul>
                )}
              </Notice>
            )}

            <div className="flex justify-end gap-2">
              {stage === 'review' && !unfinished && (
                <Button onClick={startImport} disabled={!projectName.trim()}>
                  {t('Create project and import')}
                </Button>
              )}
              {stage === 'done' && !finishPending && (
                <Button asChild>
                  <Link to={`/projects/${projectIdRef.current}`}>{t('Open project')}</Link>
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
