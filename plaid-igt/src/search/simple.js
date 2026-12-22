// The simple form: one text, one way to match it and one place to look,
// written as a pattern. It writes and never reads a pattern back.

import { fieldName, quote, regexLiteral } from './literals.js';
import { escapeJsRegex } from '../../../plaid-ui/src/lib/jsRegex.js';

const UNIT_OF_SCOPE = { word: 'w', morpheme: 'm', sentence: 's' };

const valueOf = (text, matchType) =>
  ({
    exact: () => quote(text),
    regex: () => regexLiteral(text),
    contains: () => regexLiteral(escapeJsRegex(text), true),
  })[matchType]();

/**
 * The pattern for `text` matched as `matchType` (MATCH_TYPES) in `domain`
 * (searchDomains). `values` asks for the values it takes and how often each
 * occurs, rather than for the hits.
 */
export function simplePattern({ text, matchType, domain, values = false }) {
  const name = values ? '@a' : '';
  const value = valueOf(text, matchType);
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
