// Copying the text of InterlinearSentence blocks.

import { displayWidth, padToWidth } from '@ui/lib/displayWidth.js';

// The lines of a word's column, a line of morphemes joined, and their entries,
// which have no joints, set apart by a space.
const linesOf = (word) =>
  [...word.children].flatMap((line) => {
    const morphemes = [...line.children].filter((m) => m.hasAttribute('data-morpheme'));
    return morphemes.length
      ? [...morphemes[0].children].map((_, i) => {
          const cells = morphemes.map((m) => m.children[i]);
          return cells.some((cell) => cell.querySelector('[data-entry]'))
            ? cells.map((cell) => cell.textContent || '-').join(' ')
            : cells.map((cell) => cell.textContent).join('');
        })
      : [line.textContent];
  });

const blockText = (block, words, selected) => {
  const columns = words.map(linesOf);
  const rows = Math.max(0, ...columns.map((c) => c.length));
  const widths = columns.map((c) => Math.max(...c.map(displayWidth)));
  const lines = Array.from({ length: rows }, (_, i) =>
    columns
      .map((c, k) => padToWidth(c[i] ?? '', widths[k]))
      .join('  ')
      .trimEnd(),
  ).filter(Boolean);
  const fields = [...block.querySelectorAll('[data-field]')].filter(selected);
  return [...lines, ...fields.map((p) => p.textContent).filter(Boolean)].join('\n');
};

/**
 * The copy handler of anything that holds InterlinearSentence blocks. The
 * browser reads a block column by column, so a selection of more than one word
 * is copied row by row instead, its words whole and lined up with spaces, then
 * the sentence's fields in it. Any other selection is copied as it is, one that
 * goes on past the element too, since only the sentences would be copied of it.
 */
export const copyInterlinear = (event) => {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  if (!event.currentTarget.contains(range.commonAncestorContainer)) return;
  const selected = (el) => range.intersectsNode(el);
  const blocks = [...event.currentTarget.querySelectorAll('[data-interlinear]')]
    .filter(selected)
    .map((block) => ({
      block,
      words: [...block.querySelectorAll('[data-word]')].filter(selected),
    }));
  if (blocks.length < 2 && (blocks[0]?.words.length ?? 0) < 2) return;
  const text = blocks.map(({ block, words }) => blockText(block, words, selected)).join('\n\n');
  event.clipboardData.setData('text/plain', text);
  event.preventDefault();
};
