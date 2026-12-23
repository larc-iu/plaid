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

// Markdown reads no marker between a letter outside and punctuation inside it.
const unread = (outside, inside) =>
  PUNCTUATION.test(inside) && !/\s/.test(outside) && !PUNCTUATION.test(outside);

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
        unread(edge(out[from - 1], -1), edge(out[from], 0)) ||
        unread(edge(out[to + 1], 0), edge(out[to], -1))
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

/** The document as `serializeMarkdown` hands it to Tiptap's writer. */
export const asWritten = (node) => {
  if (!node.content || node.type === 'codeBlock') return node;
  return { ...node, content: withTags(node.content.map(asWritten)) };
};
