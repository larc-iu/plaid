// "Add ELAN documents" — import .eaf files into a project that already exists.
//
// The same import as ImportElanProject, minus the project: the batch is read
// and mapped by the shared useElanBatch + ElanTierReview, and the engine writes
// against whatever project it is handed. Three things are particular here.
//
// FIELDS ARE THE PROJECT'S. A tier maps onto a field this project already has,
// chosen from a list, because the usual case is a corpus and a project that
// came from the same FieldWorks project under two naming conventions. Creating
// a field is possible and deliberate: it is a separate choice in the picker,
// and a name that reads like an existing field says so before the run.
//
// NOTHING IS LOCKED. The unfinished-import record (config.igt.import) keeps a
// project from opening until it is deleted, which is right for a project that
// is nothing but the import and wrong for one with a year of work in it. This
// screen writes no record. It reads the per-document marks instead: a document
// an earlier import made is named on this screen, with the choice of keeping
// it, replacing it, or adding a copy beside it (a sandbox to try things in was
// the first request), and a recording chosen beside a kept one is added to it
// when it has none. A run that stops removes the document it was making.
//
// EMPTY TIERS ARE OFF. A corpus template carries tiers nobody has filled in
// yet, and in a project that already has its fields those would only add empty
// ones.

import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { RefreshCw, Square } from 'lucide-react';
import { ProjectTartan } from '@ui/components/shared/ProjectTartan.jsx';
import { FileDropZone, ImportHeader, Panel, WarningLog } from './ImportPanels.jsx';
import { Button } from '@ui/components/ui/button';
import { Input } from '@ui/components/ui/input';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@ui/components/ui/select';
import { useAuth } from '../../contexts/AuthContext';
import { useClientApart } from '@/hooks/useClientApart';
import { notifyError, notifySuccess, notifyWarning, humanizeError } from '@/utils/feedback';
import { doneForRetry, runElanImport } from '../../import/elan/importEngine';
import { ImportCancelled, priorImports } from '../../import/stamps';
import { elanTally, replacedGoneLine } from '../../import/elan/tally';
import { missingFields, similarField } from '../../import/elan/fieldTargets';
import { existingFields } from '../../domain/fieldInventory';
import { addOrthographies, createFields, missingOrthographies } from '../../import/project';
import { discoverExportLayers } from '../../export/exportLayers';
import { shownNodeLabel } from './elan/shownNodeLabel.js';
import { fieldWorksFieldNames, suggestFieldNames } from '../../import/elan/tierNaming';
import { defaultFieldName } from '../../import/elan/buildDocuments';
import { useDocumentTitle } from '@ui/hooks/useDocumentTitle.js';
import { useElanBatch } from './elan/useElanBatch';
import { fieldTierEntries, partitionPicked } from '@/import/elan/session';
import { ElanProblems, ElanTierReview, SchemaMismatch } from './elan/ElanTierReview.jsx';
import { elanCounts } from '@/import/elan/preview.js';
import { NAMED_ROLES, SCOPE_OF_ROLE } from '@/import/elan/schema';
import { ElanFiles } from './elan/ElanFiles.jsx';
import { ElanPreview } from './elan/ElanPreview.jsx';
import { useMediaDurations } from './elan/useMediaDurations';
import { useMediaSampleRates } from './elan/useMediaSampleRates';
import { mixFiles } from '@/domain/media/mixRecordings';
import { useRecordingConversion } from './elan/useRecordingConversion';
import { useServerLimits } from '@/hooks/useServerLimits';
import { FORM_PAGE_WIDTH } from '@ui/lib/pageWidth.js';
import { useMaintainersOnly } from './useMaintainersOnly.js';
import { UnfinishedImportScreen } from './UnfinishedImport.jsx';
import { readImportState } from '@/domain/igtConfig';
import { getIgnoredTokensConfig } from '@/utils/tokenizationUtils';
import { t, tx } from '@ui/lib/i18n.js';

const NEW_FIELD = '__new__';

