import { useState } from 'react';
import { simplePattern } from '@/search/index.js';

/**
 * The state of Bulk Edit's form over `domains` (searchDomains): one text, one
 * way to match it and one place to look. `written()` is the pattern for it
 * (simplePattern), '' while there is no text. A text of only spaces is one to
 * look for. `filled` says whether there is a text.
 */
export const useSimpleForm = (domains) => {
  const [text, setText] = useState('');
  const [matchType, setMatchType] = useState('contains');
  const [domainId, setDomainId] = useState(domains[0]?.id ?? '');
  const domain = domains.find((d) => d.id === domainId) ?? domains[0];
  const filled = !!text;
  const written = () => (filled && domain ? simplePattern({ text, matchType, domain }) : '');
  return {
    domains,
    text,
    setText,
    filled,
    matchType,
    setMatchType,
    domain,
    setDomainId,
    written,
  };
};
