// The ELAN import: the files, then one screen. On the left the file as ELAN
// shows it, a tier a row with what it becomes (ElanInElan.jsx), and the
// import's totals, changes and Import. On the right the same stretch as
// Plaid will show it, and with an assistant a chat that sets the same rows.
// Every row is filled by the importer's fixed rules, and every change goes
// through the pure table's `setRow` (import/elan/table.js). The run is
// useElanAdditionRun's, which the Praat and subtitle screen runs too.

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, RefreshCw, Square } from 'lucide-react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useConfirm } from '@ui/components/shared/ConfirmProvider.jsx';
import { Tabs, TabsList, TabsTrigger } from '@ui/components/ui/tabs';
import { useTabParam } from '@ui/hooks/useTabParam.js';
import { Button } from '@ui/components/ui/button';
import { cn } from '@ui/lib/utils';
import { TYPE } from '@ui/lib/typeScale.js';
import { listOf, t, tm } from '@ui/lib/i18n.js';
import {
  BECOMES,
  BY,
  entryFields,
  followedRows,
  pickPatterns,
  glossFields,
  groupsOf,
  namesFor,
  pickReach,
  restLeftOut,
  rowOf,
  rowProblemsOf,
  restLeavesOut,
  rowsOf,
  sharedNames,
  speakersFromNames,
  unchosenOf,
} from '@/import/elan/table';
import { firstWith, sentencesOf, stretchOf } from '@/import/elan/stretch';
import { byCodePoint } from '@/view/order';
import { batchOpening, rowSamples } from '@/import/elan/samples';
import { buildChanges, CHANGE } from '@/import/elan/changes';
import { tierIdsIn } from '@/import/elan/schema';
import { readElanTiers } from '@ui/domain/textDirection.js';
import { existingFields } from '../../../domain/fieldInventory';
import { getIgnoredTokensConfig } from '@/utils/tokenizationUtils';
import { notifyError, humanizeError } from '@/utils/feedback';
import { useServerLimits } from '@/hooks/useServerLimits';
import { FileDropZone } from '../ImportPanels.jsx';
import { ElanFiles } from './ElanFiles.jsx';
import { ElanPlaidPreview, PlaidHeading } from './ElanPlaidPreview.jsx';
import { ElanInElan, SharedNames } from './ElanInElan.jsx';
import { UnreadFiles } from './UnreadFiles.jsx';
import { useElanTable } from './useElanTable';
import { AssistantChat, AssistantChoice, ReadingList } from './ElanTableAssistant.jsx';
import { ChangesOnImport } from './ElanChanges.jsx';
import { becomesLabel } from './becomesLabels.js';
import { useTableAssistant } from './useTableAssistant.js';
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

// The tabs of In ELAN: the Overview of every tier of the batch, then one
// for each pattern (a set of files with the same tiers), `s1`, `s2`, …,
// largest first. Kept in the address as `?view=`.
const OVERVIEW = 'overview';

// Tiers by name, each with its count of values.
const valuesOf = (items) =>
  listOf(
    items.map((x) =>
      t('{tier} ({n, plural, one {# value} other {# values}})', { tier: x.label, n: x.values }),
    ),
  );

// Documents by name, the first five and how many more.
const docNames = (docs) =>
  docs.length > 5
    ? t('{files} and {n} more', {
        files: listOf(docs.slice(0, 5).map((d) => d.name)),
        n: docs.length - 5,
      })
    : listOf(docs.map((d) => d.name));
const structureTab = (i) => `s${i + 1}`;

/** How to read the Overview, above its rows. */
const OverviewNote = ({ structures, files }) => (
  <p className="mb-2 text-xs text-muted-foreground">
    {structures > 1
      ? t(
          'Each row is a tier of the files, and Becomes is its place in Plaid. A count such as “1 of {n} files” marks a tier only some files have. Each Pattern tab draws one set of files with the same tiers.',
          { n: files },
        )
      : t(
          'Each row is a tier of the files, and Becomes is its place in Plaid. The Pattern 1 tab draws the files’ tiers as a tree.',
        )}
  </p>
);

// The room a sticky column keeps above and below it, in px: the app's
// header band (h-14, itself sticky), a gap of 1rem under it, and a margin of
// the same at the bottom.
const STICKY_ROOM = 56 + 16 + 16;

/**
 * Whether the element `ref` holds is no taller than the window, measured
 * again as it or the window changes size. `shown` says when it is there.
 */
const useFitsWindow = (ref, shown) => {
  const [fits, setFits] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (!shown || !el) return undefined;
    const check = () => setFits(el.offsetHeight + STICKY_ROOM <= window.innerHeight);
    check();
    const seen = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check);
    seen?.observe(el);
    window.addEventListener('resize', check);
    return () => {
      seen?.disconnect();
      window.removeEventListener('resize', check);
    };
  }, [ref, shown]);
  return fits;
};

const litOf = (r) => {
  if (!r) return null;
  if (r.becomes === BECOMES.SENTENCES) return { kind: 'sentence' };
  if (r.becomes === BECOMES.WORDS) return { kind: 'words' };
  if (r.becomes === BECOMES.MORPHEMES) return { kind: 'morphemes' };
  return r.name ? { kind: 'field', name: r.name.trim() } : null;
};

/**
 * The project's fields and the table's options, read once: the names a
 * field's box offers. A field is named after its tier (table.js), never
 * matched to a project field by how its name looks.
 */
