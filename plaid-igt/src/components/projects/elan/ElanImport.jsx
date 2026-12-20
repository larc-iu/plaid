// The ELAN, TextGrid and subtitle import: the files, then one screen. On the
// left In ELAN, one table of every tier name of all the files (ElanTiers)
// over one file drawn as ELAN shows it (ElanDrawing), and under it In
// Plaid, the same stretch as Plaid will show it. On the right the chat with
// the assistant, if any, then the Import card. Every number on the screen
// and every document Import writes come from the same outcomes
// (import/elan/outcomes.js, useElanImport).

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Loader2, RefreshCw, Square } from 'lucide-react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useConfirm } from '@ui/components/shared/ConfirmProvider.jsx';
import { Button } from '@ui/components/ui/button';
import { cn } from '@ui/lib/utils';
import { TYPE } from '@ui/lib/typeScale.js';
import { t } from '@ui/lib/i18n.js';
import { BECOMES, fieldOf, tierName } from '@/import/elan/settings';
import { namedFiles } from '@/import/elan/counts';
import { openingOf, sentencesOf, stretchOf } from '@/import/elan/stretch';
import { importChanges } from '@/import/elan/changes';
import { existingFields } from '../../../domain/fieldInventory';
import { getIgnoredTokensConfig } from '@/utils/tokenizationUtils';
import { notifyError, humanizeError } from '@/utils/feedback';
import { useServerLimits } from '@/hooks/useServerLimits';
import { FileDropZone } from '../ImportPanels.jsx';
import { ElanFiles } from './ElanFiles.jsx';
import { ElanPlaidPreview, PlaidHeading } from './ElanPlaidPreview.jsx';
import { ElanTiers } from './ElanTiers.jsx';
import { ElanDrawing } from './ElanDrawing.jsx';
import { UnreadFiles } from './UnreadFiles.jsx';
import { useElanImport } from './useElanImport';
import { AssistantChat, AssistantChoice, TurnLine } from './ElanAssistant.jsx';
import { ChangesOnImport } from './ElanChanges.jsx';
import { useElanAssistant } from './useElanAssistant.js';
import { useElanAdditionRun } from './useElanAdditionRun';
import { useImportVocabulary } from './useImportVocabulary';
import { entryFieldNames, glossFieldOf } from '@/import/analysisVocabulary';
import { AdditionStatus } from './ElanAdditionRun.jsx';
import { ElanDone } from './ElanCleanup.jsx';
import { useMediaDurations } from './useMediaDurations';
import { useMediaSampleRates } from './useMediaSampleRates';
import { useRecordingConversion } from './useRecordingConversion';
import { elanCounts } from '@/import/elan/preview.js';

const CARD = 'rounded-lg border bg-card p-4';

/** The project's fields, read once: the names a field's box offers. */
const setupOf = (project) => {
  const fields = existingFields(project);
  return {
    fields: Object.fromEntries(
      Object.entries(fields).map(([scope, list]) => [scope, list.map((f) => f.name)]),
    ),
    entryFields: entryFieldNames(project),
    glossField: glossFieldOf(project),
  };
};

// The file's annotation `id` and its times, or null.
const annotationOf = (file, id) => {
  for (const tier of file.tiers) {
    const a = tier.annotations.find((x) => x.id === id);
    if (a) return a;
  }
  return null;
};

/**
 * The import of annotation files into `project`, which it was read as.
 * `client` is the run's own client, `onProject` given the project as a run
 * left it.
 */
