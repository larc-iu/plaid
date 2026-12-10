// Moved to plaid-convert/src/igt/domain/alignmentTimes.js, whose problems are
// messages as data: here the two the screens show are in the app's language.
import { tm } from '../../../plaid-ui/src/lib/i18n.js';
import {
  overlapProblem as overlapSaid,
  rangeProblem as rangeSaid,
} from '../../../plaid-convert/src/igt/domain/alignmentTimes.js';

export * from '../../../plaid-convert/src/igt/domain/alignmentTimes.js';

/** Why a segment may not take these times, or null, in the app's language. */
export const rangeProblem = (...args) => tm(rangeSaid(...args));

/** Why a segment may not overlap another, or null, in the app's language. */
export const overlapProblem = (...args) => tm(overlapSaid(...args));
