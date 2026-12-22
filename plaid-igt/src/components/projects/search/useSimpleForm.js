import { useState } from 'react';
import { simplePattern } from '@/search/index.js';

/**
 * The state of the simple form over `domains` (searchDomains): one text, one
 * way to match it and one place to look. `written(values)` is the pattern for
 * it (simplePattern), '' while there is no text. It does not read a pattern
 * back. It starts empty, or as `opened`, a form that wrote one (formOf), and
 * `show(form)` fills it in with another, or empties its text for null. With
 * `spaces`, a text of only spaces is one to look for. `filled` says whether
 * there is a text.
 */
export const useSimpleForm = (domains, { spaces = false, opened = null } = {}) => {
  const [text, setText] = useState(opened?.text ?? '');
  const [matchType, setMatchType] = useState(opened?.matchType ?? 'contains');
  const [domainId, setDomainId] = useState((opened?.domain ?? domains[0])?.id ?? '');
  const domain = domains.find((d) => d.id === domainId) ?? domains[0];
  const filled = !!(spaces ? text : text.trim());
  const written = (values = false) =>
    filled && domain ? simplePattern({ text, matchType, domain, values }) : '';
  const show = (form) => {
    setText(form?.text ?? '');
    if (!form) return;
    setMatchType(form.matchType);
    setDomainId(form.domain.id);
  };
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
    show,
  };
};