const setupOf = (project) => {
  const fields = existingFields(project);
  const names = Object.fromEntries(
    Object.entries(fields).map(([scope, list]) => [scope, list.map((f) => f.name)]),
  );
  return {
    fields: names,
    entryFields: entryFieldNames(project),
    glossField: glossFieldOf(project),
  };
};

/**
 * The import of .eaf files into `project`, which it was read as. `client` is
 * the run's own client, `onProject` given the project as a run left it.
 */
export const ElanImport = ({ client, project, onProject, newProject = false }) => {
  const projectId = project.id;
  const projectHref = `/projects/${projectId}`;
  const fileInputRef = useRef(null);
  const tableRef = useRef(null);
  const stopRef = useRef(null);
  // The column of the chat and Import: it never scrolls on its own, and
  // stays in view only when the window is tall enough for all of it.
  const aside = useRef(null);
  const [reading, setReading] = useState(false);
  // The files of the last choice not read, `[{name, why}]`, until the next.
  const [unread, setUnread] = useState([]);
  const [mixQuality, setMixQuality] = useState('full');
  // The step is in the address (`?step=table`), so the browser's Back from
  // the table goes to the Files step with the files still there, and Forward
  // comes back. The table needs files: an address naming it with none, a
  // reload or a new tab, is the Files step.
  const [searchParams, setSearchParams] = useSearchParams();
  const asked = searchParams.get('step') === 'table' ? 'table' : 'files';
  const setAt = (step) =>
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      // Either step opens on its first view: the Overview, or the files.
      next.delete('view');
      if (step === 'table') next.set('step', 'table');
      else next.delete('step');
      return next;
    });
  const [options] = useState(() => setupOf(project));

  const tbl = useElanTable({ options, ignoredTokens: getIgnoredTokensConfig(project) });
  const at = asked === 'table' && tbl.files?.length ? 'table' : 'files';
  // The address names the table and no files are chosen: said on the Files step.
  const startedOver = asked === 'table' && !tbl.files?.length;
  const helper = useTableAssistant({
    client,
    projectId,
    table: tbl.table,
    setTable: tbl.replace,
  });
  const fits = useFitsWindow(aside, at === 'table' && !helper.firstRead);
  // While a turn is out the table stays as it is, frozen.
  const frozen = helper.working;
  const limits = useServerLimits();
  const conversion = useRecordingConversion(tbl.setMediaFiles);
  const durations = useMediaDurations(tbl.mediaFiles);
  const sampleRates = useMediaSampleRates(tbl.mediaFiles);
  const glosses = glossFields(tbl.session);
  const entries = entryFields(tbl.session);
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
  const run = useElanAdditionRun({
    client,
    projectId,
    project,
    onProject,
    files: tbl.files,
    limits,
  });
  const editable = run.status === 'idle' && !frozen;
  // A file an earlier import brought in starts as that import set its tiers
  // (readElanTiers), so a second import lands on the same fields.
  const priorKey = JSON.stringify(
    [...(run.imported ?? new Map())]
      .map(([name, doc]) => [name, readElanTiers(doc?.metadata)])
      .filter(([, tiers]) => tiers),
  );
  useEffect(() => {
    const byName = new Map(JSON.parse(priorKey));
    tbl.setPriorTiers(byName.size ? (name) => byName.get(name) ?? null : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [priorKey]);

  // The files shown: every tier of the batch (ALL), or a set of files with
  // the same tiers, one of its files and one of that file's sentences (null
  // for the first). With one set of files there is no ALL.
  const groups = useMemo(() => groupsOf(tbl.table), [tbl.table]);
  const rows = rowsOf(tbl.table);
  const tabs = useMemo(() => [OVERVIEW, ...groups.map((_, i) => structureTab(i))], [groups]);
  const [tab, setTab, tabHref] = useTabParam(tabs, OVERVIEW, {
    param: 'view',
    ready: at === 'table' && groups.length > 0,
  });
  const location = useLocation();
  const navigate = useNavigate();
  const confirm = useConfirm();
  // In a structure's tab, its file shown and that file's sentence.
  const [view, setView] = useState({ file: null, index: null });
  const toTab = (value, shown = { file: null, index: null }) => {
    setView(shown);
    setTab(value);
  };
  const [pointed, setPointed] = useState(null);
  // The row last pointed at or focused, which In Plaid follows in ALL.
  const [lastRow, setLastRow] = useState(null);
  // The Overview's sections the person opened or folded, kept while the
  // screen is up.
  const [sectionsOpen, setSectionsOpen] = useState({});
  // The rows not chosen when the screen opened, first in the Overview's
  // sections (overviewSections), so a row stays in its place once chosen.
  const [firstToChoose, setFirstToChoose] = useState(null);
  // The row to focus once its pattern's tab is drawn, by key.
  const focusRow = useRef(null);
  const point = (key) => {
    setPointed(key);
    if (key) setLastRow(key);
  };
  const all = tab === OVERVIEW;
  const group = all ? null : (groups[tabs.indexOf(tab) - 1] ?? null);
  const fileName = group?.files.includes(view.file) ? view.file : (group?.files[0] ?? null);
  const file = (tbl.files ?? []).find((f) => f.fileName === fileName) ?? null;
  const mine = new Set(group?.rows ?? []);
  const groupRows = rows.filter((r) => mine.has(r.key));
  const idsOf = (pred) =>
    file ? groupRows.filter(pred).flatMap((r) => tierIdsIn(r.row, file.fileName)) : [];
  const sentenceTiers = idsOf((r) => r.becomes === BECOMES.SENTENCES);
  const shownTiers = sentenceTiers.length ? sentenceTiers : idsOf((r) => !r.parentKey);
  const sentenceKey = shownTiers.join('\u0000');
  const sentences = useMemo(
    () => (file ? sentencesOf(file, shownTiers) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [file, sentenceKey],
  );
  // A file opens on its first sentence, as the counter says.
  const index = Math.min(view.index ?? 0, Math.max(0, sentences.length - 1));
  const sentence = sentences[index] ?? null;
  // A value Show one points at (RP29 M1): the stretch widened to hold it,
  // and the value marked there as not imported.
  const mark = view.mark ?? null;
  const stretch = useMemo(() => {
    if (!file || !sentence) return null;
    const wide =
      mark && sentence.begin != null && sentence.end != null
        ? {
            ...sentence,
            begin: Math.min(sentence.begin, mark.beginMs),
            end: Math.max(sentence.end, mark.endMs),
          }
        : sentence;
    const s = stretchOf(file, wide);
    if (!mark?.id) return s;
    const tiers = {};
    for (const [id, list] of Object.entries(s.tiers))
      tiers[id] = list.map((a) => (a.id === mark.id ? { ...a, marked: true } : a));
    return { ...s, tiers };
  }, [file, sentence, mark]);
  // Every tier of the batch: each row's example, and In Plaid on the row
  // last pointed at, else on the batch's opening stretch.
  const samples = useMemo(() => (all ? rowSamples(tbl.table) : null), [all, tbl.table]);
  const batchStart = useMemo(() => (all ? batchOpening(tbl.table) : null), [all, tbl.table]);
  const allSpeakers = {};
  for (const g of groups) {
    for (const [k, n] of Object.entries(g.speakers))
      allSpeakers[k] = Math.max(allSpeakers[k] ?? 1, n);
  }
  const shown = all ? (samples?.[lastRow]?.sentence ? samples[lastRow] : batchStart) : null;
  const plaidFile = all ? (shown?.file ?? null) : fileName;
  const plaidSentence = all ? (shown?.sentence ?? null) : sentence;
  // The file In Plaid shows, built alone at once on every choice.
  const { setPreviewFile } = tbl;
  // In Plaid folded to its title line, or open.
  const [plaidOpen, setPlaidOpen] = useState(true);
  useEffect(() => setPreviewFile(plaidFile), [plaidFile, setPreviewFile]);
  const doc = (tbl.preview ?? tbl.build)?.documents.find((d) => d.id === plaidFile) ?? null;
  const docIndex =
    doc && plaidSentence ? doc.sentences.findIndex((s) => s.annotation === plaidSentence.id) : -1;

  const jump = (key) => {
    if (all) {
      // To the row's first annotation in its own set of files.
      const sample = samples?.[key];
      const gi = groups.findIndex((g) => g.files.includes(sample?.file));
      if (gi >= 0) {
        toTab(structureTab(gi), {
          file: sample.file,
          index: sample.index >= 0 ? sample.index : null,
        });
      }
      return;
    }
    const r = groupRows.find((x) => x.key === key);
    if (!r || !file) return;
    const i = firstWith(file, sentences, tierIdsIn(r.row, file.fileName));
    if (i >= 0) setView({ file: fileName, index: i });
  };

  // A sentence of a file, by its annotation, in its pattern's tab: the
  // one a row's line asks to show.
  const showSentence = ({ file: name, annotation }) => {
    const gi = groups.findIndex((g) => g.files.includes(name));
    const f = (tbl.files ?? []).find((x) => x.fileName === name);
    if (gi < 0 || !f) return;
    const mineThere = new Set(groups[gi].rows);
    const tiers = rows
      .filter((r) => mineThere.has(r.key) && r.becomes === BECOMES.SENTENCES)
      .flatMap((r) => tierIdsIn(r.row, name));
    const at = sentencesOf(f, tiers).findIndex((x) => x.id === annotation);
    toTab(structureTab(gi), { file: name, index: at < 0 ? null : at });
  };
  // A value no sentence, word or morpheme takes (RP25 M1): the stretch of
  // the last sentence starting at or before it, else the first.
  const showValue = ({ file: name, first }) => {
    const gi = groups.findIndex((g) => g.files.includes(name));
    const f = (tbl.files ?? []).find((x) => x.fileName === name);
    if (gi < 0 || !f || !first) return;
    const mineThere = new Set(groups[gi].rows);
    const tiers = rows
      .filter((r) => mineThere.has(r.key) && r.becomes === BECOMES.SENTENCES)
      .flatMap((r) => tierIdsIn(r.row, name));
    let at = 0;
    sentencesOf(f, tiers).forEach((x, i) => {
      if (x.begin != null && x.begin <= first.beginMs) at = i;
    });
    toTab(structureTab(gi), { file: name, index: at, mark: first });
  };

  // The tiers each row set by its times leaves out (table.js timesPlan), by
  // row key.
  const nameSpeakers = useMemo(() => speakersFromNames(tbl.table), [tbl.table]);
  const timesStray = useMemo(() => {
    const by = {};
    for (const x of tbl.session.timesStray ?? []) (by[x.key] ??= []).push(x);
    return by;
  }, [tbl.session]);
  const timesOut = useMemo(() => {
    const by = {};
    for (const x of tbl.session.timesOut ?? []) (by[x.key] ??= []).push(x);
    return by;
  }, [tbl.session]);

  // The problems the pure module reports: beside the rows they name, the
  // rest above Import.
  const rowProblems = new Map();
  const otherProblems = [];
  for (const p of tbl.problems) {
    const keys = p.values?.rows;
    if (!keys?.length) otherProblems.push(tm(p));
    for (const k of keys ?? []) rowProblems.set(k, [...(rowProblems.get(k) ?? []), tm(p)]);
  }

  // While the assistant first reads, its Stop has the focus. Into the table,
  // after Stop or when the read ends, the open tab has it, the first control,
  // else the table itself.
  useEffect(() => {
    if (at !== 'table') return;
    if (helper.firstRead) {
      stopRef.current?.focus();
      return;
    }
    const section = tableRef.current;
    const tab = section?.querySelector('[role="tab"][aria-selected="true"]');
    (tab ?? section)?.focus({ preventScroll: true });
    setFirstToChoose(new Set(rows.filter((r) => r.becomes == null).map((r) => r.key)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, helper.firstRead]);

  // A pattern's link on the Import card opens its tab, then focuses the
  // menu of its first row not chosen.
  // Tried after each drawing till the row is on the page: the tab's rows
  // may be drawn a step after the tab (REV R5-L1).
  const focusChoice = () => {
    const key = focusRow.current;
    if (!key) return;
    const row = [...(tableRef.current?.querySelectorAll('[data-row-key]') ?? [])].find(
      (el) => el.dataset.rowKey === key,
    );
    const menu = row?.querySelector('select');
    if (!menu) return;
    focusRow.current = null;
    menu.focus();
  };
  useEffect(focusChoice, [tab, rows]);
  // A row not chosen once chosen hands the focus to the next row not chosen
  // below it, so the few picks of a file go one after another.
  const chosenFrom = useRef(null);
  const onRow = (key, value) => {
    const was = rows.find((r) => r.key === key)?.becomes;
    if (was == null && value.becomes != null) chosenFrom.current = key;
    tbl.setRow(key, value);
  };
  useEffect(() => {
    const key = chosenFrom.current;
    if (!key) return;
    chosenFrom.current = null;
    const els = [...(tableRef.current?.querySelectorAll('[data-row-key]') ?? [])];
    const at = els.findIndex((el) => el.dataset.rowKey === key);
    if (at < 0) return;
    const next = els
      .slice(at + 1)
      .map((el) => el.querySelector('select[data-becomes]'))
      .find((sel) => sel && !sel.disabled && sel.value === '');
    next?.focus();
  }, [tbl.table]);
  const toChoose = (g) => {
    focusRow.current = g.rows[0];
    const to = structureTab(g.index - 1);
    if (tab === to) focusChoice();
    else toTab(to);
  };

  // Where a step's change took away the control that had the focus (files
  // chosen or removed, Back, Import pressed, the import done), the focus goes
  // to the step's next control, never to the page: the Files heading, Stop
  // while importing, Open project when done.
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
  }, [at, tbl.files?.length, run.running, run.status]);

  const handleFiles = async (picked) => {
    if (!picked || picked.length === 0) return;
    const kept = [...picked];
    setUnread([]);
    // Files chosen after a reload on the table's address are listed first,
    // with the choice for files imported before.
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

  // The files the run makes a document of: an earlier import's file is
  // left out when it is kept.
  const keptFiles = new Set(
    run.priorMode === 'skip'
      ? (tbl.files || []).map((f) => f.fileName).filter((name) => run.imported?.has(name))
      : [],
  );
  const toImport = (tbl.files || []).length - keptFiles.size;
  // The documents Replace deletes and makes again, by name, and those of
  // them edited in Plaid since their import, once read.
  const replaced =
    run.priorMode === 'replace'
      ? [
          ...new Map(
            (tbl.files || [])
              .map((f) => run.imported?.get(f.fileName))
              .filter(Boolean)
              .map((d) => [d.id, d]),
          ).values(),
        ]
      : [];
  const editedSince = replaced.filter((d) => run.edited.get(d.id));
  const added = toImport - replaced.length;
  const keptKey = [...keptFiles].sort().join('\u0000');
  // Read before the import only: the run and its finished view keep the
  // table it was started from.
  useEffect(() => {
    if (run.status !== 'idle') return;
    tbl.setKept(keptKey ? keptKey.split('\u0000') : []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keptKey, run.status]);
  // Files chosen and not imported: a reload, a closed tab or a change of
  // language (which reloads the page) asks first, the browser's own
  // question, and so does a link that leaves the import. Back and Forward
  // move between the steps (`?step`), the files kept.
  const unsaved = !!tbl.files?.length && !run.running && run.status !== 'done';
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
  // A link in the app that leaves the import (a breadcrumb, the menu) asks
  // first, before the router sees the click. A link to the import's own
  // address, a tab and a click that opens a new tab do not.
  useEffect(() => {
    if (!unsaved) return undefined;
    // The route a link goes to: the hash of the app's addresses, else the
    // path, so a link within the import never asks, written either way.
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
  // The rows not chosen yet, by pattern: Import waits for each.
  const unchosen = unchosenOf(tbl.table);
  // The problems beside rows, one link for each pattern that has the rows.
  const toChange = rowProblemsOf(tbl.table, tbl.problems);
  const canRun =
    editable &&
    !!tbl.build &&
    !tbl.building &&
    !tbl.problems.length &&
    !unchosen.length &&
    !vocab.reading &&
    toImport > 0;

  // The changes on import as the Import card says them, said again when the
  // import is done.
  const [importedChanges, setImportedChanges] = useState(null);
  const startImport = () => {
    setImportedChanges(buildChanges(tbl.build, (key) => rowOf(tbl.table, key)?.label ?? key));
    // What each file's tiers were set to, kept on its document.
    const tiersOf = new Map();
    for (const r of rows) {
      for (const ref of r.row.refs ?? []) {
        const at = ref.indexOf('\u0000');
        const file = ref.slice(0, at);
        if (!tiersOf.has(file)) tiersOf.set(file, {});
        tiersOf.get(file)[ref.slice(at + 1)] = [r.becomes, r.name ?? ''];
      }
    }
    run.start({
      build: {
        ...tbl.build,
        documents: tbl.build.documents.map((d) => ({
          ...d,
          importTiers: tiersOf.get(d.id) ?? null,
        })),
      },
      mixQuality,
      proposeServiceDefaults: newProject,
      vocabulary,
      mapping: {
        vocabulary,
        roles: tbl.session.roles,
        fieldNames: tbl.session.fieldNames,
        files: (tbl.files || []).map((f) => f.fileName),
      },
    });
  };

  const goOn = () => {
    if (!tbl.files?.length || reading || toImport === 0) return;
    setView({ file: null, index: null });
    setAt('table');
    setLastRow(null);
    helper.start(tbl.table);
  };

  if (run.status === 'done' && run.results) {
    return (
      <ElanDone
        run={run}
        projectHref={projectHref}
        client={client}
        projectId={projectId}
        noticed={helper.noticed}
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
          {tbl.files?.length ? (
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
              imported={run.imported}
              copies={run.copies}
              projectId={projectId}
              priorMode={run.priorMode}
              onPriorMode={run.setPriorMode}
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
          {!!tbl.files?.length && toImport === 0 ? (
            <p className="flex-1 text-sm text-muted-foreground">
              {t('Nothing will be added: every file was imported before and is kept.')}
            </p>
          ) : (
            <span className="flex-1" />
          )}
          <AssistantChoice helper={helper} disabled={!editable} />
          <Button type="submit" disabled={!tbl.files?.length || reading || toImport === 0}>
            {t('Next')}
          </Button>
        </div>
      </form>
    );
  }

  const hasGloss = glosses.length > 0;
  // Whether any row can be set to Glosses at all: a tier on every morpheme.
  const canGloss = rows.some((r) => r.choices.includes(BECOMES.GLOSSES));
  // What the import drops or alters, one line for each kind.
  const changes = buildChanges(tbl.build, (key) => rowOf(tbl.table, key)?.label ?? key);
  // How many places each tier's several values were joined, by its label.
  const joined = {};
  for (const x of changes.find((c) => c.kind === CHANGE.SEVERAL_JOINED)?.items ?? []) {
    for (const name of x.names) joined[name] = (joined[name] ?? 0) + x.n;
  }
  // A kept tier's values not imported for a reason of the build, by its
  // label, said on its row with Changes on import's count (RP32 M1).
  const lost = {};
  for (const kind of [CHANGE.UNDER_NOT_IMPORTED, CHANGE.MARKS_BESIDE, CHANGE.TOO_LONG]) {
    for (const x of changes.find((c) => c.kind === kind)?.items ?? []) {
      for (const name of x.names) {
        const at = (lost[name] ??= {});
        at[kind] = (at[kind] ?? 0) + x.n;
        // The files of a value too long, named on the row (RP36 H1).
        if (kind === CHANGE.TOO_LONG)
          at.longIn = [...new Set([...(at.longIn ?? []), ...(x.files ?? [])])];
      }
    }
  }
  // How many values each tier set On the document puts in its one field, by
  // its label, and in how many documents (rule O).
  const onDocument = {};
  for (const x of changes.find((c) => c.kind === CHANGE.DOCUMENT_JOINED)?.items ?? []) {
    for (const name of x.names ?? []) {
      const at = (onDocument[name] ??= { n: 0, documents: 0 });
      at.n += x.n;
      at.documents += Math.max(1, x.files?.length ?? 1);
    }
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
          {t('Reading {n, plural, one {# file} other {# files}}', { n: tbl.files?.length ?? 0 })}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t(
            'The assistant is inspecting your files and choosing a place in Plaid for each tier. You will review its choices next.',
          )}
        </p>
        <ReadingList helper={helper} />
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

  // The other structures a person's last setting reached by the tier's
  // name, said under this structure's table where the setting was made.
  // Every pattern it reached, by the tier's name or by its own row's tiers
  // in their files (RP36 H3).
  const followed = followedRows(tbl.table);
  const picked = tbl.table.picked ?? followed?.key ?? null;
  const followedIn =
    !all && group && picked && group.rows.includes(picked)
      ? pickPatterns(tbl.table, group.files)
      : [];
  // The files of other patterns the last setting reached through its own
  // row, said with their values.
  const reach = !all && group ? pickReach(tbl.table, group.files) : null;
  const tiersInFile = file?.tiers.length ?? 0;
  // This pattern's rows not chosen, and the rows the last Leave out the rest
  // set.
  // On the Overview, every pattern's (index 0).
  const openHere = group
    ? (unchosen.find((g) => g.id === group.id) ?? null)
    : all && unchosen.length
      ? // Counted pattern by pattern, as the Import card counts them (RP25
        // M6): one row in two patterns is two tiers to choose.
        { index: 0, rows: unchosen.flatMap((g) => g.rows) }
      : null;
  const lapsedAll = (all ? rows : groupRows).filter((r) => r.lapsed);
  const lapsedHere = lapsedAll.filter((r) => r.becomes == null);
  // Set, and filled now with the one choice the row has left.
  const lapsedFilled = lapsedAll.filter((r) => r.becomes != null);
  const rest = restLeftOut(tbl.table);
  // The tiers Leave out the rest left out that no line under a set tier names.
  const restNamed = new Set((rest?.under ?? []).flatMap((u) => u.rows.map((x) => x.key)));
  const restOthers = (rest?.items ?? []).filter((x) => !restNamed.has(x.key));
  const restHere =
    rest && (all ? rest.index === 0 : group && rest.index === groups.indexOf(group) + 1)
      ? rest
      : null;
  // The tiers of the file In Plaid shows not chosen yet, by name.
  const plaidGroup = groups.find((g) => g.files.includes(plaidFile));
  const notChosen = plaidGroup
    ? (unchosen.find((g) => g.id === plaidGroup.id)?.rows ?? []).map(
        (k) => rowOf(tbl.table, k)?.label ?? k,
      )
    : [];
  const anySpeakers = !all && groupRows.some((r) => (group?.speakers[r.key] ?? 1) > 1);
  // The document fields the rows set On the document fill, as the build
  // names them (rule O).
  const docFields = doc
    ? [
        ...new Set(
          rows
            .filter((r) => r.becomes === BECOMES.ON_DOCUMENT && r.name?.trim())
            .map((r) => r.name.normalize('NFC').trim()),
        ),
      ]
        .filter((name) => doc.metadata?.[name] != null)
        .map((name) => [name, doc.metadata[name]])
    : [];

  return (
    // Left, the file as ELAN shows it over the same stretch in Plaid, read
    // top to bottom. Right, the chat and the Import card, kept in view.
    // One column below lg: In ELAN, In Plaid, Assistant, Import.
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)]">
      {fileInput}
      {/* On a wide screen the column is the window's height: the table
          scrolls in the space above, In Plaid has its own below, at most 30%
          of the window, and folds to its title line. Neither covers the
          other. The column's height leaves room for the header and title
          above it, so the page does not scroll to reach In Plaid. */}
      <div className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-[4.5rem] lg:h-[calc(100dvh-10.5rem)] lg:self-start">
        <fieldset disabled={frozen} className="contents">
          <section
            ref={tableRef}
            tabIndex={-1}
            className={cn(CARD, 'outline-none lg:min-h-0 lg:flex-initial lg:overflow-y-auto')}
            aria-label={t('In ELAN')}
          >
            <Tabs value={tab} onValueChange={(v) => toTab(v)}>
              <TabsList aria-label={t('Views')} className="mb-3">
                <TabsTrigger value={OVERVIEW} to={tabHref(location.pathname, OVERVIEW)}>
                  {t('Overview')}
                </TabsTrigger>
                {groups.map((g, i) => (
                  <TabsTrigger
                    key={g.id}
                    value={structureTab(i)}
                    to={tabHref(location.pathname, structureTab(i))}
                    title={g.files.join(', ')}
                  >
                    {t('Pattern {i}', { i: i + 1 })}
                    <span
                      className="ms-1.5 rounded-full bg-muted px-1.5 text-xs tabular-nums text-muted-foreground"
                      aria-label={t('{n, plural, one {# file} other {# files}}', {
                        n: g.files.length,
                      })}
                    >
                      {g.files.length}
                    </span>
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            {all && <OverviewNote structures={groups.length} files={tbl.files?.length ?? 0} />}
            {/* Any file opened in its pattern's tab, found by name. */}
            {all && groups.length > 1 && (
              <select
                aria-label={t('Open a file')}
                className="mb-2 h-7 max-w-full rounded-md border bg-background px-1 text-[12.5px]"
                value=""
                onChange={(e) => {
                  const name = e.target.value;
                  const gi = groups.findIndex((g) => g.files.includes(name));
                  if (gi >= 0) toTab(structureTab(gi), { file: name, index: null });
                }}
              >
                <option value="" disabled>
                  {t('Open a file')}
                </option>
                {groups
                  .flatMap((g) => g.files)
                  .sort(byCodePoint)
                  .map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
              </select>
            )}
            <ElanInElan
              rows={all ? rows : groupRows}
              speakers={all ? allSpeakers : (group?.speakers ?? {})}
              samples={samples}
              firstToChoose={firstToChoose}
              textFrom={tbl.build?.textFrom ?? {}}
              timesOut={timesOut}
              timesStray={timesStray}
              joined={joined}
              lost={lost}
              onDocument={onDocument}
              batchFiles={tbl.files?.length ?? 1}
              onTextFrom={tbl.setTextFrom}
              onShowSentence={showSentence}
              onShowValue={showValue}
              file={file}
              files={group?.files ?? []}
              sentences={sentences}
              index={index}
              stretch={stretch}
              namesFor={(key) => namesFor(tbl.table, key)}
              problemsOf={(key) => rowProblems.get(key) ?? []}
              sectionsOpen={sectionsOpen}
              onSection={(key, open) => setSectionsOpen((o) => ({ ...o, [key]: open }))}
              pointed={pointed}
              disabled={!editable}
              onFile={(name) => setView({ file: name, index: null })}
              onIndex={(i) => setView({ file: fileName, index: i })}
              onRow={onRow}
              onPoint={point}
              onJump={jump}
            />
            <div className="mt-2 flex flex-col gap-1">
              {/* Each speaker read from the text after "@" in a tier name,
                  in every pattern: unticked, its tiers are read by their
                  whole names (the owner's ruling of 2026-12-19). */}
              {all && nameSpeakers.length > 0 && (
                <p
                  className="flex flex-wrap items-baseline gap-x-3 text-xs text-muted-foreground"
                  data-name-speakers
                >
                  <span>{t('Speakers from tier names:')}</span>
                  {nameSpeakers.map((x) => (
                    <label key={x.speaker} className="inline-flex items-center gap-1">
                      <input
                        type="checkbox"
                        disabled={!editable}
                        checked={x.on}
                        onChange={(e) => tbl.setSpeakerFromName(x.speaker, e.target.checked)}
                      />
                      {x.speaker}
                    </label>
                  ))}
                </p>
              )}
              {openHere && (
                <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
                  <span>
                    {t('{n, plural, one {# tier to choose.} other {# tiers to choose.}}', {
                      n: openHere.rows.length,
                    })}
                  </span>
                  <button
                    type="button"
                    className="underline underline-offset-2 hover:text-foreground disabled:no-underline disabled:opacity-60"
                    disabled={!editable || !restLeavesOut(tbl.table, openHere.index)}
                    onClick={() => tbl.leaveOutRest(openHere.index)}
                  >
                    {t('Leave out the rest')}
                  </button>
                  {/* Nothing to leave out yet: each tier may be the sentences
                      (RP29 M3). */}
                  {editable && !restLeavesOut(tbl.table, openHere.index) && (
                    <span>
                      {t('Each tier left may be the sentences: set one to Sentences first.')}
                    </span>
                  )}
                </p>
              )}
              {/* Rows set inside another tier's times whose tier changed. */}
              {lapsedHere.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {t(
                    '{n, plural, one {To choose again, its parent changed: {tiers}.} other {To choose again, their parents changed: {tiers}.}}',
                    { n: lapsedHere.length, tiers: listOf(lapsedHere.map((r) => r.label)) },
                  )}
                </p>
              )}
              {lapsedFilled.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {t(
                    '{n, plural, one {# tier no longer offers what it was set to, as the tier above it is set otherwise: {tiers}.} other {# tiers no longer offer what they were set to, as the tiers above them are set otherwise: {tiers}.}}',
                    { n: lapsedFilled.length, tiers: listOf(lapsedFilled.map((r) => r.label)) },
                  )}
                </p>
              )}
              {restHere && (
                <div
                  data-rest-line
                  className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground"
                >
                  <span>
                    {all && groups.length === 1
                      ? t('{n, plural, one {# tier left out.} other {# tiers left out.}}', {
                          n: restHere.rows.length,
                        })
                      : all
                        ? t(
                            '{n, plural, one {# tier left out in all patterns.} other {# tiers left out in all patterns.}}',
                            { n: restHere.rows.length },
                          )
                        : t(
                            '{n, plural, one {# tier left out in this pattern.} other {# tiers left out in this pattern.}}',
                            { n: restHere.rows.length },
                          )}
                  </span>
                  <button
                    type="button"
                    className="underline underline-offset-2 hover:text-foreground"
                    disabled={!editable}
                    onClick={tbl.keepRest}
                  >
                    {t('Undo')}
                  </button>
                  {/* The tiers under a tier someone set, each named with its
                      values (RP16 H2), then the others, folded past six. */}
                  {restHere.under.map((u) => (
                    <span key={u.key ?? ''} className="basis-full text-foreground">
                      {u.key == null
                        ? t('Inside the times of {tier}, set to Sentences: {tiers}.', {
                            tier: u.label,
                            tiers: valuesOf(u.rows),
                          })
                        : u.by === BY.ASSISTANT
                          ? t('Under {tier}, which the assistant set to {becomes}: {tiers}.', {
                              tier: u.label,
                              becomes: becomesLabel(u.becomes),
                              tiers: valuesOf(u.rows),
                            })
                          : t('Under {tier}, which you set to {becomes}: {tiers}.', {
                              tier: u.label,
                              becomes: becomesLabel(u.becomes),
                              tiers: valuesOf(u.rows),
                            })}
                    </span>
                  ))}
                  {restOthers.length > 0 && restOthers.length <= 6 && (
                    <span className="basis-full">
                      {restHere.under.length
                        ? t('Also left out: {tiers}.', { tiers: valuesOf(restOthers) })
                        : t('Left out: {tiers}.', { tiers: valuesOf(restOthers) })}
                    </span>
                  )}
                  {restOthers.length > 6 && (
                    <details className="basis-full">
                      <summary className="cursor-pointer">
                        {t(
                          '{n, plural, one {# other tier, {values, plural, one {# value} other {# values}}} other {# other tiers, {values, plural, one {# value} other {# values}}}}',
                          {
                            n: restOthers.length,
                            values: restOthers.reduce((n, x) => n + x.values, 0),
                          },
                        )}
                      </summary>
                      {valuesOf(restOthers)}
                    </details>
                  )}
                </div>
              )}
              {reach && group?.rows.includes(reach.key) && (
                <p className="text-xs text-muted-foreground" data-reach>
                  {t(
                    '{n, plural, one {Also set in # file of other patterns, {values, plural, one {# value} other {# values}}.} other {Also set in # files of other patterns, {values, plural, one {# value} other {# values}}.}}',
                    { n: reach.files.length, values: reach.values },
                  )}
                </p>
              )}
              {followedIn.length > 0 && (
                <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
                  <span>
                    {t(
                      '{n, plural, one {Also set in Pattern {list}.} other {Also set in Patterns {list}.}}',
                      { n: followedIn.length, list: listOf(followedIn.map(String)) },
                    )}
                  </span>
                  <button
                    type="button"
                    className="underline underline-offset-2 hover:text-foreground"
                    disabled={!editable}
                    onClick={() => tbl.keepToRow(group.files)}
                  >
                    {t('Set in this pattern only')}
                  </button>
                </p>
              )}
              <SharedNames shared={sharedNames(tbl.table, all ? null : group?.rows)} />
              {anySpeakers && (
                <p className="text-xs text-muted-foreground">
                  {t(
                    '{n, plural, one {# tier} other {# tiers}} in the file on {m, plural, one {# row} other {# rows}}, the same tier of every speaker on one row.',
                    { n: tiersInFile, m: groupRows.length },
                  )}
                </p>
              )}
            </div>
          </section>
        </fieldset>
        <section className={cn(CARD, 'lg:max-h-[30dvh] lg:shrink-0 lg:overflow-y-auto')}>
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
            {plaidFile && (
              <span className="min-w-0 truncate text-xs text-muted-foreground" title={plaidFile}>
                {plaidFile}
              </span>
            )}
          </div>
          {plaidOpen && (
            <ElanPlaidPreview
              doc={doc}
              index={docIndex}
              lit={litOf((all ? rows : groupRows).find((r) => r.key === pointed))}
              problems={tbl.problems.map(tm)}
              notChosen={notChosen}
              docFields={docFields}
            />
          )}
        </section>
      </div>
      <aside
        ref={aside}
        className={cn(
          'flex min-w-0 flex-col gap-4 lg:self-start',
          fits && 'lg:sticky lg:top-[4.5rem]',
        )}
      >
        {/* The chat, a box of its own: nothing of it is in the table. */}
        {helper.service && (
          <section className={CARD}>
            <AssistantChat helper={helper} />
          </section>
        )}
        <fieldset disabled={frozen} className="contents">
          <section className={CARD} aria-labelledby="import-card">
            <h2 id="import-card" className={TYPE.card}>
              {t('Import')}
            </h2>
            <p className="text-sm text-muted-foreground">{elanCounts(tbl.build, keptFiles)}</p>
            {keptFiles.size > 0 && toImport > 0 && (
              <p className="mt-1 text-sm text-muted-foreground">
                {t(
                  '{n, plural, one {# file was imported before and is kept.} other {# files were imported before and are kept.}}',
                  { n: keptFiles.size },
                )}
              </p>
            )}
            {rows.some((r) => r.fromPrior) && (
              <p className="mt-1 text-sm text-muted-foreground">
                {t('Settings from the earlier import of these files')}
              </p>
            )}
            {/* Each pattern with rows not chosen, a link to its first. */}
            {unchosen.length > 0 && (
              <ul className="mt-2 flex flex-col gap-0.5 text-sm" aria-label={t('Tiers to choose')}>
                {unchosen.map((g) => (
                  <li key={g.id}>
                    <Link
                      to={tabHref(location.pathname, structureTab(g.index - 1))}
                      className="underline underline-offset-2 hover:text-foreground"
                      onClick={(e) => {
                        e.preventDefault();
                        toChoose(g);
                      }}
                    >
                      {t(
                        'Pattern {i}: {n, plural, one {# tier to choose} other {# tiers to choose}}',
                        { i: g.index, n: g.rows.length },
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {/* A problem of no row first: a file with no sentences is the cause
                of the row lines that follow it (RP30 M5). */}
            {otherProblems.length > 0 && (
              <ul className="mt-2 flex flex-col gap-1 text-sm text-destructive">
                {otherProblems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
            {/* Why Import is off, where the reason is beside rows: each a link
                to its pattern with the row in view. */}
            {toChange.length > 0 && (
              <ul className="mt-2 flex flex-col gap-0.5 text-sm" aria-label={t('Tiers to change')}>
                {toChange.map((g) => (
                  <li key={`${g.id}\u0000${g.rows.join('\u0000')}\u0000${g.problem.message}`}>
                    <Link
                      to={tabHref(location.pathname, structureTab(g.index - 1))}
                      className="underline underline-offset-2 hover:text-foreground"
                      onClick={(e) => {
                        e.preventDefault();
                        toChoose(g);
                      }}
                    >
                      {t('Pattern {i}: {why}', { i: g.index, why: tm(g.problem) })}
                    </Link>
                  </li>
                ))}
              </ul>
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
                  ? canGloss
                    ? t('Needs a tier set to Glosses')
                    : t('No tier here can be Glosses: none is on every morpheme')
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
            {!!tbl.files?.length && toImport === 0 && !run.running && (
              <p className="mt-2 text-sm text-muted-foreground">
                {t('Nothing will be added: every file was imported before and is kept.')}
              </p>
            )}
            {replaced.length > 0 && !run.running && (
              <div className="mt-2 flex flex-col gap-1 text-sm">
                <p>
                  {t(
                    '{n, plural, one {Replaces # document, deleted with everything added to it since its import: {names}.} other {Replaces # documents, deleted with everything added to them since their import: {names}.}}',
                    { n: replaced.length, names: docNames(replaced) },
                  )}
                </p>
                {editedSince.length > 0 && (
                  <p>
                    {t(
                      '{n, plural, one {# of them was edited in Plaid since its import: {names}.} other {# of them were edited in Plaid since their import: {names}.}}',
                      { n: editedSince.length, names: docNames(editedSince) },
                    )}
                  </p>
                )}
              </div>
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
                ) : !replaced.length ? (
                  t('Import {n, plural, one {# document} other {# documents}}', { n: toImport })
                ) : !added ? (
                  t('Replace {n, plural, one {# document} other {# documents}}', {
                    n: replaced.length,
                  })
                ) : (
                  t('Import {added}, replace {n, plural, one {# document} other {# documents}}', {
                    added,
                    n: replaced.length,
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
