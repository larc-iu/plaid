// "Add documents from Praat or subtitles": import Praat TextGrids and
// subtitle files (.srt, .vtt) into a project that already exists. ELAN files
// have a screen of their own (ImportElanWizard), and a .eaf chosen here is
// not read: the screen says where it goes.
//
// The batch is read and mapped by the shared useElanBatch + ElanTierReview,
// and run by useElanAdditionRun, which the ELAN import runs too. Two things
// are particular here.
//
// FIELDS ARE THE PROJECT'S. A tier maps onto a field this project already has,
// chosen from a list. Creating a field is possible and deliberate: it is a
// separate choice in the picker, and a name that reads like an existing field
// says so before the run.
//
// EMPTY TIERS ARE OFF. A template carries tiers nobody has filled in yet, and
// in a project that already has its fields those would only add empty ones.

import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { RefreshCw, Square } from 'lucide-react';
import { ProjectTartan } from '@ui/components/shared/ProjectTartan.jsx';
import { FileDropZone, ImportHeader, Panel } from './ImportPanels.jsx';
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
import { notifyError, humanizeError } from '@/utils/feedback';
import { missingFields, similarField } from '../../import/elan/fieldTargets';
import { existingFields } from '../../domain/fieldInventory';
import { missingOrthographies } from '../../import/projectSetup';
import { discoverExportLayers } from '../../export/exportLayers';
import { shownNodeLabel } from './elan/shownNodeLabel.js';
import { fieldWorksFieldNames, suggestFieldNames } from '../../import/elan/tierNaming';
import { defaultFieldName } from '../../import/elan/buildDocuments';
import { useDocumentTitle } from '@ui/hooks/useDocumentTitle.js';
import { useElanBatch } from './elan/useElanBatch';
import { fieldTierEntries, partitionPicked } from '@/import/elan/session';
import { ElanProblems, ElanTierReview } from './elan/ElanTierReview.jsx';
import { SuggestMapping } from './elan/SuggestMapping.jsx';
import { elanCounts } from '@/import/elan/preview.js';
import { NAMED_ROLES, SCOPE_OF_ROLE } from '@/import/elan/schema';
import { ElanFiles } from './elan/ElanFiles.jsx';
import { ElanPreview } from './elan/ElanPreview.jsx';
import { useMediaDurations } from './elan/useMediaDurations';
import { useMediaSampleRates } from './elan/useMediaSampleRates';
import { useRecordingConversion } from './elan/useRecordingConversion';
import { useElanAdditionRun } from './elan/useElanAdditionRun';
import { AdditionDone, AdditionStatus } from './elan/ElanAdditionRun.jsx';
import { RefusedFiles } from './elan/RefusedFiles.jsx';
import { withoutEaf } from './elan/splitPicked.js';
import { useServerLimits } from '@/hooks/useServerLimits';
import { FORM_PAGE_WIDTH } from '@ui/lib/pageWidth.js';
import { useMaintainersOnly } from './useMaintainersOnly.js';
import { UnfinishedImportScreen } from './UnfinishedImport.jsx';
import { readImportState } from '@/domain/igtConfig';
import { getIgnoredTokensConfig } from '@/utils/tokenizationUtils';
import { t } from '@ui/lib/i18n.js';

const NEW_FIELD = '__new__';

