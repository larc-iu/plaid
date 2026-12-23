// Pieces of a text that stand as one unit in the editor, such as "{q1}" in a
// grammar note: drawn as what they stand for, stepped over and deleted whole.
//
// An atom is a run of the text that matches the caller's pattern, and nothing
// more. The Markdown holds that run as it is, so the text is stored and read
// as it would be without atoms: they are made from the text of a document as it
// opens (`withAtoms`) and are text again before it is written (`withoutAtoms`).
// Whatever puts such a run in the text, typing, a paste or a button, makes one.
// Code keeps its characters.

import { Node } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import { partNode } from '../shared/markdownPart.js';

const ATOM = 'textAtom';

/** A run of text cut at the matches of `pattern`: [{ text, atom }]. */
const cut = (text, pattern) => {
  const runs = [];
  let at = 0;
  for (const m of text.matchAll(new RegExp(pattern, 'giu'))) {
    if (m.index > at) runs.push({ text: text.slice(at, m.index), at });
    runs.push({ text: m[0], at: m.index, atom: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) runs.push({ text: text.slice(at), at });
  return runs;
};

const isCode = (node) =>
  node.type === 'codeBlock' || (node.marks ?? []).some((m) => m.type === 'code');

const mapContent = (node, fn) =>
  node.content && !isCode(node) ? { ...node, content: fn(node.content) } : node;

/** A document (JSON) with each match of `pattern` in its text as an atom. */
export const withAtoms = (doc, pattern) =>
  mapContent(doc, (content) =>
    content.flatMap((node) => {
      if (node.type !== 'text') return [withAtoms(node, pattern)];
      if (isCode(node)) return [node];
      return cut(node.text, pattern).map(({ text, atom }) =>
        atom ? { ...node, type: ATOM, text: undefined, attrs: { text } } : { ...node, text },
      );
    }),
  );

const sameMarks = (a, b) => JSON.stringify(a.marks ?? []) === JSON.stringify(b.marks ?? []);

/** The document with its atoms as the text they are. */
export const withoutAtoms = (doc) =>
  mapContent(doc, (content) => {
    const out = [];
    for (const node of content) {
      const { attrs, ...rest } = node;
      const plain =
        node.type === ATOM ? { ...rest, type: 'text', text: attrs.text } : withoutAtoms(node);
      const last = out.at(-1);
      if (plain.type === 'text' && last?.type === 'text' && sameMarks(plain, last)) {
        out[out.length - 1] = { ...last, text: last.text + plain.text };
      } else out.push(plain);
    }
    return out;
  });

/**
 * The extension for them. `read()` answers the caller's { pattern, mark } now,
 * `mark` a SafeMarkdown `markText`, so an atom looks as it does while reading.
 * `redraw` is a set of functions, one an atom on screen, that draw them again.
 */
export const atomExtension = ({ read, redraw }) =>
  Node.create({
    name: ATOM,
    group: 'inline',
    inline: true,
    atom: true,
    selectable: false,
    addAttributes: () => ({ text: { default: '' } }),
    parseHTML: () => [
      { tag: 'span[data-atom]', getAttrs: (el) => ({ text: el.getAttribute('data-atom') }) },
    ],
    renderHTML: ({ node }) => ['span', { 'data-atom': node.attrs.text }, node.attrs.text],
    renderText: ({ node }) => node.attrs.text,
    addNodeView: () => (props) => {
      const { text } = props.node.attrs;
      const dom = document.createElement('span');
      dom.dataset.atom = text;
      const draw = () => {
        // No link in the editor, and no stop for Tab.
        const parts = read().mark(text) ?? [{ text }];
        dom.replaceChildren(
          ...parts.map((part) => partNode({ ...part, href: undefined, name: undefined }, true)),
        );
      };
      draw();
      redraw.add(draw);
      return { dom, ignoreMutation: () => true, destroy: () => redraw.delete(draw) };
    },
    addProseMirrorPlugins() {
      const { type } = this;
      return [
        new Plugin({
          appendTransaction: (transactions, _, state) => {
            if (!transactions.some((tr) => tr.docChanged)) return null;
            const found = [];
            state.doc.descendants((node, pos, parent) => {
              if (!node.isText || parent.type.spec.code) return;
              if (node.marks.some((m) => m.type.spec.code)) return;
              for (const { text, at, atom } of cut(node.text, read().pattern)) {
                if (atom) found.push({ from: pos + at, text, marks: node.marks });
              }
            });
            if (!found.length) return null;
            const { tr } = state;
            for (const { from, text, marks } of found.reverse()) {
              tr.replaceWith(from, from + text.length, type.create({ text }, null, marks));
            }
            return tr;
          },
        }),
      ];
    },
  });

/** The start and the text of a "{" being typed before the caret, or null. */
export const openedAt = ({ selection }) => {
  const { empty, $from } = selection;
  if (!empty || !$from.parent.isTextblock || $from.parent.type.spec.code) return null;
  if ($from.marks().some((m) => m.type.spec.code)) return null;
  const before = $from.parent.textBetween(0, $from.parentOffset, '\n', '}');
  const m = /\{([^{}\n]*)$/.exec(before);
  return m && { from: $from.pos - m[0].length, to: $from.pos, query: m[1].trim().toLowerCase() };
};

/** The options that have what is typed in them, those whose own text begins with
 * it first. */
export const matching = (options, query) => {
  const begins = ({ text }) => text.toLowerCase().startsWith(`{${query}`);
  const holds = ({ label, hint }) => [label, hint].some((s) => s?.toLowerCase().includes(query));
  return [
    ...options.filter(begins),
    ...options.filter((option) => !begins(option) && holds(option)),
  ];
};
