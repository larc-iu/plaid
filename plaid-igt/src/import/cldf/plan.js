// Moved to plaid-convert/src/igt/import/cldf/plan.js, but for the
// ids a plan is made with: the package takes them from its caller, and the
// app mints them here (the client's uuidv7) unless a caller gives its own.
import { uuidv7 } from '../../../../plaid-client-js/src/ids.js';
import { planCldfProject as planCldfProjectWith } from '../../../../plaid-convert/src/igt/import/cldf/plan.js';

export * from '../../../../plaid-convert/src/igt/import/cldf/plan.js';

/** The package's planCldfProject, with `mint` the client's uuidv7 unless given. */
export const planCldfProject = (build, projectName, { mint = uuidv7, ...options } = {}) =>
  planCldfProjectWith(build, projectName, { ...options, mint });
