// Bulk Add's writes, beside its planning (vocabBulk.js): the specs a plan
// creates, the chunked creates and updates, the operation they go under, and
// a whole run with no screen. The dialog (BulkAddDialog.jsx) sends the writes
// through the entry queue, planned once and rechecked on a resend, and the
// fidelity round trip (e2e/fidelity/vocabTsv.mjs) and the converter run
// `bulkAddTable`, so a table goes into a vocabulary the same way from all
// three.

import { metadataOps } from '@larc-iu/plaid-client';
import { CHUNK, withMintedIds } from '../domain/bulk.js';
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

/** The vocabulary's fields as its screen reads them, and the tagset governing each. */
export const vocabularyTargets = (vocabulary) => {
  const fields = normalizeVocabFields(readVocabFields(vocabulary?.config));
  const byField = vocabTagsetByField(fields, vocabulary?.config);
  return { fields, tagsetFor: (name) => byField.get(name) ?? null };
};

/** The create specs of a plan's new entries, ids not yet minted. */
export const bulkAddCreates = (vocabularyId, creates) =>
  creates.map((c) => ({
    vocabLayerId: vocabularyId,
    form: c.form,
    ...(Object.keys(c.metadata).length ? { metadata: c.metadata } : {}),
  }));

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
  const { fields, tagsetFor } = vocabularyTargets(vocabulary);
  const fieldNames = bulkAddFieldNames(fields);
  const { skip, hasHeader, subHeader, mapping, constants, caseInsensitive, strategies } = answers;
  const entries = rowsToEntries(rows, mapping, {
    skip,
    hasHeader,
    subHeader,
    normalizeValue: makeValueNormalizer(tagsetFor),
    constants,
  });
  const plan = planVocabImport({
    entries,
    existingItems: vocabulary.items || [],
    fieldNames,
    caseInsensitive,
    strategies,
    overrides,
    refuses: makeRefusal(tagsetFor),
  });
  let done = { created: 0, updated: 0 };
  await client.withOperation(
    bulkAddLabel(vocabulary.name),
    async (setMessage) => {
      const specs = withMintedIds(bulkAddCreates(vocabulary.id, plan.creates));
      done = await writeBulkAdd(client, { specs, updates: plan.updates });
      setMessage(bulkAddMessage(done.created, done.updated));
    },
    BULK_ADD_GROUP,
  );
  return { entries, plan, ...done };
}
