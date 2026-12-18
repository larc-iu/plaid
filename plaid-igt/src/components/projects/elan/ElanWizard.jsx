// The ELAN import as a wizard: one question a screen (a layout's leftover
// tiers on one page), the likeliest answer preselected, a preview of a real
// sentence beside every step, and a review of the whole mapping in one table
// before Import. The questions and what each answer does are the pure
// wizard's (import/elan/wizard.js): every click here goes through its
// `answer`, so an assistant answering the same questions gets the same
// import, and one does: with an assistant chosen on the Files step, its
// turns fill the steps while they stay frozen, and its words are in a chat
// of their own beside them (ElanWizardAssistant.jsx). The run is
// useElanAdditionRun's, which the Praat and subtitle screen runs too.

import { useEffect, useRef, useState } from 'react';
import { RefreshCw, Square } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Input } from '@ui/components/ui/input';
import { cn } from '@ui/lib/utils';
import { TYPE } from '@ui/lib/typeScale.js';
import { isEnter } from '@ui/lib/chords.js';
import { msg, t, tm } from '@ui/lib/i18n.js';
import {
  examplesOf,
  FILES_STEP,
  glossFields,
  lexicalChoice,
  next as nextStep,
  pageOf,
  PHASES,
  posFields,
  QUESTION,
  REVIEW_STEP,
  SEPARATE,
  TIERS_PAGE,
} from '@/import/elan/wizard';
import { fieldTierEntries, TEXT_FROM } from '@/import/elan/session';
import { NAMED_ROLES, nodeLabel, ROLES, SCOPE_OF_ROLE } from '@/import/elan/schema';
import { defaultFieldName } from '@/import/elan/buildDocuments';
import { ROLE_CHOICES } from '@/import/elan/roleChoices';
import { fieldWorksFieldNames, suggestFieldNames } from '../../../import/elan/tierNaming';
import { similarField } from '../../../import/elan/fieldTargets';
import { existingFields } from '../../../domain/fieldInventory';
import { discoverExportLayers } from '../../../export/exportLayers';
import { getIgnoredTokensConfig } from '@/utils/tokenizationUtils';
import { notifyError, humanizeError } from '@/utils/feedback';
import { useServerLimits } from '@/hooks/useServerLimits';
import { FileDropZone, Panel } from '../ImportPanels.jsx';
import { ElanFiles } from './ElanFiles.jsx';
import { ElanWizardPreview } from './ElanWizardPreview.jsx';
import { ElanProblems } from './ElanTierReview.jsx';
import { RefusedFiles } from './RefusedFiles.jsx';
import { withoutOthers } from './splitPicked.js';
import { useElanWizard } from './useElanWizard';
import { AssistantChat, AssistantChoice } from './ElanWizardAssistant.jsx';
import { useWizardAssistant } from './useWizardAssistant.js';
import { AssistantMark } from '@ui/components/assistant/PlaidMarks.jsx';
import { useElanAdditionRun } from './useElanAdditionRun';
import { useImportVocabulary } from './useImportVocabulary';
import { glossFieldOf, posFieldOf } from '@/import/analysisVocabulary';
import { AdditionStatus } from './ElanAdditionRun.jsx';
import { ElanDone } from './ElanCleanup.jsx';
import { useMediaDurations } from './useMediaDurations';
import { useMediaSampleRates } from './useMediaSampleRates';
import { useRecordingConversion } from './useRecordingConversion';
import { elanCounts } from '@/import/elan/preview.js';

// What each phase of steps is called, on the strip.
const phaseLabel = (phase) =>
  ({
    [FILES_STEP]: t('Files'),
    [QUESTION.SAME]: t('Same tier'),
    [QUESTION.SENTENCES]: t('Sentences'),
    [QUESTION.WORDS]: t('Words'),
    [QUESTION.MORPHEMES]: t('Morphemes'),
    [TIERS_PAGE]: t('Other tiers'),
    [REVIEW_STEP]: t('Review'),
  })[phase];

const NEW_FIELD = '__new__';
// The review's menu values of a tier that is the gloss or the part of
// speech: a morpheme field with that flag.
const GLOSS = '__gloss__';
const POS = '__pos__';
const FLAG_OF = { [GLOSS]: 'gloss', [POS]: 'pos' };
// The menu, the gloss and the part of speech after the morpheme field.
const MENU = ROLE_CHOICES.flatMap(([value, label]) =>
  value === ROLES.MORPH_FIELD
    ? [
        [value, label],
        [GLOSS, msg('Gloss')],
        [POS, msg('Part of speech')],
      ]
    : [[value, label]],
);
const MENU_LABEL = Object.fromEntries(MENU);
/** A tier's example values, in the language font. */
const Examples = ({ values }) =>
  values.length > 0 && (
    <span className="mt-1 flex flex-wrap gap-1">
      {values.map((v) => (
        <span key={v} className="font-text rounded border bg-muted/40 px-1.5 text-sm" dir="auto">
          {v}
        </span>
      ))}
    </span>
  );

