// A CSV file as Excel reads it: UTF-8 behind a byte order mark, comma, CRLF,
// RFC 4180 quoting as export/cldf.js writes it. A cell Excel would read as a
// formula (= + - @ first, after any run of apostrophes) gets one more
// apostrophe in front.

export const BOM = String.fromCharCode(0xfeff);
// A tab or a carriage return first is guarded too, as CSV injection advice has it.
const FORMULA = /^'*[=+\-@\t\r]/;
const GUARDED = /^'+[=+\-@\t\r]/;

/** A cell Excel would read as a formula, with one more apostrophe in front. */
export const guardCell = (v) => {
  const s = v == null ? '' : String(v);
  return FORMULA.test(s) ? `'${s}` : s;
};

/** A cell as the file wrote it before guardCell: one apostrophe fewer. */
export const unguardCell = (s) => (GUARDED.test(s) ? s.slice(1) : s);

// A cell with a quote, a comma or a line break is quoted, its quotes
// doubled. So is one with a semicolon or a tab, the other separators a
// spreadsheet may save the file back with.
const csvCell = (v) => {
  const s = guardCell(v);
  return /[",;\t\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** One row as a line of the file, its line break included. */
export const csvLine = (cells) => `${cells.map(csvCell).join(',')}\r\n`;
