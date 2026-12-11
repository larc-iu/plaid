// Which field an exported ELAN tier is, when its TIER_ID is not the field's
// name.
//
// TIER_ID is unique within a file, and a project imported from FLEx has Gloss
// and POS on words AND on morphemes. The exporter names the second tier of a
// name for its scope ("Gloss (morpheme)") and records, in one HEADER property,
// the field each such tier is: {"Gloss (morpheme)": "Gloss"}. The import reads
// the record, so a round trip keeps both fields' names. Keys are tier names
// without the speaker suffix.
//
// A tier whose name holds "@" is listed even when it is named for its field.
// ELAN reads `name@speaker` as a speaker suffix, so the import cuts a tier
// "Gloss@en" written with no speaker to "Gloss" unless the record names it.

export const ELAN_FIELD_NAMES_PROPERTY = 'plaid-igt:fieldNames';

// The other HEADER property of ours: "true" when the exporter gave a document
// with no time placeholder times (src/igt/export/elan.js). The import reads
// them as no times at all only while every time in the file is still the one
// the export wrote (arePlaceholderTimes).
export const ELAN_PLACEHOLDER_TIMES_PROPERTY = 'plaid-igt:placeholderTimes';

// Each sentence's span in a document with no time at all, in milliseconds.
const PLACEHOLDER_MS = 2000;

/** The placeholder span the export gives sentence `i` (from 0, in text order). */
export const placeholderSpan = (i) => ({
  beginMs: i * PLACEHOLDER_MS,
  endMs: (i + 1) * PLACEHOLDER_MS,
});

/**
 * Whether a file's times are still all the export's placeholders, a fixed
 * check: `spans` are the times of the sentence annotations (those on tiers
 * with no parent), `slotValues` the value of every TIME_SLOT, null for one
 * with none. True when the sentences, by start, are exactly placeholderSpan(0)
 * to placeholderSpan(n - 1), each once, and every slot holds one of their
 * boundaries. Any time moved, added or taken away makes it false.
 */
export function arePlaceholderTimes(spans, slotValues) {
  if (!spans.length) return false;
  const sorted = [...spans].sort((a, b) => (a.beginMs ?? -1) - (b.beginMs ?? -1));
  const exact = sorted.every((s, i) => {
    const want = placeholderSpan(i);
    return s.beginMs === want.beginMs && s.endMs === want.endMs;
  });
  const end = placeholderSpan(spans.length - 1).endMs;
  return (
    exact && slotValues.every((v) => v != null && v >= 0 && v <= end && v % PLACEHOLDER_MS === 0)
  );
}

/** The record as written: tier name → field name, or null when there is none. */
export function writeElanFieldNames(byTierName) {
  const entries = Object.entries(byTierName).filter(
    ([tier, field]) => tier !== field || tier.includes('@'),
  );
  return entries.length ? JSON.stringify(Object.fromEntries(entries)) : null;
}

/** The record as read: a Map of tier name → field name, empty when absent or garbled. */
export function readElanFieldNames(value) {
  if (typeof value !== 'string' || value === '') return new Map();
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    return new Map();
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return new Map();
  return new Map(
    Object.entries(parsed).filter(
      ([tier, field]) => tier !== '' && typeof field === 'string' && field.trim() !== '',
    ),
  );
}
