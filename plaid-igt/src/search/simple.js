// The simple form: one text, one way to match it and one place to look,
// written as a pattern. It never reads a pattern back: a search it wrote is
// known again by its text, and by writing it again.

import { fieldName, quote, regexLiteral } from './literals.js';
import { escapeJsRegex } from '../../../plaid-ui/src/lib/jsRegex.js';

const UNIT_OF_SCOPE = { word: 'w', morpheme: 'm', sentence: 's' };

const VALUES = {
  exact: (text) => quote(text),
  regex: (text) => regexLiteral(text),
  contains: (text) => regexLiteral(escapeJsRegex(text), true),
};

/**
 * The pattern for `text` matched as `matchType` (MATCH_TYPES) in `domain`
 * (searchDomains). `values` asks for the values it takes and how often each
 * occurs, rather than for the hits.
 */
export function simplePattern({ text, matchType, domain, values = false }) {
  const name = values ? '@a' : '';
  const value = VALUES[matchType](text);
  const by = (field) => (values ? ` count by a.${field}` : '');
  if (domain.kind === 'lexicon') {
    // Entries are linked to words and to morphemes, and both are found.
    const linked = domain.units.map((u) => `${u}[entry=${value}]${name}`);
    const items = linked.length > 1 ? `( ${linked.join(' | ')} )` : linked[0];
    return `${items}${by('entry')}`;
  }
  const [unit, field] = {
    token: () => ['w', 'form'],
    morpheme: () => ['m', 'form'],
    span: () => [UNIT_OF_SCOPE[domain.scope], fieldName(domain.field)],
  }[domain.kind]();
  return `${unit}[${field}=${value}]${name}${by(field)}`;
}

/** The form's choices that write `pattern` for `text`, { text, matchType,
 * domain, values }, or null when none does. */
export const formOf = (pattern, text, domains) => {
  for (const domain of domains)
    for (const matchType of Object.keys(VALUES))
      for (const values of [false, true]) {
        const form = { text, matchType, domain, values };
        if (simplePattern(form) === pattern) return form;
      }
  return null;
};
