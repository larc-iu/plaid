// The values a pattern looks for in their exact case, and the search that
// counts each in any case.
//
// `w[form="me"]` finds no "Me". Which other letter cases the project has is
// counted there and never guessed. The rule is fixed: every `field="text"` in
// brackets, `form` and the project's own fields alike, whose text has letters
// of two cases. Not `!=`, not a regular expression, not `entry`, which a word
// is linked to however the word itself is written, and nothing after `where`.

import { escapeJsRegex } from '../../../plaid-ui/src/lib/jsRegex.js';
import { fieldName, isEntryField, regexLiteral } from './literals.js';
import { parse } from './parser.js';

/** The most values of one pattern that are looked up in other cases. */
const LETTER_CASES_MAX = 5;

/**
 * [{ unit, field, text, named, anyCase, pattern }], each value once and in the
 * order written: `field` as a pattern writes it, `named` every text the pattern
 * itself looks for in that field, `anyCase` the test that finds the text in any
 * case, and `pattern` the search that counts the values it finds. Throws as
 * parse does.
 */
export function letterCases(src) {
  const found = [];
  const inCond = (c, unit) => {
    if (c.kind === 'not') inCond(c.arg, unit);
    else if (c.args) c.args.forEach((a) => inCond(a, unit));
    else if (c.kind === 'test' && c.op === '=' && c.value.text != null && !isEntryField(c.field)) {
      const { text } = c.value;
      const field = c.field.quoted ? fieldName(c.field.name) : c.field.name;
      if (!found.some((f) => f.unit === unit && f.field === field && f.text === text))
        found.push({ unit, field, text });
    }
  };
  const inSequence = (seq) => {
    for (const it of seq.items) {
      if (it.kind === 'group') it.alts.forEach(inSequence);
      if (it.kind !== 'unit') continue;
      if (it.cond) inCond(it.cond, it.unit);
      (it.parts ?? []).forEach(inSequence);
    }
  };
  inSequence(parse(src).seq);
  return found
    .filter(({ text }) => text.toLowerCase() !== text.toUpperCase())
    .slice(0, LETTER_CASES_MAX)
    .map(({ unit, field, text }) => {
      const anyCase = `${field}=${regexLiteral(`^${escapeJsRegex(text)}$`, true)}`;
      return {
        unit,
        field,
        text,
        named: found.filter((f) => f.unit === unit && f.field === field).map((f) => f.text),
        anyCase,
        pattern: `${unit}[${anyCase}]@a count by a.${field}`,
      };
    });
}
