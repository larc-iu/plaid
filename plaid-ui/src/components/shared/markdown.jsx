import { useMemo } from 'react';
import { markdownToSafeHtml } from '../../lib/markdown.js';
import { cn } from '../../lib/utils.js';
import { partNode } from './markdownPart.js';
import './markdown.css';

const withParts = (html, markText) => {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode()) texts.push(walker.currentNode);
  for (const node of texts) {
    const parts = markText(node.data);
    if (!parts) continue;
    node.replaceWith(...parts.map((part) => partNode(part, !!node.parentElement.closest('a'))));
  }
  return body.innerHTML;
};

// React's window onto the app's one Markdown renderer (src/lib/markdown.js).
//
// `dangerouslySetInnerHTML` is safe here and only here: the string has already
// been through DOMPurify, which is the whole point of routing every caller
// through `markdownToSafeHtml`. Do not hand this raw HTML from anywhere else.
//
// Styling comes from the caller's className. `md-body` carries the compact
// defaults (headings, lists, tables, code); the assistant layers Tailwind
// Typography's `prose` on top of it. `quotedForms` sets quoted runs in the
// face for language data, and `breaks={false}` flows a single newline as a
// space (see markdownToSafeHtml).
//
// `markText(text)` answers a run of the text cut into parts, { text, className,
// title }, or null to leave it alone. The parts go in as text, never as HTML,
// so what is shown stays what was sanitized. A part may instead hold `parts` of
// its own, be a link (`href`, an address the app made), carry a `name` it is
// found by (`[data-part]`), and run its own way (`own`).
export function SafeMarkdown({
  children,
  className,
  quotedForms = false,
  breaks = true,
  markText = null,
}) {
  const __html = useMemo(() => {
    const html = markdownToSafeHtml(children, { quotedForms, breaks });
    return markText ? withParts(html, markText) : html;
  }, [children, quotedForms, breaks, markText]);
  return <div className={cn('md-body', className)} dangerouslySetInnerHTML={{ __html }} />;
}
