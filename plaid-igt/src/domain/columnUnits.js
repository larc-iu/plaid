/**
 * A sentence's pieces as the columns of interlinear text that wrap as one:
 * [{ token, before, after }], a word with the text no word covers around it
 * (punctuation, stray characters). A sentence's full stop so never wraps into
 * a line of its own (RP-3). Text before the first word goes with that word,
 * and `token` is null in a sentence with no words. Spaces are left out.
 */
export function columnUnits(pieces) {
  const units = [];
  let lead = [];
  for (const p of pieces || []) {
    if (p.isToken) {
      units.push({ token: p, before: lead, after: [] });
      lead = [];
    } else if ((p.content || '').trim() === '') continue;
    else if (units.length) units.at(-1).after.push(p);
    else lead.push(p);
  }
  if (lead.length) units.push({ token: null, before: lead, after: [] });
  return units;
}
