// A plan of the assistant's that the page writes itself and finds out of date:
// what it changes was changed or deleted after the plan was made. The service
// settles such a plan as out of date (op `unmark` with a `reason`, plaid-ui
// assistant/jobs.js), so it needs to be told which failures are that.

import { t } from '@ui/lib/i18n.js';

/**
 * The error of a plan out of date. `reason` is a message (`message()`), one or
 * more whole sentences. The error reads in the person's language, and its
 * `outOfDate` is the reason itself: the assistant is told it in English, and
 * the card shows it in the reader's language (assistant/jobs.js).
 */
export const outOfDate = (reason) =>
  Object.assign(new Error(t('{reason} Nothing was written.', { reason })), {
    outOfDate: reason,
  });
