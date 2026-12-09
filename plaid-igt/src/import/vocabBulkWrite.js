// Bulk Add with no screen: a table planned as the dialog plans it
// (vocabBulkPlan.js) and sent as it sends it, through the shared sending code
// (ingest.js) under its operation. The plan's own functions are re-exported
// here for the callers that read both from one module.

import { ingestStructure } from './ingest.js';
import {
  BULK_ADD_GROUP,
  bulkAddLabel,
  bulkAddMessage,
  bulkAddParts,
  planVocabAddition,
} from './vocabBulkPlan.js';

export * from './vocabBulkPlan.js';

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
