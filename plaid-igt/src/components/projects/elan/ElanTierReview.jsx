// The review step of an ELAN import: what the batch holds, what each tier
// becomes, and what the run would write. Shared by the two importers (a new
// project, or new documents in an existing one), which differ only in what a
// field name means. `renderFieldControl` is that difference: a free-text name
// when the fields are about to be created, a picker over the project's own
// fields when they already exist.

import { useId, useState } from 'react';
import { ChevronDown, ChevronRight, CircleHelp } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Input } from '@ui/components/ui/input';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
} from '@ui/components/ui/select';
import { NAMED_ROLES, ROLES } from '@/import/elan/schema';
import { OFF_LABEL, ROLE_GROUPS } from '@/import/elan/roleChoices';
import { TEXT_FROM } from '@/import/elan/session';
import { Panel } from '../ImportPanels.jsx';
import { documentNames } from '../documentNames.js';
import { ElanSection } from './ElanSection.jsx';
import { t, tx, tm } from '@ui/lib/i18n.js';
import { shownNodeLabel } from './shownNodeLabel.js';
import { isEnter } from '@ui/lib/chords.js';

// The schema's names for how two tier names differ (differenceKind), as
// tokens a select can take.
const DIFFERS_BY = {
  'invisible characters': 'invisibleCharacters',
  'Unicode spelling': 'unicodeSpelling', // i18n-ignore: a key the schema returns
  capitalization: 'capitalization',
  spacing: 'spacing',
  'capitalization and spacing': 'capitalizationAndSpacing',
};

// The menu reports a role only when it changes, but choosing Sentences again
// for a tier that has it still means something: a TextGrid's tree is read
// again with that tier first, which can put tiers listed before it under it
// (useElanBatch's setRole). So that one item runs the choice itself, on the
// click or key that chooses it.
const choosingAgain = (choose) => ({
  onPointerUp: choose,
  onKeyDown: (e) => {
    if (isEnter(e) || e.key === ' ') choose();
  },
});

const ROLE_LABEL = Object.fromEntries(ROLE_GROUPS.flatMap(([, options]) => options));
const roleLabel = (role) => (ROLE_LABEL[role] ? t(ROLE_LABEL[role]) : role);

/** A row's name. */
const rowLabel = (node) => shownNodeLabel(node);

// At most this many lines say what a row's tier is in other files, and at
// most this many of its files are named before the rest are counted.
const LINES_SHOWN = 5;
const FILES_SHOWN = 5;

/**
 * What the rows that hold a row's tier in other files are mapped to: a line
 * for each name and role, with the files of every row that has them. At most
 * LINES_SHOWN of them, then a line that counts the rows not said.
 */
const otherLines = (node, byKey, roles) => {
  const lines = new Map();
  for (const other of (node.others ?? []).map((key) => byKey.get(key)).filter(Boolean)) {
    const role = roles[other.key] ?? null;
    const name = rowLabel(other);
    const id = JSON.stringify([name, role]);
    if (!lines.has(id)) {
      if (lines.size === LINES_SHOWN) continue;
      lines.set(id, { id, name, role, rows: 0, files: new Set() });
    }
    lines.get(id).rows += 1;
    for (const f of other.files ?? []) lines.get(id).files.add(f);
  }
  const said = [...lines.values()].reduce((n, l) => n + l.rows, 0);
  const more = (node.otherCount ?? said) - said;
  const out = [...lines.values()].map(({ id, name, role, files }) => ({
    id,
    text:
      role == null
        ? t('In {n, plural, one {# other file} other {# other files}}, “{name}” is not chosen.', {
            n: files.size,
            name,
          })
        : role === ROLES.OFF
          ? t(
              'In {n, plural, one {# other file} other {# other files}}, “{name}” is not imported.',
              {
                n: files.size,
                name,
              },
            )
          : t(
              'In {n, plural, one {# other file} other {# other files}}, “{name}” is mapped to {role}.',
              { n: files.size, name, role: roleLabel(role) },
            ),
  }));
  if (more > 0) {
    out.push({
      id: 'more',
      text: t('And {n, plural, one {# more tier} other {# more tiers}} in other files.', {
        n: more,
      }),
    });
  }
  return out;
};

/**
 * The files of a row, under it: the first FILES_SHOWN and how many more,
 * and all of them on Show all.
 */
const RowFiles = ({ id, files }) => {
  const [all, setAll] = useState(false);
  const long = files.length > FILES_SHOWN;
  return (
    <p id={id}>
      {!long || all
        ? files.join(', ')
        : t('{files} and {n} more', {
            files: files.slice(0, FILES_SHOWN).join(', '),
            n: files.length - FILES_SHOWN,
          })}
      {long && (
        <>
          {' '}
          <button
            type="button"
            className="underline decoration-dotted underline-offset-2 hover:text-foreground"
            onClick={() => setAll((v) => !v)}
          >
            {all
              ? t('Show the first {n}', { n: FILES_SHOWN })
              : t('Show all {n}', { n: files.length })}
          </button>
        </>
      )}
    </p>
  );
};