export const ElanImport = ({ client, project, onProject, newProject = false }) => {
  const projectId = project.id;
  const projectHref = `/projects/${projectId}`;
  const fileInputRef = useRef(null);
  const tableRef = useRef(null);
  const stopRef = useRef(null);
  const [reading, setReading] = useState(false);
  // The files of the last choice not read, `[{name, why}]`, until the next.
  const [unread, setUnread] = useState([]);
  const [mixQuality, setMixQuality] = useState('full');
  // The step is in the address (`?step=table`), so the browser's Back from
  // the table goes to the Files step with the files still there. The table
  // needs files: an address naming it with none is the Files step.
  const [searchParams, setSearchParams] = useSearchParams();
  const asked = searchParams.get('step') === 'table' ? 'table' : 'files';
  const setAt = (step) =>
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (step === 'table') next.set('step', 'table');
      else next.delete('step');
      return next;
    });
  const [options] = useState(() => setupOf(project));

  const tbl = useElanImport({ options, ignoredTokens: getIgnoredTokensConfig(project) });
  const at = asked === 'table' && tbl.files.length ? 'table' : 'files';
  const startedOver = asked === 'table' && !tbl.files.length;
  const latest = useRef(tbl);
  latest.current = tbl;
  const helper = useElanAssistant({
    client,
    projectId,
    state: () => latest.current,
    apply: tbl.replace,
    options,
  });
  const limits = useServerLimits();
  const conversion = useRecordingConversion(tbl.setMediaFiles);
  const durations = useMediaDurations(tbl.mediaFiles);
  const sampleRates = useMediaSampleRates(tbl.mediaFiles);
  // The fields a gloss and an entry field fill, by the settings.
  const glosses = [...tbl.settings].some(([, s]) => s.becomes === BECOMES.GLOSSES)
    ? [fieldOf({ becomes: BECOMES.GLOSSES }, '', options)]
    : [];
  const entries = [
    ...new Set(
      [...tbl.settings]
        .filter(([, s]) => s.becomes === BECOMES.ENTRY)
        .map(([name, s]) => fieldOf(s, name, options)),
    ),
  ];
  const vocab = useImportVocabulary({
    client,
    project,
    build: tbl.build,
    glossFields: glosses,
    entryFields: entries,
  });
  // Create vocabulary, ticked until the person says otherwise.
  const [makeVocab, setMakeVocab] = useState(true);
  const vocabulary =
    makeVocab && glosses.length && vocab.counts && vocab.counts.entries + vocab.counts.links > 0
      ? { glossFields: glosses, entryFields: entries }
      : null;
  const run = useElanAdditionRun({ client, projectId, project, onProject, limits });
  // One state for the table and the chat: off while a turn is out or the
  // import runs (B-H2).
  const frozen = helper.working;
  const editable = run.status === 'idle' && !frozen;
  const location = useLocation();
  const navigate = useNavigate();
  const confirm = useConfirm();

  // The file drawn, its sentence, and a value Show one points at.
  const [view, setView] = useState({ file: null, index: null, mark: null });
  const file = tbl.files.find((f) => f.fileName === view.file) ?? tbl.files[0] ?? null;
  const fileName = file?.fileName ?? null;
  const { setPreviewFile } = tbl;
  useEffect(() => setPreviewFile(fileName), [fileName, setPreviewFile]);
  // The file's sentences: its tiers set to Sentences, else its top tiers.
  const sentenceTiers = file
    ? file.tiers
        .filter((x) => tbl.settings.get(tierName(x).name)?.becomes === BECOMES.SENTENCES)
        .map((x) => x.id)
    : [];
  const shownTiers = sentenceTiers.length
    ? sentenceTiers
    : (file?.tiers.filter((x) => !x.parentRef).map((x) => x.id) ?? []);
  const sentenceKey = shownTiers.join('\u0000');
  const sentences = useMemo(
    () => (file ? sentencesOf(file, shownTiers) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [file, sentenceKey],
  );
  const opening = useMemo(() => (file ? openingOf(file, sentences) : 0), [file, sentences]);
  const index = Math.min(view.index ?? opening, Math.max(0, sentences.length - 1));
  const sentence = sentences[index] ?? null;
  const mark = view.mark;
  const stretch = useMemo(() => {
    if (!file || !sentence) return null;
    const a = mark ? annotationOf(file, mark) : null;
    const wide =
      a?.beginMs != null && sentence.begin != null && sentence.end != null
        ? {
            ...sentence,
            begin: Math.min(sentence.begin, a.beginMs),
            end: Math.max(sentence.end, a.endMs),
          }
        : sentence;
    const s = stretchOf(file, wide);
    if (!mark) return s;
    const tiers = {};
    for (const [id, list] of Object.entries(s.tiers))
      tiers[id] = list.map((x) => (x.id === mark ? { ...x, marked: true } : x));
    return { ...s, tiers };
  }, [file, sentence, mark]);
  const fileOutcomes = useMemo(
    () => new Map((tbl.preview?.outcomes ?? []).map((o) => [o.ann, o])),
    [tbl.preview],
  );

  // Show one: the file and stretch of an outcome, the value marked.
  const showOutcome = (o) => {
    const f = tbl.files.find((x) => x.fileName === o.file);
    if (!f) return;
    const tiers = f.tiers
      .filter((x) => tbl.settings.get(tierName(x).name)?.becomes === BECOMES.SENTENCES)
      .map((x) => x.id);
    const list = sentencesOf(
      f,
      tiers.length ? tiers : f.tiers.filter((x) => !x.parentRef).map((x) => x.id),
    );
    let i = list.findIndex((s) =>
      (stretchOf(f, s).tiers[o.tier] ?? []).some((x) => x.id === o.ann),
    );
    if (i < 0) {
      const a = annotationOf(f, o.ann);
      i = 0;
      list.forEach((s, k) => {
        if (a?.beginMs != null && s.begin != null && s.begin <= a.beginMs) i = k;
      });
    }
    setView({ file: o.file, index: i, mark: o.ann });
  };

  const doc = tbl.preview?.documents[0] ?? null;
  const docIndex =
    doc && sentence ? doc.sentences.findIndex((s) => s.annotation === sentence.id) : -1;
  const [plaidOpen, setPlaidOpen] = useState(true);
  const docFields = doc
    ? [
        ...new Set(
          [...tbl.settings]
            .filter(([, s]) => s.becomes === BECOMES.ON_DOCUMENT)
            .map(([name, s]) => fieldOf(s, name)),
        ),
      ]
        .filter((name) => doc.metadata?.[name] != null)
        .map((name) => [name, doc.metadata[name]])
    : [];
  const notChosenHere = file
    ? [...new Set(file.tiers.map((x) => tierName(x).name))].filter((n) => !tbl.settings.has(n))
    : [];

  // While the assistant first reads, its Stop has the focus.
  useEffect(() => {
    if (at === 'table' && helper.firstRead) stopRef.current?.focus();
  }, [at, helper.firstRead]);
  // A row not chosen once chosen hands the focus to the next row not chosen
  // below it, so the few picks of a batch go one after another.
  const chosenFrom = useRef(null);
  const onSet = (name, value) => {
    if (!tbl.settings.has(name)) chosenFrom.current = name;
    tbl.setName(name, value);
  };
  useEffect(() => {
    const name = chosenFrom.current;
    if (!name) return;
    chosenFrom.current = null;
    const els = [...(tableRef.current?.querySelectorAll('[data-row-key]') ?? [])];
    const i = els.findIndex((el) => el.dataset.rowKey === name);
    if (i < 0) return;
    els
      .slice(i + 1)
      .map((el) => el.querySelector('select[data-becomes]'))
      .find((sel) => sel && !sel.disabled && sel.value === '')
      ?.focus();
  }, [tbl.settings]);
  const toFirstUnchosen = () =>
    tableRef.current?.querySelector('[data-unchosen] select[data-becomes]')?.focus();

  // Where a step's change took away the control that had the focus, it goes
  // to the step's next control, never to the page.
  useEffect(() => {
    const lost = !document.activeElement || document.activeElement === document.body;
    if (!lost) return;
    const target =
      run.status === 'done'
        ? document.querySelector('[data-open-project]')
        : run.running
          ? document.querySelector('[data-import-stop]')
          : at === 'files'
            ? document.getElementById('elan-files-heading')
            : null;
    target?.focus({ preventScroll: true });
  }, [at, tbl.files.length, run.running, run.status]);

  const handleFiles = async (picked) => {
    if (!picked || picked.length === 0) return;
    const kept = [...picked];
    setUnread([]);
    if (startedOver) setAt('files');
    setReading(true);
    try {
      setUnread(await tbl.readFiles(kept));
    } catch (e) {
      console.error('ELAN read failed:', e);
      notifyError(humanizeError(e), t('Failed to read the files'));
    } finally {
      setReading(false);
    }
  };

  // Files chosen and not imported: a reload, a closed tab or a link that
  // leaves the import asks first.
  const unsaved = !!tbl.files.length && !run.running && run.status !== 'done';
  useEffect(() => {
    if (!unsaved) return undefined;
    const ask = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [unsaved]);
  const importPath = useRef(location.pathname);
  importPath.current = location.pathname;
  useEffect(() => {
    if (!unsaved) return undefined;
    const route = (u) => (u.hash ? u.hash.slice(1) : u.pathname).replace(/\?.*$/, '');
    const onClick = (e) => {
      if (e.defaultPrevented || e.button !== 0) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = e.target?.closest?.('a[href]');
      if (!anchor || anchor.getAttribute('role') === 'tab' || anchor.hasAttribute('download')) {
        return;
      }
      const target = anchor.getAttribute('target');
      if (target && target !== '_self') return;
      const url = new URL(anchor.href, window.location.href);
      const here = new URL(window.location.href);
      if (url.origin !== here.origin || route(url) === importPath.current) return;
      e.preventDefault();
      e.stopPropagation();
      confirm({
        title: t('Leave import?'),
        description: t('The files chosen and the settings made here are lost.'),
        confirmLabel: t('Leave'),
        destructive: true,
      }).then((ok) => ok && navigate(url.hash.slice(1) || '/'));
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [unsaved, confirm, navigate]);

  // Import waits for the recordings to convert (B-H6).
  const converting = !!conversion.converting || !!tbl.decoding;
  // Files given but no build: a breach of the outcomes' invariant.
  const broken = !!tbl.files.length && !tbl.build && !tbl.building;
  const canRun =
    editable &&
    !!tbl.build &&
    !tbl.building &&
    !tbl.unchosen.length &&
    !tbl.withoutSentences.length &&
    !converting &&
    !vocab.reading;
  const changes = useMemo(() => importChanges(tbl.build), [tbl.build]);

  // The changes on import as the Import card says them, said again when the
  // import is done.
  const [importedChanges, setImportedChanges] = useState(null);
  const startImport = () => {
    setImportedChanges(changes);
    run.start({
      build: tbl.build,
      mixQuality,
      proposeServiceDefaults: newProject,
      vocabulary,
      // The whole input of the build, which a retry compares (B-H1).
      mapping: {
        files: tbl.files.map((f) => f.fileName),
        settings: [...tbl.settings],
        recordMediaName: tbl.recordMediaName,
        keepProperties: tbl.keepProperties,
        media: tbl.mediaFiles.map((f) => [f.name, f.size]),
        mixQuality,
        vocabulary,
      },
    });
  };

  const goOn = () => {
    if (!tbl.files.length || reading) return;
    setView({ file: null, index: null, mark: null });
    setAt('table');
    helper.start();
  };

  if (run.status === 'done' && run.results) {
    return (
      <ElanDone
        run={run}
        projectHref={projectHref}
        client={client}
        projectId={projectId}
        noticed={helper.noticed.length ? [{ files: null, noticed: helper.noticed }] : []}
        changes={importedChanges}
      />
    );
  }

  const fileInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept=".eaf,.textgrid,.srt,.vtt,audio/*,video/*"
      multiple
      className="hidden"
      onChange={(e) => {
        handleFiles(e.target.files);
        e.target.value = '';
      }}
    />
  );

  if (at === 'files') {
    return (
      <form
        className={cn(CARD, 'max-w-4xl p-5')}
        onSubmit={(e) => {
          e.preventDefault();
          goOn();
        }}
      >
        {fileInput}
        <h2 id="elan-files-heading" tabIndex={-1} className={cn(TYPE.section, 'mb-3 outline-none')}>
          {t('Files')}
        </h2>
        <div className="flex flex-col gap-3">
          <UnreadFiles files={unread} />
          {startedOver && (
            <p className="text-sm text-muted-foreground">
              {t('No files chosen. A reload or a new tab starts the import over.')}
            </p>
          )}
          {tbl.files.length ? (
            <ElanFiles
              plain
              files={tbl.files}
              mediaFiles={tbl.mediaFiles}
              media={tbl.media}
              durations={durations}
              sampleRates={sampleRates}
              mixQuality={mixQuality}
              onMixQuality={setMixQuality}
              maxBytes={limits?.mediaFileBytes ?? null}
              editable={editable}
              converting={conversion.converting}
              documents={tbl.build?.documents ?? null}
              onAddFiles={() => fileInputRef.current?.click()}
              onRemoveEaf={tbl.removeEaf}
              onRemoveMedia={tbl.removeMedia}
              onConvert={conversion.convertRecordings}
              onStopConverting={conversion.stopConverting}
              recordMediaName={tbl.recordMediaName}
              onRecordMediaName={tbl.setRecordMediaName}
              keepProperties={tbl.keepProperties}
              onKeepProperties={tbl.setKeepProperties}
            />
          ) : (
            <FileDropZone
              onFiles={handleFiles}
              hint={t(
                'Drop all your annotation files (.eaf, .TextGrid, .srt, .vtt) and their recordings here.',
              )}
              onChoose={() => fileInputRef.current?.click()}
              chooseLabel={t('Choose files')}
            />
          )}
          {(reading || tbl.decoding) && (
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {tbl.decoding
                ? t('Converting {name} to PCM WAV.', { name: tbl.decoding })
                : t('Reading files…')}
            </p>
          )}
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-2">
          <span className="flex-1" />
          <AssistantChoice helper={helper} disabled={!editable} />
          <Button type="submit" disabled={!tbl.files.length || reading}>
            {t('Next')}
          </Button>
        </div>
      </form>
    );
  }

  // The assistant's first read: a waiting view alone, until it ends.
  if (helper.firstRead) {
    return (
      <section
        className={cn(CARD, 'flex max-w-xl flex-col gap-3 p-5')}
        aria-label={t('Assistant')}
        aria-busy="true"
      >
        <h2 className={TYPE.card}>
          {t('Reading {n, plural, one {# file} other {# files}}', { n: tbl.files.length })}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t(
            'The assistant is inspecting your files and choosing a place in Plaid for each tier. You will review its choices next.',
          )}
        </p>
        <TurnLine helper={helper} />
        <div>
          <Button
            ref={stopRef}
            type="button"
            variant="outline"
            data-assistant-stop
            onClick={helper.stop}
          >
            <Square className="h-3.5 w-3.5" /> {t('Stop')}
          </Button>
        </div>
      </section>
    );
  }

  const hasGloss = glosses.length > 0;
  return (
    // Left, In ELAN over In Plaid. Right, the chat and the Import card. One
    // column below lg.
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)]">
      {fileInput}
      <div className="flex min-w-0 flex-col gap-4">
        <fieldset disabled={!editable} className="contents">
          <section
            ref={tableRef}
            tabIndex={-1}
            className={cn(CARD, 'flex flex-col gap-3 outline-none')}
            aria-label={t('In ELAN')}
          >
            <p className="text-xs text-muted-foreground">
              {t(
                '{n, plural, one {One row for each tier name. A setting holds in the file, which is drawn below.} other {One row for each tier name. A setting holds in all # files. One file at a time is drawn below.}}',
                { n: tbl.files.length },
              )}
            </p>
            <ElanTiers
              summary={tbl.summary}
              settings={tbl.settings}
              chosen={tbl.chosen}
              by={tbl.by}
              counts={tbl.counts}
              total={tbl.files.length}
              options={options}
              disabled={!editable}
              busy={tbl.building}
              onSet={onSet}
              onShow={showOutcome}
            />
            {tbl.unchosen.length > 0 && (
              <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
                <span>
                  {t('{n, plural, one {# tier to choose.} other {# tiers to choose.}}', {
                    n: tbl.unchosen.length,
                  })}
                </span>
                <button
                  type="button"
                  className="underline underline-offset-2 hover:text-foreground disabled:no-underline disabled:opacity-60"
                  disabled={!editable || !tbl.hasSentences}
                  onClick={tbl.leaveOutRest}
                >
                  {t('Leave out the rest')}
                </button>
                {editable && !tbl.hasSentences && (
                  <span>
                    {t('Each tier left may be the sentences: set one to Sentences first.')}
                  </span>
                )}
              </p>
            )}
            <ElanDrawing
              files={tbl.files}
              file={file}
              sentences={sentences}
              index={index}
              stretch={stretch}
              outcomes={fileOutcomes}
              settings={tbl.settings}
              onFile={(name) => setView({ file: name, index: null, mark: null })}
              onIndex={(i) => setView({ file: fileName, index: i, mark: null })}
            />
          </section>
        </fieldset>
        <section className={CARD}>
          <div className={cn('flex min-w-0 items-center gap-2', plaidOpen && 'mb-2')}>
            <button
              type="button"
              aria-expanded={plaidOpen}
              aria-label={plaidOpen ? t('Fold In Plaid') : t('Unfold In Plaid')}
              className="shrink-0 rounded text-muted-foreground hover:text-foreground"
              onClick={() => setPlaidOpen((o) => !o)}
            >
              {plaidOpen ? (
                <ChevronDown className="h-4 w-4" aria-hidden />
              ) : (
                <ChevronRight className="h-4 w-4" aria-hidden />
              )}
            </button>
            <PlaidHeading />
            {fileName && (
              <span className="min-w-0 truncate text-xs text-muted-foreground" title={fileName}>
                {fileName}
              </span>
            )}
          </div>
          {plaidOpen && (
            <ElanPlaidPreview
              doc={doc}
              index={docIndex}
              lit={null}
              notChosen={notChosenHere}
              docFields={docFields}
            />
          )}
        </section>
      </div>
      <aside className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-[4.5rem] lg:self-start">
        {helper.service && (
          <section className={CARD}>
            <AssistantChat helper={helper} disabled={run.status !== 'idle'} />
          </section>
        )}
        <fieldset disabled={frozen} className="contents">
          <section className={CARD} aria-labelledby="import-card">
            <h2 id="import-card" className={TYPE.card}>
              {t('Import')}
            </h2>
            <p className="text-sm text-muted-foreground" aria-busy={tbl.building || undefined}>
              {tbl.building && (
                <span className="me-1.5 inline-flex items-center gap-1" data-building>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  {t('Working out the import')}
                </span>
              )}
              <span className={cn(tbl.building && 'opacity-50')}>{elanCounts(tbl.build)}</span>
            </p>
            {tbl.unchosen.length > 0 && (
              <p className="mt-2 text-sm">
                <button
                  type="button"
                  className="underline underline-offset-2 hover:text-foreground"
                  onClick={toFirstUnchosen}
                >
                  {t('{n, plural, one {# tier to choose} other {# tiers to choose}}', {
                    n: tbl.unchosen.length,
                  })}
                </button>
              </p>
            )}
            {tbl.withoutSentences.length > 0 && (
              <p className="mt-2 text-sm" data-without-sentences>
                {t(
                  '{n, plural, one {No tier set to Sentences in {files}.} other {No tier set to Sentences in # files: {files}.}}',
                  { n: tbl.withoutSentences.length, files: namedFiles(tbl.withoutSentences) },
                )}
              </p>
            )}
            {broken && (
              <p className="mt-2 text-sm text-destructive">
                {t('The import cannot be worked out for these files. Nothing can be imported.')}
              </p>
            )}
            <ChangesOnImport changes={changes} className="mt-3" />
            <label className="mt-4 flex flex-wrap items-baseline gap-x-2 text-sm">
              <input
                type="checkbox"
                className="relative top-0.5 accent-primary"
                checked={hasGloss && makeVocab}
                disabled={!editable || !hasGloss}
                onChange={(e) => setMakeVocab(e.target.checked)}
              />
              <span className="font-medium">
                {vocab.target
                  ? t('Add to “{name}”', { name: vocab.target.name })
                  : t('Create vocabulary')}
              </span>
              <span className="text-xs text-muted-foreground">
                {!hasGloss
                  ? t('Needs a tier set to Glosses')
                  : vocab.counts
                    ? vocab.target
                      ? t(
                          '{n, plural, one {# new entry} other {# new entries}}, {m, plural, one {# morpheme linked to an entry already there} other {# morphemes linked to entries already there}}',
                          { n: vocab.counts.entries, m: vocab.counts.links },
                        )
                      : t('{n, plural, one {# entry} other {# entries}}', {
                          n: vocab.counts.entries,
                        })
                    : null}
              </span>
            </label>
            {vocab.failed && (
              <p className="mt-1 text-sm text-destructive">
                {t('Could not read “{name}”. The import makes no entries.', {
                  name: vocab.target.name,
                })}
              </p>
            )}
            {converting && (
              <p className="mt-2 text-sm text-muted-foreground" data-waits-conversion>
                {t('Import waits for the recordings to convert.')}
              </p>
            )}
            <div className="mt-3">
              <AdditionStatus run={run} />
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={!editable}
                onClick={() => setAt('files')}
              >
                {t('Back')}
              </Button>
              <span className="flex-1" />
              {run.running && (
                <Button type="button" variant="outline" data-import-stop onClick={run.stop}>
                  <Square className="h-4 w-4" /> {t('Stop')}
                </Button>
              )}
              <Button type="button" onClick={startImport} disabled={!canRun}>
                {run.runError ? (
                  <>
                    <RefreshCw className="h-4 w-4" /> {t('Retry import')}
                  </>
                ) : (
                  t('Import {n, plural, one {# document} other {# documents}}', {
                    n: tbl.files.length,
                  })
                )}
              </Button>
            </div>
          </section>
        </fieldset>
      </aside>
    </div>
  );
};
