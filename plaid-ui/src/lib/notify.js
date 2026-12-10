import { toast } from 'sonner';
import {
  humanizeError,
  isUnknownOutcome,
  saysUnknownOutcome,
  UNKNOWN_OUTCOME_TITLE,
} from './errors.js';
import { t, tm } from './i18n.js';

// The package's own toast primitives, for the screens that live here and for
// both apps, whose `utils/feedback` modules re-export them. No domain class
// imports these: a document reports through its `onError` callback and the
// screen that owns it decides what to show.

// A message the shared code (plaid-convert/src/messages.js) made is shown
// in the interface's language.
export const notifySuccess = (message, title, options) =>
  toast.success(tm(title) || tm(message), {
    ...(title ? { description: tm(message) } : {}),
    ...options,
  });

// Callers hand over either a client error or a message. `humanizeError` reads
// the status off the object where there is one, and parses it back out of the
// message where there is not, so a status reads as one sentence in every app
// and no toast shows an internal URL or a bare id. A write whose answer was
// lost did not fail as far as anyone knows, so its title says so instead of
// the caller's "Failed to ...", whether the caller handed over the error or
// the sentence humanizeError made of it.
//
// With no title the message itself is the title: a generic "Error" or
// "Warning" says nothing the toast's colour does not.
export const notifyError = (message, title, options) => {
  const said = humanizeError(message);
  if (isUnknownOutcome(message) || saysUnknownOutcome(said)) {
    return toast.error(t(UNKNOWN_OUTCOME_TITLE), { description: said, ...options });
  }
  return toast.error(tm(title) || said, { ...(title ? { description: said } : {}), ...options });
};

export const notifyWarning = (message, title, options) =>
  toast.warning(tm(title) || tm(message), {
    ...(title ? { description: tm(message) } : {}),
    ...options,
  });

// Neither good news nor bad: a run someone stopped, a state that simply is.
export const notifyInfo = (message, title, options) =>
  toast(tm(title) || tm(message), {
    ...(title ? { description: tm(message) } : {}),
    ...options,
  });

// A toast for work in flight, updated in place when the promise settles.
// `success` and `error` may be strings or functions of the settled value.
//
// Returns the promise it was given, not sonner's toast id: callers chain off
// it (`.catch(() => {})` where the failure is already on screen as this toast
// and must not surface a second time as an unhandled rejection).
export const notifyPromise = (promise, { loading, success, error }) => {
  toast.promise(promise, { loading, success, error });
  return promise;
};

// A toast carrying a single action button. sonner dismisses it on click.
// `kind` picks the variant, and a `duration` of Infinity makes it stick.
export const notifyWithAction = (
  message,
  title,
  { label, onClick, kind = 'success', duration = 15000 },
) => {
  const show = { success: toast.success, warning: toast.warning, error: toast.error }[kind];
  return show(title || message, {
    ...(title ? { description: message } : {}),
    duration,
    action: { label, onClick },
  });
};

// Close a toast shown with an `id` option.
export const dismissToast = (id) => toast.dismiss(id);