/** A tier as a choice names it: name, count, examples. */
const TierText = ({ tier, count, examples }) => (
  <>
    <span className="font-medium">{tier}</span>{' '}
    <span className="text-xs text-muted-foreground">
      {t('{n, plural, one {# annotation} other {# annotations}}', { n: count })}
    </span>
    <Examples values={examples} />
  </>
);

/**
 * The quiet mark of a choice the assistant set, there until the person
 * changes it.
 */
const SetByAssistant = () => (
  <span
    role="img"
    aria-label={t('Set by the assistant')}
    title={t('Set by the assistant')}
    className="inline-flex shrink-0 self-center opacity-60"
  >
    <AssistantMark className="h-3.5 w-3.5" />
  </span>
);

/** One choice of a question: a real radio and its label. */
const Option = ({ name, checked, onChoose, disabled, marked = false, children }) => (
  <label
    className={cn(
      'flex cursor-pointer items-start gap-3 rounded-md border px-3.5 py-2.5',
      checked ? 'border-primary bg-primary/5' : 'hover:border-primary/60',
    )}
  >
    <input
      type="radio"
      name={name}
      checked={checked}
      disabled={disabled}
      onChange={onChoose}
      className="mt-1 accent-primary"
    />
    <span className="min-w-0 flex-1">{children}</span>
    {checked && marked && <SetByAssistant />}
  </label>
);

/** Some files named, the first three and how many more. */
const filesText = (files) =>
  files.length > 3
    ? t('{files} and {n} more', { files: files.slice(0, 3).join(', '), n: files.length - 3 })
    : files.join(', ');

/** Files, and a line saying which, for a question asked of some of them. */
// The files of every layout that has one of `rows`: a tier two layouts share
// is asked once, for both. `fallback` where none has.
const filesOfRows = (s, rows, fallback) => {
  const keys = new Set(rows);
  const files = (s.comparison?.groups ?? [])
    .filter((g) => [...g.rowOf.values()].some((key) => keys.has(key)))
    .flatMap((g) => g.files.map((f) => f.fileName));
  return filesText(files.length ? files : fallback);
};

// The files a spine question's answer is for: those of the tier chosen.
const filesLine = (q, s) =>
  q.groups > 1 ? filesOfRows(s, q.value == null ? [] : [q.value], q.files) : null;

const StepTitle = ({ title, sub = null, help = null }) => (
  <div className="mb-3">
    <h2 className={cn(TYPE.section, 'outline-none')} tabIndex={-1}>
      {title}
    </h2>
    {sub && <p className="text-sm text-muted-foreground">{sub}</p>}
    {help && <p className="mt-1 max-w-prose text-sm text-muted-foreground">{help}</p>}
  </div>
);

// What a step's choices are and why these are the ones listed.
const spineHelp = (kind) =>
  ({
    [QUESTION.SENTENCES]: t(
      'Each annotation on the tier you pick becomes one sentence with its times. Listed are the top tiers of your files. The tiers under the one you pick come next.',
    ),
    [QUESTION.WORDS]: t(
      'Pick the tier with one annotation per word. Listed are the tiers directly under the sentence tier. With None, each sentence’s text is split into words at spaces.',
    ),
    [QUESTION.MORPHEMES]: t(
      'Pick the tier with one annotation per morpheme. Listed are the tiers directly under the word tier. With None, words are imported without morphemes.',
    ),
  })[kind];
/** Which tier holds the sentences, the words or the morphemes. */
const SpineStep = ({ q, session, onAnswer, marked = false }) => {
  const title = {
    [QUESTION.SENTENCES]: t('Sentences'),
    [QUESTION.WORDS]: t('Words'),
    [QUESTION.MORPHEMES]: t('Morphemes'),
  }[q.kind];
  return (
    <fieldset>
      <legend className="sr-only">{title}</legend>
      <StepTitle title={title} sub={filesLine(q, session)} help={spineHelp(q.kind)} />
      <div className="flex flex-col gap-2">
        {q.candidates.map((c) => (
          <Option
            key={c.row}
            name={q.id}
            checked={q.value === c.row}
            marked={marked}
            onChoose={() => onAnswer(c.row)}
          >
            <TierText {...c} />
          </Option>
        ))}
        {q.kind !== QUESTION.SENTENCES && (
          <Option
            name={q.id}
            checked={q.value === null}
            marked={marked}
            onChoose={() => onAnswer(null)}
          >
            <span className="font-medium">{t('None')}</span>
            {q.kind === QUESTION.WORDS && (
              <span className="ms-2 text-xs text-muted-foreground">{t('split at spaces')}</span>
            )}
          </Option>
        )}
      </div>
    </fieldset>
  );
};

/** Two tier names that read alike: keep both, or merge them as one. */
const SameStep = ({ q, onAnswer, marked = false }) => (
  <fieldset>
    <legend className="sr-only">{t('Same tier?')}</legend>
    <StepTitle
      title={t('Same tier?')}
      help={t(
        'These tiers sit in the same place in different files under different names. Merged, they are imported as one.',
      )}
    />
    <div className="mb-3 flex flex-col gap-2">
      {q.tiers.map((tier) => (
        <div key={tier.tier}>
          <TierText {...tier} />
        </div>
      ))}
    </div>
    <div className="flex flex-col gap-2">
      <Option
        name={q.id}
        checked={q.value === SEPARATE}
        marked={marked}
        onChoose={() => onAnswer(SEPARATE)}
      >
        {t('Keep both')}
      </Option>
      {q.names.map((name) => (
        <Option
          key={name}
          name={q.id}
          checked={q.value === name}
          marked={marked}
          onChoose={() => onAnswer(name)}
        >
          {t('Merge as “{name}”', { name })}
        </Option>
      ))}
    </div>
  </fieldset>
);

