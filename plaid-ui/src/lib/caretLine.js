import { displayWidth } from './displayWidth.js';

/** The line that puts a ^ under column `col` (1-based, in code points) of
 * `line`, both drawn in a monospace font. A letter with its marks is one column
 * and a wide one two (displayWidth). A tab stays a tab, which ends where the one
 * over it does. */
export const caretLine = (line, col) =>
  `${[...line]
    .slice(0, col - 1)
    .join('')
    .split('\t')
    .map((piece) => ' '.repeat(displayWidth(piece)))
    .join('\t')}^`;
