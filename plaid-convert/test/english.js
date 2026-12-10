// What the package says, read in English, for a test to compare with text:
// `x` with every message in it (src/messages.js), at any depth, shown by
// formatMessage. What holds no message is the same object, so a test can
// still find a value by identity, and bytes and objects that are not plain
// data are left as they are.

import { formatMessage, isMessage } from '../src/messages.js';

export const english = (x) => {
  if (isMessage(x)) return formatMessage(x);
  if (Array.isArray(x)) {
    const out = x.map(english);
    return out.some((v, i) => v !== x[i]) ? out : x;
  }
  if (x !== null && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype) {
    const entries = Object.entries(x).map(([k, v]) => [k, english(v)]);
    return entries.some(([k, v]) => v !== x[k]) ? Object.fromEntries(entries) : x;
  }
  return x;
};
