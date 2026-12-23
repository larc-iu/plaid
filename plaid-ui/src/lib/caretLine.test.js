import { expect, it } from 'vitest';
import { caretLine } from './caretLine.js';

it('puts the ^ under the character drawn at the column', () => {
  expect(caretLine('w[form=x]', 8)).toBe('       ^');
  expect(caretLine('w[', 3)).toBe('  ^');
  expect(caretLine('x', 1)).toBe('^');
  // Each of the two letters has a mark of its own, which takes no column.
  const marked = 'm[form="\u014b\u0301\u0254\u0300"] [';
  expect(caretLine(marked, [...marked].length)).toBe(`${' '.repeat(13)}^`);
  // Devanagari k with a vowel sign, a wide character, and one outside the BMP.
  expect(caretLine('\u0915\u093f x', 4)).toBe('  ^');
  expect(caretLine('\u8a9e x', 3)).toBe('   ^');
  expect(caretLine('\u{10900} x', 3)).toBe('  ^');
  expect(caretLine('\tm[form=x]', 9)).toBe('\t       ^');
});
