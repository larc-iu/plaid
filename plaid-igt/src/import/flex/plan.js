// Moved to plaid-convert/src/igt/import/flex/plan.js, but for the
// ids a plan is made with: the package takes them from its caller, and the
// app mints them here (the client's uuidv7) unless a caller gives its own.
import { uuidv7 } from '../../../../plaid-client-js/src/ids.js';
import { planFlexProject as planFlexProjectWith } from '../../../../plaid-convert/src/igt/import/flex/plan.js';

export * from '../../../../plaid-convert/src/igt/import/flex/plan.js';

/** The package's planFlexProject, with `mint` the client's uuidv7 unless given. */
export const planFlexProject = (source, choices, { mint = uuidv7, ...options } = {}) =>
  planFlexProjectWith(source, choices, { ...options, mint });
