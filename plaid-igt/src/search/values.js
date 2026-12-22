// A value in a pattern, read once for the query and once for this browser,
// through the translator every Plaid regex box uses (plaid-ui
// domain/javaRegex.js).

import { translatePattern } from '../../../plaid-ui/src/domain/javaRegex.js';

const translate = (v) => translatePattern(v.regex, { caseInsensitive: v.ignoreCase });

/** Why the regex cannot be read, or null when it can. */
export const regexError = (v) => translate(v).error ?? null;

/** Whether a text is the value, or matches it. */
export const valueMatches = (v, text) =>
  v.text != null
    ? text.normalize('NFC') === v.text.normalize('NFC')
    : new RegExp(translate(v).source, 'u').test(text);

/** The query's constraint for a value: the text itself, or a regex. */
export const valueSpec = (v) => (v.text != null ? v.text : { regex: translate(v).server });
