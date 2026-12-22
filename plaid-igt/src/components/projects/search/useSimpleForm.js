import { useState } from 'react';
import { simplePattern } from '@/search/index.js';

/**
 * The state of the simple form over `domains` (searchDomains): one text, one
 * way to match it and one place to look. `written(values)` is the pattern for
 * it (simplePattern), '' while there is no text. It does not read a pattern
 * back, and starts empty. With `spaces`, a text of only spaces is one to look
 * for. `filled` says whether there is a text.
 */
export const useSimpleForm = (domains, { spaces = false } = {}) => {
  const [text, setText] = useState('');
  const [matchType, setMatchType] = useState('contains');
  const [domainId, setDomainId] = useState(domains[0]?.id ?? '');
  const domain = domains.find((d) => d.id === domainId) ?? domains[0];
  const filled = !!(spaces ? text : text.trim());
  const written = (values = false) =>
    filled && domain ? simplePattern({ text, matchType, domain, values }) : '';
  return { domains, text, setText, filled, matchType, setMatchType, domain, setDomainId, written };
};
