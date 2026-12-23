import { StarterKit } from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { Markdown, MarkdownManager } from '@tiptap/markdown';
import { asWritten, plainLines } from './guidelineWriting.js';

// The dialect a guideline is written in, in one place.
//
// A guideline is AUTHORED in a rich-text editor and READ through
// `lib/markdown.js` (marked, then DOMPurify). Those are two different programs
// over one string, so the set of things the editor can produce has to be a
// subset of the set of things the renderer keeps. Where it is not, the author
// sees one document and every reader sees another, silently: DOMPurify drops
// an unknown tag without a word.
//
// `markdown.js` says "the allowlist IS the dialect". This file is the other
// half of that sentence, and `guidelineMarkdown.test.js` checks the two agree
// rather than leaving it to whoever edits one of them next.
//
// UNDERLINE is the one thing StarterKit offers that is cut. Markdown has no
// underline, and the renderer's allowlist has no `u`, so an underlined word
// would round-trip to nothing at all.
//
// TABLES are in because the renderer already keeps them and people will paste
// them: a correspondence set or a paradigm arrives from a document or a
// spreadsheet as a table. Without the extension the parser has nowhere to put
// one and drops it WHOLE — the pasted table does not come out mangled, it
// comes out as an empty document — which is the worst of the available
// behaviours and is what `guidelineMarkdown.test.js` now holds shut.
//
// WRITING is Tiptap's but for the parts below, by the name of the extension
// they replace: Tiptap writes some text in a way that Markdown reads back as
// something else.

// Bold, italic and strikethrough take the tag where `asWritten` says Markdown
// would not read the marker, and the tag is read back as the mark.
const taggedMark = (marker, tag) => ({
  renderMarkdown: (node, h) =>
    node.attrs?.tag
      ? `<${tag}>${h.renderChildren(node)}</${tag}>`
      : `${marker}${h.renderChildren(node)}${marker}`,
  markdownTokenizer: {
    name: `${tag}Tag`,
    level: 'inline',
    start: (src) => src.indexOf(`<${tag}>`),
    tokenize: (src, _, lexer) => {
      const m = new RegExp(`^<${tag}>([^]+?)</${tag}>`).exec(src);
      return m ? { type: tag, raw: m[0], tokens: lexer.inlineTokens(m[1]) } : undefined;
    },
  },
});

// The editor has no control for the box of a checklist: "[x] done" is the text
// "☑ done" there, and a box to a reader. Not the text "[x] done", which is also
// how a list of sounds begins an item. The box stands before its text in a list
// written close, and in its paragraph in a loose one.
const boxAsText = (tokens = []) =>
  tokens.map((token) =>
    token.type === 'checkbox' ? { type: 'text', text: token.checked ? '☑ ' : '☐ ' } : token,
  );
