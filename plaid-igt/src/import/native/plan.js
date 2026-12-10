// Moved to plaid-convert/src/igt/import/native/plan.js, but for the
// ids a plan is made with: the package takes them from its caller, and the
// app mints them here (the client's uuidv7) unless a caller gives its own.
import { uuidv7 } from '../../../../plaid-client-js/src/ids.js';
import { planNativeProject as planNativeProjectWith } from '../../../../plaid-convert/src/igt/import/native/plan.js';

export * from '../../../../plaid-convert/src/igt/import/native/plan.js';

/** The package's planNativeProject, with `mint` the client's uuidv7 unless given. */
export const planNativeProject = (archive, { mint = uuidv7, ...options } = {}) =>
  planNativeProjectWith(archive, { ...options, mint });
