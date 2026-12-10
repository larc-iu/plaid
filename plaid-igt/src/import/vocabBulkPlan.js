// Moved to plaid-convert/src/igt/import/vocabBulkPlan.js, but for the
// ids a plan is made with: the package takes them from its caller, and the
// app mints them here (the client's uuidv7) unless a caller gives its own.
import { uuidv7 } from '../../../plaid-client-js/src/ids.js';
import { planVocabAddition as planVocabAdditionWith } from '../../../plaid-convert/src/igt/import/vocabBulkPlan.js';

export * from '../../../plaid-convert/src/igt/import/vocabBulkPlan.js';

/** The package's planVocabAddition, with `mint` the client's uuidv7 unless given. */
export const planVocabAddition = (table, choices, snapshot, { mint = uuidv7, ...options } = {}) =>
  planVocabAdditionWith(table, choices, snapshot, { ...options, mint });
