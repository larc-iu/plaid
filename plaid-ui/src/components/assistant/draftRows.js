// How tall the composer box opens for a first message handed to it.

// The most rows the box opens to for a first message handed to it.
export const DRAFT_ROWS = 10;
// Characters of a row, about, at the box's widest and in the docked panel.
const ROW_CHARS = 90;
const PANEL_ROW_CHARS = 30;

/** The rows a text takes in the box, its lines wrapped, 2 to DRAFT_ROWS. */
export const draftRows = (text, inPanel = false) => {
  const chars = inPanel ? PANEL_ROW_CHARS : ROW_CHARS;
  const rows = String(text ?? '')
    .split('\n')
    .reduce((n, line) => n + Math.max(1, Math.ceil([...line].length / chars)), 0);
  return Math.min(DRAFT_ROWS, Math.max(2, rows));
};