/**
 * The note under a new field's name that reads like a field the project
 * has, so a second "Gloss" beside "gloss" is not made without a word.
 */
const AlikeNote = ({ fields, scope, name }) => {
  const alike = scope && name ? similarField(fields, scope, name.trim()) : null;
  return alike ? (
    <span className="block text-xs text-muted-foreground">
      {t('new field, and this project already has “{name}”', { name: alike })}
    </span>
  ) : null;
};

/** A field name: one of the project's, or a new one typed. */
const FieldName = ({ tier, value, scope, fields, marks = {}, inventory, disabled, onName }) => {
  const label = t('Field for {name}', { name: tier });
  const known = fields[scope] ?? [];
  const [creating, setCreating] = useState(!known.includes(value));
  // Put in a field the project has from elsewhere (the gloss question, say):
  // that field, no longer a new one.
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    if (known.includes(value)) setCreating(false);
  }
  return (
    <span className="flex flex-wrap items-center gap-2">
      {known.length > 0 && (
        <select
          aria-label={label}
          className="h-8 rounded-md border bg-background px-2 text-sm"
          disabled={disabled}
          value={creating ? NEW_FIELD : value}
          onChange={(e) => {
            const next = e.target.value;
            setCreating(next === NEW_FIELD);
            // A new field starts with the tier's own name.
            onName(next === NEW_FIELD ? tier : next);
          }}
        >
          {known.map((name) => (
            <option key={name} value={name}>
              {marks[name] ?? name}
            </option>
          ))}
          <option value={NEW_FIELD}>{t('New field')}</option>
        </select>
      )}
      {(creating || !known.length) && (
        <Input
          aria-label={known.length ? t('New field name for {name}', { name: tier }) : label}
          value={value}
          disabled={disabled}
          className="h-8 w-44"
          onChange={(e) => onName(e.target.value)}
        />
      )}
      {(creating || !known.length) && <AlikeNote fields={inventory} scope={scope} name={value} />}
    </span>
  );
};

/**
 * The rows of the table by the layouts that have them, each group under the
 * names of those layouts' files: a tier two layouts share is one row,
 * answered once for both, and sits under both their files.
 */
const rowsByLayout = (s) => {
  const rows = (s.comparison?.nodes ?? []).filter((n) => n.annotationCount > 0);
  const groups = (s.comparison?.groups ?? []).map((g) => new Set(g.rowOf.values()));
  const files = (s.comparison?.groups ?? []).map((g) => g.files.map((f) => f.fileName));
  const out = new Map();
  for (const row of rows) {
    const of = groups.flatMap((g, i) => (g.has(row.key) ? [i] : []));
    const key = of.join(',');
    if (!out.has(key)) out.set(key, { key, files: of.flatMap((i) => files[i]), rows: [] });
    out.get(key).rows.push(row);
  }
  return [...out.values()];
};

const SELECT = 'h-8 rounded-md border bg-background px-2 text-sm';

/**
 * Tiers in a table, a row each: its name, its examples and what it becomes,
 * changeable. Review shows every tier, by the layouts that have them; the
 * Other tiers page a layout's leftover tiers, Imported and Left out. One
 * table for both. `sections` are `{key, title, rows}`, `onRow(key, value)`
 * puts `{role, name}` (with `gloss` or `pos`) on a row.
 */
