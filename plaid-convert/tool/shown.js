// The tool's edge, where the package's messages become text. The package's
// code says what it says as data, `{message, values}` (src/messages.js), and
// the tool's functions answer in English, shown by the package's own
// formatMessage. An error the package throws already says its English.

import { formatMessage, isMessage } from '../src/messages.js';

/**
 * `x` with every message in it, at any depth, in English: the result of a
 * conversion, a description or a loss report, as a person reads it. What
 * holds no message is the same object, and bytes and other objects that are
 * not plain data are left as they are.
 */
export const shown = (x) => {
  if (isMessage(x)) return formatMessage(x);
  if (Array.isArray(x)) {
    const out = x.map(shown);
    return out.some((v, i) => v !== x[i]) ? out : x;
  }
  if (x !== null && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype) {
    const entries = Object.entries(x).map(([k, v]) => [k, shown(v)]);
    return entries.some(([k, v]) => v !== x[k]) ? Object.fromEntries(entries) : x;
  }
  return x;
};

/** The clock's time, for a call that writes a time and is given none. */
export const clock = () => new Date().toISOString();

/**
 * The time is `now` in the tool's functions. A call naming it by the
 * package's own name (`exportedAt`) is refused rather than given the clock's
 * time in its place.
 */
export const noExportedAt = (options, who) => {
  if (options && 'exportedAt' in options) {
    throw new TypeError(`${who}: the time is now, not exportedAt`);
  }
};