const NearMisses = ({ groups, choices, undecided, editable, onChoose }) => (
  <Panel
    tone={undecided.length ? 'error' : 'muted'}
    title={t('{n, plural, one {# pair} other {# pairs}} of tier names read alike', {
      n: groups.length,
    })}
  >
    <p className="mt-1 text-xs">
      {t('Tiers are matched by exact name. These read alike, which usually means a typo.')}
    </p>
    <div className="mt-2 flex flex-col gap-2">
      {groups.map((g) => (
        <div key={g.fold} className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-medium">{g.names.join(' / ')}</span>
          <span className="text-muted-foreground">
            {t(
              'differ only in {kind, select, invisibleCharacters {invisible characters} unicodeSpelling {Unicode spelling} capitalization {capitalization} spacing {spacing} capitalizationAndSpacing {capitalization and spacing} other {{by}}}{why, select, mergeFirst {, but their parent tiers differ. Merge those first.} parents {, but their parent tiers differ, so they cannot be merged} types {, but ELAN gives them different types, so they cannot be merged} other {}}',
              {
                kind: DIFFERS_BY[g.differsBy] ?? 'other',
                by: g.differsBy,
                why: g.mergeable
                  ? 'none'
                  : g.mergeFirst
                    ? 'mergeFirst'
                    : g.parentsDiffer
                      ? 'parents'
                      : 'types',
              },
            )}
          </span>
          {g.mergeable && (
            <Select
              value={choices[g.fold] ?? ''}
              onValueChange={(v) => onChoose(g.fold, v)}
              disabled={!editable}
            >
              <SelectTrigger className="h-7 w-56 text-xs">
                <SelectValue placeholder={t('Decide…')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="separate">{t('Different tiers, keep both')}</SelectItem>
                {g.names.map((n) => (
                  <SelectItem key={n} value={n}>
                    {t('Same tier, merge as “{name}”', { name: n })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      ))}
    </div>
    {undecided.length > 0 && (
      <p className="mt-2 text-xs font-medium">{t('Decide each pair to continue.')}</p>
    )}
  </Panel>
);

/**
 * Step 2 of the review: what each tier becomes.
 *
 * @param batch  the useElanBatch state
 * @param editable  false while a run is in flight
 * @param renderFieldControl  (node, scope) => ReactNode for a tier in a named
 *                 role, and for a sentence tier whose values are kept as a
 *                 field when its text is from the words (scope 'Sentence')
 * @param rowNote  (node, scope) => {text, tone?}|null, what choosing this row's
 *                 name does to the project ("new field"), said on the row that
 *                 does it
 * @param toolbar  drawn above the rows (Suggest a mapping)
 */
export const ElanTierReview = ({
  step = 2,
  batch,
  editable,
  renderFieldControl = null,
  rowNote = null,
  toolbar = null,
}) => {
  const { files, nodes, roles, fieldNames } = batch;
  const [showEmpty, setShowEmpty] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  // The rows whose files are listed, by key.
  const [filesShown, setFilesShown] = useState(() => new Set());
  const toggleFiles = (key) =>
    setFilesShown((shown) => {
      const next = new Set(shown);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  // The id of a row's list of files, by its place in the table.
  const filesId = useId();
  const listOf = new Map(nodes.map((n, i) => [n.key, `${filesId}-files-${i}`]));
  // A corpus template carries tiers nobody has filled in, and a row with
  // nothing in it and nothing to decide is what makes the rest hard to read.
  // One that has been given a role stays in view whatever it holds.
  const isEmpty = (node) => !node.annotationCount && (roles[node.key] ?? ROLES.OFF) === ROLES.OFF;
  const emptyCount = nodes.filter(isEmpty).length;
  const shown = showEmpty ? nodes : nodes.filter((n) => !isEmpty(n));
  // A sentence row whose text is from the words keeps its values as a
  // sentence field, named as a field row's is.
  const keptScope = (node) =>
    roles[node.key] === ROLES.UTTERANCE && batch.textFrom?.[node.key]?.value === TEXT_FROM.WORDS
      ? 'Sentence'
      : undefined;
  const nameControl = (node, scope) =>
    renderFieldControl ? (
      renderFieldControl(node, scope)
    ) : (
      <Input
        aria-label={t('Name for {name}', { name: shownNodeLabel(node) })}
        value={fieldNames[node.key] ?? ''}
        disabled={!editable}
        onChange={(e) => batch.setName(node.key, e.target.value)}
        className="h-8 w-40 shrink-0"
      />
    );
  return (
    <>
      {batch.nearMissGroups.length > 0 && (
        <NearMisses
          groups={batch.nearMissGroups}
          choices={batch.nearMissChoices}
          undecided={batch.undecidedNearMisses}
          editable={editable}
          onChoose={batch.chooseNearMiss}
        />
      )}

      <ElanSection
        step={step}
        title={t('Tiers')}
        note={
          files.length === 1
            ? t('One file, {n, plural, one {# tier} other {# tiers}}.', { n: nodes.length })
            : nodes.every((n) => (n.fileCount ?? files.length) === files.length)
              ? t('{files} files with the same {n, plural, one {# tier} other {# tiers}}.', {
                  files: files.length,
                  n: nodes.length,
                })
              : t(
                  '{files} files, {n, plural, one {# tier} other {# tiers}}. Not every file has every tier.',
                  { files: files.length, n: nodes.length },
                )
        }
        aside={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            aria-label={t('About tier roles')}
            aria-expanded={showHelp}
            onClick={() => setShowHelp((v) => !v)}
          >
            <CircleHelp className="h-4 w-4" />
          </Button>
        }
      >
        {showHelp && (
          <p className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            {tx(
              'The tier mapped to <b>Sentences</b> carries the transcription: each of its annotations becomes one sentence, and their text becomes the document’s text. Words and morphemes divide that text further, time alignment gives the Media tab its segments, and a field holds one value per sentence, word or morpheme.',
              { b: (c) => <span className="font-medium">{c}</span> },
            )}
            {files.length > 1 &&
              ` ${t('Tiers are matched across files by name and type under the same parent. A speaker the file declares is left out of the name.')}`}
          </p>
        )}
        {toolbar}
        <div className="flex flex-col gap-2">
          {shown.map((node) => (
            <div key={node.key} className="flex flex-col gap-1">
              {/* The controls wrap below the tier's name before they squeeze it. */}
              <div className="flex flex-wrap items-center gap-2">
                <div
                  className="min-w-[12rem] flex-1 truncate text-sm"
                  style={{ paddingLeft: `${node.depth * 16}px` }}
                  title={[
                    node.tierIds.join(', '),
                    t('type {type}', { type: node.typeRef }),
                    node.stereotype ?? t('top level'),
                  ].join(' · ')}
                >
                  <span className="font-medium">{rowLabel(node)}</span>
                  <span className="ml-2 text-xs text-muted-foreground">
                    {t('{n, plural, one {# annotation} other {# annotations}}', {
                      n: node.annotationCount,
                    })}
                    {node.participants.length > 1
                      ? ` · ${t('{n} speakers', { n: node.participants.length })}`
                      : ''}
                    {node.fileCount < files.length && (
                      <>
                        {' · '}
                        <button
                          type="button"
                          className="inline-flex items-center gap-0.5 underline decoration-dotted underline-offset-2 hover:text-foreground"
                          aria-expanded={filesShown.has(node.key)}
                          aria-controls={
                            filesShown.has(node.key) ? listOf.get(node.key) : undefined
                          }
                          onClick={() => toggleFiles(node.key)}
                        >
                          {filesShown.has(node.key) ? (
                            <ChevronDown aria-hidden className="h-3 w-3 shrink-0" />
                          ) : (
                            <ChevronRight aria-hidden className="h-3 w-3 shrink-0" />
                          )}
                          {t('in {n} of {total} files', { n: node.fileCount, total: files.length })}
                        </button>
                      </>
                    )}
                  </span>
                </div>
                <div className="ms-auto flex flex-wrap items-center justify-end gap-2">
                  {NAMED_ROLES.has(roles[node.key]) && nameControl(node)}
                  {roles[node.key] === ROLES.UTTERANCE && batch.textFrom?.[node.key] && (
                    <Select
                      value={batch.textFrom[node.key].value}
                      disabled={!editable}
                      onValueChange={(v) => batch.setTextFrom(node.key, v)}
                    >
                      <SelectTrigger
                        className="h-8 w-auto shrink-0 gap-2"
                        aria-label={t('Text of {name}', { name: shownNodeLabel(node) })}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={TEXT_FROM.TIER}>{t('Text from this tier')}</SelectItem>
                        <SelectItem value={TEXT_FROM.WORDS}>{t('Text from the words')}</SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                  {keptScope(node) && nameControl(node, keptScope(node))}
                  <Select
                    value={roles[node.key] ?? ''}
                    disabled={!editable}
                    onValueChange={(v) => batch.setRole(node.key, v)}
                  >
                    <SelectTrigger
                      aria-label={t('{tier} becomes', { tier: rowLabel(node) })}
                      className={`h-8 w-44 shrink-0 ${
                        roles[node.key] == null
                          ? 'border-dashed border-muted-foreground/60 text-muted-foreground'
                          : ''
                      }`}
                    >
                      <SelectValue placeholder={t('Choose')} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ROLES.OFF}>{t(OFF_LABEL)}</SelectItem>
                      {ROLE_GROUPS.map(([group, options]) => (
                        <SelectGroup key={group}>
                          <SelectLabel>{t(group)}</SelectLabel>
                          {options.map(([value, label]) => (
                            <SelectItem
                              key={value}
                              value={value}
                              {...(value === ROLES.UTTERANCE && roles[node.key] === value
                                ? choosingAgain(() => batch.setRole(node.key, value))
                                : {})}
                            >
                              {t(label)}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              {(filesShown.has(node.key) || node.otherCount > 0) && (
                <div
                  className="flex flex-col gap-0.5 text-xs text-muted-foreground"
                  style={{ paddingLeft: `${node.depth * 16}px` }}
                >
                  {filesShown.has(node.key) && (
                    <RowFiles id={listOf.get(node.key)} files={node.files ?? []} />
                  )}
                  {otherLines(node, byKey, roles).map((line) => (
                    <p key={line.id}>{line.text}</p>
                  ))}
                </div>
              )}
              {(() => {
                const note = rowNote?.(node, keptScope(node));
                return note ? (
                  <p
                    className={`pe-[11.5rem] text-end text-xs ${
                      note.tone === 'warn' ? 'text-warning-foreground' : 'text-muted-foreground'
                    }`}
                  >
                    {note.text}
                  </p>
                ) : null;
              })()}
            </div>
          ))}
          {batch.notChosen?.size > 0 && (
            <p className="text-xs text-muted-foreground">
              {t('{n, plural, one {# tier to choose.} other {# tiers to choose.}}', {
                n: batch.notChosen.size,
              })}
            </p>
          )}
          {emptyCount > 0 && (
            <button
              type="button"
              onClick={() => setShowEmpty((v) => !v)}
              className="self-start text-xs text-muted-foreground hover:text-foreground hover:underline"
            >
              {showEmpty
                ? t('Hide {n, plural, one {# tier} other {# tiers}} with no annotations', {
                    n: emptyCount,
                  })
                : t('Show {n, plural, one {# tier} other {# tiers}} with no annotations', {
                    n: emptyCount,
                  })}
            </button>
          )}
        </div>
      </ElanSection>
    </>
  );
};

/**
 * What stands between the mapping and a good import. Nothing, usually.
 * What does not hold the import (warnings, tiers not imported) is plain, and
 * `plain` leaves out the pointer to Tiers, for the wizard, whose review has none.
 */
export const ElanProblems = ({ batch, plain = false, skipped = true }) => {
  const { build, problems } = batch;
  // The batch's warnings, then the documents' losses, each with its
  // documents where the batch makes several.
  const several = (build?.documents.length ?? 0) > 1;
  const lines = build
    ? [
        ...build.warnings.map(tm),
        ...build.losses.map((l) =>
          several ? `${tm(l.text)} (${documentNames(l.documents)})` : tm(l.text),
        ),
      ]
    : [];
  return (
    <>
      {problems.length > 0 && (
        <Panel tone="warning" title={t('Finish the mapping')}>
          <ul className="mt-1 list-inside list-disc text-xs">
            {problems.map(tm).map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Panel>
      )}

      {build && lines.length > 0 && (
        // Plain: the import goes through, and warm tones mean broken. What
        // the documents lose is said here, before the import, one line for
        // each kind with its count, never after it.
        <Panel title={t('{n, plural, one {# warning} other {# warnings}}', { n: lines.length })}>
          <ul className="mt-1 list-inside list-disc text-xs">
            {lines.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Panel>
      )}

      {skipped && build && build.stats.skipped.length > 0 && (
        <Panel
          title={(() => {
            const values = build.stats.skipped.reduce((n, s) => n + s.values, 0);
            const tiers = build.stats.skipped.length;
            return t(
              'Not imported: {values, plural, one {# annotation} other {# annotations}} on {tiers, plural, one {# tier} other {# tiers}}',
              { values, tiers },
            );
          })()}
        >
          {!plain && <p className="mt-1 text-xs">{t('Set to “Don’t import” in Tiers.')}</p>}
          <ul className="mt-2 list-inside list-disc text-xs text-muted-foreground">
            {build.stats.skipped.map((sk) => (
              <li key={sk.label}>
                {t('{tiers}: {n, plural, one {# annotation} other {# annotations}}', {
                  tiers: sk.tiers.join(', '),
                  n: sk.values,
                })}
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </>
  );
};
