// Bulk Add as a plan, and its writes. `planVocabAddition` is what a table
// adds to a vocabulary and changes in it, a pure function of the table, the
// person's answers and a snapshot of the vocabulary (vocabBulk.js does the
// reading and the row-by-row decisions), sent by the shared sending code
// (ingest.js) in one transaction, refused when the vocabulary changed since
// its snapshot. Then the operation it goes under, and a whole run with no
// screen. The dialog (BulkAddDialog.jsx) shows the plan and sends it through
// the entry queue, and the fidelity round trip (e2e/fidelity/vocabTsv.mjs)
// and the converter run `bulkAddTable`, so a table goes into a vocabulary
// the same way from all three.

import { uuidv7 } from '@larc-iu/plaid-client';
import { readVocabFields } from '../domain/igtConfig.js';
import {
  FIELD_TYPES,
  humanizeFieldName,
  normalizeVocabFields,
  vocabTagsetByField,
} from '../domain/vocabFields.js';
import { t } from '@ui/lib/i18n.js';
import { sameConfig } from '@ui/domain/configCells.js';
import { ingestStructure, splitForIngest } from './ingest.js';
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

/**
 * Whether every field `entries` write to is, in `vocabulary` (as read), a
 * field a column may fill with the tagset the screen's `targets`
 * (`{fields, tagsets}`) gave it. When one is not, someone deleted the field
 * or changed its tagset since the screen read them, or the screen holds a
 * change to them not yet saved, and the plan could write under a field that
 * is not declared or a value a list refuses.
 */
export const sameTargets = (targets, vocabulary, entries) => {
  const fresh = snapshotTargets({ vocabulary });
  const mine = snapshotTargets(targets);
  const declared = new Set(bulkAddFieldNames(fresh.fields));
  const used = new Set(entries.flatMap((e) => Object.keys(e.values || {})));
  return [...used].every(
    (name) => declared.has(name) && sameConfig(fresh.tagsetFor(name), mine.tagsetFor(name)),
  );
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
 * Answers `{project, review, results, warnings}`.
 * `project` names the vocabulary's home and the vocabulary itself, with
 * `expected.timeModified`, the time the snapshot read: the write is refused
 * when the vocabulary has changed since, rather than merged. `items` are the
 * new entries, each under an id `mint` makes, and `setItemMetadata` the
 * values written on entries that exist (`{id, metadata}`, each key set).
 * `review` (client only) is `{entries, decisions, counts}`, what the dialog
 * shows row by row, so what is shown and what is written are one answer.
 * `results` is `{created, updated}`.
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
    review: { entries, decisions: plan.decisions, counts: plan.counts },
    results: { created: items.length, updated: plan.updates.length },
    warnings: [],
  };
}

/** A Bulk Add whose plan does not fit one request, refused before anything is sent. */
export class TableTooLarge extends Error {
  constructor() {
    super(t('This table is too large to add at once. Split it into smaller tables and add each.'));
    this.name = 'TableTooLarge';
  }
}

/**
 * The one request that carries a Bulk Add's `plan` within `limits` (as
 * `ingestLimitsFor` gives them), so that it lands whole or not at all and
 * core compares the vocabulary's time for all of it. Throws TableTooLarge,
 * before anything is sent, when it would take more than one.
 */
export const bulkAddParts = (plan, limits) => {
  const parts = splitForIngest(plan, limits);
  if (parts.length > 1) throw new TableTooLarge();
  return parts;
};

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
 * no screen: planned as the dialog plans (planVocabAddition) and sent as it
 * sends, through the shared sending code under its operation. `answers` are
 * the dialog's (bulkAddDefaults' shape), `limits` the request size
 * (`ingestLimitsFor`). Resolves `{plan, created, updated}`.
 */
export async function bulkAddTable(
  client,
  { vocabulary, rows, answers, overrides = {}, limits = undefined },
) {
  const plan = planVocabAddition({ rows }, { ...answers, overrides }, { vocabulary });
  const parts = bulkAddParts(plan, limits);
  const { created, updated } = plan.results;
  const operation = { label: bulkAddLabel(vocabulary.name), ...BULK_ADD_GROUP };
  await client.withOperation(
    operation.label,
    async (setMessage) => {
      await ingestStructure(client, plan, { operation, parts });
      setMessage(bulkAddMessage(created, updated));
    },
    BULK_ADD_GROUP,
  );
  return { plan, created, updated };
}
