// "Import ELAN" — create a project from a folder of .eaf files.
// Flow: pick files → read + compare tiers → review (name, the tier
// mapping, what each tier becomes) → run (the project planned with nothing
// written, import/elan/plan.js, then sent to core in one request, or a few
// for a corpus past the server's request size) → done.
//
// The batch is refused outright when a tier becomes different things in
// different files. One mapping is applied to the whole corpus, so such a file
// would be imported under decisions that were never made for it. Files whose
// trees differ otherwise are one batch: see import/elan/schema.js for how
// their tiers are matched (participants are normalized out, so files by
// different speakers still match).
//
// Reading the batch and mapping its tiers is `useElanBatch` + `ElanTierReview`,
// shared with ImportElanDocuments, which runs the same import into a project
// that already exists. What is particular to this page is the project it
// creates first. A run that fails in its one request leaves nothing. One sent
// in several that fails part way leaves a project that is only deleted
// (useProjectImportRun).

import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  FileDropZone,
  FinishPending,
  ImportHeader,
  ImportRunPanel,
  Panel,
  ProjectNameField,
  WarningLog,
} from './ImportPanels.jsx';
import { Button } from '@ui/components/ui/button';
import { useAuth } from '../../contexts/AuthContext';
import { useClientApart } from '@/hooks/useClientApart';
import { notifyError, humanizeError } from '@/utils/feedback';
import { ELAN_OPERATION, planElanProject } from '../../import/elan/plan';
import { defaultLinkLabels } from '../../domain/sentenceLinks';
import { ingestLimitsFor } from '../../import/ingest';
import { useProjectImportRun } from '@/hooks/useProjectImportRun';

import { useDocumentTitle } from '@ui/hooks/useDocumentTitle.js';
import { useElanBatch } from './elan/useElanBatch';
import { ELAN_IMPORT_KIND, ELAN_PROJECT_NAME, partitionPicked } from '@/import/elan/session';
import { ElanProblems, ElanTierReview, SchemaMismatch } from './elan/ElanTierReview.jsx';
import { elanCounts } from '@/import/elan/preview.js';
import { ElanFiles } from './elan/ElanFiles.jsx';
import { ElanPreview } from './elan/ElanPreview.jsx';
import { useMediaDurations } from './elan/useMediaDurations';
import { useMediaSampleRates } from './elan/useMediaSampleRates';
import { mixFiles } from '@/domain/media/mixRecordings';
import { useRecordingConversion } from './elan/useRecordingConversion';
import { useServerLimits } from '@/hooks/useServerLimits';
import { FORM_PAGE_WIDTH } from '@ui/lib/pageWidth.js';
import { t, tx, tm } from '@ui/lib/i18n.js';