const MappingTable = ({
  wiz,
  build,
  fields,
  inventory,
  disabled,
  sections,
  onRow,
  smallTitles,
  marked = () => false,
  why = () => null,
}) => {
  const s = wiz.session;
  const setRow = (key, role, name, flag = null) =>
    onRow(key, name != null ? { role, name, ...(flag ? { [flag]: true } : {}) } : { role });
  const lexical = new Set(s.lexical ?? []);
  // The project's own gloss and part-of-speech fields, marked as such where
  // a field name is chosen: the way to say it in such a project.
  const own = { gloss: wiz.wizard.options?.glossField, pos: wiz.wizard.options?.posField };
  const tierRow = (row) => {
    const role = s.roles[row.key] ?? ROLES.OFF;
    const flag = (s.gloss ?? []).includes(row.key)
      ? 'gloss'
      : (s.pos ?? []).includes(row.key)
        ? 'pos'
        : null;
    // Gloss and Part of speech only on a row under a layout's morphemes, and
    // only where the project has no field of it: its own field is the way.
    const menu = MENU.filter(
      ([value]) => !FLAG_OF[value] || (lexical.has(row.key) && !own[FLAG_OF[value]]),
    );
    const name = s.fieldNames[row.key] ?? '';
    const label = nodeLabel(row);
    const from = build?.textFrom?.[row.key];
    const scope = SCOPE_OF_ROLE[role];
    const examples = examplesOf(s, row).join(', ');
    const off = role === ROLES.OFF;
    const marks =
      scope === 'Morpheme'
        ? Object.fromEntries(
            [
              [own.gloss, t('{name}, the gloss', { name: own.gloss })],
              [own.pos, t('{name}, the part of speech', { name: own.pos })],
            ].filter(([n]) => n != null),
          )
        : {};
    return (
      <tr
        key={row.key}
        className="border-b align-top max-sm:flex max-sm:flex-col max-sm:gap-1 max-sm:py-2"
      >
        <td
          className="py-1.5 pe-3 max-sm:block max-sm:py-0"
          style={{ paddingInlineStart: `${row.depth * 12}px` }}
        >
          <span
            className={cn(
              'block truncate leading-8',
              off ? 'text-muted-foreground' : 'font-medium',
            )}
            title={label}
          >
            {label}
          </span>
          {why(row.key) && (
            <span className="block text-xs text-muted-foreground">{why(row.key)}</span>
          )}
        </td>
        <td className="py-1.5 pe-3 max-sm:block max-sm:py-0">
          <span
            className={cn('font-text block truncate leading-8', off && 'text-muted-foreground')}
            dir="auto"
            title={examples}
          >
            {examples}
          </span>
        </td>
        <td className="py-1.5 max-sm:block max-sm:py-0">
          <span className="flex flex-wrap items-center gap-2">
            <select
              aria-label={t('What {name} becomes', { name: label })}
              className={SELECT}
              disabled={disabled}
              // In the project's own field of it, the row is that field.
              value={flag && !own[flag] ? (flag === 'gloss' ? GLOSS : POS) : role}
              onChange={(e) => {
                const value = e.target.value;
                const next = FLAG_OF[value] ? ROLES.MORPH_FIELD : value;
                setRow(
                  row.key,
                  next,
                  NAMED_ROLES.has(next) ? name || defaultFieldName(row) : null,
                  FLAG_OF[value] ?? null,
                );
              }}
            >
              {menu.map(([value]) => (
                <option key={value} value={value}>
                  {t(MENU_LABEL[value])}
                </option>
              ))}
            </select>
            {scope && (
              <FieldName
                key={`${row.key}:${scope}`}
                tier={label}
                value={name}
                scope={scope}
                fields={fields}
                marks={marks}
                inventory={inventory}
                disabled={disabled}
                onName={(n) => setRow(row.key, role, n, flag && !own[flag] ? flag : null)}
              />
            )}
            {role === ROLES.ORTHOGRAPHY && (
              <Input
                aria-label={t('Orthography name for {name}', { name: label })}
                value={name}
                disabled={disabled}
                className="h-8 w-44"
                onChange={(e) => setRow(row.key, role, e.target.value)}
              />
            )}
            {role === ROLES.UTTERANCE && from && (
              <select
                aria-label={t('Text of {name}', { name: label })}
                className={SELECT}
                disabled={disabled}
                value={from.value}
                onChange={(e) => wiz.answer(`text:${row.key}`, e.target.value)}
              >
                <option value={TEXT_FROM.TIER}>{t('Text from this tier')}</option>
                <option value={TEXT_FROM.WORDS}>{t('Text from the words')}</option>
              </select>
            )}
            {marked(row.key) && <SetByAssistant />}
            {role === ROLES.UTTERANCE && from?.value === TEXT_FROM.WORDS && from.keepsField && (
              <FieldName
                key={`${row.key}:kept`}
                tier={label}
                value={name}
                scope={SCOPE_OF_ROLE[ROLES.SENTENCE_FIELD]}
                fields={fields}
                inventory={inventory}
                disabled={disabled}
                onName={(n) => setRow(row.key, role, n)}
              />
            )}
          </span>
        </td>
      </tr>
    );
  };
  return (
    <div className="overflow-x-auto">
      {/* A row a line from sm up, its cells stacked below it, so nothing is
          cut off in a narrow window. */}
      <table className="w-full table-fixed text-sm max-sm:block sm:min-w-[36rem]">
        <colgroup className="max-sm:hidden">
          <col className="w-[9rem] lg:w-[11rem]" />
          <col />
          <col className="w-[55%]" />
        </colgroup>
        <thead className="max-sm:hidden">
          <tr className="border-b text-start text-xs text-muted-foreground">
            <th className="py-1.5 pe-3 text-start font-medium">{t('Tier')}</th>
            <th className="py-1.5 pe-3 text-start font-medium">{t('Examples')}</th>
            <th className="py-1.5 text-start font-medium">{t('Becomes')}</th>
          </tr>
        </thead>
        {sections.map((section) => (
          <tbody key={section.key} className="max-sm:block">
            {section.title && (
              <tr className="max-sm:block">
                <th
                  colSpan={3}
                  scope="colgroup"
                  className={cn(
                    'truncate pb-1 pt-4 text-start text-xs font-medium text-muted-foreground max-sm:block',
                    smallTitles && 'uppercase tracking-wide',
                  )}
                  title={section.title}
                >
                  {section.title}
                </th>
              </tr>
            )}
            {section.rows.map(tierRow)}
          </tbody>
        ))}
      </table>
    </div>
  );
};

