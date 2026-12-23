// A value in a pattern, read once for the query and once for this browser,
// through the translator every Plaid regex box uses (plaid-ui
// domain/javaRegex.js).

import { regexTester, translatePattern } from '../../../plaid-ui/src/domain/javaRegex.js';

const optionsOf = (v) => ({ caseInsensitive: v.ignoreCase });
const translate = (v) => translatePattern(v.regex, optionsOf(v));

/** Why the regex cannot be read, or null when it can. */
export const regexError = (v) => translate(v).error ?? null;

const nfc = (text) => String(text).normalize('NFC');
const testerOf = (v) => {
  if (v.text == null) return regexTester(v.regex, optionsOf(v));
  const wanted = nfc(v.text);
  return (text) => nfc(text) === wanted;
};
const testers = new WeakMap();

/** Whether a text is the value `v` of a pattern (parser.js Value), or matches
 * it, as the server decides. */
export const valueMatches = (v, text) => {
  if (!testers.has(v)) testers.set(v, testerOf(v));
  return testers.get(v)(text);
};

/** The query's constraint for a value: the text itself, or a regex. */
export const valueSpec = (v) => (v.text != null ? v.text : { regex: translate(v).server });
