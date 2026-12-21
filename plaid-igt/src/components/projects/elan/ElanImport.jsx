// The ELAN, TextGrid and subtitle import: the files, then one screen. On the
// left In ELAN, one tab for each structure of tiers in the upload, gone
// through one by one: each holds the structure's drawing, each tier's
// setting at the end of its line, with In Plaid under it, the same stretch
// as Plaid will show it (ElanStructure). On the right the chat with the
// assistant, if any, then the Import card, for the whole upload. Every number on the screen
// and every document Import writes come from the same outcomes
// (import/elan/outcomes.js, useElanImport).

import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, Loader2, RefreshCw, Square } from 'lucide-react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useConfirm } from '@ui/components/shared/ConfirmProvider.jsx';
import { Button } from '@ui/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@ui/components/ui/tabs';
import { useTabParam } from '@ui/hooks/useTabParam.js';
import { cn } from '@ui/lib/utils';
import { TYPE } from '@ui/lib/typeScale.js';
import { t } from '@ui/lib/i18n.js';
import { BECOMES, closedChoices, fieldOf, keyGroups, tierKeys } from '@/import/elan/settings';
import { namedFiles } from '@/import/elan/counts';
import { sentencesOf, stretchOf } from '@/import/elan/stretch';
import { importChanges } from '@/import/elan/changes';
import { existingFields } from '../../../domain/fieldInventory';
import { getIgnoredTokensConfig } from '@/utils/tokenizationUtils';
import { notifyError, humanizeError } from '@/utils/feedback';
import { useServerLimits } from '@/hooks/useServerLimits';
import { FileDropZone } from '../ImportPanels.jsx';
import { ElanFiles } from './ElanFiles.jsx';
import { ElanStructure } from './ElanStructure.jsx';
import { BECOMES_GROUPS, becomesHelp, becomesLabel } from './becomesLabels.js';
import { annotationOf, sentenceTiersOf } from './drawnFile.js';
import { UnreadFiles } from './UnreadFiles.jsx';
import { useElanImport } from './useElanImport';
import { tierLabels } from './tierLabels.js';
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
/** The keys of structure `st` with no setting in `settings`. */
const unsetKeys = (st, settings) =>
  new Set(st.files.flatMap((f) => [...tierKeys(f).values()].filter((k) => !settings.has(k))));

/** More information: each setting of the menu, by its heading, with one line. */
const ChoicesHelp = () => (
  <details className="-mt-2 text-xs" data-choices-help>
    <summary className="w-fit cursor-pointer text-muted-foreground hover:text-foreground">
      {t('More information')}
    </summary>
    <div className="mt-2 flex flex-col gap-2 rounded-md border bg-muted/30 px-3 py-2">
      {[...BECOMES_GROUPS.map((g) => [t(g.label), g.choices]), [null, [BECOMES.OUT]]].map(
        ([heading, choices]) => (
          <section key={heading ?? 'out'} aria-label={heading ?? undefined}>
            {heading && <h3 className="mb-0.5 font-semibold">{heading}</h3>}
            <dl className="grid grid-cols-[minmax(8rem,max-content)_1fr] gap-x-3 gap-y-0.5">
              {choices.map((b) => (
                <div key={b} className="contents" data-choice-help={b}>
                  <dt className="font-medium">{becomesLabel(b)}</dt>
                  <dd className="text-muted-foreground">{becomesHelp(b)}</dd>
                </div>
              ))}
            </dl>
          </section>
        ),
      )}
    </div>
  </details>
);