const itemWithBox = (item) => {
  const [first, second, ...rest] = item.tokens ?? [];
  const tokens =
    first?.type === 'checkbox' && second?.tokens
      ? [{ ...second, tokens: boxAsText([first, ...second.tokens]) }, ...rest]
      : (item.tokens ?? []).map((t) =>
          t.type === 'paragraph' ? { ...t, tokens: boxAsText(t.tokens) } : t,
        );
  return { ...item, tokens };
};
const OWN = {
  bold: taggedMark('**', 'strong'),
  italic: taggedMark('*', 'em'),
  strike: taggedMark('~~', 'del'),
  link: {
    // An address holds no space in Markdown.
    renderMarkdown(node, h) {
      const href = (node.attrs?.href ?? '').replace(/\s/g, encodeURIComponent);
      return this.parent({ ...node, attrs: { ...node.attrs, href } }, h);
    },
  },
  paragraph: {
    // A cell of a table is one line that starts nothing.
    renderMarkdown(node, h, ctx) {
      const markdown = this.parent(node, h, ctx);
      return ctx?.parentType === 'table' ? markdown : plainLines(markdown);
    },
  },
  heading: {
    // Number signs that end a heading are dropped as its closing ones.
    renderMarkdown(node, h) {
      return this.parent(node, h).replace(/ (#+\s*)$/, ' \\$1');
    },
  },
  bulletList: {
    parseMarkdown(token, h) {
      return this.parent({ ...token, items: token.items?.map(itemWithBox) }, h);
    },
  },
  listItem: {
    renderMarkdown(node, h, ctx) {
      const markdown = this.parent(node, h, ctx).replace(
        /^(\S+ )([☐☑])(?= )/,
        (_, bullet, box) => `${bullet}[${box === '☑' ? 'x' : ' '}]`,
      );
      // The later lines of its text stand at the margin, where one that begins
      // with a tag would end the list.
      const indent = ' '.repeat(markdown.indexOf(' ') + 1);
      return markdown.replace(/\n(?=<(?:strong|em|del)>)/g, `\n${indent}`);
    },
  },
  // Numbered lists are read as marked reads them, which is how a reader sees
  // them, and their items as a bulleted list's. Tiptap's own reading adds a
  // space to each line of a code block in one.
  orderedList: {
    markdownTokenizer: null,
    parseMarkdown: (token, h) => {
      if (token.type !== 'list' || !token.ordered) return [];
      const attrs = token.start > 1 ? { start: token.start } : undefined;
      return h.createNode('orderedList', attrs, h.parseChildren(token.items.map(itemWithBox)));
    },
  },
  table: {
    // A "|" in a cell is not the end of it. Blocks stand one empty line apart,
    // and Tiptap's own ones around a table grew at each edit between two.
    renderMarkdown(node, h) {
      const renderChildren = (...args) => h.renderChildren(...args).replaceAll('|', '\\|');
      return this.parent(node, { ...h, renderChildren }).trim();
    },
  },
};

const own = (kit) =>
  kit.extend({
    addExtensions() {
      return this.parent().map((ext) => (OWN[ext.name] ? ext.extend(OWN[ext.name]) : ext));
    },
  });

export const GUIDELINE_EXTENSIONS = [
  own(StarterKit).configure({
    underline: false,
    // The editor is the document, not a page in a site: a link opens in a new
    // tab the same way the renderer's afterSanitizeAttributes hook makes it.
    // Only what is written as an address becomes a link while typing or pasting:
    // DEM.SG and DAT.PL end in a real top-level domain and are glosses.
    link: { openOnClick: false, shouldAutoLink: (text) => /^(https?:\/\/|www\.)|@/i.test(text) },
  }),
  own(TableKit),
  Markdown,
];

// Parsing and serializing need no DOM and no editor instance, so they are
// plain functions rather than something only a mounted component can do. That
// is what lets the round-trip test be fast and exact.
const manager = new MarkdownManager({ extensions: GUIDELINE_EXTENSIONS });

// The parser leaves an item of a numbered list with nothing in it, "2. ", and a
// document with nothing in it, without the paragraph each has, and neither the
// serializer nor the editor takes one without: every character typed into such a
// document replaced the one before it.
const withParagraphs = (node) => {
  if (['doc', 'listItem'].includes(node.type) && !node.content?.length) {
    return { ...node, content: [{ type: 'paragraph' }] };
  }
  return node.content ? { ...node, content: node.content.map(withParagraphs) } : node;
};

/** Markdown to a Tiptap document. The editor opens on this and never on the
 * Markdown itself. */
export const parseMarkdown = (markdown) => withParagraphs(manager.parse(markdown ?? ''));

/** A Tiptap document back to Markdown. */
export const serializeMarkdown = (doc) => manager.serialize(asWritten(doc));

/**
 * `markdown -> markdown` through the editor's own document model.
 *
 * Exported for the tests, and worth having by name: it is the operation a
 * guideline actually undergoes every time someone opens it and saves it
 * without typing, and it is the one that has to be the identity.
 *
 * "The identity" for everything this editor WRITES. Markdown pasted in from
 * elsewhere may be normalized once (a table's columns are padded to an even
 * width, a literal `*` is escaped), and is then stable. Both are tested.
 */
export const roundTrip = (markdown) => serializeMarkdown(parseMarkdown(markdown));
