// Moved to plaid-convert/src/ui/lib/bidi.js, but for what asks the page's
// layout which way a field runs, which is the screens'.
export * from '../../../plaid-convert/src/ui/lib/bidi.js';

/**
 * Is this element laid out right to left? Reads the RESOLVED direction, so a
 * field on `dir="auto"` answers for the value it is actually holding.
 *
 * False wherever the question cannot be asked (no layout engine, a detached
 * node), which leaves every caller on its left-to-right path.
 */
export const isRtlBox = (el) => {
  try {
    return globalThis.getComputedStyle?.(el)?.direction === 'rtl';
  } catch {
    return false;
  }
};

/**
 * Is the caret at the edge this arrow key presses TOWARDS, so the key should
 * leave the field rather than move inside it?
 *
 * A collapsed caret only: a selection collapses first, so editing text is never
 * hijacked. An empty field is at both its edges and always qualifies.
 */
export const caretAtArrowEdge = (el, visualRight) => {
  const start = el?.selectionStart ?? 0;
  const end = el?.selectionEnd ?? 0;
  if (start !== end) return false;
  const towardLogicalEnd = isRtlBox(el) ? !visualRight : visualRight;
  return towardLogicalEnd ? end === (el?.value ?? '').length : start === 0;
};