const NO_VIEW = Object.freeze({ file: null, index: null, mark: null });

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
    past: at === 'table',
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
        .map(([key, s]) => fieldOf(s, key, options)),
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

  // Each structure's view, by its key: the file drawn, its sentence, and a
  // value Show one points at (ElanStructure).
  const [views, setViews] = useState(() => new Map());
  const viewOf = (key) => views.get(key) ?? NO_VIEW;
  const setView = (key, v) => setViews((m) => new Map(m).set(key, v));
  const { structures, setPreviewFiles } = tbl;
  // How many tiers of each structure are not chosen yet: a tier set in one
  // structure is set in every structure that has it.
  const left = useMemo(
    () => structures.map((st) => unsetKeys(st, tbl.settings).size),
    [structures, tbl.settings],
  );
  // The settings of ONCE closed to each tier while another tier of one of
  // its patterns has them (closedChoices).
  const closed = useMemo(
    () => closedChoices(keyGroups(tbl.files), tbl.settings),
    [tbl.files, tbl.settings],
  );
  // The structure shown, by its number, in the address (`?structure=2`).
  const numbers = useMemo(() => structures.map((_, i) => String(i + 1)), [structures]);
  const [tab, setTab, tabHref] = useTabParam(numbers, '1', {
    param: 'structure',
    ready: at === 'table',
  });
  const shown = Math.max(0, numbers.indexOf(tab));
  // The next structure after the one shown with tiers to choose, in order
  // and round to the first, or -1.
  const nextAfter = (i, open) => {
    for (let k = 1; k < structures.length; k += 1) {
      const j = (i + k) % structures.length;
      if (open(j)) return j;
    }
    return -1;
  };
  const nextOpen = nextAfter(shown, (j) => left[j] > 0);
  const shownFile = structures.length
    ? (
        structures[shown].files.find((f) => f.fileName === viewOf(structures[shown].key).file) ??
        structures[shown].files[0]
      ).fileName
    : null;
  useEffect(() => setPreviewFiles(shownFile ? [shownFile] : []), [shownFile, setPreviewFiles]);

  // Show one: the file and stretch of an outcome in its structure's
  // drawing, the value marked.
  const showOutcome = (o) => {
    const i = structures.findIndex((st) => st.files.some((x) => x.fileName === o.file));
    if (i < 0) return;
    const f = structures[i].files.find((x) => x.fileName === o.file);
    const list = sentencesOf(f, sentenceTiersOf(f, tbl.settings));
    let k = list.findIndex((s) =>
      (stretchOf(f, s).tiers[o.tier] ?? []).some((x) => x.id === o.ann),
    );
    if (k < 0) {
      const a = annotationOf(f, o.ann);
      k = 0;
      list.forEach((s, j) => {
        if (a?.beginMs != null && s.begin != null && s.begin <= a.beginMs) k = j;
      });
    }
    setView(structures[i].key, { file: o.file, index: k, mark: o.ann });
    if (i !== shown) setTab(String(i + 1));
    else
      tableRef.current
        ?.querySelector(`[data-structure="${i + 1}"]`)
        ?.scrollIntoView?.({ block: 'nearest' });
  };

  // While the assistant first reads, its Stop has the focus.
  useEffect(() => {
    if (at === 'table' && helper.firstRead) stopRef.current?.focus();
  }, [at, helper.firstRead]);
  // A row not chosen once chosen hands the focus to the next row not chosen
  // below it, so the few picks of a batch go one after another.
  const chosenFrom = useRef(null);
  const onSet = (key, value) => {
    if (!tbl.settings.has(key)) {
      chosenFrom.current = document.activeElement?.closest?.('[data-row-key]') ?? null;
    }
    tbl.setTier(key, value);
  };
  useEffect(() => {
    const from = chosenFrom.current;
    if (!from) return;
    chosenFrom.current = null;
    const els = [...(tableRef.current?.querySelectorAll('[data-row-key]') ?? [])];
    const i = els.indexOf(from);
    if (i < 0) return;
    els
      .slice(i + 1)
      .map((el) => el.querySelector('select[data-becomes]'))
      .find((sel) => sel && !sel.disabled && sel.value === '')
      ?.focus();
  }, [tbl.settings]);
  // The first tier not chosen, in the first structure with one: its tab
  // shown, then its menu given the focus.
  const focusUnchosen = useRef(false);
  const focusFirstUnchosen = () =>
    tableRef.current?.querySelector('[data-unchosen] select[data-becomes]')?.focus();
  const toFirstUnchosen = () => {
    const i = left.findIndex((n) => n > 0);
    if (i < 0) return;
    if (i === shown) focusFirstUnchosen();
    else {
      focusUnchosen.current = true;
      setTab(String(i + 1));
    }
  };
  useEffect(() => {
    if (!focusUnchosen.current) return;
    focusUnchosen.current = false;
    focusFirstUnchosen();
  }, [tab]);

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
  // Each tier on screen by its label, never its key (tierLabels.js). With no
  // list, the whole upload's.
  const allLabels = useMemo(() => tierLabels(tbl.summary), [tbl.summary]);
  const labelsOf = (keys) => (keys ? tierLabels(tbl.summary, keys) : allLabels);
  const changes = useMemo(() => {
    const all = importChanges(tbl.build);
    return all.map((c) => {
      const labels = tierLabels(
        tbl.summary,
        c.items.flatMap((x) => x.names),
      );
      return {
        ...c,
        items: c.items.map((x) => ({ ...x, names: x.names.map((k) => labels.get(k) ?? k) })),
      };
    });
  }, [tbl.build, tbl.summary]);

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

  // On to the screen, on the first structure with tiers to choose.
  const goOn = () => {
    if (!tbl.files.length || reading) return;
    setViews(new Map());
    const open = left.findIndex((n) => n > 0);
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
  // One structure's drawing and In Plaid.
  const structureView = (i) => {
    const st = structures[i];
    return (
      <ElanStructure
        key={st.key}
        structure={st}
        number={i + 1}
        count={structures.length}
        view={viewOf(st.key)}
        onView={(v) => setView(st.key, v)}
        preview={tbl.previews.get(shownFile) ?? null}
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
        labelsOf={labelsOf}
        closed={closed}
      />
    );
  };
  // The foot of structure i, one button: while it has tiers unassigned, it
  // leaves out exactly those (a tier of the same key elsewhere is the same
  // setting) and goes to the next structure still open, if any. Otherwise it
  // goes to the next structure open. Nothing open anywhere, no button.
  const foot = (i) => {
    if (left[i]) {
      const gone = unsetKeys(structures[i], tbl.settings);
      const after = nextAfter(i, (j) =>
        [...unsetKeys(structures[j], tbl.settings)].some((k) => !gone.has(k)),
      );
      const off = !editable || !tbl.hasSentences;
      return (
        <div className="flex flex-wrap items-baseline justify-end gap-x-3 gap-y-2">
          {editable && !tbl.hasSentences && (
            <span className="text-xs text-muted-foreground" data-leave-out-hint>
              {t('Each tier left may be the sentences: set one to Sentences first.')}
            </span>
          )}
          <Button
            type="button"
            variant="outline"
            data-leave-out
            disabled={off}
            onClick={() => {
              tbl.leaveOut(structures[i].files);
              if (after >= 0) setTab(numbers[after]);
            }}
          >
            {after >= 0
              ? t('Leave out {n} unassigned, go to pattern {i}', { n: left[i], i: after + 1 })
              : t('Leave out {n} unassigned', { n: left[i] })}
            {after >= 0 && <ArrowRight className="h-4 w-4" aria-hidden />}
          </Button>
        </div>
      );
    }
    if (nextOpen < 0) return null;
    return (
      <div className="flex justify-end">
        <Button asChild data-next-structure>
          <Link to={tabHref(location.pathname, numbers[nextOpen])}>
            {t('Go to pattern {i}', { i: nextOpen + 1 })}
            <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
        </Button>
      </div>
    );
  };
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
            className="flex min-w-0 flex-col gap-4 outline-none"
            aria-label={t('In ELAN')}
          >
            <p className="text-xs text-muted-foreground">
              {structures.length > 1
                ? t(
                    'Files have been grouped by tier pattern. Review each tier pattern and assign every tier to a destination in Plaid.',
                  )
                : t('Assign every tier to a destination in Plaid.')}
            </p>
            <ChoicesHelp />
            {structures.length > 1 ? (
              <Tabs value={tab} onValueChange={setTab}>
                <TabsList aria-label={t('Patterns')}>
                  {structures.map((st, i) => (
                    <TabsTrigger
                      key={st.key}
                      value={numbers[i]}
                      to={tabHref(location.pathname, numbers[i])}
                      data-left={left[i]}
                    >
                      {t('Pattern {i}', { i: i + 1 })}
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {t('{n, plural, one {# file} other {# files}}', { n: st.files.length })}
                      </span>
                      {left[i] ? (
                        <span className="text-xs tabular-nums text-muted-foreground">
                          {t('{n} unassigned', { n: left[i] })}
                        </span>
                      ) : (
                        <span className="flex items-center gap-0.5 text-xs text-muted-foreground">
                          <Check className="h-3.5 w-3.5" aria-hidden />
                          {t('Done')}
                        </span>
                      )}
                    </TabsTrigger>
                  ))}
                </TabsList>
                <TabsContent value={tab} className="mt-3 flex flex-col gap-3">
                  {structureView(shown)}
                  {foot(shown)}
                </TabsContent>
              </Tabs>
            ) : (
              structures.length > 0 && (
                <>
                  {structureView(0)}
                  {foot(0)}
                </>
              )
            )}
          </section>
        </fieldset>
      </div>
      <aside className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-[4.5rem] lg:self-start">
        {helper.service && (
          <section className={CARD}>
            <AssistantChat helper={helper} labelsOf={labelsOf} disabled={run.status !== 'idle'} />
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
                  {t('{n, plural, one {# tier unassigned} other {# tiers unassigned}}', {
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