/** The whole mapping in one table, every row changeable. */
const ReviewStep = ({ wiz, build, fields, inventory, disabled }) => {
  const layouts = rowsByLayout(wiz.session);
  return (
    <div>
      <StepTitle title={t('Review')} />
      <MappingTable
        wiz={wiz}
        build={build}
        fields={fields}
        inventory={inventory}
        disabled={disabled}
        onRow={(key, value) => wiz.answer(`row:${key}`, value)}
        sections={layouts.map((layout) => ({
          key: layout.key,
          title: layouts.length > 1 ? filesText(layout.files) : null,
          rows: layout.rows,
        }))}
      />
    </div>
  );
};

/**
 * Which tier of the page is the gloss, or the part of speech: a radio each
 * and None, never preselected. The rows' own answers, read and written.
 */
const LexicalQuestion = ({ wiz, page, flag, disabled }) => {
  const choice = lexicalChoice(wiz.wizard, page.id, flag);
  if (!choice) return null;
  const legend =
    flag === 'gloss' ? t('Which tier is the gloss?') : t('Which tier is the part of speech?');
  const name = `${page.id}:${flag}`;
  const radio = (value, label) => (
    <label key={value ?? ''} className="flex cursor-pointer items-center gap-1.5 text-sm">
      <input
        type="radio"
        name={name}
        className="accent-primary"
        checked={choice.value === value}
        disabled={disabled}
        onChange={() => wiz.chooseLexical(page.id, flag, value)}
      />
      {label}
    </label>
  );
  return (
    <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <legend className="float-start me-4 text-sm font-medium">{legend}</legend>
      {choice.rows.map((r) => radio(r.row, r.tier))}
      {radio(null, t('None'))}
    </fieldset>
  );
};

/**
 * A layout's leftover tiers on one page: imported as shown, each row
 * changeable, and which is the gloss and the part of speech.
 */
