// A guideline's document (Tiptap JSON) made ready to be written as Markdown:
// what Markdown cannot say as it stands is said another way first. Pure, and
// used by `serializeMarkdown` (guidelineMarkdown.js) alone.

const EMPHASIS = ['bold', 'italic', 'strike'];
const PUNCTUATION = /[\p{P}\p{S}]/u;

const markOf = (node, type) =>
  node?.type === 'text' ? node.marks?.find((m) => m.type === type) : undefined;

// The character at one end of a text as it is written: code and a link end in
// punctuation, whatever is in them.
const edge = (node, at) => {
  if (node?.type !== 'text') return ' ';
  if (markOf(node, 'code') || markOf(node, 'link')) return '`';
  return [...node.text].at(at) ?? ' ';
};

// The character on the other side of a run's marker. A strikethrough's own
// marker counts as a letter there.
const beside = (node, run, at, type) =>
  type !== 'strike' && markOf(node, 'strike') && !markOf(run, 'strike') ? '~' : edge(node, at);

// Markdown reads no marker between a letter outside and punctuation inside it.
const unread = (outside, inside) =>
  PUNCTUATION.test(inside) &&
  !/\s/.test(outside) &&
  (outside === '~' || !PUNCTUATION.test(outside));

// Each run of bold, italic or strikethrough whose marker would not be read
// ("kitab" then a bold "-ta") told to take the tag instead.
const withTags = (content) => {
  const out = [...content];
  for (const type of EMPHASIS) {
    for (let from = 0; from < out.length; from += 1) {
      if (!markOf(out[from], type)) continue;
      let to = from;
      while (markOf(out[to + 1], type)) to += 1;
      if (
        unread(beside(out[from - 1], out[from], -1, type), edge(out[from], 0)) ||
        unread(beside(out[to + 1], out[to], 0, type), edge(out[to], -1))
      ) {
        for (let i = from; i <= to; i += 1) {
          const marks = out[i].marks.map((m) =>
            m.type === type ? { ...m, attrs: { ...m.attrs, tag: true } } : m,
          );
          out[i] = { ...out[i], marks };
        }
      }
      from = to;
    }
  }
  return out;
};

// An address in the text that is no link yet, as a link: its "_" would be
// written with a backslash, which a reader's own reading of a bare address
// takes into it. The punctuation after one is not part of it, nor is a bracket
// that closes one opened before it.
const ADDRESS = /(?:https?:\/\/|www\.)[^\s<]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/giu;
const trimmed = (address) => {
  const found = address.replace(/[?!.,:;*_~'"]+$/, '');
  const unopened = found.endsWith(')') && found.split(')').length > found.split('(').length;
  return unopened ? trimmed(found.slice(0, -1)) : found;
};
const hrefOf = (address) =>
  /^https?:/i.test(address)
    ? address
    : `${address.includes('@') ? 'mailto:' : 'http://'}${address}`;

const withAddresses = (content) =>
  content.flatMap((node) => {
    if (node.type !== 'text' || markOf(node, 'link') || markOf(node, 'code')) return [node];
    const out = [];
    let at = 0;
    for (const { 0: found, index } of node.text.matchAll(ADDRESS)) {
      const address = trimmed(found);
      if (index > at) out.push({ ...node, text: node.text.slice(at, index) });
      const link = { type: 'link', attrs: { href: hrefOf(address) } };
      out.push({ ...node, text: address, marks: [link, ...(node.marks ?? [])] });
      at = index + address.length;
    }
    if (at < node.text.length) out.push({ ...node, text: node.text.slice(at) });
    return out;
  });

/**
 * A paragraph as written, with what would make a line of it a list item, a
 * heading, a rule, a table or a block of code said to be text.
 */
export const plainLines = (markdown) =>
  markdown
    // Four spaces make code. No-break ones do not, and stand as wide.
    .replace(/^(?: {4,}| {0,3}\t)\s*/, (space) => '\u00a0'.repeat(space.length))
    .replace(/^([ \t]*)([-+]|#{1,6})(?=[ \t]|$)/gm, '$1\\$2')
    .replace(/^([ \t]*\d{1,9})([.)])(?=[ \t]|$)/gm, '$1\\$2')
    .replace(/^([ \t]*)(?=[-=:|][-=:| \t]*$)/gm, '$1\\');

// A table with each merged cell as its first position, the others it covered
// empty: Markdown has no merged cells, and a row is written cell by cell.
const unmerged = (table) => {
  const rows = table.content.map(() => []);
  table.content.forEach((row, r) => {
    let c = 0;
    for (const cell of row.content ?? []) {
      while (rows[r][c]) c += 1;
      const { colspan = 1, rowspan = 1, ...attrs } = cell.attrs ?? {};
      for (let down = 0; down < rowspan && r + down < rows.length; down += 1) {
        for (let across = 0; across < colspan; across += 1) {
          const first = !down && !across;
          rows[r + down][c + across] = first ? { ...cell, attrs } : { type: cell.type, attrs };
        }
      }
      c += colspan;
    }
  });
  return { ...table, content: table.content.map((row, r) => ({ ...row, content: rows[r] })) };
};

// A heading is one line in Markdown, so a line break in one is a space, a new
// line in its text too ("Two\nlines\n===" is one heading).
const onOneLine = (content) =>
  content.map((node) => {
    if (node.type === 'hardBreak') return { type: 'text', text: ' ' };
    return node.text ? { ...node, text: node.text.replace(/\n/g, ' ') } : node;
  });

/** The document as `serializeMarkdown` hands it to Tiptap's writer. */
export const asWritten = (node) => {
  if (!node.content || node.type === 'codeBlock') return node;
  let { content } = node.type === 'table' ? unmerged(node) : node;
  if (node.type === 'heading') content = onOneLine(content);
  // A pasted list counted in letters is a numbered one: Markdown has no other.
  const { type: counted, ...attrs } = node.attrs ?? {};
  const kept = node.type === 'orderedList' && counted ? { ...node, attrs } : node;
  return { ...kept, content: withTags(withAddresses(content.map(asWritten))) };
};
