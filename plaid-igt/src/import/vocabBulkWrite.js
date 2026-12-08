// Bulk Add as a plan, and its writes. `planVocabAddition` is what a table
// adds to a vocabulary and changes in it, a pure function of the table, the
// person's answers and a snapshot of the vocabulary (vocabBulk.js does the
// reading and the row-by-row decisions). Then the chunked creates and
// updates that write it, the operation they go under, and a whole run with
// no screen. The dialog (BulkAddDialog.jsx) shows the plan and sends its
// writes through the entry queue, planned once and rechecked on a resend,
// and the fidelity round trip (e2e/fidelity/vocabTsv.mjs) and the converter
// run `bulkAddTable`, so a table goes into a vocabulary the same way from
// all three.

import { metadataOps, uuidv7 } from '@larc-iu/plaid-client';
import { CHUNK } from '../domain/bulk.js';
import { readVocabFields } from '../domain/igtConfig.js';
import {
  FIELD_TYPES,
  humanizeFieldName,
  normalizeVocabFields,
  vocabTagsetByField,
} from '../domain/vocabFields.js';
import { followIds, settledId } from '@ui/domain/pendingIds.js';
import {
  DEFAULT_STRATEGIES,
  guessColumns,
  makeRefusal,
  makeValueNormalizer,
  planVocabImport,
  rowsToEntries,
} from './vocabBulk.js';

/** The operation group a Bulk Add writes under. */
export const BULK_ADD_GROUP = { kind: 'import', ref: 'format:table' };

/** The audit label of a Bulk Add into the vocabulary of this name. Stored, not shown. */
// i18n-ignore: stored
export const bulkAddLabel = (vocabularyName) => `Bulk add to ${vocabularyName || 'vocabulary'}`;

/** The operation's message in the History once the writes have landed. Stored as written. */
export const bulkAddMessage = (created, updated) =>
  // i18n-ignore: the operation's message in the History, stored as written
  `Bulk add: ${created.toLocaleString()} ${created === 1 ? 'entry' : 'entries'} added, ${updated} updated`;

/**
 * The fields a column may fill: every field but an Entry field, which holds a
 * reference to another entry that no spreadsheet column can supply.
 */
export const bulkAddFieldNames = (fields) =>
  fields.filter((f) => f.type !== FIELD_TYPES.ITEM).map((f) => f.name);

/**
 * The fields of the vocabulary a snapshot holds, and the tagset governing
 * each: the snapshot's own `fields` (the field list as a screen holds it,
 * normalizeVocabFields') and `tagsets` (field name to its tagset or null)
 * when it carries them, else as the vocabulary's config says.
 */
const snapshotTargets = ({ vocabulary, fields, tagsets }) => {
  const own = fields ?? normalizeVocabFields(readVocabFields(vocabulary?.config));
  const byField = tagsets
    ? new Map(Object.entries(tagsets))
    : vocabTagsetByField(own, vocabulary?.config);
  return { fields: own, tagsetFor: (name) => byField.get(name) ?? null };
};

/** The vocabulary's fields as its screen reads them, and the tagset governing each. */
export const vocabularyTargets = (vocabulary) => snapshotTargets({ vocabulary });

/**
 * The entries a table holds as the dialog reads it with `choices` (its
 * start row, header lines, each column's field and the values on every
 * row), each value normalized for the vocabulary of `snapshot` (a morph type
 * in the app's spelling, a value a closed tagset refuses left out). The
 * first half of planVocabAddition, which a screen may keep while only the
 * strategies, the capitals switch or a row's own answer change.
 */
export const tableEntries = (rows, choices, snapshot) => {
  const { tagsetFor } = snapshotTargets(snapshot);
  const { skip, hasHeader, subHeader, mapping, constants = {} } = choices;
  return rowsToEntries(rows, mapping, {
    skip,
    hasHeader,
    subHeader,
    normalizeValue: makeValueNormalizer(tagsetFor),
    constants,
  });
};

/**
 * What Bulk Add writes for a table, as an import structure: a pure function
 * of the table, the person's answers and a snapshot of the vocabulary.
 *
 * - `table` is `{rows}` (parseTable's), with `entries` (tableEntries of the
 *   same rows, choices and snapshot) when the caller already has them.
 * - `choices` are the dialog's answers (bulkAddDefaults' shape) and
 *   `overrides`, one row's own answer keyed by its line.
 * - `snapshot` is `{vocabulary, fields?, tagsets?}`. `vocabulary` is the
 *   vocabulary as `vocabLayers.get(id, true)` reads it: its `id`, `project`
 *   (its home), `config`, `timeModified` and `items`. `fields` and
 *   `tagsets` are the field list and each field's tagset as the screen
 *   holds them, when it holds an edit not yet read back, and otherwise come
 *   from the config. Nothing else of the vocabulary or its project goes into
 *   a decision.
 *
 * Answers `{project, entries, decisions, counts, results, warnings}`.
 * `project` names the vocabulary's home and the vocabulary itself, with
 * `expected.timeModified`, the time the snapshot read: the write is refused
 * when the vocabulary has changed since, rather than merged. `items` are the
 * new entries, each under an id `mint` makes, and `setItemMetadata` the
 * values written on entries that exist (`{id, metadata}`, each key set).
 * `decisions` and `counts` are what the review shows, row by row, so what is
 * shown and what is written are one answer.
 */
