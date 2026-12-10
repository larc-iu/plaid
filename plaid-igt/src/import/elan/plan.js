// Moved to plaid-convert/src/igt/import/elan/plan.js, but for the
// ids a plan is made with: the package takes them from its caller, and the
// app mints them here (the client's uuidv7) unless a caller gives its own.
import { uuidv7 } from '../../../../plaid-client-js/src/ids.js';
import {
  planElanProject as planElanProjectWith,
  planElanAddition as planElanAdditionWith,
} from '../../../../plaid-convert/src/igt/import/elan/plan.js';

export * from '../../../../plaid-convert/src/igt/import/elan/plan.js';

/** The package's planElanProject, with `mint` the client's uuidv7 unless given. */
export const planElanProject = (build, projectName, { mint = uuidv7, ...options } = {}) =>
  planElanProjectWith(build, projectName, { ...options, mint });

/** The package's planElanAddition, with `mint` the client's uuidv7 unless given. */
export const planElanAddition = (build, snapshot, { mint = uuidv7, ...options } = {}) =>
  planElanAdditionWith(build, snapshot, { ...options, mint });
