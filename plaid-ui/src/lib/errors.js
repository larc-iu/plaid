// Moved to plaid-convert/src/ui/lib/errors.js, whose words for an error are
// messages as data: here they are shown in the interface's language.
import { tm } from './i18n.js';
import {
  humanizeError as humanized,
  saysUnknownOutcome as says,
  signInError as signInSaid,
} from '../../../plaid-convert/src/ui/lib/errors.js';

export * from '../../../plaid-convert/src/ui/lib/errors.js';

/** What a person should read of `error`, `fallback` (a message or text) where nothing better. */
export const humanizeError = (error, fallback) => tm(humanized(error, fallback));

/** humanizeError for the sign-in screen. */
export const signInError = (error) => tm(signInSaid(error));

/** Whether `text` says an unknown outcome as humanizeError words it. */
export const saysUnknownOutcome = (text) => says(text, tm);
