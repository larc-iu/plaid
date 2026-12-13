// A held-out sentence's words packed into lines, so each line of the report
// can start with its own labels.

// Rough widths for packing: a character of the sentence's text, the label
// column, and the gap between words. A line that comes out too wide still
// wraps, so an estimate off by some pixels only costs a label.
const CHAR_PX = 8;
const LABEL_PX = 64;
const GAP_PX = 16;

const wordPx = (w) =>
  CHAR_PX *
  Math.max(
    w.form.length,
    w.expected?.morphemes.length ?? 0,
    w.expected?.glosses.length ?? 0,
    w.predicted?.morphemes.length ?? 11,
    w.predicted?.glosses.length ?? 0,
  );

/** The words packed greedily into lines no wider than `width` (all in one without it). */
export const packLines = (words, width) => {
  if (!width) return [words];
  const room = Math.max(width - LABEL_PX, CHAR_PX * 8);
  const lines = [];
  let line = [];
  let used = 0;
  for (const w of words) {
    const px = wordPx(w) + GAP_PX;
    if (line.length && used + px > room) {
      lines.push(line);
      line = [];
      used = 0;
    }
    line.push(w);
    used += px;
  }
  if (line.length) lines.push(line);
  return lines;
};
