import { expect, it } from 'vitest';
import { DRAFT_ROWS, draftRows } from './draftRows.js';

it('opens the box to the rows of a first message, more of them in the narrow panel', () => {
  const text = 'x'.repeat(80);
  expect(draftRows(text)).toBe(2);
  expect(draftRows(text, true)).toBe(3);
  expect(draftRows('x\n'.repeat(40), true)).toBe(DRAFT_ROWS);
});
