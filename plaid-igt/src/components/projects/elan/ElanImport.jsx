// The ELAN, TextGrid and subtitle import in a project: the files, then the
// screen (ElanScreen.jsx, which the converter's page mounts too) with this
// app's shell around it: the project's fields, the assistant and its chat,
// the recordings, the vocabulary, and the Import card's run. Every number on
// the screen and every document Import writes come from the same outcomes
// (import/elan/outcomes.js, useElanImport).

import { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Square } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAddressParams } from '@ui/hooks/useAddressParams.js';
import { useConfirm } from '@ui/components/shared/ConfirmProvider.jsx';
import { Button } from '@ui/components/ui/button';
import { cn } from '@ui/lib/utils';
import { TYPE } from '@ui/lib/typeScale.js';
import { t } from '@ui/lib/i18n.js';
import { BECOMES, fieldOf, tierKeys, withPresets } from '@/import/elan/settings';
import { existingFields } from '../../../domain/fieldInventory';
import { getIgnoredTokensConfig } from '@/utils/tokenizationUtils';
import { notifyError, humanizeError } from '@/utils/feedback';
import { useServerLimits } from '@/hooks/useServerLimits';
import { FileDropZone, StopButton } from '../ImportPanels.jsx';
import { ElanFiles } from './ElanFiles.jsx';
import { ElanScreen } from './ElanScreen.jsx';
import { CARD, screenSet, useImportChanges, useOnceBuilt } from './screenState.js';
import { UnreadFiles } from './UnreadFiles.jsx';
import { personsKept, readingsOf, useElanImport } from './useElanImport';
import { readyRecordings } from '@/utils/readyRecordings';
import { AssistantChat, AssistantChoice, TurnLine } from './ElanAssistant.jsx';
import { useElanAssistant } from './useElanAssistant.js';
import { useElanAdditionRun } from './useElanAdditionRun';
import { useImportVocabulary } from './useImportVocabulary';
import { VocabularyPreview } from './VocabularyPreview.jsx';
import { entryFieldNames, entryFieldTies, glossFieldOf } from '@/import/analysisVocabulary';
import { AdditionStatus } from './ElanAdditionRun.jsx';
import { ElanDone } from './ElanCleanup.jsx';
import { useMediaDurations } from './useMediaDurations';
import { useMediaSampleRates } from './useMediaSampleRates';
import { useRecordingConversion } from './useRecordingConversion';

/** The route of a URL of the app, which routes by its hash. */
const route = (u) => (u.hash ? u.hash.slice(1) : u.pathname).replace(/\?.*$/, '');

/** Whether structure `st` has a tier with no setting in `settings`. */
const unsetIn = (st, settings) =>
  st.files.some((f) => [...tierKeys(f).values()].some((k) => !settings.has(k)));

/** The project's fields, read once: the names a field's box offers. */
const setupOf = (project) => {
  const fields = existingFields(project);
  return {
    fields: Object.fromEntries(
      Object.entries(fields).map(([scope, list]) => [scope, list.map((f) => f.name)]),
    ),
    entryFields: entryFieldNames(project),
    glossField: glossFieldOf(project),
    entryTies: entryFieldTies(project),
  };
};

/**
 * The import of annotation files into `project`, which it was read as.
 * `client` is the run's own client, `userId` the person, `onProject` given the
 * project as a run left it.
 */
