import { useMemo } from 'react';
import { patternMarks } from '@/search/index.js';
import { highlightPattern } from './patternSyntax.js';

/** A search pattern as text to read, coloured as the Search tab's box is.
 * `marked` when hits of it are beside it, whose colours it then explains. */
export const PatternText = ({ pattern, marked = false }) => {
  const html = useMemo(
    () => highlightPattern(pattern, marked ? patternMarks(pattern) : []),
    [pattern, marked],
  );
  return (
    <code
      dir="ltr"
      className="block whitespace-pre-wrap break-words font-mono text-xs"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
};
