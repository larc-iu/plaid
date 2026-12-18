// The ELAN import: the files, then one screen. On the left the file as ELAN
// shows it, a tier a row with what it becomes (ElanInElan.jsx), and the
// import's totals, changes and Import. On the right the same stretch as
// Plaid will show it, and with an assistant a chat that sets the same rows.
// Every row is filled by the importer's fixed rules, and every change goes
// through the pure table's `setRow` (import/elan/table.js). The run is
// useElanAdditionRun's, which the Praat and subtitle screen runs too.

import { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Square } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { cn } from '@ui/lib/utils';
import { TYPE } from '@ui/lib/typeScale.js';
import { t, tm } from '@ui/lib/i18n.js';
import {
  BECOMES,
  entryFields,
  glossFields,
  groupsOf,
  namesFor,
  rowOf,
  rowsOf,
  sharedNames,
} from '@/import/elan/table';
import { firstWith, openingOf, sentencesOf, stretchOf } from '@/import/elan/stretch';
import { batchOpening, rowSamples } from '@/import/elan/samples';
import { fieldTierEntries, TEXT_FROM } from '@/import/elan/session';
import { tierIdsIn } from '@/import/elan/schema';
import { fieldWorksFieldNames, suggestFieldNames } from '../../../import/elan/tierNaming';
import { similarField } from '../../../import/elan/fieldTargets';
import { existingFields } from '../../../domain/fieldInventory';
import { discoverExportLayers } from '../../../export/exportLayers';
import { getIgnoredTokensConfig } from '@/utils/tokenizationUtils';
import { notifyError, humanizeError } from '@/utils/feedback';
import { useServerLimits } from '@/hooks/useServerLimits';
import { FileDropZone } from '../ImportPanels.jsx';
import { ElanFiles } from './ElanFiles.jsx';
import { ElanPlaidPreview, PlaidHeading } from './ElanPlaidPreview.jsx';
import { ElanInElan, SharedNames } from './ElanInElan.jsx';
import { RefusedFiles } from './RefusedFiles.jsx';
import { withoutOthers } from './splitPicked.js';
import { useElanTable } from './useElanTable';
import { AssistantChat, AssistantChoice } from './ElanTableAssistant.jsx';
import { filesText } from './becomesLabels.js';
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
const CAPTION = 'text-xs font-semibold uppercase tracking-wide text-muted-foreground';

// The view of every tier of the batch, before the sets of files.
const ALL = 'all';

// A chip choosing the files shown, and the chosen one.
const CHIP = 'rounded-full border px-3 py-0.5 text-sm';
const CHIP_ON = 'border-primary bg-primary text-primary-foreground';
const CHIP_OFF = 'bg-background hover:border-primary/60';

// The line of the preview a row is, for lighting it.
const litOf = (r) => {
  if (!r) return null;
  if (r.becomes === BECOMES.SENTENCES) return { kind: 'sentence' };
  if (r.becomes === BECOMES.WORDS) return { kind: 'words' };
  if (r.becomes === BECOMES.MORPHEMES) return { kind: 'morphemes' };
  return r.name ? { kind: 'field', name: r.name.trim() } : null;
};

/**
 * The project's fields and the table's options, read once: the names a
 * field's box offers, a new field named as the FLEx importer would name a
 * FieldWorks-shaped tier, and every tier placed on the project's own fields
 * where it can be.
 */
