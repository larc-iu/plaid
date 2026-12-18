// The ELAN import as a wizard: one question a screen, the likeliest answer
// preselected, a preview of a real sentence beside every step, and a review
// of the whole mapping in one table before Import. The questions and what
// each answer does are the pure wizard's (import/elan/wizard.js): every
// click here goes through its `answer`, so an assistant answering the same
// questions gets the same import, and one does (ElanWizardAssistant.jsx): with
// an assistant chosen on the Files step, its turns stand in for the steps
// until the person says No or chooses by hand. The run is
// useElanAdditionRun's, which the Praat and subtitle screen runs too.

import { useEffect, useRef, useState } from 'react';
import { RefreshCw, Square } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Input } from '@ui/components/ui/input';
import { cn } from '@ui/lib/utils';
import { TYPE } from '@ui/lib/typeScale.js';
import { isEnter } from '@ui/lib/chords.js';
import { msg, t } from '@ui/lib/i18n.js';
import {
  examplesOf,
  FILES_STEP,
  glossFields,
  posFields,
  QUESTION,
  REVIEW_STEP,
  SEPARATE,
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
import { FileDropZone } from '../ImportPanels.jsx';
import { ElanFiles } from './ElanFiles.jsx';
import { ElanWizardPreview } from './ElanWizardPreview.jsx';
import { ElanProblems } from './ElanTierReview.jsx';
import { RefusedFiles } from './RefusedFiles.jsx';
import { withoutOthers } from './splitPicked.js';
import { useElanWizard } from './useElanWizard';
import { AssistantChoice, AssistantTurn } from './ElanWizardAssistant.jsx';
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

// The steps in the order they come, by kind, as the strip above names them.
const KINDS = [
  FILES_STEP,
  QUESTION.SAME,
  QUESTION.SENTENCES,
  QUESTION.WORDS,
  QUESTION.MORPHEMES,
  QUESTION.TIER,
  REVIEW_STEP,
];
const kindOf = (step) => step.split(':')[0];
const kindLabel = (kind) =>
  ({
    [FILES_STEP]: t('Files'),
    [QUESTION.SAME]: t('Same tier'),
    [QUESTION.SENTENCES]: t('Sentences'),
    [QUESTION.WORDS]: t('Words'),
    [QUESTION.MORPHEMES]: t('Morphemes'),
    [QUESTION.TIER]: t('Other tiers'),
    [REVIEW_STEP]: t('Review'),
  })[kind];

const FIELD_ROLE_OF_SCOPE = Object.fromEntries(
  Object.entries(SCOPE_OF_ROLE).map(([role, scope]) => [scope, role]),
);
const ROLE_LABEL = Object.fromEntries(ROLE_CHOICES);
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
// The choice that fills a field as the gloss or the part of speech, and the
// field it fills.
const FlagChoice = ({ label, name }) => (
  <span className="flex flex-wrap items-baseline gap-x-2">
    <span className="font-medium">{label}</span>
    <span className="text-xs text-muted-foreground">{t('field “{name}”', { name })}</span>
  </span>
);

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

/** One choice of a question: a real radio and its label. */
const Option = ({ name, checked, onChoose, disabled, children }) => (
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
  </label>
);

/** Some files named, the first three and how many more. */
const filesText = (files) =>
  files.length > 3
    ? t('{files} and {n} more', { files: files.slice(0, 3).join(', '), n: files.length - 3 })
    : files.join(', ');

/** Files, and a line saying which, for a question asked of some of them. */
const filesLine = (q) => (q.groups > 1 ? filesText(q.files) : null);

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
const tierHelp = (level) =>
  t(
    '{level, select, Sentence {This tier has one annotation per sentence. It can become a sentence field, such as a translation, or be skipped.} Word {This tier has one annotation per word. It can become a word field or be skipped.} Morpheme {This tier has one annotation per morpheme. It can become a morpheme field or be skipped. The gloss and the part of speech also go into the vocabulary.} other {This tier can be imported with the sentences or skipped.}}',
    { level: level ?? 'none' },
  );

/** Which tier holds the sentences, the words or the morphemes. */
const SpineStep = ({ q, onAnswer }) => {
  const title = {
    [QUESTION.SENTENCES]: t('Sentences'),
    [QUESTION.WORDS]: t('Words'),
    [QUESTION.MORPHEMES]: t('Morphemes'),
  }[q.kind];
  return (
    <fieldset>
      <legend className="sr-only">{title}</legend>
      <StepTitle title={title} sub={filesLine(q)} help={spineHelp(q.kind)} />
      <div className="flex flex-col gap-2">
        {q.candidates.map((c) => (
          <Option
            key={c.row}
            name={q.id}
            checked={q.value === c.row}
            onChoose={() => onAnswer(c.row)}
          >
            <TierText {...c} />
          </Option>
        ))}
        {q.kind !== QUESTION.SENTENCES && (
          <Option name={q.id} checked={q.value === null} onChoose={() => onAnswer(null)}>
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
const SameStep = ({ q, onAnswer }) => (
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
      <Option name={q.id} checked={q.value === SEPARATE} onChoose={() => onAnswer(SEPARATE)}>
        {t('Keep both')}
      </Option>
      {q.names.map((name) => (
        <Option key={name} name={q.id} checked={q.value === name} onChoose={() => onAnswer(name)}>
          {t('Merge as “{name}”', { name })}
        </Option>
      ))}
    </div>
  </fieldset>
);

// A name typed in place, in a choice's own line: it reads as the name, with
// a rule under it to say it can be changed.
const INLINE_NAME =
  'min-w-0 rounded-none border-0 border-b border-dashed border-muted-foreground/60 bg-transparent p-0 font-medium outline-none focus:border-solid focus:border-primary';

// What a new field is, by the level it hangs at.
const newFieldText = (level) =>
  t(
    '{level, select, Sentence {new sentence field} Word {new word field} Morpheme {new morpheme field} other {new field}}',
    { level: level ?? 'none' },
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

/**
 * What one more tier becomes: a field of the project, a new one, or nothing.
 * `own` names the project's gloss and part-of-speech fields, `{gloss, pos}`,
 * each marked as such among the morpheme fields.
 */
const TierStep = ({ q, index, count, fields, own = {}, onAnswer }) => {
  const role = FIELD_ROLE_OF_SCOPE[q.level];
  const fresh = q.candidates.find((c) => c.new);
  // The name in the new field's box: the answer's when it is the new field.
  const [typed, setTyped] = useState(q.value.new ? q.value.name : (fresh?.name ?? ''));
  // A field answer that names none of the fields listed is the new one.
  const flag = q.value.gloss ? 'gloss' : q.value.pos ? 'pos' : null;
  const flagOf = (c) => (c.gloss ? 'gloss' : c.pos ? 'pos' : null);
  // name-ok: within one project, the answer against the fields offered
  const names = (c) => c.name === q.value.name;
  const isNew =
    !flag &&
    (!!q.value.new ||
      (!!fresh &&
        q.value.role === role &&
        !q.candidates.some((c) => !c.new && !flagOf(c) && c.role === role && names(c))));
  const chosen = (c) =>
    flagOf(c)
      ? flag === flagOf(c)
      : c.new
        ? isNew
        : !isNew && !flag && c.role === q.value.role && (c.role !== role || names(c));
  const ownFields = new Set((fields[q.level] ?? []).map((f) => f.name));
  const sub = [filesLine(q), t('{i} of {n}', { i: index + 1, n: count })]
    .filter(Boolean)
    .join(', ');
  return (
    <fieldset>
      <legend className="sr-only">{q.tier}</legend>
      <StepTitle title={q.tier} sub={sub} help={tierHelp(q.level)} />
      <div className="mb-3">
        <Examples values={q.examples} />
      </div>
      <div className="flex flex-col gap-2">
        {q.candidates.map((c) => (
          <Option
            key={c.new ? NEW_FIELD : c.gloss ? GLOSS : c.pos ? POS : `${c.role}:${c.name ?? ''}`}
            name={q.id}
            checked={chosen(c)}
            onChoose={() =>
              onAnswer(
                c.new
                  ? { role, name: typed, new: true }
                  : flagOf(c)
                    ? { role: c.role, name: c.name, [flagOf(c)]: true }
                    : c.name != null
                      ? { role: c.role, name: c.name }
                      : { role: c.role },
              )
            }
          >
            {c.gloss ? (
              <FlagChoice label={t('Gloss')} name={c.name} />
            ) : c.pos ? (
              <FlagChoice label={t('Part of speech')} name={c.name} />
            ) : c.new ? (
              <span className="flex flex-wrap items-baseline gap-x-2">
                <input
                  aria-label={t('Field name')}
                  value={typed}
                  size={Math.max(4, typed.length + 1)}
                  className={INLINE_NAME}
                  onChange={(e) => {
                    setTyped(e.target.value);
                    onAnswer({ role, name: e.target.value, new: true });
                  }}
                />
                <span className="text-xs text-muted-foreground">{newFieldText(q.level)}</span>
                {isNew && <AlikeNote fields={fields} scope={q.level} name={typed} />}
              </span>
            ) : c.role === ROLES.OFF ? (
              <span className="font-medium">{t('Skip')}</span>
            ) : c.role === role ? (
              <span className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-medium">{c.name}</span>
                {/* A field an earlier step named is new as well. */}
                {!ownFields.has(c.name) ? (
                  <span className="text-xs text-muted-foreground">{newFieldText(q.level)}</span>
                ) : q.level === 'Morpheme' && c.name === own.gloss ? (
                  <span className="text-xs text-muted-foreground">{t('the gloss')}</span>
                ) : q.level === 'Morpheme' && c.name === own.pos ? (
                  <span className="text-xs text-muted-foreground">{t('the part of speech')}</span>
                ) : null}
              </span>
            ) : (
              <span className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-medium">{t(ROLE_LABEL[c.role])}</span>
                {c.role === ROLES.ORTHOGRAPHY && (
                  <input
                    aria-label={t('Orthography name')}
                    value={chosen(c) ? (q.value.name ?? '') : (c.name ?? '')}
                    size={8}
                    className={INLINE_NAME}
                    onChange={(e) => onAnswer({ role: c.role, name: e.target.value })}
                  />
                )}
              </span>
            )}
          </Option>
        ))}
      </div>
    </fieldset>
  );
};

/** A field name: one of the project's, or a new one typed. */
const FieldName = ({ tier, value, scope, fields, inventory, disabled, onName }) => {
  const label = t('Field for {name}', { name: tier });
  const known = fields[scope] ?? [];
  const [creating, setCreating] = useState(!known.includes(value));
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
            if (next !== NEW_FIELD) onName(next);
          }}
        >
          {known.map((name) => (
            <option key={name} value={name}>
              {name}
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

/** The whole mapping in one table, every row changeable. */
const ReviewStep = ({ wiz, build, fields, inventory, disabled }) => {
  const s = wiz.session;
  const layouts = rowsByLayout(s);
  const setRow = (key, role, name, flag = null) =>
    wiz.answer(
      `row:${key}`,
      name != null ? { role, name, ...(flag ? { [flag]: true } : {}) } : { role },
    );
  const lexical = new Set(s.lexical ?? []);
  const tierRow = (row) => {
    const role = s.roles[row.key] ?? ROLES.OFF;
    const flag = (s.gloss ?? []).includes(row.key)
      ? 'gloss'
      : (s.pos ?? []).includes(row.key)
        ? 'pos'
        : null;
    // Gloss and Part of speech only on a row under a layout's morphemes, and
    // only where the project has no field of it: its own field is the way.
    const own = { gloss: wiz.wizard.options?.glossField, pos: wiz.wizard.options?.posField };
    const menu = MENU.filter(
      ([value]) => !FLAG_OF[value] || (lexical.has(row.key) && !own[FLAG_OF[value]]),
    );
    const name = s.fieldNames[row.key] ?? '';
    const label = nodeLabel(row);
    const from = build?.textFrom?.[row.key];
    const scope = SCOPE_OF_ROLE[role];
    const examples = examplesOf(s, row).join(', ');
    const off = role === ROLES.OFF;
    return (
      <tr key={row.key} className="border-b align-top">
        <td className="py-1.5 pe-3" style={{ paddingInlineStart: `${row.depth * 12}px` }}>
          <span
            className={cn(
              'block truncate leading-8',
              off ? 'text-muted-foreground' : 'font-medium',
            )}
            title={label}
          >
            {label}
          </span>
        </td>
        <td className="py-1.5 pe-3">
          <span
            className={cn('font-text block truncate leading-8', off && 'text-muted-foreground')}
            dir="auto"
            title={examples}
          >
            {examples}
          </span>
        </td>
        <td className="py-1.5">
          <span className="flex flex-wrap items-center gap-2">
            <select
              aria-label={t('What {name} becomes', { name: label })}
              className={SELECT}
              disabled={disabled}
              value={flag === 'gloss' ? GLOSS : flag === 'pos' ? POS : role}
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
                inventory={inventory}
                disabled={disabled}
                onName={(n) => setRow(row.key, role, n, flag)}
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
    <div>
      <StepTitle title={t('Review')} />
      <table className="w-full table-fixed text-sm">
        <colgroup>
          <col className="w-[11rem]" />
          <col />
          <col className="w-[29rem]" />
        </colgroup>
        <thead>
          <tr className="border-b text-start text-xs text-muted-foreground">
            <th className="py-1.5 pe-3 text-start font-medium">{t('Tier')}</th>
            <th className="py-1.5 pe-3 text-start font-medium">{t('Examples')}</th>
            <th className="py-1.5 text-start font-medium">{t('Becomes')}</th>
          </tr>
        </thead>
        {layouts.map((layout) => (
          <tbody key={layout.key}>
            {layouts.length > 1 && (
              <tr>
                <th
                  colSpan={3}
                  scope="colgroup"
                  className="truncate pb-1 pt-4 text-start text-xs font-medium text-muted-foreground"
                  title={layout.files.join(', ')}
                >
                  {layout.files.length > 3
                    ? t('{files} and {n} more', {
                        files: layout.files.slice(0, 3).join(', '),
                        n: layout.files.length - 3,
                      })
                    : layout.files.join(', ')}
                </th>
              </tr>
            )}
            {layout.rows.map(tierRow)}
          </tbody>
        ))}
      </table>
    </div>
  );
};

/**
 * The strip of steps: what is done can be gone back to. A kind is done when
 * one of its steps comes before the step the wizard is at, which holds also
 * when a second speaker's Words follow the Other tiers.
 */
const StepStrip = ({ steps, at, onGo }) => {
  const kinds = KINDS.filter((kind) => steps.some((s) => kindOf(s) === kind));
  const before = steps.slice(0, Math.max(0, steps.indexOf(at)));
  const isDone = (kind) => kind !== kindOf(at) && before.some((s) => kindOf(s) === kind);
  return (
    <ol className="mb-4 flex flex-wrap gap-1.5" aria-label={t('Steps')}>
      {kinds.map((kind, i) => {
        const label = `${i + 1}. ${kindLabel(kind)}`;
        const cls = 'rounded-full border px-2.5 py-0.5 text-xs';
        return (
          <li key={kind}>
            {isDone(kind) ? (
              <button
                type="button"
                className={cn(cls, 'border-primary text-primary hover:bg-primary/5')}
                onClick={() => onGo(steps.find((s) => kindOf(s) === kind))}
              >
                {label}
              </button>
            ) : (
              <span
                aria-current={kind === kindOf(at) ? 'step' : undefined}
                className={cn(
                  cls,
                  kind === kindOf(at)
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
  const leading = helper.leading;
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
  const q = wiz.questions.find((x) => x.id === at) ?? null;
  const steps = [FILES_STEP, ...wiz.questions.map((x) => x.id), REVIEW_STEP];
  const editable = run.status === 'idle';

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
  const canNext =
    at === FILES_STEP
      ? !!wiz.files?.length && !reading
      : q?.kind === QUESTION.TIER && q.value.role !== ROLES.OFF && q.value.name != null
        ? !!String(q.value.name).trim()
        : at !== REVIEW_STEP;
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
    if (leading || !canNext) return;
    // From the files, the chosen assistant takes the first turn, while no
    // question has an answer. Back at the files later, Next goes on by hand
    // (Ask the assistant hands back).
    if (at === FILES_STEP && helper.service && !Object.keys(wiz.wizard.answers).length) {
      helper.ask();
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

  // The document the preview shows: of the layout the assistant's turn is
  // about, else of the step's.
  const previewDoc = (leading ? helper.turn?.files?.[0] : null) ?? q?.files?.[0] ?? null;

  // The tier questions of the step's layout, for "2 of 5".
  const tierQuestions =
    q?.kind === QUESTION.TIER
      ? wiz.questions.filter((x) => x.kind === QUESTION.TIER && x.group === q.group)
      : [];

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
        <StepStrip steps={steps} at={at} onGo={leading ? helper.goTo : wiz.goTo} />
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
          {leading && (
            <div>
              <StepTitle title={kindLabel(kindOf(at))} />
              <AssistantTurn
                helper={helper}
                kindLabel={kindLabel}
                filesText={filesText}
                newFieldText={newFieldText}
                alikeField={(scope, name) => similarField(setup.fields, scope, name.trim())}
              />
            </div>
          )}
          {!leading && helper.failed && (
            <p className="mb-3 text-sm text-muted-foreground" aria-live="polite">
              {t('The assistant gave no answer.')}
            </p>
          )}
          {!leading && at === FILES_STEP && (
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
          {!leading && q?.kind === QUESTION.SAME && (
            <SameStep q={q} onAnswer={(v) => wiz.answer(q.id, v, { stay: true })} />
          )}
          {!leading &&
            (q?.kind === QUESTION.SENTENCES ||
              q?.kind === QUESTION.WORDS ||
              q?.kind === QUESTION.MORPHEMES) && (
              <SpineStep q={q} onAnswer={(v) => wiz.answer(q.id, v, { stay: true })} />
            )}
          {!leading && q?.kind === QUESTION.TIER && (
            <TierStep
              key={q.id}
              q={q}
              fields={setup.fields}
              own={{ gloss: setup.options.glossField, pos: setup.options.posField }}
              index={tierQuestions.indexOf(q)}
              count={tierQuestions.length}
              onAnswer={(v) => wiz.answer(q.id, v, { stay: true })}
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
              <AdditionStatus run={run} />
            </div>
          )}

          {!leading && (
            <div className="mt-5 flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={wiz.back}
                disabled={at === FILES_STEP || !editable}
              >
                {t('Back')}
              </Button>
              {q && helper.service && (
                <Button type="button" variant="ghost" onClick={helper.ask}>
                  <AssistantMark className="h-4 w-4" />
                  {t('Ask the assistant')}
                </Button>
              )}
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
          )}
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
      </aside>
    </div>
  );
};
