// A claim or a whole note as text to paste: the claim, the argument, and the
// pinned examples as numbered interlinear examples. The examples are written by
// formatSentence, as "Copy as IGT" writes one.

import { COPY_FORMATS, formatSentence } from '@/domain/igtExport';
import { texEscape, texLine } from '@/domain/tex.js';
import { markdownToSafeHtml } from '@ui/lib/markdown.js';
import { handleParts } from './noteHandles.js';

/** The formats a note copies in: { id, label }, the label a message. */
export const NOTE_FORMATS = COPY_FORMATS.filter((f) => ['plain', 'gb4e', 'expex'].includes(f.id));

/** The fields an example copies with, those of "Copy as IGT". `shown` is
 * interlinearFields()'s, the ones it shows. */
export const noteFields = ({ morphemes, orthographies: _, ...shown }) => ({
  ...shown,
  ...(morphemes ? {} : { wordLine: 'surface' }),
});

// ---- Markdown as LaTeX -----------------------------------------------------

// The argument is read as it is on screen (markdownToSafeHtml), and each
// element it can hold is written in LaTeX. One not listed gives its content.
const inline = (node) => [...node.childNodes].map(texOf).join('');
const block = (text) => `${text.trim()}\n\n`;
const environment = (name, node) =>
  block(`\\begin{${name}}\n${inline(node).trim()}\n\\end{${name}}`);

// `\\` and `\item` read a `*` or a `[` after them as their own, past white space.
const guarded = (text) => (/^\s*[*[]/.test(text) ? `{}${text}` : text);

// The cells of a table's rows, in which a line break is a space.
const cellsOf = (node) => {
  for (const br of node.querySelectorAll('br')) br.replaceWith(' ');
  return [...node.querySelectorAll('tr')].map((tr) => [...tr.children]);
};

const table = (node) => {
  const rows = cellsOf(node).map((cells) => cells.map((cell) => texLine(inline(cell))));
  const width = Math.max(1, ...rows.map((r) => r.length));
  const lines = rows.map((r) => `${guarded(r.join(' & '))} \\\\`);
  return block(`\\begin{tabular}{${'l'.repeat(width)}}\n${lines.join('\n')}\n\\end{tabular}`);
};

// A list that does not start at 1 sets the counter of its own depth.
const numberedList = (node) => {
  const items = environment('enumerate', node);
  if (node.start === 1) return items;
  let depth = 'i';
  for (let up = node.parentElement?.closest('ol'); up; up = up.parentElement?.closest('ol')) {
    depth += 'i';
  }
  const counter = `\\setcounter{enum${depth === 'iiii' ? 'iv' : depth}}{${node.start - 1}}`;
  return items.replace('\n', () => `\n${counter}\n`);
};

// Line by line, so that the lines stay under one another whatever they hold.
const codeBlock = (node) =>
  block(
    `\\noindent ${node.textContent
      .replace(/\n$/, '')
      .split('\n')
      .map((line) => `\\texttt{${texEscape(line).replace(/\s/g, '~')}}`)
      .join('\\\\\n')}`,
  );

const webLink = (node) => {
  const address = node.getAttribute('href') ?? '';
  const shown = inline(node);
  return !address || address === node.textContent ? shown : `${shown} (${texEscape(address)})`;
};

const TEX = {
  A: webLink,
  P: (n) => block(inline(n)),
  BR: () => '\\\\\n{}',
  HR: () => '',
  STRONG: (n) => `\\textbf{${inline(n)}}`,
  EM: (n) => `\\emph{${inline(n)}}`,
  CODE: (n) => `\\texttt{${inline(n)}}`,
  DEL: (n) => `\\sout{${inline(n)}}`,
  PRE: codeBlock,
  UL: (n) => environment('itemize', n),
  OL: numberedList,
  LI: (n) => `\\item ${guarded(inline(n).trim())}\n`,
  BLOCKQUOTE: (n) => environment('quote', n),
  H1: (n) => block(`\\subsection*{${texLine(inline(n))}}`),
  H2: (n) => block(`\\subsection*{${texLine(inline(n))}}`),
  TABLE: table,
};
const HEADING = /^H[3-6]$/;

// White space between elements is the HTML's own layout.
const isLayout = (node) => /^\s*\n\s*$/.test(node.nodeValue);

function texOf(node) {
  if (node.nodeType === 3) return isLayout(node) ? '' : texEscape(node.nodeValue);
  if (node.nodeType !== 1) return '';
  if (HEADING.test(node.tagName)) return block(`\\subsubsection*{${texLine(inline(node))}}`);
  return (TEX[node.tagName] ?? inline)(node);
}

// Each link in the text as the nodes it copies as: a form in italics and its
// gloss, or the plain text of a sentence's.
const placeLinks = (body, linkOf) => {
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode()) texts.push(walker.currentNode);
  for (const node of texts) {
    const nodes = handleParts(node.data)?.flatMap(({ text, handle }) => {
      const link = handle && linkOf(handle);
      if (!link) return [text];
      if (!('form' in link)) return [link.text];
      const form = document.createElement('em');
      form.textContent = link.form;
      return [form, link.gloss ? ` ‘${link.gloss}’` : ''];
    });
    if (nodes) node.replaceWith(...nodes);
  }
};