const setupOf = (project) => {
  const fields = existingFields(project);
  const names = Object.fromEntries(
    Object.entries(fields).map(([scope, list]) => [scope, list.map((f) => f.name)]),
  );
  const fieldLangs = discoverExportLayers(project).fieldLangs;
  const namesForTiers = (nodes, roles) => {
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
  };
  return {
    fields: names,
    entryFields: entryFieldNames(project),
    glossField: glossFieldOf(project),
    schema: { skipEmptyTiers: true, namesFor: namesForTiers },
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
  const [reading, setReading] = useState(false);
  const [refused, setRefused] = useState([]);
  const [mixQuality, setMixQuality] = useState('full');
  const [at, setAt] = useState('files');
  const [options] = useState(() => setupOf(project));

  const tbl = useElanTable({ options, ignoredTokens: getIgnoredTokensConfig(project) });
  const helper = useTableAssistant({
    client,
    projectId,
    table: tbl.table,
    setTable: tbl.replace,
  });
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

  // The files shown: every tier of the batch (ALL), or a set of files with
  // the same tiers, one of its files and one of that file's sentences (null
  // for the opening one). With one set of files there is no ALL.
  const groups = useMemo(() => groupsOf(tbl.table), [tbl.table]);
  const rows = rowsOf(tbl.table);
  const [view, setView] = useState({ group: ALL, file: null, index: null });
  const [pointed, setPointed] = useState(null);
  // The row last pointed at or focused, which In Plaid follows in ALL.
  const [lastRow, setLastRow] = useState(null);
  const point = (key) => {
    setPointed(key);
    if (key) setLastRow(key);
  };
  const several = groups.length > 1;
  const all = several && view.group === ALL;
  const group = all
    ? null
    : (groups[Math.min(view.group === ALL ? 0 : view.group, Math.max(0, groups.length - 1))] ??
      null);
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
  const wordTiers = idsOf((r) => r.becomes === BECOMES.WORDS);
  const wordKey = wordTiers.join('\u0000');
  const opening = useMemo(
    () => (file ? openingOf(file, sentences, wordKey ? wordKey.split('\u0000') : []) : 0),
    [file, sentences, wordKey],
  );
  const index = Math.min(view.index ?? opening, Math.max(0, sentences.length - 1));
  const sentence = sentences[index] ?? null;
  const stretch = useMemo(
    () => (file && sentence ? stretchOf(file, sentence) : null),
    [file, sentence],
  );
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
  const doc = tbl.build?.documents.find((d) => d.id === plaidFile) ?? null;
  const docIndex =
    doc && plaidSentence ? doc.sentences.findIndex((s) => s.annotation === plaidSentence.id) : -1;

  const jump = (key) => {
    if (all) {
      // To the row's first annotation in its own set of files.
      const sample = samples?.[key];
      const gi = groups.findIndex((g) => g.files.includes(sample?.file));
      if (gi >= 0) {
        setView({ group: gi, file: sample.file, index: sample.index >= 0 ? sample.index : null });
      }
      return;
    }
    const r = groupRows.find((x) => x.key === key);
    if (!r || !file) return;
    const i = firstWith(file, sentences, tierIdsIn(r.row, file.fileName));
    if (i >= 0) setView((v) => ({ ...v, file: fileName, index: i }));
  };

  // The problems the pure module reports: beside the rows they name, the
  // rest above Import.
  const rowProblems = new Map();
  const otherProblems = [];
  for (const p of tbl.problems) {
    const keys = p.values?.rows;
    if (!keys?.length) otherProblems.push(tm(p));
    for (const k of keys ?? []) rowProblems.set(k, [...(rowProblems.get(k) ?? []), tm(p)]);
  }

  // Into the table, its caption takes the focus.
  useEffect(() => {
    if (at === 'table') tableRef.current?.focus({ preventScroll: true });
  }, [at]);

  const handleFiles = async (picked) => {
    if (!picked || picked.length === 0) return;
    const { kept, refused: others } = withoutOthers(picked);
    setRefused(others);
    if (!kept.length) return;
    setReading(true);
    try {
      await tbl.readFiles(kept);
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
  const canRun = editable && !!tbl.build && !tbl.problems.length && !vocab.reading && toImport > 0;

  const startImport = () =>
    run.start({
      build: tbl.build,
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

  const goOn = () => {
    if (!tbl.files?.length || reading) return;
    setAt('table');
    setView({ group: ALL, file: null, index: null });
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
      />
    );
  }

  const fileInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept=".eaf,audio/*,video/*"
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
        <h2 className={cn(TYPE.section, 'mb-3')}>{t('Files')}</h2>
        <div className="flex flex-col gap-3">
          <RefusedFiles
            names={refused}
            to={`/projects/${projectId}/import-praat-subtitles`}
            linkLabel={t('Add documents from Praat or subtitles')}
          />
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
            />
          ) : (
            <FileDropZone
              onFiles={handleFiles}
              hint={t('Drop all your .eaf files and their recordings here.')}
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
          <Button type="submit" disabled={!tbl.files?.length || reading}>
            {t('Next')}
          </Button>
        </div>
      </form>
    );
  }

  const nFiles = tbl.files?.length ?? 0;
  const hasGloss = glosses.length > 0;
  // The sentences whose text the build writes from their words, counted
  // from the build: the screen never says a sentence's text comes from a
  // tier when it does not. (Those of a tier read from its own values have
  // their line among the build's losses.)
  const fromWords = Object.entries(tbl.build?.textFrom ?? {}).flatMap(([key, e]) => {
    if (e.value !== TEXT_FROM.WORDS || !e.fromWords) return [];
    const values = { n: e.fromWords, tier: rowOf(tbl.table, key)?.label ?? key };
    return [
      e.keepsField
        ? t(
            '{n, plural, one {# sentence of “{tier}” takes its text from the words.} other {# sentences of “{tier}” take their text from the words.}} The values of the tier are kept as a sentence field.',
            values,
          )
        : t(
            '{n, plural, one {# sentence of “{tier}” takes its text from the words.} other {# sentences of “{tier}” take their text from the words.}}',
            values,
          ),
    ];
  });
  const losses = tbl.build
    ? [
        ...fromWords,
        ...tbl.build.warnings.map(tm),
        ...tbl.build.losses.map((l) =>
          tbl.build.documents.length > 1
            ? t('{line} ({documents})', { line: tm(l.text), documents: filesText(l.documents) })
            : tm(l.text),
        ),
      ]
    : [];
  const tiersInFile = file?.tiers.length ?? 0;
  const anySpeakers = !all && groupRows.some((r) => (group?.speakers[r.key] ?? 1) > 1);

  return (
    // Left, the file as ELAN shows it over the same stretch in Plaid, read
    // top to bottom. Right, the chat and the Import card, kept in view.
    // One column below lg: In ELAN, In Plaid, Assistant, Import.
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)]">
      {fileInput}
      <div className="flex min-w-0 flex-col gap-4">
        <fieldset disabled={frozen} className="contents">
          <section className={CARD} aria-labelledby="in-elan">
            <h2
              id="in-elan"
              ref={tableRef}
              tabIndex={-1}
              className={cn(CAPTION, 'mb-2 outline-none')}
            >
              {t('In ELAN')}
            </h2>
            {several && (
              <div className="mb-3 flex flex-col gap-1.5">
                <p className="text-sm text-muted-foreground">
                  {t(
                    '{n, plural, one {# file.} other {# files.}} Files with the same tiers share one view.',
                    { n: nFiles },
                  )}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    aria-pressed={all}
                    className={cn(CHIP, all ? CHIP_ON : CHIP_OFF)}
                    onClick={() => setView({ group: ALL, file: null, index: null })}
                  >
                    {t('{n, plural, one {All # file} other {All # files}}', { n: nFiles })}
                  </button>
                  {groups.map((g, i) => (
                    <button
                      key={g.id}
                      type="button"
                      aria-pressed={g === group}
                      className={cn(CHIP, g === group ? CHIP_ON : CHIP_OFF)}
                      onClick={() => setView({ group: i, file: null, index: null })}
                    >
                      {filesText(g.files)}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <ElanInElan
              rows={all ? rows : groupRows}
              speakers={all ? allSpeakers : (group?.speakers ?? {})}
              samples={samples}
              file={file}
              files={group?.files ?? []}
              sentences={sentences}
              index={index}
              stretch={stretch}
              namesFor={(key) => namesFor(tbl.table, key)}
              problemsOf={(key) => rowProblems.get(key) ?? []}
              pointed={pointed}
              disabled={!editable}
              onFile={(name) => setView((v) => ({ ...v, file: name, index: null }))}
              onIndex={(i) => setView((v) => ({ ...v, file: fileName, index: i }))}
              onRow={tbl.setRow}
              onPoint={point}
              onJump={jump}
            />
            <div className="mt-2 flex flex-col gap-1">
              <SharedNames shared={sharedNames(tbl.table)} />
              {anySpeakers && (
                <p className="text-xs text-muted-foreground">
                  {t(
                    '{n, plural, one {# tier} other {# tiers}} in the file, shown as {m}: each speaker has the same tiers.',
                    { n: tiersInFile, m: groupRows.length },
                  )}
                </p>
              )}
            </div>
          </section>
        </fieldset>
        <section className={CARD}>
          <div className="mb-2 flex min-w-0 items-center gap-2">
            <PlaidHeading />
            {several && plaidFile && (
              <span className="min-w-0 truncate text-xs text-muted-foreground" title={plaidFile}>
                {plaidFile}
              </span>
            )}
          </div>
          <ElanPlaidPreview
            doc={doc}
            index={docIndex}
            lit={litOf((all ? rows : groupRows).find((r) => r.key === pointed))}
            problems={tbl.problems.map(tm)}
          />
        </section>
      </div>
      <aside className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:self-start lg:overflow-y-auto">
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
            {losses.length > 0 && (
              <>
                <h3 className={cn(CAPTION, 'mt-4')}>{t('Changes on import')}</h3>
                <ul className="mt-1 flex flex-col gap-1 text-sm">
                  {losses.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </>
            )}
            {otherProblems.length > 0 && (
              <ul className="mt-3 flex flex-col gap-1 text-sm text-destructive">
                {otherProblems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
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
            {!!tbl.files?.length && toImport === 0 && !run.running && (
              <p className="mt-2 text-sm text-muted-foreground">
                {t('Nothing will be added: every file was imported before and is kept.')}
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
                <Button type="button" variant="outline" onClick={run.stop}>
                  <Square className="h-4 w-4" /> {t('Stop')}
                </Button>
              )}
              <Button type="button" onClick={startImport} disabled={!canRun}>
                {run.runError ? (
                  <>
                    <RefreshCw className="h-4 w-4" /> {t('Retry import')}
                  </>
                ) : (
                  t('Import {n, plural, one {# document} other {# documents}}', { n: toImport })
                )}
              </Button>
            </div>
          </section>
        </fieldset>
      </aside>
    </div>
  );
};