export const ElanImport = ({ client, userId, project, onProject, newProject = false }) => {
  const projectId = project.id;
  const projectHref = `/projects/${projectId}`;
  const fileInputRef = useRef(null);
  const stopRef = useRef(null);
  const [reading, setReading] = useState(false);
  // The files of the last choice not read, `[{name, why}]`, until the next.
  const [unread, setUnread] = useState([]);
  const [mixQuality, setMixQuality] = useState('full');
  // The step is in the address (`?step=table`), so the browser's Back from
  // the table goes to the Files step with the files still there. The table
  // needs files: an address naming it with none is the Files step.
  const [searchParams, setSearchParams] = useAddressParams();
  const asked = searchParams.get('step') === 'table' ? 'table' : 'files';
  const setAt = (step) =>
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (step === 'table') next.set('step', 'table');
      else next.delete('step');
      return next;
    });
  const [options] = useState(() => setupOf(project));

  const tbl = useElanImport({
    options,
    ignoredTokens: getIgnoredTokensConfig(project),
    readRecordings: readyRecordings,
  });
  const startedOver = asked === 'table' && !tbl.files.length;
  const latest = useRef(tbl);
  latest.current = tbl;
  const limits = useServerLimits();
  const run = useElanAdditionRun({ client, projectId, onProject, limits });
  // The browser's Back while the import runs stays on the table, which shows
  // the run and its Stop.
  const at = (run.running || asked === 'table') && tbl.files.length ? 'table' : 'files';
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
        .map(([key, s]) => fieldOf(s, key, options)),
    ),
  ];
  const vocab = useImportVocabulary({
    client,
    project,
    build: tbl.build,
    glossFields: glosses,
    entryFields: entries,
    // A failed run may have changed it, or found it changed: read again, so
    // the card and a retry go by the vocabulary as it is.
    again: run.runError?.cause ?? null,
  });
  // The names a Vocabulary Field's box offers: the chosen vocabulary's.
  const target = vocab.target;
  const shownOptions = useMemo(
    () => ({ ...options, entryFields: entryFieldNames(project, target) }),
    [options, project, target],
  );
  const helper = useElanAssistant({
    client,
    userId,
    projectId,
    state: () => latest.current,
    apply: tbl.replace,
    options: shownOptions,
    past: at === 'table',
    afresh: tbl.afresh,
    idle: run.status === 'idle',
  });
  // Create vocabulary, ticked until the person says otherwise.
  const [makeVocab, setMakeVocab] = useState(true);
  // Its fields as chosen, whether or not the vocabulary could be read.
  const vocabularyOf =
    makeVocab && glosses.length ? { glossFields: glosses, entryFields: entries } : null;
  // The vocabulary as the counts and the list read it, which the run plans
  // from too (M33): one read, one target. None where they count nothing.
  const vocabulary =
    vocabularyOf && !(vocab.counts && vocab.counts.entries + vocab.counts.links === 0)
      ? { ...vocabularyOf, target: vocab.target?.id ?? null }
      : null;
  // One state for the table and the chat: off while a turn is out or the
  // import runs (B-H2).
  const frozen = helper.working;
  const editable = run.status === 'idle' && !frozen;
  const location = useLocation();
  const navigate = useNavigate();
  const confirm = useConfirm();

  // While the assistant first reads, its Stop has the focus.
  useEffect(() => {
    if (at === 'table' && helper.firstRead) stopRef.current?.focus();
  }, [at, helper.firstRead]);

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
            : // The screen: its first tier unassigned, else the tab shown.
              (document.querySelector('[data-unchosen] select[data-becomes]') ??
              document.querySelector('[role="tab"][data-state="active"]'));
    target?.focus({ preventScroll: true });
  }, [at, tbl.files.length, run.running, run.status, helper.firstRead]);

  const handleFiles = async (picked) => {
    // One choice is read at a time: a second would be mixed into the first.
    if (reading || !picked || picked.length === 0) return;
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

  // Files chosen and not imported: a reload, a closed tab, a link or the
  // browser's Back or Forward that leaves the import asks first.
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
  // A run goes on without the page, which leaving it says. A reload while it
  // runs asks by itself (useElanAdditionRun, holdRun).
  const { running } = run;
  const guarded = unsaved || running;
  const importPath = useRef(location.pathname);
  importPath.current = location.pathname;
  // The question closes when the import is gone, such as after a second
  // Back the browser does not let the page hold (Chrome).
  const gone = useRef(null);
  useEffect(() => {
    const ctl = new AbortController();
    gone.current = ctl.signal;
    return () => ctl.abort();
  }, []);
  const leave = () =>
    confirm({
      title: t('Leave import?'),
      description: running
        ? t('The import continues. Its result will not be shown.')
        : t('The files and tier assignments here will be lost.'),
      confirmLabel: t('Leave'),
      destructive: !running,
      signal: gone.current,
    });
  useEffect(() => {
    if (!guarded) return undefined;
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
      leave().then((ok) => ok && navigate(url.hash.slice(1) || '/'));
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guarded, running, confirm, navigate]);
  // The browser's Back or Forward to another page is held before the router
  // hears of it, by the browser's navigation events, which come before the
  // history's (Chrome): Leave makes the same move again, Cancel stays. A move
  // the browser does not let the page hold goes through.
  useEffect(() => {
    const nav = window.navigation;
    if (!guarded || !nav) return undefined;
    let letGo = false;
    const onNavigate = (e) => {
      if (letGo || e.navigationType !== 'traverse' || !e.cancelable) return;
      if (route(new URL(e.destination.url)) === importPath.current) return;
      e.preventDefault();
      const key = e.destination.key;
      leave().then((ok) => {
        if (!ok) return;
        letGo = true;
        nav.traverseTo(key);
      });
    };
    nav.addEventListener('navigate', onNavigate);
    return () => nav.removeEventListener('navigate', onNavigate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guarded, running, confirm]);

  // Import waits for the recordings to convert (B-H6).
  const converting = !!conversion.converting || !!tbl.decoding;
  // Ready but for the build of the last setting, which a press waits for
  // (useOnceBuilt): a box's blur on the press assigns what it held first.
  const canPress =
    editable && screenSet(tbl) && !converting && !reading && !(makeVocab && vocab.reading);
  const canRun = canPress && !tbl.building;
  const changes = useImportChanges(tbl);

  // The changes on import as the Import card says them, said again when the
  // import is done, with the lines of the build they were made from: a line
  // of the run not among those is the run's own, said too.
  const [importedChanges, setImportedChanges] = useState(null);
  const startImport = () => {
    setImportedChanges({
      changes,
      said: [...tbl.build.warnings, ...tbl.build.losses.map((l) => l.text)],
    });
    run.start({
      build: tbl.build,
      mixQuality,
      proposeServiceDefaults: newProject,
      vocabulary,
      vocabularyRead: vocab.read,
      // The whole input of the build, which a retry compares (B-H1): each
      // file by its reading, so a file read again is never skipped.
      mapping: {
        files: readingsOf(tbl.files),
        settings: [...tbl.settings],
        recordMediaName: tbl.recordMediaName,
        keepProperties: tbl.keepProperties,
        media: tbl.mediaFiles.map((f) => [f.name, f.size]),
        mixQuality,
        // Not the vocabulary's target, which a failed run that made the
        // vocabulary changes from none to the one it made, nor whether it
        // could be read, which a lost connection changes.
        vocabulary: vocabularyOf,
      },
    });
  };

  const [pressImport, pressed] = useOnceBuilt(tbl, () => canRun, startImport);

  // On to the screen, which starts afresh where an assistant is asked
  // (useElanAssistant): on the first structure with tiers to choose once the
  // settings kept stay.
  const goOn = () => {
    if (!tbl.files.length || reading) return;
    const asking = !!helper.service;
    const kept = withPresets(tbl.files, personsKept(tbl.files, tbl.chosen, tbl.by, asking).chosen);
    const open = tbl.structures.findIndex((st) => unsetIn(st, kept));
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('step', 'table');
      if (open > 0) next.set('structure', String(open + 1));
      else next.delete('structure');
      return next;
    });
  };

  if (run.status === 'done' && run.results) {
    return (
      <ElanDone
        run={run}
        projectHref={projectHref}
        client={client}
        projectId={projectId}
        noticed={helper.noticed.length ? [{ files: null, noticed: helper.noticed }] : []}
        changes={importedChanges?.changes ?? null}
        said={importedChanges?.said ?? []}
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
              {t('No files chosen. Files are not kept after a reload.')}
            </p>
          )}
          {/* Recordings chosen alone are listed too (L12). */}
          {tbl.files.length || tbl.mediaFiles.length ? (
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
              onAddFiles={reading ? null : () => fileInputRef.current?.click()}
              onRemoveEaf={tbl.removeEaf}
              onRemoveMedia={tbl.removeMedia}
              onConvert={conversion.convertRecordings}
              onStopConverting={conversion.stopConverting}
              recordMediaName={tbl.recordMediaName}
              onRecordMediaName={tbl.setRecordMediaName}
              keepProperties={tbl.keepProperties}
              onKeepProperties={tbl.setKeepProperties}
            />
          ) : reading ? null : (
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
                ? t('Converting {name} to WAV.', { name: tbl.decoding })
                : t('Reading files…')}
            </p>
          )}
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-2">
          <span className="flex-1" />
          {helper.looking && !helper.assistants.length && (
            <span className="text-sm text-muted-foreground" aria-live="polite" data-looking>
              {t('No assistant on this project yet.')}
            </span>
          )}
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
            'The assistant is inspecting your files and assigning each tier to a destination in Plaid. You will review its assignments next.',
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
    <>
      {fileInput}
      <ElanScreen
        tbl={tbl}
        options={shownOptions}
        editable={editable}
        frozen={frozen}
        title={t('Import')}
        changes={changes}
        chat={
          helper.service
            ? (labelsOf) => (
                <AssistantChat
                  helper={helper}
                  labelsOf={labelsOf}
                  disabled={run.status !== 'idle'}
                />
              )
            : null
        }
        action={
          <>
            <div className="mt-4 flex flex-wrap items-baseline gap-x-2 text-sm">
              {vocab.choices.length >= 2 ? (
                // Two or more of the project's own: a menu of them, on the
                // one the fixed rule picks until a person chooses another.
                <>
                  <label className="flex items-baseline gap-x-2">
                    <input
                      type="checkbox"
                      className="relative top-0.5 accent-primary"
                      aria-label={t('Add to “{name}”', { name: vocab.target.name })}
                      checked={hasGloss && makeVocab}
                      disabled={!editable || !hasGloss}
                      onChange={(e) => setMakeVocab(e.target.checked)}
                    />
                    <span className="font-medium">{t('Add to')}</span>
                  </label>
                  <select
                    data-vocabulary-target
                    aria-label={t('Vocabulary')}
                    className="h-7 min-w-0 max-w-full rounded-md border bg-background px-1 text-[12.5px] font-medium text-foreground"
                    value={vocab.target.id}
                    disabled={!editable || !hasGloss || !makeVocab}
                    onChange={(e) => vocab.choose(e.target.value)}
                  >
                    {vocab.choices.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </select>
                </>
              ) : (
                <label className="flex items-baseline gap-x-2">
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
                </label>
              )}
              <span className="text-xs text-muted-foreground">
                {!hasGloss
                  ? t('Needs a tier assigned to Glosses')
                  : vocab.counts
                    ? vocab.target
                      ? t(
                          '{n, plural, one {# new entry} other {# new entries}}, {m, plural, one {# morpheme linked to an existing entry} other {# morphemes linked to existing entries}}',
                          { n: vocab.counts.entries, m: vocab.counts.links },
                        )
                      : t('{n, plural, one {# entry} other {# entries}}', {
                          n: vocab.counts.entries,
                        })
                    : null}
              </span>
            </div>
            {hasGloss && makeVocab && (
              <VocabularyPreview preview={vocab.preview} className="mt-2" />
            )}
            {vocab.failed && makeVocab && !run.running && (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-destructive">
                <p role="alert">
                  {t('Could not read “{name}”. Import reads it again.', {
                    name: vocab.target.name,
                  })}
                </p>
                <Button type="button" variant="outline" size="sm" onClick={vocab.retry}>
                  {t('Retry')}
                </Button>
              </div>
            )}
            {vocab.reading && makeVocab && !run.running && (
              <p className="mt-2 text-sm text-muted-foreground" role="status" data-waits-vocabulary>
                {t('Import is off until “{name}” is read.', { name: vocab.target.name })}
              </p>
            )}
            {converting && (
              <p className="mt-2 text-sm text-muted-foreground" data-waits-conversion>
                {t('Import is off until the recordings are converted.')}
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
                <StopButton data-import-stop stopping={run.stopping} onStop={run.stop} />
              )}
              <Button
                type="button"
                data-screen-action
                onClick={pressImport}
                disabled={!canPress || pressed}
              >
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
          </>
        }
      />
    </>
  );
};
