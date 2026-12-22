// A search pattern painted for the box: an HTML string (CodeEditor lays it
// under a transparent textarea). It follows src/search/lexer.js but never
// refuses, since the text is half typed most of the time.
//
// The colors are named once in src/index.css, as the `--pattern-*` variables.

import { markColour } from '@/components/shared/marking.js';
import { htmlText } from '@ui/lib/html.js';

// In order, the first that fits at a place wins. `s`, `w`, `m` are units only
// where an item can stand, so before a bracket, a brace or a gap.
const SPEC = [
  ['quiet;font-style:italic', /#[^\n]*/y],
  ['value', /"(?:\\.|[^"\\\n])*"?|\/(?:\\.|[^/\\\n])+\/i?/y],
  ['plain', /`(?:\\.|[^`\\\n])*`?/y],
  ['word;font-weight:600', /(?:let|where|and|count|by|doc)(?![\p{L}\p{M}\p{N}_])/uy],
  ['unit;font-weight:600', /[swm](?=[[{\s?*+@()|,]|$)/y],
  ['number', /[0-9]+/y],
  ['plain', /[\p{L}_][\p{L}\p{M}\p{N}_]*/uy],
  ['operator', /\.\.|!=|[=&|!^$@?*+]/y],
  ['quiet', /[{}[\](),.]/y],
  ['plain', /[\s\S]/uy],
];

/** `marks` is patternMarks()'s of the same text: what each element looks for is
 * on the ground its hits have. */
export function highlightPattern(code, marks = []) {
  const starts = new Map(marks.filter((e) => e.mark !== null).map((e) => [e.start, e]));
  let out = '';
  let i = 0;
  let end = null;
  while (i < code.length) {
    if (i === end) {
      out += '</span>';
      end = null;
    }
    const element = starts.get(i);
    if (element) {
      out += `<span class="pattern-mark" style="background:${markColour(element.mark)}">`;
      end = element.headEnd;
    }
    for (const [style, re] of SPEC) {
      re.lastIndex = i;
      const [text] = re.exec(code) ?? [];
      if (!text) continue;
      out +=
        style === 'plain'
          ? htmlText(text)
          : `<span style="color:var(--pattern-${style.replace(/^\w+/, '$&)')}">${htmlText(text)}</span>`;
      i += text.length;
      break;
    }
  }
  return end === null ? out : `${out}</span>`;
}
