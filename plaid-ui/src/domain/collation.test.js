// The screens' order of user text, in the person's language. What the
// converter returns or writes has its own (plaid-convert/src/igt/view/order.js).
import { describe, it, expect } from 'vitest';

import { compareText } from './collation.js';

// `ẹja` written both ways: precomposed U+1EB9, and `e` with a combining dot
// below. A keyboard layout, a FLEx export and a paste out of a PDF each pick
// their own, and the two strings are not equal.
const PRECOMPOSED = 'ẹja';
const DECOMPOSED = 'ẹja';

describe('compareText', () => {
  it('files the two spellings of one word together', () => {
    // A collator folds canonical equivalence on its own, so this half was
    // never broken. `textIncludes` (plaid-convert's collation.test.js) is the
    // half that was.
    expect(compareText(PRECOMPOSED, DECOMPOSED)).toBe(0);
  });

  it('files a marked letter with its letter, not after z', () => {
    expect(compareText(DECOMPOSED, 'ilé')).toBeLessThan(0);
    expect(compareText(DECOMPOSED, 'apple')).toBeGreaterThan(0);
  });

  it('counts a number as a number', () => {
    expect(compareText('a 9', 'a 10')).toBeLessThan(0);
  });
});