const elanLink = (c) => (
  <a
    href="https://archive.mpi.nl/tla/elan"
    target="_blank"
    rel="noreferrer"
    className="underline underline-offset-2"
  >
    {c}
  </a>
);

export const ImportElanDocuments = () => {
  useDocumentTitle(t('Add documents from ELAN, Praat or subtitles'));
  const { client: session } = useAuth();
  // The run's own client, so a write made elsewhere in the tab meanwhile is
  // neither stamped with its document version nor filed under its operation.
  const client = useClientApart(session);
  const { projectId } = useParams();
  const fileInputRef = useRef(null);
  const [project, setProject] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [stage, setStage] = useState('pick'); // pick | parsing | review | running | done
  const [progress, setProgress] = useState(null);
  const [log, setLog] = useState([]);
  const [runError, setRunError] = useState(null);
  const [results, setResults] = useState(null);
  // Which tiers the user has explicitly set to a new field, by node key. A name
  // that happens to be new is not the same as asking for a new field: without
  // this, clearing the box would silently become "create a field called ''".
  const [creating, setCreating] = useState({});
  // What earlier runs already imported, by .eaf file name, and whether this run
  // is to replace what it finds. Without the first the run silently skipped a
  // file it had seen before, reported "1 already there" once it was too late to
  // act on, and left the person looking for a document that was never made.
  const [prior, setPrior] = useState(null);
  // What happens to a file an earlier run finished: 'skip', 'replace' or 'copy'.
  const [priorMode, setPriorMode] = useState('skip');
  // Documents a failed run here made and could not remove. A retry redoes
  // them rather than keep them, since no one has worked on them.
  const [leftovers, setLeftovers] = useState([]);
  // The files a failed run here finished, with the mapping it ran with. A
  // retry with the same mapping keeps their documents, so Add copies does not
  // copy them twice (doneForRetry).
  const [finished, setFinished] = useState(null);
  const stopRef = useRef(false);
  // Adding documents here may add fields, which is a maintainer's to do. The
  // screen waits for the project, so a reader who came by address never sees
  // the wizard.
  const allowed = useMaintainersOnly(projectId, project);

  const fields = project ? existingFields(project) : { Sentence: [], Word: [], Morpheme: [] };
  // What those fields record about their own language, keyed "<scope>:<name>".
  const fieldLangs = project ? discoverExportLayers(project).fieldLangs : {};

  const batch = useElanBatch({
    skipEmptyTiers: true,
    // Words with no tier of their own are split as this project's Tokenize
    // tab splits them.
    ignoredTokens: project ? getIgnoredTokensConfig(project) : undefined,
    // Place every tier we can on the project's own fields: first by the
    // FieldWorks tier-naming convention (Translation-gls-nl → "Translation
    // (nl)"), then by a name that simply reads alike. A FieldWorks-shaped tier
    // left over is named as the FLEx importer would name its field, counting
    // the languages the project's fields are in already. Anything else keeps
    // the tier's name and waits for the picker.
    namesFor: (nodes, roles) => {
      const entries = fieldTierEntries(nodes, roles);
      const placed = suggestFieldNames(entries, fields, fieldLangs);
      for (const e of entries) {
        if (placed[e.key]) continue;
        const alike = similarField(fields, e.scope, e.name);
        if (alike) placed[e.key] = alike;
      }
      const fresh = fieldWorksFieldNames(
        entries.filter((e) => !placed[e.key]),
        Object.values(fieldLangs),
      );
      return { ...fresh, ...placed };
    },
  });

  const limits = useServerLimits();
  const conversion = useRecordingConversion(batch.setMediaFiles);
  const durations = useMediaDurations(batch.mediaFiles);
  const sampleRates = useMediaSampleRates(batch.mediaFiles);
  // The quality of a mix of several recordings on one document, asked once.
  const [mixQuality, setMixQuality] = useState('full');

  useEffect(() => {
    let cancelled = false;
    client.projects
      .get(projectId)
      .then((p) => {
        if (!cancelled) setProject(p);
      })
      .catch((err) => {
        console.error('Could not load the project:', err);
        if (!cancelled) setLoadError(t('This project could not be loaded.'));
      });
    return () => {
      cancelled = true;
    };
  }, [client, projectId]);

  const handleFiles = async (fileList) => {
    // Cancelling the file dialog is not an error to report at someone.
    if (!fileList || fileList.length === 0) return;
    // Recordings added from the review step carry no .eaf, and re-reading is
    // what would throw the tier mapping away.
    if (partitionPicked(fileList).eafs.length) setStage('parsing');
    try {
      await batch.readFiles(fileList);
      setStage('review');
    } catch (e) {
      console.error('ELAN read failed:', e);
      notifyError(humanizeError(e), t('Failed to read the files'));
      setStage(batch.files ? 'review' : 'pick');
    }
  };

  // The same listing the run itself needs, read once here so the screen can
  // name what is already imported and hand it over rather than pay twice.
  useEffect(() => {
    if (!project) return undefined;
    let cancelled = false;
    priorImports(client, projectId)
      .then((p) => !cancelled && setPrior(p))
      .catch((err) => console.error('Could not read what is already imported:', err));
    return () => {
      cancelled = true;
    };
  }, [client, projectId, project]);

  // Files an earlier import brought in, each with the Keep, Replace or Add
  // copies choice. Keyed by .eaf file name, which is what a document's mark
  // holds.
  // Null until the listing is read, so no row claims "new" on a guess.
  const imported = prior
    ? new Map(
        (batch.files ?? []).flatMap((eaf) => {
          const existing = prior.find(eaf.fileName);
          return existing ? [[eaf.fileName, existing]] : [];
        }),
      )
    : null;

  // What the run would add to the project, as opposed to write into it.
  const newFields = batch.build ? missingFields(project, batch.build.schema.fields) : [];
  const newOrthographies = batch.build
    ? missingOrthographies(project, batch.build.schema.orthographies)
    : [];

  const startImport = async () => {
    // What a failed run's finished files hold for (doneForRetry).
    const mapping = {
      roles: batch.roles,
      fieldNames: batch.fieldNames,
      files: (batch.files || []).map((f) => f.fileName),
      priorMode,
    };
    // A retry reads the project afresh: the screen's listing may not have
    // caught up with what the stopped run made.
    const retrying = !!runError;
    setStage('running');
    setRunError(null);
    setLog([]);
    stopRef.current = false;
    try {
      if (newFields.length || newOrthographies.length) {
        setProgress({ label: t('Adding fields'), pct: 2 });
        await createFields(client, project, newFields, (label) => setProgress({ label, pct: 5 }));
        await addOrthographies(client, project, newOrthographies);
        // The engine reads the project itself and so sees the new layers; this
        // re-read is for the screen, whose pickers now have them to offer.
        setProject(await client.projects.get(projectId));
      }
      const res = await runElanImport({
        client,
        projectId,
        build: batch.build,
        mix: mixFiles,
        mixQuality,
        prior: retrying ? null : prior,
        redo: leftovers,
        done: doneForRetry(finished, mapping),
        priorMode,
        shouldStop: () => stopRef.current,
        onWarning: (text, { document }) => setLog((l) => [...l, { text, document }]),
        onProgress: (p) => {
          if (p.phase !== 'document') return;
          const n = (p.index ?? 0) + 1;
          const total = p.total ?? batch.build.documents.length;
          setProgress({
            label: p.step
              ? t('{doc}: {step} ({n}/{total})', { doc: p.doc, step: t(p.step), n, total })
              : t('{doc} ({n}/{total})', { doc: p.doc, n, total }),
            pct: 10 + (n / total) * 90,
          });
        },
      });
      setResults(res);
      setStage('done');
      if (res.warnings.length) {
        notifyWarning(
          t('Imported with {n, plural, one {# warning} other {# warnings}}.', {
            n: res.warnings.length,
          }),
          t('Import finished'),
        );
      } else {
        notifySuccess(elanTally(res), t('Import complete'));
      }
    } catch (e) {
      console.error('ELAN import failed:', e);
      setRunError({
        message: humanizeError(e),
        unfinishedRemoved: e.unfinishedRemoved === true,
        unfinishedLeft: e.unfinishedLeft ?? null,
        replacedGone: e.replacedGone ?? null,
      });
      if (e.finishedSources?.length) {
        const before = doneForRetry(finished, mapping);
        setFinished({ mapping, sources: [...before, ...e.finishedSources] });
      }
      if (e.unfinishedLeft) setLeftovers((ids) => [...ids, e.unfinishedLeft.id]);
      setStage('review');
      // What the run made before it stopped is in the project now, and a
      // retry has to see it there rather than make it again.
      priorImports(client, projectId)
        .then(setPrior)
        .catch((err) => console.error('Could not read what is already imported:', err));
      if (!(e instanceof ImportCancelled)) notifyError(humanizeError(e), t('Failed to import'));
    }
  };

  const editable = stage === 'review';
  const canRun = editable && !!batch.build && batch.undecidedNearMisses.length === 0;
  const projectHref = `/projects/${projectId}`;

  // What a row's name does to the project, said on the row: a field or an
  // orthography the project does not have yet is ADDED by the run.
  const rowNote = (node) => {
    const role = batch.roles[node.key];
    const name = (batch.fieldNames[node.key] ?? '').trim();
    if (!name || !NAMED_ROLES.has(role)) return null;
    const scope = SCOPE_OF_ROLE[role];
    if (!scope) {
      return newOrthographies.includes(name) ? { text: t('new orthography') } : null;
    }
    const added = newFields.find((f) => f.scope === scope && f.name === name);
    if (!added) return null;
    return added.similarTo
      ? {
          tone: 'warn',
          text: t('new field, and this project already has “{name}”', { name: added.similarTo }),
        }
      : { text: t('new field') };
  };

  // What a tier's new field is called: the FLEx importer's name for it when the
  // tier is FieldWorks-shaped, else the tier's own.
  const newFieldName = (node) =>
    fieldWorksFieldNames(
      [{ key: node.key, name: defaultFieldName(node) }],
      Object.values(fieldLangs),
    )[node.key] ?? defaultFieldName(node);

  // The field a tier writes to: one of the project's, or a new one by name.
  const renderFieldControl = (node) => {
    const scope = SCOPE_OF_ROLE[batch.roles[node.key]];
    if (!scope) {
      // An orthography is a name on the word layer, not a field to pick.
      return (
        <Input
          aria-label={t('Name for {name}', { name: shownNodeLabel(node) })}
          value={batch.fieldNames[node.key] ?? ''}
          disabled={!editable}
          onChange={(e) => batch.setName(node.key, e.target.value)}
          className="h-8 w-40 shrink-0"
        />
      );
    }
    const name = batch.fieldNames[node.key] ?? '';
    const known = fields[scope].some((f) => f.name === name);
    const isNew = creating[node.key] || !known;
    return (
      <div className="flex shrink-0 items-center gap-2">
        <Select
          value={isNew ? NEW_FIELD : name}
          disabled={!editable}
          onValueChange={(v) => {
            setCreating((c) => ({ ...c, [node.key]: v === NEW_FIELD }));
            if (v !== NEW_FIELD) batch.setName(node.key, v);
            else batch.setName(node.key, newFieldName(node));
          }}
        >
          <SelectTrigger className="h-8 w-44">
            <SelectValue placeholder={t('Choose a field')} />
          </SelectTrigger>
          <SelectContent>
            {fields[scope].map((f) => (
              <SelectItem key={f.id} value={f.name}>
                {f.name}
              </SelectItem>
            ))}
            <SelectItem value={NEW_FIELD}>{t('New field…')}</SelectItem>
          </SelectContent>
        </Select>
        {isNew && (
          <Input
            aria-label={t('New field name for {name}', { name: shownNodeLabel(node) })}
            value={name}
            disabled={!editable}
            onChange={(e) => batch.setName(node.key, e.target.value)}
            className="h-8 w-40"
          />
        )}
      </div>
    );
  };

  if (loadError) {
    return (
      <div className={FORM_PAGE_WIDTH}>
        <Panel tone="error" title={loadError} />
      </div>
    );
  }

  if (allowed !== true) return <div className={FORM_PAGE_WIDTH} />;
  // A project whose import did not finish does not open, this screen included.
  if (readImportState(project?.config)) {
    return <UnfinishedImportScreen client={client} project={project} />;
  }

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
        <ImportHeader
          title={t('Add documents from ELAN, Praat or subtitles')}
          crumbs={[
            { label: t('Projects'), to: '/projects', fixed: true },
            {
              label: project?.name ?? t('Project'),
              to: projectHref,
              icon: <ProjectTartan project={project} size={14} />,
            },
          ]}
        >
          {project?.name
            ? tx('Import <a>ELAN</a> annotation files into “{name}”.', {
                name: project.name,
                a: elanLink,
              })
            : tx('Import <a>ELAN</a> annotation files into this project.', { a: elanLink })}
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

        {(stage === 'review' || stage === 'running') && batch.comparison && project && (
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
                  imported={imported}
                  projectId={projectId}
                  priorMode={priorMode}
                  onPriorMode={setPriorMode}
                  onAddFiles={() => fileInputRef.current?.click()}
                  onRemoveEaf={batch.removeEaf}
                  onRemoveMedia={batch.removeMedia}
                  onConvert={conversion.convertRecordings}
                  onStopConverting={conversion.stopConverting}
                  recordMediaName={batch.recordMediaName}
                  onRecordMediaName={batch.setRecordMediaName}
                />

                <ElanTierReview
                  batch={batch}
                  editable={editable}
                  renderFieldControl={renderFieldControl}
                  rowNote={rowNote}
                />

                <ElanPreview build={batch.build} />

                <ElanProblems batch={batch} />

                {runError && (
                  <Panel tone="error" title={t('Failed to import')}>
                    <p className="mt-1 text-xs">{runError.message}</p>
                    {runError.unfinishedRemoved && (
                      <p className="mt-1 text-xs">{t('The unfinished document was removed.')}</p>
                    )}
                    {runError.replacedGone && (
                      <p className="mt-1 text-xs">{replacedGoneLine(runError.replacedGone.name)}</p>
                    )}
                    {runError.unfinishedLeft && (
                      <p className="mt-1 text-xs">
                        {t(
                          'The unfinished document “{name}” could not be removed. Retrying replaces it.',
                          { name: runError.unfinishedLeft.name },
                        )}
                      </p>
                    )}
                  </Panel>
                )}

                {log.length > 0 && <WarningLog log={log} />}

                {stage === 'running' && progress && (
                  <div className="flex flex-col gap-2">
                    <div className="h-2 overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full bg-primary transition-all"
                        style={{ width: `${Math.min(100, Math.round(progress.pct))}%` }}
                      />
                    </div>
                    <p className="text-xs text-muted-foreground">{progress.label}</p>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <Button onClick={startImport} disabled={!canRun}>
                    {runError ? (
                      <>
                        <RefreshCw className="h-4 w-4" /> {t('Retry import')}
                      </>
                    ) : (
                      t('Import')
                    )}
                  </Button>
                  {stage === 'running' && (
                    <Button variant="outline" onClick={() => (stopRef.current = true)}>
                      <Square className="h-4 w-4" /> {t('Stop')}
                    </Button>
                  )}
                  <Button variant="outline" asChild>
                    <Link to={projectHref}>{t('Cancel')}</Link>
                  </Button>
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
            <Panel tone="success" title={t('Import complete')}>
              <p className="mt-1 text-xs">{elanTally(results)}</p>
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
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </Panel>
              )
            )}
            <div>
              <Button asChild>
                <Link to={projectHref}>{t('Open project')}</Link>
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