const asShown = (markdown, write, linkOf = () => null) => {
  const { body } = new DOMParser().parseFromString(markdownToSafeHtml(markdown), 'text/html');
  placeLinks(body, linkOf);
  return write(body)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
};

/** Markdown as LaTeX. */
export const markdownToTex = (markdown, linkOf) => asShown(markdown, inline, linkOf);

// ---- Markdown as plain text ------------------------------------------------

const words = (node) => [...node.childNodes].map(plainOf).join('');

// An item's own lines under its first, past the mark.
const item = (mark, node) =>
  words(node)
    .trim()
    .replace(/\n{2,}/g, '\n')
    .split('\n')
    .map((line, i) => (i ? ' '.repeat(mark.length) : mark) + line)
    .join('\n');
const list = (node, markOf) =>
  `\n${block([...node.children].map((li, i) => item(markOf(i), li)).join('\n'))}`;

const PLAIN = {
  BR: () => '\n',
  UL: (n) => list(n, () => '- '),
  OL: (n) => list(n, (i) => `${n.start + i}. `),
  DEL: (n) => `~~${words(n)}~~`,
  TABLE: (n) =>
    block(
      cellsOf(n)
        .map((cells) => cells.map((cell) => words(cell).trim()).join('\t'))
        .join('\n'),
    ),
};
const BLOCK = /^(P|PRE|BLOCKQUOTE|H[1-6])$/;

function plainOf(node) {
  if (node.nodeType === 3) return isLayout(node) ? '' : node.nodeValue;
  if (node.nodeType !== 1) return '';
  if (BLOCK.test(node.tagName)) return block(words(node));
  return (PLAIN[node.tagName] ?? words)(node);
}

/** Markdown as it reads on screen, with no marks of its own. */
export const markdownToPlain = (markdown, linkOf) => asShown(markdown, words, linkOf);

// ---- a claim, a note -------------------------------------------------------

const numbered = (n, text) => {
  const mark = `(${n}) `;
  return text
    .split('\n')
    .map((line, i) => (i ? ' '.repeat(mark.length) : mark) + line)
    .join('\n');
};

/**
 * Claims and text blocks as text in one of NOTE_FORMATS, the examples numbered
 * through all of them. `body` is [{ text } or { claim, argument, sentences }],
 * the text and the argument as they are to read and the sentences those of the
 * pinned examples still there. `title` is the note's, left out for a claim alone.
 * `linkOf` answers how a link in them stands (standingOf), by its handle: one to a
 * sentence among the examples copies as its number there.
 */
export function copyNote(body, { format, fields, title = '', linkOf = () => null }) {
  const plain = format === 'plain';
  const examples = body.flatMap((item) => item.sentences ?? []).map((s) => s.id);
  const copied = (handle) => {
    const standing = linkOf(handle);
    if (!standing) return null;
    const { at, link, reads } = standing;
    if (link.token) return { form: reads.text, gloss: reads.gloss };
    const place = at ? examples.indexOf(at.row.sentence.id) : -1;
    return { text: place < 0 ? `${reads.document} #${reads.number}` : `(${place + 1})` };
  };
  let n = 0;
  const example = (sentence) => {
    n += 1;
    const text = formatSentence(sentence, fields, format);
    // gb4e and ExPex number their own.
    return plain ? numbered(n, text) : text;
  };
  const parts = [];
  if (title.trim()) {
    parts.push(plain ? title.trim() : `\\section*{${texEscape(texLine(title))}}`);
  }
  const prose = (text) => {
    if (text.trim()) parts.push((plain ? markdownToPlain : markdownToTex)(text, copied));
  };
  for (const { text, claim, argument, sentences } of body) {
    if (text !== undefined) {
      prose(text);
      continue;
    }
    if (claim.trim()) {
      parts.push(plain ? claim.trim() : `\\textbf{${texEscape(texLine(claim))}}`);
    }
    prose(argument);
    parts.push(...sentences.map(example));
  }
  return `${parts.join('\n\n')}\n`;
}
