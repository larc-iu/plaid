// How tall the composer box opens for a first message handed to it.

// The most rows the box opens to for a first message handed to it.
export const DRAFT_ROWS = 10;
// Characters of a row, about, at the box's widest.
const ROW_CHARS = 90;

/** The rows a text takes in the box, its lines wrapped, 2 to DRAFT_ROWS. */
export const draftRows = (text) => {
  const rows = String(text ?? '')
    .split('\n')
    .reduce((n, line) => n + Math.max(1, Math.ceil([...line].length / ROW_CHARS)), 0);
  return Math.min(DRAFT_ROWS, Math.max(2, rows));
};