export const ImportElanProject = () => {
  useDocumentTitle(t('Import from ELAN, Praat or subtitles'));
  const { client: session } = useAuth();
  // The run's own client, so a write made elsewhere in the tab meanwhile is
  // neither stamped with its document version nor filed under its operation.
  const client = useClientApart(session);
  const fileInputRef = useRef(null);
  const [projectName, setProjectName] = useState('');
  // Every warning the run raises, in order, kept on screen while it happens
  // rather than only tallied at the end.
  const [log, setLog] = useState([]);

  const batch = useElanBatch();
  const limits = useServerLimits();
  const conversion = useRecordingConversion(batch.setMediaFiles);
  const durations = useMediaDurations(batch.mediaFiles);
  const sampleRates = useMediaSampleRates(batch.mediaFiles);
  // The quality of a mix of several recordings on one document, asked once.
  const [mixQuality, setMixQuality] = useState('full');
  const {
    stage,
    setStage,
    progress,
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
  } = useProjectImportRun({ client, kind: ELAN_IMPORT_KIND });

  const handleFiles = async (fileList) => {
    // Cancelling the file dialog is not an error to report at someone.
    if (!fileList || fileList.length === 0) return;
    // Recordings added from the review step carry no .eaf, and re-reading is
    // what would throw the tier mapping away.
    if (partitionPicked(fileList).eafs.length) setStage('parsing');
    try {
      await batch.readFiles(fileList);
      setProjectName((name) => name || ELAN_PROJECT_NAME);
      setStage('review');
    } catch (e) {
      console.error('ELAN read failed:', e);
      notifyError(humanizeError(e), t('Failed to read the files'));
      setStage(batch.files ? 'review' : 'pick');
    }
  };

  const startImport = () => {
    setLog([]);
    return start({
      planned: () =>
        planElanProject(batch.build, projectName.trim(), {
          sentenceLinks: { labels: defaultLinkLabels() },
        }),
      operation: ELAN_OPERATION,
      limits: ingestLimitsFor(limits),
      mix: mixFiles,
      mixQuality,
      onWarning: (text, { document }) => setLog((l) => [...l, { text, document }]),
      onProgress: (p, setProgress) => {
        if (p.phase === 'ingest') {
          // One request a document, which can take a while: it is named.
          setProgress({
            label: p.doc
              ? t('{doc}: {step} ({n}/{total})', {
                  doc: p.doc,
                  step: t(p.step),
                  n: p.part + 1,
                  total: p.parts,
                })
              : t('Importing documents'),
            pct: 15 + (p.part / p.parts) * 70,
          });
        } else if (p.phase === 'media') {
          const n = (p.index ?? 0) + 1;
          setProgress({
            label: t('{doc}: {step} ({n}/{total})', {
              doc: p.doc,
              step: t(p.step),
              n,
              total: p.total,
            }),
            pct: 85 + (n / p.total) * 15,
          });
        }
      },
    });
  };

  // The answers lock while a stopped run's project is still there.
  const editable = stage === 'review' && !unfinished;
  const canRun =
    editable && !!batch.build && !!projectName.trim() && batch.undecidedNearMisses.length === 0;

  return (
    <div className={FORM_PAGE_WIDTH}>
      {/* Outside the pick step: the review step reopens it to add recordings. */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".eaf,.TextGrid,.srt,.vtt,audio/*,video/*"
        multiple
        className="hidden"
        onChange={(e) => {
          handleFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <div className="flex flex-col gap-6">
        <ImportHeader title={t('Import from ELAN, Praat or subtitles')}>
          {tx(
            'Create a project from a set of <a>ELAN</a> annotation files, Praat TextGrids or subtitles (.srt, .vtt). Every file becomes one document. A tier must mean the same thing in every file.',
            {
              a: (c) => (
                <a
                  href="https://archive.mpi.nl/tla/elan"
                  target="_blank"
                  rel="noreferrer"
                  className="underline underline-offset-2"
                >
                  {c}
                </a>
              ),
            },
          )}
        </ImportHeader>

        {stage === 'pick' && (
          <FileDropZone
            onFiles={handleFiles}
            hint={t(
              'Drop your .eaf, Praat .TextGrid or subtitle (.srt, .vtt) files and their recordings here, or choose them below.',
            )}
            onChoose={() => fileInputRef.current?.click()}
            chooseLabel={t('Choose .eaf, .TextGrid, .srt or .vtt files and recordings')}
          />
        )}

        {stage === 'parsing' && (
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {batch.decoding
              ? t('Converting {name} to PCM WAV.', { name: batch.decoding })
              : t('Reading files…')}
          </p>
        )}
        {stage !== 'parsing' && batch.decoding && (
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {t('Converting {name} to PCM WAV.', { name: batch.decoding })}
          </p>
        )}

        {(stage === 'review' || stage === 'running') && batch.comparison && (
          <div className="flex flex-col gap-6">
            {!batch.comparison.consistent && (
              <SchemaMismatch
                batch={batch}
                onReset={() => {
                  batch.reset();
                  setStage('pick');
                }}
              />
            )}

            {batch.comparison.consistent && (
              <>
                <ProjectNameField
                  id="project-name"
                  value={projectName}
                  onChange={setProjectName}
                  disabled={!editable}
                />

                <ElanFiles
                  files={batch.files}
                  mediaFiles={batch.mediaFiles}
                  media={batch.media}
                  durations={durations}
                  sampleRates={sampleRates}
                  mixQuality={mixQuality}
                  onMixQuality={setMixQuality}
                  maxBytes={limits?.mediaFileBytes ?? null}
                  editable={editable}
                  converting={conversion.converting}
                  documents={batch.build?.documents ?? null}
                  onAddFiles={() => fileInputRef.current?.click()}
                  onRemoveEaf={batch.removeEaf}
                  onRemoveMedia={batch.removeMedia}
                  onConvert={conversion.convertRecordings}
                  onStopConverting={conversion.stopConverting}
                  recordMediaName={batch.recordMediaName}
                  onRecordMediaName={batch.setRecordMediaName}
                />

                <ElanTierReview batch={batch} editable={editable} />

                <ElanPreview build={batch.build} />

                <ElanProblems batch={batch} />

                <ImportRunPanel
                  stage={stage}
                  runError={runError}
                  stopped={stopped}
                  unfinished={unfinished}
                  client={client}
                  onDeleted={clearUnfinished}
                  progress={progress}
                  onStop={stop}
                >
                  {log.length > 0 && <WarningLog log={log} />}
                </ImportRunPanel>

                <div className="flex items-center gap-2">
                  {!unfinished && (
                    <Button onClick={startImport} disabled={!canRun}>
                      {t('Import')}
                    </Button>
                  )}
                  <span className="ms-2 text-xs text-muted-foreground">
                    {elanCounts(batch.build)}
                  </span>
                </div>
              </>
            )}
          </div>
        )}

        {stage === 'done' && results && (
          <div className="flex flex-col gap-4">
            {finishPending && <FinishPending onRetry={retryFinish} />}
            <Panel tone="success" title={t('Import complete')}>
              <p className="mt-1 text-xs">{t('{n} imported.', { n: results.imported })}</p>
            </Panel>
            {log.length > 0 ? (
              <WarningLog log={log} />
            ) : (
              results.warnings.length > 0 && (
                <Panel
                  tone="warning"
                  title={t('{n, plural, one {# warning} other {# warnings}}', {
                    n: results.warnings.length,
                  })}
                >
                  <ul className="mt-1 list-inside list-disc text-xs">
                    {results.warnings.map((w, i) => (
                      <li key={i}>{tm(w)}</li>
                    ))}
                  </ul>
                </Panel>
              )
            )}
            {!finishPending && (
              <div>
                <Button asChild>
                  <Link to={`/projects/${projectIdRef.current}`}>{t('Open project')}</Link>
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
