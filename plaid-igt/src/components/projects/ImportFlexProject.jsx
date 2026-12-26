// "Import from FLEx": create a project from a FieldWorks backup (.fwbackup),
// or from FLEx interlinear texts (.flextext files), which have no lexicon.
// One page for both, since past reading the file they are one import: the
// .flextext reader produces the IR the backup parser does, and the same
// planner (import/flex/plan.js) makes the import of either.
//
// Flow: pick file(s) → parse client-side (streaming, drops non-IGT objects) →
// review (project name, orthography names, derived fields, alignment
// warnings) → run (the import planned, then sent by POST /imports, one
// request a text) → done. A run that stops part way leaves a project that is
// only deleted (useProjectImportRun).

import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { FileUp, X } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Input } from '@ui/components/ui/input';
import { Badge } from '@ui/components/ui/badge';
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
import { sameNameIgnoringCase } from '@/domain/nameMatch';
import { compareNames } from '@ui/domain/collation.js';
import { useAuth } from '../../contexts/AuthContext';
import { useClientApart } from '@/hooks/useClientApart';
import { notifyError, humanizeError } from '@/utils/feedback';
import {
  FLEX_FORMATS,
  buildFlexDocuments,
  VARIANTS_BY_DEFAULT,
  defaultLexiconName as lexiconNameFor,
  flexDefaults,
  isMediaFile,
  readFlexFiles,
  selectedBuild,
} from '../../import/flex/choices';
import { matchKey } from '../../import/elan/buildDocuments';
import { matchRecordings } from '../../import/flex/recordings';
import { deriveImportConfig } from '../../import/flex/config';
import { flexOperation, planFlexProject } from '../../import/flex/plan';
import { defaultLinkLabels } from '../../domain/sentenceLinks';
import { flexRefusal } from '../../import/flex/run';
import { ingestLimitsFor } from '../../import/ingest';
import { useProjectImportRun } from '@/hooks/useProjectImportRun';
import { useServerLimits } from '@/hooks/useServerLimits';
import { formatBytes } from '@/utils/formatBytes';

import { plannedImportProgress } from '../../import/progress';
import { useDocumentTitle } from '@ui/hooks/useDocumentTitle.js';
import { fieldDisplayName } from '@/domain/vocabFieldLabels';
import { scopeBadgeClass } from '@/domain/scopeColors';
import { t, tx, msg, tm } from '@ui/lib/i18n.js';
import { FORM_PAGE_WIDTH } from '@ui/lib/pageWidth.js';
import { readyRecordings } from '@/utils/readyRecordings';
import { withLiveMarks } from '@/domain/igtConfig';
import { maintainedLexicons } from '../../import/lexicon';

// What differs between the two FieldWorks formats, on screen and in the
// import record (`kind`).
const FORMATS = {
  fwbackup: {
    ...FLEX_FORMATS.fwbackup,
    title: msg('Import from FLEx (.fwbackup)'),
    pageTitle: msg('Import FLEx project'),
    accept: '.fwbackup,application/zip,audio/*,video/*',
    drop: msg('Drop a .fwbackup file and its recordings here, or click to choose'),
    where: msg('In FieldWorks: File → Project Management → Back up this Project'),
    reading: msg('Reading backup…'),
  },
  flextext: {
    ...FLEX_FORMATS.flextext,
    title: msg('Import from FLEx (.flextext)'),
    pageTitle: msg('Import FLEx texts'),
    accept: '.flextext',
    drop: msg('Drop .flextext files here, or click to choose'),
    where: msg('In FieldWorks: File → Export Interlinear → FLExText'),
    reading: msg('Reading files…'),
  },
};

