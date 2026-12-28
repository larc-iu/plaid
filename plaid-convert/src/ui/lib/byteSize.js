// A count of bytes for a person, as a message: "840 KB", "209.7 MB", "5 GB".
// Units of a thousand, one decimal at most, and none where it would be a
// zero, so that a limit set as 5 GB reads "5 GB".
import { message } from '../../messages.js';

const round = (n) => Math.round(n * 10) / 10;

export function byteSize(n) {
  if (n >= 1 && n < 1000) return message('{n, plural, one {# byte} other {# bytes}}', { n });
  // By the rounded number, or 999.97 MB would read "1000 MB".
  if (n && Math.round(n / 1000) < 1000)
    return message('{n, number} KB', { n: Math.round(n / 1000) });
  if (round(n / 1_000_000) < 1000) return message('{n, number} MB', { n: round(n / 1_000_000) });
  return message('{n, number} GB', { n: round(n / 1_000_000_000) });
}