export const ImportElanDocuments = () => {
  useDocumentTitle(t('Add documents from Praat or subtitles'));
  const { client: session } = useAuth();
  // The run's own client, so a write made elsewhere in the tab meanwhile is
  // neither stamped with its document version nor filed under its operation.
  const client = useClientApart(session);
  const { projectId } = useParams();
  const fileInputRef = useRef(null);
  const [project, setProject] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [stage, setStage] = useState('pick'); // pick | parsing | review
  // The .eaf files last chosen here, which this screen does not read.
  const [refused, setRefused] = useState([]);
  // Which tiers the user has explicitly set to a new field, by node key. A name
  // that happens to be new is not the same as asking for a new field: without
  // this, clearing the box would silently become "create a field called ''".
  const [creating, setCreating] = useState({});
  // Adding documents here may add fields, which is a maintainer's to do. The
  // screen waits for the project, so a reader who came by address never sees
  // the wizard.
  const allowed = useMaintainersOnly(projectId, project);

  const fields = project ? existingFields(project) : { Sentence: [], Word: [], Morpheme: [] };
  // Their names by scope, the choices a suggested mapping may name.
  const fieldNamesByScope = Object.fromEntries(
    Object.entries(fields).map(([scope, list]) => [scope, list.map((f) => f.name)]),
  );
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
  const run = useElanAdditionRun({
    client,
    projectId,
    project,
    onProject: setProject,
    files: batch.files,
    limits,
  });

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

  const handleFiles = async (picked) => {
    // Cancelling the file dialog is not an error to report at someone.
    if (!picked || picked.length === 0) return;
    const { kept: fileList, refused: eafs } = withoutEaf(picked);
    setRefused(eafs);
    if (!fileList.length) return;
    // Recordings added from the review step carry no annotation file, and
    // re-reading is what would throw the tier mapping away.
    if (partitionPicked(fileList).eafs.length) setStage('parsing');
    try {
      await batch.readFiles(fileList);
      setStage('review');
    } catch (e) {
      console.error('Annotation file read failed:', e);
      notifyError(humanizeError(e), t('Failed to read the files'));
      setStage(batch.files ? 'review' : 'pick');
    }
  };

  // What the run would add to the project, as opposed to write into it.
  const newFields = batch.build ? missingFields(project, batch.build.schema.fields) : [];
  const newOrthographies = batch.build
    ? missingOrthographies(project, batch.build.schema.orthographies)
    : [];

  const startImport = () =>
    run.start({
      build: batch.build,
      mixQuality,
      // What a failed run's finished files hold for (doneForRetry).
      mapping: {
        roles: batch.roles,
        fieldNames: batch.fieldNames,
        textFrom: Object.fromEntries(
          Object.entries(batch.textFrom).map(([key, from]) => [key, from.value]),
        ),
        files: (batch.files || []).map((f) => f.fileName),
      },
    });

  const editable = stage === 'review' && run.status === 'idle';
  const canRun = editable && !!batch.build && batch.undecidedNearMisses.length === 0;
  const projectHref = `/projects/${projectId}`;

  // What a row's name does to the project, said on the row: a field or an
  // orthography the project does not have yet is ADDED by the run. `kept` is
  // the scope of the field a sentence row keeps its values in, if it does.
  const rowNote = (node, kept) => {
    const role = batch.roles[node.key];
    const name = (batch.fieldNames[node.key] ?? '').trim();
    if (!name || !(kept || NAMED_ROLES.has(role))) return null;
    const scope = kept ?? SCOPE_OF_ROLE[role];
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
  // `kept` as rowNote's.
  const renderFieldControl = (node, kept) => {
    const scope = kept ?? SCOPE_OF_ROLE[batch.roles[node.key]];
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
        accept=".TextGrid,.srt,.vtt,audio/*,video/*"
        multiple
        className="hidden"
        onChange={(e) => {
          handleFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <div className="flex flex-col gap-6">
        <ImportHeader
          title={t('Add documents from Praat or subtitles')}
          crumbs={[
            { label: t('Projects'), to: '/projects', fixed: true },
            {
              label: project?.name ?? t('Project'),
              to: projectHref,
              icon: <ProjectTartan project={project} size={14} />,
            },
          ]}
        >
          {t('Each Praat TextGrid or subtitle file (.srt, .vtt) becomes one document.')}
        </ImportHeader>

        <RefusedFiles
          names={refused}
          to={`/projects/${projectId}/import-elan`}
          linkLabel={t('Add documents from ELAN')}
        />

        {stage === 'pick' && (
          <FileDropZone
            onFiles={handleFiles}
            hint={t(
              'Drop your Praat .TextGrid or subtitle (.srt, .vtt) files and their recordings here, or choose them below.',
            )}
            onChoose={() => fileInputRef.current?.click()}
            chooseLabel={t('Choose .TextGrid, .srt or .vtt files and recordings')}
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

        {stage === 'review' && run.status !== 'done' && batch.comparison && project && (
          <div className="flex flex-col gap-6">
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
              imported={run.imported}
              projectId={projectId}
              priorMode={run.priorMode}
              onPriorMode={run.setPriorMode}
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
              toolbar={
                <SuggestMapping
                  client={session}
                  projectId={projectId}
                  batch={batch}
                  fields={fieldNamesByScope}
                  editable={editable}
                  // A field the suggestion names is one of the project's, so
                  // its row shows the picker rather than a new field's name.
                  onApplied={(got) =>
                    setCreating((c) => ({
                      ...c,
                      ...Object.fromEntries(Object.keys(got.names).map((k) => [k, false])),
                    }))
                  }
                />
              }
            />

            <ElanPreview build={batch.build} />

            <ElanProblems batch={batch} />

            <AdditionStatus run={run} />

            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={startImport} disabled={!canRun}>
                {run.runError ? (
                  <>
                    <RefreshCw className="h-4 w-4" /> {t('Retry import')}
                  </>
                ) : (
                  t('Import')
                )}
              </Button>
              {run.running && (
                <Button variant="outline" onClick={run.stop}>
                  <Square className="h-4 w-4" /> {t('Stop')}
                </Button>
              )}
              <Button variant="outline" asChild>
                <Link to={projectHref}>{t('Cancel')}</Link>
              </Button>
              <span className="ms-2 text-xs text-muted-foreground">{elanCounts(batch.build)}</span>
            </div>
          </div>
        )}

        {run.status === 'done' && run.results && (
          <AdditionDone run={run} projectHref={projectHref} />
        )}
      </div>
    </div>
  );
};