const TiersPage = ({ wiz, page, build, fields, inventory, disabled, setByAssistant, problems }) => {
  const s = wiz.session;
  const byKey = new Map((s.comparison?.nodes ?? []).map((n) => [n.key, n]));
  const rows = page.questions.map((q) => byKey.get(q.row)).filter(Boolean);
  const imported = rows.filter((r) => (s.roles[r.key] ?? ROLES.OFF) !== ROLES.OFF);
  const left = rows.filter((r) => (s.roles[r.key] ?? ROLES.OFF) === ROLES.OFF);
  return (
    <div>
      <StepTitle
        title={t('Other tiers')}
        sub={
          page.groups > 1
            ? filesOfRows(
                s,
                page.questions.map((q) => q.row),
                page.files,
              )
            : null
        }
        help={t('Imported as shown. Change a row only if it looks wrong.')}
      />
      <MappingTable
        wiz={wiz}
        build={build}
        fields={fields}
        inventory={inventory}
        disabled={disabled}
        smallTitles
        onRow={wiz.answerRow}
        marked={(key) => {
          const q = page.questions.find((x) => x.row === key);
          return !!q && setByAssistant(q.id) && !(`row:${key}` in wiz.wizard.answers);
        }}
        // Left out by default for having several values per unit: a choice
        // to see, since a gloss or part-of-speech tier can be one.
        why={(key) =>
          (s.roles[key] ?? ROLES.OFF) === ROLES.OFF &&
          page.questions.find((x) => x.row === key)?.several
            ? t('several values per unit')
            : null
        }
        sections={[
          { key: 'imported', title: t('Imported'), rows: imported },
          { key: 'left', title: t('Left out'), rows: left },
        ].filter((x) => x.rows.length)}
      />
      {problems.length > 0 && (
        <div className="mt-4">
          <Panel tone="warning" title={t('Finish the mapping')}>
            <ul className="mt-1 list-inside list-disc text-xs">
              {problems.map(tm).map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </Panel>
        </div>
      )}
      <div className="mt-4 flex flex-col gap-2">
        <LexicalQuestion wiz={wiz} page={page} flag="gloss" disabled={disabled} />
        <LexicalQuestion wiz={wiz} page={page} flag="pos" disabled={disabled} />
      </div>
    </div>
  );
};

/**
 * The strip of steps, a chip a phase (PHASES): what is done can be gone back
 * to. The steps come by phase, so the chip lit only moves forward on Next.
 */
const StepStrip = ({ steps, phases, at, onGo, disabled }) => {
  const here = phases[steps.indexOf(at)];
  const kinds = PHASES.filter((p) => phases.includes(p));
  const isDone = (p) => PHASES.indexOf(p) < PHASES.indexOf(here);
  return (
    <ol className="mb-4 flex flex-wrap gap-1.5" aria-label={t('Steps')}>
      {kinds.map((p, i) => {
        const label = `${i + 1}. ${phaseLabel(p)}`;
        const cls = 'rounded-full border px-2.5 py-0.5 text-xs';
        return (
          <li key={p}>
            {isDone(p) ? (
              <button
                type="button"
                disabled={disabled}
                className={cn(
                  cls,
                  'border-primary text-primary hover:bg-primary/5 disabled:opacity-50',
                )}
                onClick={() => onGo(steps[phases.indexOf(p)])}
              >
                {label}
              </button>
            ) : (
              <span
                aria-current={p === here ? 'step' : undefined}
                className={cn(
                  cls,
                  p === here
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'text-muted-foreground',
                )}
              >
                {label}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
};

/**
 * The wizard for adding .eaf files to `project`, which it was read as.
 * `client` is the run's own client, `onProject` given the project as a run
 * left it.
 */
export const ElanWizard = ({ client, project, onProject, newProject = false }) => {
  const projectId = project.id;
  const projectHref = `/projects/${projectId}`;
  const fileInputRef = useRef(null);
  const cardRef = useRef(null);
  const [reading, setReading] = useState(false);
  const [refused, setRefused] = useState([]);
  const [mixQuality, setMixQuality] = useState('full');

  // The project's fields, the choices each tier question offers.
  const [setup] = useState(() => {
    const fields = existingFields(project);
    const names = Object.fromEntries(
      Object.entries(fields).map(([scope, list]) => [scope, list.map((f) => f.name)]),
    );
    const fieldLangs = discoverExportLayers(project).fieldLangs;
    // A new field is named as the FLEx importer would name it when the tier
    // is FieldWorks-shaped, else after the tier.
    const newName = (row) =>
      fieldWorksFieldNames(
        [{ key: row.key, name: defaultFieldName(row) }],
        Object.values(fieldLangs),
      )[row.key] ?? defaultFieldName(row);
    // Every tier placed on the project's own fields where it can be: by the
    // FieldWorks naming convention, then by a name that reads alike.
    const namesFor = (nodes, roles) => {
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
    // The project's morpheme field tied to the entries' gloss, which the
    // Gloss answer names.
    const glossField = glossFieldOf(project);
    const posField = posFieldOf(project);
    return {
      fields,
      names,
      options: {
        fields: names,
        newName,
        glossField,
        posField,
        schema: { skipEmptyTiers: true, namesFor },
      },
    };
  });

  const wiz = useElanWizard({
    options: setup.options,
    ignoredTokens: getIgnoredTokensConfig(project),
  });
  const helper = useWizardAssistant({
    client,
    projectId,
    wizard: wiz.wizard,
    setWizard: wiz.replace,
  });
  // While a turn is out the steps stay as they are, frozen.
  const frozen = helper.working;
  const limits = useServerLimits();
  const conversion = useRecordingConversion(wiz.setMediaFiles);
  const durations = useMediaDurations(wiz.mediaFiles);
  const sampleRates = useMediaSampleRates(wiz.mediaFiles);
  const glosses = glossFields(wiz.session);
  const poss = posFields(wiz.session);
  const vocab = useImportVocabulary({
    client,
    project,
    build: wiz.build,
    glossFields: glosses,
    posFields: poss,
  });
  // The box on Review, ticked until the person says otherwise.
  const [makeVocab, setMakeVocab] = useState(true);
  const vocabulary =
    makeVocab && vocab.counts && vocab.counts.entries + vocab.counts.links > 0
      ? { glossFields: glosses, posFields: poss }
      : null;
  const run = useElanAdditionRun({
    client,
    projectId,
    project,
    onProject,
    files: wiz.files,
    limits,
  });

  const at = wiz.wizard.at;
  const page = wiz.pages.find((p) => p.id === at) ?? null;
  // A page of a layout's other tiers holds tier questions only. Any other
  // page, a second sentence tier's words among them, is one question.
  const list = page?.questions[0]?.kind === QUESTION.TIER;
  const q = page && !list ? page.questions[0] : null;
  const steps = [FILES_STEP, ...wiz.pages.map((p) => p.id), REVIEW_STEP];
  const phases = [FILES_STEP, ...wiz.pages.map((p) => p.phase), REVIEW_STEP];
  const editable = run.status === 'idle' && !frozen;

  // On each new step the focus goes into it: to the chosen answer where the
  // step has one, else to its title, so Enter goes on from there whether
  // Next was pressed or clicked. Not on the first step, which takes nothing.
  const firstStep = useRef(true);
  useEffect(() => {
    if (firstStep.current) {
      firstStep.current = false;
      return;
    }
    const card = cardRef.current;
    const target = card?.querySelector('input[type="radio"]:checked') ?? card?.querySelector('h2');
    target?.focus({ preventScroll: true });
  }, [at]);

  // While a turn is out the steps are frozen: the focus, when it was in them
  // (or fell to the page), goes to the chat's Stop, and back into the step
  // when the turns are over.
  const tookFocus = useRef(false);
  useEffect(() => {
    const active = document.activeElement;
    const inSteps = !active || active === document.body || !!cardRef.current?.contains(active);
    if (frozen) {
      if (!inSteps) return;
      tookFocus.current = true;
      document.querySelector('[data-assistant-stop]')?.focus({ preventScroll: true });
      return;
    }
    if (!tookFocus.current) return;
    tookFocus.current = false;
    if (active && active !== document.body && !active.matches('[data-assistant-stop]')) return;
    const card = cardRef.current;
    const target = card?.querySelector('input[type="radio"]:checked') ?? card?.querySelector('h2');
    target?.focus({ preventScroll: true });
  }, [frozen]);

  const handleFiles = async (picked) => {
    if (!picked || picked.length === 0) return;
    const { kept, refused: others } = withoutOthers(picked);
    setRefused(others);
    if (!kept.length) return;
    setReading(true);
    try {
      await wiz.readFiles(kept);
    } catch (e) {
      console.error('ELAN read failed:', e);
      notifyError(humanizeError(e), t('Failed to read the files'));
    } finally {
      setReading(false);
    }
  };

  // A field or orthography with no name cannot be imported.
  const unnamed = (wiz.session.comparison?.nodes ?? []).some(
    (n) =>
      NAMED_ROLES.has(wiz.session.roles[n.key]) &&
      !String(wiz.session.fieldNames[n.key] ?? '').trim(),
  );
  // The problems a list page's rows make (two of its tiers in one field):
  // said there, and Next waits for them.
  const pageRows = new Set(list ? page.questions.map((x) => x.row) : []);
  const pageProblems = wiz.problems.filter((p) => p.values?.rows?.some((r) => pageRows.has(r)));
  const canNext =
    at === FILES_STEP
      ? !!wiz.files?.length && !reading
      : at !== REVIEW_STEP && !pageProblems.length;
  // The files the run makes a document of: an earlier import's file is
  // left out when it is kept.
  const toImport = (wiz.files || []).filter(
    (f) => !(run.priorMode === 'skip' && run.imported?.has(f.fileName)),
  ).length;
  const canRun =
    editable &&
    at === REVIEW_STEP &&
    !!wiz.build &&
    !unnamed &&
    !wiz.undecidedPairs.length &&
    !vocab.reading &&
    toImport > 0;

  const startImport = () =>
    run.start({
      build: wiz.build,
      mixQuality,
      proposeServiceDefaults: newProject,
      vocabulary,
      mapping: {
        vocabulary,
        roles: wiz.session.roles,
        fieldNames: wiz.session.fieldNames,
        textFrom: Object.fromEntries(
          Object.entries(wiz.build?.textFrom ?? {}).map(([key, from]) => [key, from.value]),
        ),
        files: (wiz.files || []).map((f) => f.fileName),
      },
    });

  const goNext = () => {
    if (frozen || !canNext) return;
    // From the files to the first step, and the chosen assistant's turns fill
    // the steps, one for each layout that has not had one.
    if (at === FILES_STEP && helper.pending(wiz.wizard)) {
      const first = nextStep(wiz.wizard);
      wiz.replace(first);
      helper.start(first);
    } else wiz.next();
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

  // The document the preview shows: of the step's layout.
  const previewDoc = page?.files?.[0] ?? null;

  return (
    // The review's table takes the page's whole width, with the preview
    // under it. Every other step has the preview beside it.
    <div
      className={cn(
        'grid gap-6',
        at === REVIEW_STEP ? 'grid-cols-1' : 'max-w-6xl lg:grid-cols-[minmax(0,1fr)_24rem]',
      )}
    >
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
      <section className="min-w-0">
        <StepStrip steps={steps} phases={phases} at={at} onGo={wiz.goTo} disabled={frozen} />
        <form
          ref={cardRef}
          className="rounded-lg border bg-card p-5"
          onSubmit={(e) => {
            e.preventDefault();
            goNext();
          }}
          onKeyDown={(e) => {
            // Enter on a choice or on the step's title goes on, as it does
            // in a text box.
            if (isEnter(e) && (e.target.type === 'radio' || e.target.tagName === 'H2')) {
              e.preventDefault();
              goNext();
            }
          }}
        >
          <fieldset disabled={frozen} className="contents">
            {at === FILES_STEP && (
              <div>
                <StepTitle title={t('Files')} />
                <div className="flex flex-col gap-3">
                  <RefusedFiles
                    names={refused}
                    to={`/projects/${projectId}/import-praat-subtitles`}
                    linkLabel={t('Add documents from Praat or subtitles')}
                  />
                  {wiz.files?.length ? (
                    <ElanFiles
                      plain
                      files={wiz.files}
                      mediaFiles={wiz.mediaFiles}
                      media={wiz.media}
                      durations={durations}
                      sampleRates={sampleRates}
                      mixQuality={mixQuality}
                      onMixQuality={setMixQuality}
                      maxBytes={limits?.mediaFileBytes ?? null}
                      editable={editable}
                      converting={conversion.converting}
                      documents={wiz.build?.documents ?? null}
                      imported={run.imported}
                      projectId={projectId}
                      priorMode={run.priorMode}
                      onPriorMode={run.setPriorMode}
                      onAddFiles={() => fileInputRef.current?.click()}
                      onRemoveEaf={wiz.removeEaf}
                      onRemoveMedia={wiz.removeMedia}
                      onConvert={conversion.convertRecordings}
                      onStopConverting={conversion.stopConverting}
                      recordMediaName={wiz.recordMediaName}
                      onRecordMediaName={wiz.setRecordMediaName}
                    />
                  ) : (
                    <FileDropZone
                      onFiles={handleFiles}
                      hint={t('Drop all your .eaf files and their recordings here.')}
                      onChoose={() => fileInputRef.current?.click()}
                      chooseLabel={t('Choose files')}
                    />
                  )}
                  {(reading || wiz.decoding) && (
                    <p className="text-sm text-muted-foreground" aria-live="polite">
                      {wiz.decoding
                        ? t('Converting {name} to PCM WAV.', { name: wiz.decoding })
                        : t('Reading files…')}
                    </p>
                  )}
                </div>
              </div>
            )}
            {q?.kind === QUESTION.SAME && (
              <SameStep
                q={q}
                marked={helper.setByAssistant(q.id)}
                onAnswer={(v) => wiz.answer(q.id, v, { stay: true })}
              />
            )}
            {(q?.kind === QUESTION.SENTENCES ||
              q?.kind === QUESTION.WORDS ||
              q?.kind === QUESTION.MORPHEMES) && (
              <SpineStep
                q={q}
                session={wiz.session}
                marked={helper.setByAssistant(q.id)}
                onAnswer={(v) => wiz.answer(q.id, v, { stay: true })}
              />
            )}
            {list && (
              <TiersPage
                wiz={wiz}
                page={page}
                build={wiz.build}
                fields={setup.names}
                inventory={setup.fields}
                disabled={!editable}
                setByAssistant={helper.setByAssistant}
                problems={pageProblems}
              />
            )}
            {at === REVIEW_STEP && (
              <div className="flex flex-col gap-4">
                <ReviewStep
                  wiz={wiz}
                  build={wiz.build}
                  fields={setup.names}
                  inventory={setup.fields}
                  disabled={!editable}
                />
                {wiz.undecidedPairs.length > 0 && (
                  <p className="text-sm">
                    {t('Not decided: {pairs}.', {
                      pairs: wiz.undecidedPairs.map((names) => names.join(' / ')).join(', '),
                    })}{' '}
                    <button
                      type="button"
                      className="underline underline-offset-2"
                      onClick={() =>
                        wiz.goTo(
                          wiz.questions.find(
                            (x) => x.kind === QUESTION.SAME && !(x.id in wiz.wizard.answers),
                          )?.id,
                        )
                      }
                    >
                      {t('Same tier?')}
                    </button>
                  </p>
                )}
                {/* What is not imported is the table's muted rows. */}
                {vocab.counts && vocab.counts.entries + vocab.counts.links > 0 && (
                  <label className="flex flex-wrap items-baseline gap-x-2 text-sm">
                    <input
                      type="checkbox"
                      className="relative top-0.5 accent-primary"
                      checked={makeVocab}
                      disabled={!editable}
                      onChange={(e) => setMakeVocab(e.target.checked)}
                    />
                    <span className="font-medium">
                      {vocab.target
                        ? t('Add to “{name}”', { name: vocab.target.name })
                        : t('Create vocabulary')}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {vocab.target
                        ? t(
                            '{n, plural, one {# new entry} other {# new entries}}, {m, plural, one {# morpheme linked to an entry already there} other {# morphemes linked to entries already there}}',
                            { n: vocab.counts.entries, m: vocab.counts.links },
                          )
                        : t('{n, plural, one {# entry} other {# entries}}', {
                            n: vocab.counts.entries,
                          })}
                    </span>
                  </label>
                )}
                {vocab.failed && (
                  <p className="text-sm text-destructive">
                    {t('Could not read “{name}”. The import makes no entries.', {
                      name: vocab.target.name,
                    })}
                  </p>
                )}
                <ElanProblems
                  batch={{ build: wiz.build, problems: wiz.problems }}
                  plain
                  skipped={false}
                />
                {!!wiz.files?.length && toImport === 0 && !run.running && (
                  <p className="text-sm text-muted-foreground">
                    {t('Nothing will be added: every file was imported before and is kept.')}
                  </p>
                )}
                <AdditionStatus run={run} />
              </div>
            )}

            {
              <div className="mt-5 flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={wiz.back}
                  disabled={at === FILES_STEP || !editable}
                >
                  {t('Back')}
                </Button>
                <span className="flex-1" />
                {at === FILES_STEP && <AssistantChoice helper={helper} disabled={!editable} />}
                {at === REVIEW_STEP ? (
                  <>
                    <span className="text-xs text-muted-foreground">{elanCounts(wiz.build)}</span>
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
                        t('Import {n, plural, one {# document} other {# documents}}', {
                          n: toImport,
                        })
                      )}
                    </Button>
                  </>
                ) : (
                  <Button type="submit" disabled={!canNext}>
                    {t('Next')}
                  </Button>
                )}
              </div>
            }
          </fieldset>
        </form>
      </section>
      <aside className="min-w-0">
        <div className="rounded-lg border bg-card p-4">
          <ElanWizardPreview
            key={previewDoc ?? 'all'}
            build={at === FILES_STEP ? null : wiz.previewBuild}
            docId={previewDoc}
          />
        </div>
        {/* The chat, a box of its own: nothing of it is in the steps. */}
        {helper.service && at !== FILES_STEP && (
          <div className="mt-4 rounded-lg border bg-card p-4">
            <AssistantChat
              helper={helper}
              onGo={wiz.goTo}
              has={(id) => !!pageOf(wiz.wizard, id)}
              filesText={filesText}
            />
          </div>
        )}
      </aside>
    </div>
  );
};