export const ImportFlexProject = ({ format = 'fwbackup' }) => {
  const fmt = FORMATS[format];
  const flextext = format === 'flextext';
  useDocumentTitle(t(fmt.pageTitle));
  const { client: session, user } = useAuth();
  // The run's own client, so a write made elsewhere in the tab meanwhile is
  // neither stamped with its document version nor filed under its operation.
  const client = useClientApart(session);
  // {sourceName, fileCount, ir, build, analysisWssAvailable, mainWss}, the
  // files as read: `build` below is theirs in the main writing system chosen.
  const [parsed, setParsed] = useState(null);
  // The main writing system of texts whose paragraphs are in several, null
  // until chosen. Nothing picks it for the person.
  const [mainWs, setMainWs] = useState(null);
  const [projectName, setProjectName] = useState('');
  const [orthoNames, setOrthoNames] = useState({}); // ws → display name
  const [selectedTexts, setSelectedTexts] = useState(new Set()); // doc guids
  const [selectedWss, setSelectedWss] = useState(new Set()); // analysis ws tags
  // A FLEx category is one thing named in each analysis writing system, so
  // one of those names is imported rather than all of them.
  const [posWs, setPosWs] = useState(null);
  const [selectedLexFields, setSelectedLexFields] = useState(new Set()); // FLEx field names
  // Where the lexicon goes: a new vocab (named here; null = the default name
  // until edited) or one of the existing vocabs this user maintains.
  const [lexiconMode, setLexiconMode] = useState('new'); // new | existing
  // Variants and complex forms are references between entries. Off unless
  // asked for: they are FLEx's own structure, not everyone's.
  const [importVariants, setImportVariants] = useState(VARIANTS_BY_DEFAULT);
  const [lexiconName, setLexiconName] = useState(null);
  const [existingVocabs, setExistingVocabs] = useState([]);
  // 'reading' while they are read, 'failed' when they could not be, else null.
  const [vocabsState, setVocabsState] = useState(null);
  const [existingVocabId, setExistingVocabId] = useState('');
  // Recordings picked with the backup or added on review. Each goes to the
  // text whose sentences FLEx timed against a file of that name.
  const [mediaFiles, setMediaFiles] = useState([]);
  // The name of a chosen recording being converted to PCM WAV.
  const [decoding, setDecoding] = useState(null);
  // Whether chosen recordings are being read: until they are in the list, a
  // run or another file would leave them out.
  const [readying, setReadying] = useState(false);
  const mediaInputRef = useRef(null);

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
  } = useProjectImportRun({ client, kind: fmt.kind });

  // A backup is one file, and names its project, and the recordings its
  // texts were timed against may come with it. A .flextext is one of any
  // number, named for the texts it holds.
  const readFiles = (files) =>
    readFlexFiles(format, files, {
      // A recording no browser plays is refused here, an ADPCM WAV converted.
      readyMedia: (media) => readyRecordings(media),
      // Let the spinner paint before the synchronous parse occupies the thread.
      beforeParse: () => new Promise((r) => setTimeout(r, 50)),
    });

  const readExistingVocabs = async () => {
    setVocabsState('reading');
    try {
      const [all, projects] = await Promise.all([
        client.vocabLayers.list().then((list) => withLiveMarks(client, list || [])),
        client.projects.list(),
      ]);
      setExistingVocabs(maintainedLexicons(all, projects, user));
      setVocabsState(null);
    } catch (err) {
      console.error('Could not list vocabularies:', err);
      setVocabsState('failed');
    }
  };

  const handleFiles = async (fileList) => {
    const files = [...(fileList ?? [])];
    if (!files.length) return;
    setStage('parsing');
    try {
      const { sourceName, fileCount, projectName: name, ir, media = [] } = await readFiles(files);
      const build = buildFlexDocuments(format, ir);
      // What the review starts from (flexDefaults says why each).
      const defaults = flexDefaults(ir, build);
      setParsed({
        sourceName,
        fileCount,
        ir,
        build,
        analysisWssAvailable: defaults.analysisWss,
        mainWss: defaults.mainWss,
      });
      setMainWs(null);
      setMediaFiles(media);
      setProjectName(name);
      setOrthoNames(defaults.orthographyNames);
      setSelectedTexts(new Set(defaults.texts));
      setSelectedWss(new Set(defaults.analysisWss));
      setPosWs(defaults.posWs);
      setSelectedLexFields(new Set(defaults.lexiconFields));
      setLexiconMode(defaults.lexiconMode);
      setLexiconName(defaults.lexiconName);
      setExistingVocabId('');
      setStage('review');
      // Adding to a lexicon writes its fields too, which takes a maintainer
      // of the project it belongs to, so only offer those. The new project
      // borrows it.
      if (!flextext) readExistingVocabs();
    } catch (e) {
      console.error('FLEx parse failed:', e);
      notifyError(
        humanizeError(e),
        flextext ? t('Failed to read the files') : t('Failed to read the backup'),
      );
      setStage('pick');
    }
  };

  const build = useMemo(
    () => parsed && (mainWs ? buildFlexDocuments(format, parsed.ir, mainWs) : parsed.build),
    [format, parsed, mainWs],
  );
  const ir = build?.ir;
  const mainWsMissing = !!parsed?.mainWss.length && !mainWs;

  // The orthographies whose name another has too. A box left empty keeps the
  // writing system's tag.
  const orthoName = (ws) => orthoNames[ws]?.trim() || ws;
  const sameOrthoName = new Set(
    (build?.orthographyWss ?? []).filter((ws, _, all) =>
      all.some((other) => other !== ws && sameNameIgnoringCase(orthoName(other), orthoName(ws))),
    ),
  );

  const limits = useServerLimits();
  const maxBytes = limits?.mediaFileBytes ?? null;
  const recordings = useMemo(
    () =>
      matchRecordings({
        documents: build?.documents ?? [],
        selected: selectedTexts,
        mediaFiles,
        maxBytes,
      }),
    [build, mediaFiles, selectedTexts, maxBytes],
  );
  // The selection knobs (texts, analysis languages) feed straight into the
  // derived config so the review cards always show what will be created.
  const filteredBuild = useMemo(
    () => build && selectedBuild(build, selectedTexts, recordings),
    [build, selectedTexts, recordings],
  );
  const liveConfig = useMemo(
    () =>
      build &&
      deriveImportConfig(ir, filteredBuild, {
        analysisWss: [...selectedWss],
        posWs,
        lexiconFields: [...selectedLexFields],
      }),
    [ir, build, filteredBuild, selectedWss, posWs, selectedLexFields],
  );

  // Entries FLEx marks as a variant of, or a complex form built from, others.
  const variantEntryCount = (ir?.lexicon ?? []).filter((e) => e.entryRefs.length).length;

  const defaultLexiconName = lexiconNameFor(projectName);
  const effectiveLexiconName = lexiconName ?? defaultLexiconName;
  const existingVocab = existingVocabs.find((v) => v.id === existingVocabId) ?? null;
  const lexiconChoiceValid =
    flextext || (lexiconMode === 'existing' ? !!existingVocab : !!effectiveLexiconName.trim());

  // The import is planned whole from what this screen read and the answers
  // on it (import/flex/plan.js), then sent by POST /imports, one request a
  // text. A lexicon being added to is planned from a read of it made as the
  // run starts: its senses already imported from this FLEx project are
  // reused, and a change to it made after that read refuses the run.
  const startImport = () =>
    start({
      source: parsed.sourceName,
      planned: async () => {
        const existing =
          !flextext && lexiconMode === 'existing'
            ? await client.vocabLayers.get(existingVocab.id, true)
            : null;
        return planFlexProject(
          { format, ir, build },
          {
            projectName,
            texts: selectedTexts,
            analysisWss: [...selectedWss],
            posWs,
            lexiconFields: [...selectedLexFields],
            orthographyNames: orthoNames,
            variants: importVariants,
            recordings,
            lexicon: flextext
              ? null
              : existing
                ? { existing }
                : { name: effectiveLexiconName.trim() },
          },
          { sentenceLinks: { labels: defaultLinkLabels() } },
        );
      },
      operation: flexOperation(format),
      limits: ingestLimitsFor(limits),
      onProgress: (p, setProgress) => plannedImportProgress(setProgress)(p),
      explainError: flexRefusal,
    });

  const totalWarnings = build?.stats.warnings ?? 0;
  const warningSamples = parsed
    ? build.documents
        .flatMap((d) => d.warnings.map((w) => t('{file}: {reason}', { file: d.name, reason: w })))
        .slice(0, 8)
    : [];
  // Parser-level warnings: references inside the backup that couldn't be
  // resolved (missing objects, unexpected analysis classes) — distinct from the
  // alignment warnings above, and a sign some data silently didn't come across.
  const irWarnings = ir?.warnings ?? [];
  const irWarningSamples = irWarnings.slice(0, 8);
  // The answers lock while a stopped run's project is still there.
  const locked = stage !== 'review' || !!unfinished;
  // The texts to choose from in the screens' name order. The plan keeps the
  // converter's fixed one (its igt/view/order.js).
  const textsListed = useMemo(
    () => [...(build?.documents ?? [])].sort((a, b) => compareNames(a.name, b.name)),
    [build],
  );

  return (
    <div className={FORM_PAGE_WIDTH}>
      <div className="flex flex-col gap-6">
        <ImportHeader title={t(fmt.title)}>
          {flextext
            ? tx(
                'Create a project from FLEx interlinear texts (<code>.flextext</code>). Texts, glosses, morpheme analyses, and translations are imported. The lexicon, media, and time alignment are not.',
                { code: (c) => <code>{c}</code> },
              )
            : tx(
                "Create a project from a FieldWorks backup (<code>.fwbackup</code>). Texts, glosses, morpheme analyses, translations, and the lexicon are imported. Choose a text's recording along with the backup and it is imported too, with the text's sentence times. Pictures are not imported.",
                { code: (c) => <code>{c}</code> },
              )}
        </ImportHeader>

        {stage === 'pick' && (
          <FileDropZone
            onFiles={handleFiles}
            title={t(fmt.drop)}
            hint={t(fmt.where)}
            accept={fmt.accept}
            multiple
          />
        )}

        {stage === 'parsing' && <ReadingPanel label={t(fmt.reading)} />}

        {(stage === 'review' || stage === 'running' || stage === 'done') && parsed && (
          <div className="flex flex-col gap-4">
            <div className="rounded-lg border bg-card p-4">
              <p className="mb-2 font-medium">
                {parsed.fileCount > 1
                  ? t('Contents of {n, number} files', { n: parsed.fileCount })
                  : t('Contents of “{name}”', { name: parsed.sourceName })}
              </p>
              <div className="grid grid-cols-2 gap-x-8 gap-y-1 text-sm sm:grid-cols-3">
                <p>
                  {t('{n, plural, one {# text} other {# texts}}', {
                    n: build.stats.documents,
                  })}
                </p>
                <p>
                  {t('{n, plural, one {# sentence} other {# sentences}}', {
                    n: build.stats.sentences,
                  })}
                </p>
                <p>{t('{n, plural, one {# word} other {# words}}', { n: build.stats.words })}</p>
                <p>
                  {t('{n, plural, one {# morpheme} other {# morphemes}}', {
                    n: build.stats.morphemes,
                  })}
                </p>
                {!flextext && (
                  <>
                    <p>
                      {t('{n, plural, one {# lexicon entry} other {# lexicon entries}}', {
                        n: build.stats.lexiconEntries,
                      })}
                    </p>
                    <p>
                      {t('{n, plural, one {# sense} other {# senses}}', {
                        n: build.stats.lexiconSenses,
                      })}
                    </p>
                  </>
                )}
              </div>
              <NotImported
                unread={ir.unread}
                customFields={ir.customFieldsLeftOut}
                spellings={build.spellingsLeftOut}
              />
              {(recordings.wanted.length > 0 || mediaFiles.length > 0) && (
                <RecordingsSummary
                  recordings={recordings}
                  locked={locked}
                  readying={readying}
                  decoding={decoding}
                  onAdd={() => mediaInputRef.current?.click()}
                  onRemove={(file) => setMediaFiles((prev) => prev.filter((p) => p !== file))}
                />
              )}
              <input
                ref={mediaInputRef}
                type="file"
                accept="audio/*,video/*"
                multiple
                className="hidden"
                onChange={async (e) => {
                  const chosen = [...(e.target.files ?? [])].filter(isMediaFile);
                  e.target.value = '';
                  let added;
                  setReadying(true);
                  try {
                    added = await readyRecordings(chosen, { onConvert: setDecoding });
                  } finally {
                    setDecoding(null);
                    setReadying(false);
                  }
                  // A file chosen again under a name already chosen replaces it.
                  setMediaFiles((prev) => [
                    ...prev.filter(
                      (p) => !added.some((f) => matchKey(f.name) === matchKey(p.name)),
                    ),
                    ...added,
                  ]);
                }}
              />
              {totalWarnings > 0 && (
                <div className="mt-3 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
                  <p className="font-medium text-warning-foreground">
                    {t('{n, plural, one {# warning} other {# warnings}}:', { n: totalWarnings })}
                  </p>
                  <ul className="mt-1 list-disc pl-5 text-warning-foreground">
                    {warningSamples.map((w, i) => (
                      <li key={i}>{tm(w)}</li>
                    ))}
                    {totalWarnings > warningSamples.length && (
                      <li>
                        {t('…and {n, number} more', { n: totalWarnings - warningSamples.length })}
                      </li>
                    )}
                  </ul>
                </div>
              )}
              {irWarnings.length > 0 && (
                <div className="mt-3 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
                  <p className="font-medium text-warning-foreground">
                    {flextext
                      ? t('{n, plural, one {# warning} other {# warnings}}:', {
                          n: irWarnings.length,
                        })
                      : t(
                          '{n, plural, one {# reference} other {# references}} in the backup could not be resolved. Some data may be missing from the import:',
                          { n: irWarnings.length },
                        )}
                  </p>
                  <ul className="mt-1 list-disc pl-5 text-warning-foreground">
                    {irWarningSamples.map((w, i) => (
                      <li key={i}>{tm(w)}</li>
                    ))}
                    {irWarnings.length > irWarningSamples.length && (
                      <li>
                        {t('…and {n, number} more', {
                          n: irWarnings.length - irWarningSamples.length,
                        })}
                      </li>
                    )}
                  </ul>
                </div>
              )}
            </div>

            <ProjectNameField
              id="flex-project-name"
              value={projectName}
              onChange={setProjectName}
              disabled={locked}
            />

            {parsed.mainWss.length > 0 && (
              <MainWritingSystem
                choices={parsed.mainWss}
                value={mainWs}
                onChange={setMainWs}
                flextext={flextext}
                disabled={locked}
              />
            )}

            {!flextext && (
              <div className="rounded-lg border bg-card p-4">
                <p className="mb-1 font-medium">{t('Lexicon')}</p>
                <p className="mb-3 text-sm text-muted-foreground">
                  {t(
                    'The FLEx lexicon ({n, plural, one {# entry} other {# entries}}) becomes the vocabulary the interlinear links to.',
                    { n: ir.lexicon.length },
                  )}
                </p>
                <div className="flex flex-col gap-3">
                  <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="flex-lexicon-mode"
                      checked={lexiconMode === 'new'}
                      disabled={locked}
                      onChange={() => setLexiconMode('new')}
                    />
                    {t('Create a new lexicon')}
                  </label>
                  {lexiconMode === 'new' && (
                    <Input
                      id="flex-lexicon-name"
                      aria-label={t('Lexicon name')}
                      className="ml-6 max-w-md"
                      value={effectiveLexiconName}
                      onChange={(e) => setLexiconName(e.target.value)}
                      disabled={locked}
                    />
                  )}
                  <label
                    className={`flex items-center gap-2 text-sm ${
                      existingVocabs.length ? 'cursor-pointer' : 'text-muted-foreground'
                    }`}
                  >
                    <input
                      type="radio"
                      name="flex-lexicon-mode"
                      checked={lexiconMode === 'existing'}
                      disabled={locked || existingVocabs.length === 0}
                      onChange={() => setLexiconMode('existing')}
                    />
                    {t('Add to a lexicon you maintain')}
                    {existingVocabs.length === 0 && vocabsState !== 'failed' && (
                      <span className="text-xs">
                        {vocabsState === 'reading' ? t('Loading…') : t('(none available)')}
                      </span>
                    )}
                  </label>
                  {vocabsState === 'failed' && (
                    <div className="ml-6 flex flex-wrap items-center gap-2 text-sm text-destructive">
                      <p role="alert">{t('Could not load your lexicons.')}</p>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={readExistingVocabs}
                      >
                        {t('Retry')}
                      </Button>
                    </div>
                  )}
                  {lexiconMode === 'existing' && (
                    <div className="ml-6 flex flex-col gap-1.5">
                      <select
                        id="flex-lexicon-existing"
                        aria-label={t('Existing lexicon')}
                        className="h-9 max-w-md rounded-md border border-input bg-background px-2 text-sm disabled:cursor-not-allowed disabled:opacity-60"
                        value={existingVocabId}
                        disabled={locked}
                        onChange={(e) => setExistingVocabId(e.target.value)}
                      >
                        <option value="">{t('Choose a lexicon…')}</option>
                        {existingVocabs.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.name}
                          </option>
                        ))}
                      </select>
                      <p className="text-xs text-muted-foreground">
                        {t(
                          'Entries are added to it and its existing fields stay as they are. Senses already imported from this FLEx project are reused, not duplicated.',
                        )}
                      </p>
                    </div>
                  )}
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t('Senses are kept under their entry, in FLEx order.')}
                  </p>
                  {variantEntryCount > 0 && (
                    <label className="flex cursor-pointer items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={importVariants}
                        disabled={locked}
                        onChange={(e) => setImportVariants(e.target.checked)}
                      />
                      <span>
                        {t('Variants and complex forms')}
                        <span className="block text-xs text-muted-foreground">
                          {t(
                            '{n, plural, one {# entry} other {# entries}}. A variant refers to its canonical form, and a complex form to its components.',
                            { n: variantEntryCount },
                          )}
                        </span>
                      </span>
                    </label>
                  )}
                </div>
              </div>
            )}

            <div className="rounded-lg border bg-card p-4">
              <div className="mb-2 flex items-center justify-between">
                <p className="font-medium">
                  {tx('Texts <muted>({n, number} of {total, number} selected)</muted>', {
                    n: selectedTexts.size,
                    total: build.documents.length,
                    muted: (c) => <span className="font-normal text-muted-foreground">{c}</span>,
                  })}
                </p>
                {!locked && (
                  <span className="flex gap-3 text-sm">
                    <button
                      type="button"
                      className="text-muted-foreground hover:text-foreground hover:underline"
                      onClick={() => setSelectedTexts(new Set(build.documents.map((d) => d.guid)))}
                    >
                      {t('all')}
                    </button>
                    <button
                      type="button"
                      className="text-muted-foreground hover:text-foreground hover:underline"
                      onClick={() => setSelectedTexts(new Set())}
                    >
                      {t('none')}
                    </button>
                  </span>
                )}
              </div>
              <div className="flex max-h-64 flex-col gap-1 overflow-y-auto">
                {textsListed.map((d) => (
                  <label
                    key={d.guid}
                    className="flex cursor-pointer items-center gap-2 rounded-sm px-1 py-0.5 text-sm hover:bg-muted/50"
                  >
                    <input
                      type="checkbox"
                      checked={selectedTexts.has(d.guid)}
                      disabled={locked}
                      onChange={(e) =>
                        setSelectedTexts((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) next.add(d.guid);
                          else next.delete(d.guid);
                          return next;
                        })
                      }
                    />
                    <span className="flex-1 truncate">{d.name}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {t('{n, plural, one {# sentence} other {# sentences}}', {
                        n: d.sentences.length,
                      })}{' '}
                      · {t('{n, plural, one {# word} other {# words}}', { n: d.words.length })}
                    </span>
                  </label>
                ))}
              </div>
            </div>

            {parsed.analysisWssAvailable.length > 1 && (
              <div className="rounded-lg border bg-card p-4">
                <p className="mb-1 font-medium">{t('Analysis languages')}</p>
                <p className="mb-3 text-sm text-muted-foreground">
                  {t(
                    'Glosses and translations exist in these languages. Each selected one gets its own annotation fields.',
                  )}
                </p>
                <div className="flex flex-wrap gap-4">
                  {parsed.analysisWssAvailable.map((ws) => (
                    <label key={ws} className="flex cursor-pointer items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={selectedWss.has(ws)}
                        disabled={locked}
                        onChange={(e) =>
                          setSelectedWss((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(ws);
                            else next.delete(ws);
                            return next;
                          })
                        }
                      />
                      <code className="text-xs">{ws}</code>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {(ir.posWss?.length ?? 0) > 1 && (
              <div className="rounded-lg border bg-card p-4">
                <p className="mb-1 font-medium">{t('Part-of-speech language')}</p>
                <p className="mb-3 text-sm text-muted-foreground">
                  {t(
                    'Categories are named in these languages. Words, morphemes and entries take the name in the one selected.',
                  )}
                </p>
                <div className="flex flex-wrap gap-4">
                  {ir.posWss.map((ws) => (
                    <label key={ws} className="flex cursor-pointer items-center gap-2 text-sm">
                      <input
                        type="radio"
                        name="posWs"
                        checked={posWs === ws}
                        disabled={locked}
                        onChange={() => setPosWs(ws)}
                      />
                      <code className="text-xs">{ws}</code>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {ir.lexiconFields.length > 0 && (
              <div className="rounded-lg border bg-card p-4">
                <p className="mb-1 font-medium">{t('Lexicon fields')}</p>
                <p className="mb-3 text-sm text-muted-foreground">
                  {t(
                    'Form, gloss, part of speech, definition, morph type, examples and custom fields that hold text, a date or a number are always imported. These other FLEx fields carry values too, and each becomes a field on the lexicon entries. Untick any you do not want.',
                  )}
                </p>
                <div className="flex flex-col gap-2">
                  {ir.lexiconFields.map((f) => {
                    const where = [
                      f.entries > 0 &&
                        t('{n, plural, one {# entry} other {# entries}}', { n: f.entries }),
                      f.senses > 0 &&
                        t('{n, plural, one {# sense} other {# senses}}', { n: f.senses }),
                    ]
                      .filter(Boolean)
                      .join(', ');
                    return (
                      <label
                        key={f.name}
                        className="flex cursor-pointer items-center gap-2 text-sm"
                      >
                        <input
                          type="checkbox"
                          checked={selectedLexFields.has(f.name)}
                          disabled={locked}
                          onChange={(e) =>
                            setSelectedLexFields((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(f.name);
                              else next.delete(f.name);
                              return next;
                            })
                          }
                        />
                        <span>{fieldDisplayName(f.name)}</span>
                        <span className="text-xs text-muted-foreground">
                          {where} · <code>{f.wss.join(', ')}</code>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {liveConfig.orthographies.length > 0 && (
              <div className="rounded-lg border bg-card p-4">
                <p className="mb-1 font-medium">{t('Orthographies')}</p>
                <p className="mb-3 text-sm text-muted-foreground">
                  {t(
                    'The baseline text is in {ws}. Other writing systems on words become orthographies.',
                    { ws: build.baselineWs },
                  )}
                </p>
                <div className="flex flex-col gap-2">
                  {liveConfig.orthographies.map((o) => (
                    <div key={o.ws} className="flex items-center gap-3">
                      <code className="w-56 shrink-0 truncate text-xs text-muted-foreground">
                        {o.ws}
                      </code>
                      <Input
                        value={orthoNames[o.ws] ?? o.ws}
                        onChange={(e) =>
                          setOrthoNames((prev) => ({ ...prev, [o.ws]: e.target.value }))
                        }
                        aria-label={o.ws}
                        aria-invalid={sameOrthoName.has(o.ws) || undefined}
                        disabled={locked}
                      />
                    </div>
                  ))}
                  {sameOrthoName.size > 0 && (
                    <p className="text-sm text-destructive">
                      {t('An orthography with this name already exists')}
                    </p>
                  )}
                </div>
              </div>
            )}

            <div className="rounded-lg border bg-card p-4">
              <p className="mb-2 font-medium">{t('Annotation fields')}</p>
              <div className="flex flex-wrap gap-2">
                {liveConfig.fields.map((f) => (
                  <Badge key={`${f.scope}:${f.name}`} className={scopeBadgeClass(f.scope)}>
                    {t(
                      '{name} · {scope, select, Sentence {Sentence} Word {Word} Morpheme {Morpheme} other {{scope}}}',
                      { name: f.name, scope: f.scope },
                    )}
                  </Badge>
                ))}
              </div>
            </div>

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

            {stage === 'review' && (
              <div className="flex items-center justify-end gap-2">
                <Button
                  variant="outline"
                  onClick={() => {
                    setParsed(null);
                    setStage('pick');
                  }}
                  disabled={!!unfinished || readying}
                >
                  {t('Choose another file')}
                </Button>
                {!unfinished && (
                  <Button
                    onClick={startImport}
                    disabled={
                      !projectName.trim() ||
                      selectedTexts.size === 0 ||
                      !lexiconChoiceValid ||
                      mainWsMissing ||
                      sameOrthoName.size > 0 ||
                      readying
                    }
                  >
                    <FileUp className="h-4 w-4" />{' '}
                    {t('Import {n, plural, one {# text} other {# texts}}', {
                      n: selectedTexts.size,
                    })}
                  </Button>
                )}
              </div>
            )}

            {stage === 'done' && finishPending && <FinishPending onRetry={retryFinish} />}

            {stage === 'done' && <ImportFailures failures={results?.failures} />}

            {stage === 'done' && (
              <Notice tone="success" className="p-4">
                <p className="font-medium">{t('Import complete')}</p>
                <p className="mt-1">{t('{n, number} imported.', { n: results?.imported ?? 0 })}</p>
                {results?.warnings?.length > 0 && (
                  <ul className="mt-2 list-disc ps-5">
                    {results.warnings.map((w, i) => (
                      <li key={i}>{tm(w)}</li>
                    ))}
                  </ul>
                )}
                {!finishPending && (
                  <Button className="mt-3" asChild>
                    <Link to={`/projects/${projectIdRef.current}`}>{t('Open project')}</Link>
                  </Button>
                )}
              </Notice>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

// The main writing system of texts whose paragraphs are in several, each with
// what choosing it gives (mainWsChoices). Import waits for the choice.
export const MainWritingSystem = ({ choices, value, onChange, flextext, disabled }) => (
  <div
    className="rounded-lg border bg-card p-4"
    role="radiogroup"
    aria-labelledby="flex-main-ws"
    data-testid="flex-main-ws"
  >
    <p id="flex-main-ws" className="mb-1 font-medium">
      {t('Main writing system')}
    </p>
    <p className="mb-3 text-sm text-muted-foreground">
      {flextext
        ? t(
            'Paragraphs are in {n} writing systems. Words are read in the main one where they are spelled in it, and their other spellings become orthographies.',
            { n: choices.length },
          )
        : t(
            'Paragraphs are in {n} writing systems and stay as written. Headwords, morphemes and text names are read in the main one, and other spellings of words become orthographies.',
            { n: choices.length },
          )}
    </p>
    <div className="flex flex-col gap-3">
      {choices.map(({ ws, paragraphs, sentence, headword }) => (
        <label key={ws} className="flex cursor-pointer items-start gap-2 text-sm">
          <input
            type="radio"
            name="flex-main-ws"
            className="mt-0.5"
            aria-label={ws}
            checked={value === ws}
            disabled={disabled}
            onChange={() => onChange(ws)}
          />
          <span className="min-w-0 flex-1">
            <code className="text-xs">{ws}</code>{' '}
            <span className="text-muted-foreground">
              · {t('{n, plural, one {# paragraph} other {# paragraphs}}', { n: paragraphs })}
            </span>
            <span className="mt-0.5 block text-muted-foreground">
              {tx('Sentence: <v>{sentence}</v>', {
                sentence,
                v: (c) => (
                  <bdi className="line-clamp-2 text-foreground" title={sentence}>
                    {c}
                  </bdi>
                ),
              })}
            </span>
            {headword != null && (
              <span className="block text-muted-foreground">
                {tx('Headword: <v>{headword}</v>', {
                  headword,
                  v: (c) => <bdi className="text-foreground">{c}</bdi>,
                })}
              </span>
            )}
          </span>
        </label>
      ))}
    </div>
    {value == null && (
      <p className="mt-3 text-sm text-muted-foreground">{t('Choose one to import.')}</p>
    )}
  </div>
);

// What a backup's reader counts and does not read (`unread` of parseFwdata).
const UNREAD_LABELS = {
  allomorphs: msg('Allomorphs'),
  semanticDomains: msg('Semantic domains of senses'),
  senseStatus: msg('Status of senses'),
  pronunciations: msg('Pronunciations'),
  etymologies: msg('Etymologies'),
  reversals: msg('Reversal entries'),
  pictures: msg('Pictures'),
  lexicalRelations: msg('Lexical relations'),
  charts: msg('Constituent charts'),
  mediaFiles: msg('Media files'),
};

// What the files hold that the import does not take: what their reader counts
// (`unread`, a .flextext's with its labels), the custom fields of a backup
// that hold a list choice or paragraphs (`customFieldsLeftOut`), and the words' spellings that are
// neither in the text nor an orthography (build.spellingsLeftOut).
export const NotImported = ({ unread, customFields = [], spellings }) => {
  const items = [
    ...(Array.isArray(unread)
      ? unread
      : Object.entries(unread)
          .filter(([id, count]) => count > 0 && id !== 'customFields')
          .map(([id, count]) => ({ label: t(UNREAD_LABELS[id]), count }))),
    ...customFields.map(({ name, count }) => ({
      label: t('Custom field “{name}”', { name }),
      count,
    })),
    ...spellings.map(({ ws, count }) => ({ label: t('Word spellings in {ws}', { ws }), count })),
  ];
  if (!items.length) return null;
  return (
    <p className="mt-2 text-sm text-muted-foreground">
      {t('Not imported: {items}.', {
        items: items
          .map((u) => t('{label} ({n, number})', { label: u.label, n: u.count }))
          .join(', '),
      })}
    </p>
  );
};

// The chosen texts FLEx timed against a recording, and which of those have one.
export const RecordingsSummary = ({
  recordings,
  locked,
  readying = false,
  decoding = null,
  onAdd,
  onRemove,
}) => {
  const { wanted, byFile, missing, tooLarge, unmatched, maxBytes } = recordings;
  const have = wanted.filter((d) => byFile.has(d.guid)).length;
  const overlapping = wanted.reduce((n, d) => n + (d.timeWarnings?.length ?? 0), 0);
  const elsewhere = wanted.flatMap((d) => d.otherRecording ?? []);
  const elsewhereNames = [...new Set(elsewhere.map((o) => o.mediaName))];
  return (
    <div className="mt-3 rounded-md border p-3 text-sm" data-testid="flex-recordings">
      <p className="font-medium">
        {wanted.length > 0
          ? t(
              'Recordings: {have} of {n, plural, one {# text} other {# texts}} with sentence times',
              { have, n: wanted.length },
            )
          : t('Recordings')}
      </p>
      {missing.length > 0 && (
        <p className="mt-1 text-muted-foreground">
          {t('Not chosen: {names}. These texts are imported with their times and no recording.', {
            names: missing.join(', '),
          })}
        </p>
      )}
      {tooLarge.length > 0 && (
        <p className="mt-1 text-destructive">
          {t(
            'Over the {size} limit: {names}. These texts are imported with their times and no recording.',
            { size: formatBytes(maxBytes), names: tooLarge.map((f) => f.name).join(', ') },
          )}
        </p>
      )}
      {elsewhere.length > 0 && (
        <p className="mt-1 text-muted-foreground">
          {t(
            '{n, plural, one {# sentence timed against a second recording ({names}) is left untimed.} other {# sentences timed against a second recording ({names}) are left untimed.}}',
            { n: elsewhere.length, names: elsewhereNames.join(', ') },
          )}
        </p>
      )}
      {overlapping > 0 && (
        <p className="mt-1 text-muted-foreground">
          {t(
            '{n, plural, one {# sentence overlaps an earlier one in time and is left untimed.} other {# sentences overlap an earlier one in time and are left untimed.}}',
            { n: overlapping },
          )}
        </p>
      )}
      {unmatched.length > 0 && (
        <p className="mt-1 text-muted-foreground">
          {tx('No text uses: {files}.', {
            files: unmatched.map((f, i) => (
              <span key={`${i}:${f.name}`}>
                {i > 0 && ', '}
                {f.name}
                {!locked && onRemove && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="ml-0.5 h-5 w-5 align-middle"
                    aria-label={t('Remove {name}', { name: f.name })}
                    onClick={() => onRemove(f)}
                  >
                    <X className="h-3.5 w-3.5" />
                  </Button>
                )}
              </span>
            )),
          })}
        </p>
      )}
      {decoding && (
        <p className="mt-1 text-muted-foreground" aria-live="polite">
          {t('Converting {name} to PCM WAV.', { name: decoding })}
        </p>
      )}
      {!locked && (missing.length > 0 || tooLarge.length > 0) && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-2"
          disabled={readying}
          onClick={onAdd}
        >
          {t('Add recordings')}
        </Button>
      )}
    </div>
  );
};
