// The noun a count is followed by. A regular noun is given as its singular
// ("entry", "project"), an irregular one as a [singular, plural] pair from the
// caller (['person', 'people'], ['address', 'addresses']).
export const plural = (n, noun) => {
  if (Array.isArray(noun)) return n === 1 ? noun[0] : noun[1];
  if (n === 1) return noun;
  return /[^aeiou]y$/.test(noun) ? `${noun.slice(0, -1)}ies` : `${noun}s`;
};

// A whole number with its thousands grouped by commas, as English writes it
// ("1,204"), on every machine. What an English machine's toLocaleString
// wrote, fixed, since a count goes into stored labels and files.
export const groupedNumber = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

// A count and its noun, agreeing, the count written as English writes it:
// "1 text", "2 texts", "1,204 words". `many` is for a plural `plural` would
// not make ("entry", "entries" it does: "person", "people" it does not).
// English only, for the apps not yet translated, and for audit labels and
// README text that stay English: a translated screen uses a plural message
// (lib/i18n.js).
// i18n-ignore
export const countOf = (n, one, many) =>
  // i18n-ignore
  `${groupedNumber(n)} ${many === undefined ? plural(n, one) : n === 1 ? one : many}`;