export function planVocabAddition(table, choices, snapshot, { mint = uuidv7 } = {}) {
  const { vocabulary } = snapshot;
  const { fields, tagsetFor } = snapshotTargets(snapshot);
  const entries = table.entries ?? tableEntries(table.rows, choices, snapshot);
  const plan = planVocabImport({
    entries,
    existingItems: vocabulary.items || [],
    fieldNames: bulkAddFieldNames(fields),
    caseInsensitive: !!choices.caseInsensitive,
    strategies: choices.strategies ?? DEFAULT_STRATEGIES,
    overrides: choices.overrides ?? {},
    refuses: makeRefusal(tagsetFor),
  });
  const items = plan.creates.map((c) => ({
    id: mint(),
    form: c.form,
    ...(Object.keys(c.metadata).length ? { metadata: c.metadata } : {}),
  }));
  return {
    project: {
      id: vocabulary.project ?? null,
      vocabs: [
        {
          id: vocabulary.id,
          expected: { timeModified: vocabulary.timeModified ?? null },
          items,
          setItemMetadata: plan.updates.map((u) => ({ id: u.id, metadata: u.patch })),
        },
      ],
    },
    entries,
    decisions: plan.decisions,
    counts: plan.counts,
    results: { created: items.length, updated: plan.updates.length },
    warnings: [],
  };
}

/** The one vocabulary a planVocabAddition plan writes into. */
const plannedVocabulary = (plan) => plan.project.vocabs[0];

/**
 * Write a plan: the creates through the uncapped bulk endpoint in chunks,
 * then the updates as bulk metadata patches. A chunk that fails leaves the
 * earlier ones in place, which is safe to re-run: the plan is computed
 * against the vocabulary as it stands, so a second pass sees the landed
 * entries as already present. An entry still being made when this was
 * planned is named by the server's id once its create has landed.
 *
 * `onProgress({created, updated, phase})` after each chunk, phase 'adding'
 * or 'updating'. Resolves `{created, updated}`.
 */
export async function writeBulkAdd(client, { specs, updates, onProgress = () => {} }) {
  let created = 0;
  let updated = 0;
  for (let i = 0; i < specs.length; i += CHUNK) {
    const chunk = specs.slice(i, i + CHUNK);
    await client.vocabItems.bulkCreate(
      chunk.map((c) => (c.metadata ? { ...c, metadata: followIds(c.metadata) } : c)),
    );
    created += chunk.length;
    onProgress({ created, updated, phase: 'adding' });
  }
  for (let i = 0; i < updates.length; i += CHUNK) {
    const chunk = updates.slice(i, i + CHUNK);
    await client.vocabItems.bulkUpdate(
      chunk.map((u) => ({ id: settledId(u.id), metadata: followIds(metadataOps(u.patch)) })),
    );
    updated += chunk.length;
    onProgress({ created, updated, phase: 'updating' });
  }
  return { created, updated };
}

/**
 * How Bulk Add reads `rows` (parseTable's) when nobody changes anything: the
 * table's start and header lines and each column's field (guessColumns), no
 * value on every row, case-sensitive matching, and the conservative
 * strategies (DEFAULT_STRATEGIES).
 */
export const bulkAddDefaults = (rows, fieldNames) => {
  const guess = guessColumns(rows, fieldNames, humanizeFieldName);
  return {
    skip: guess.skip,
    hasHeader: guess.hasHeader,
    subHeader: guess.subHeader,
    mapping: guess.mapping,
    constants: {},
    caseInsensitive: false,
    strategies: DEFAULT_STRATEGIES,
  };
};

/**
 * Bulk Add `rows` into `vocabulary` (a vocabLayers.get with its items) with
 * no screen: planned as the dialog plans, written as it writes, under its
 * operation. `answers` are the dialog's (bulkAddDefaults' shape).
 * Resolves `{entries, plan, created, updated}`.
 */
export async function bulkAddTable(client, { vocabulary, rows, answers, overrides = {} }) {
  const plan = planVocabAddition({ rows }, { ...answers, overrides }, { vocabulary });
  let done = { created: 0, updated: 0 };
  await client.withOperation(
    bulkAddLabel(vocabulary.name),
    async (setMessage) => {
      done = await writeBulkAdd(client, plannedWrites(plan));
      setMessage(bulkAddMessage(done.created, done.updated));
    },
    BULK_ADD_GROUP,
  );
  return { entries: plan.entries, plan, ...done };
}

/**
 * A planVocabAddition plan as writeBulkAdd's `{specs, updates}`: the new
 * entries under the ids the plan minted, then the values set on entries
 * that exist.
 */
export const plannedWrites = (plan) => {
  const vocab = plannedVocabulary(plan);
  return {
    specs: vocab.items.map((it) => ({ ...it, vocabLayerId: vocab.id })),
    updates: vocab.setItemMetadata.map((u) => ({ id: u.id, patch: u.metadata })),
  };
};
