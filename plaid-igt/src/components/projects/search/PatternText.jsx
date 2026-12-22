import { useMemo } from 'react';
import { highlightPattern } from './patternSyntax.js';

/** A search pattern as text to read, coloured as the Search tab's box is. */
export const PatternText = ({ pattern }) => {
  const html = useMemo(() => highlightPattern(pattern), [pattern]);
  return (
    <code
      dir="ltr"
      className="block whitespace-pre-wrap break-words font-mono text-xs"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
};
