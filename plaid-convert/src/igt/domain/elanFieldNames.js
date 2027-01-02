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

// "true" when the exporter wrote a document of sentences with no word at all
// (an untokenized document). Its Word tier is then empty on purpose, and the
// import keeps the document without words. An empty Word tier in any other
// file changes nothing in that file: its words come from the text (the
// owner's rule J, buildDocuments.js).
export const ELAN_NO_WORDS_PROPERTY = 'plaid-igt:noWords';

// The times of words (wordTimes.js) are annotations on a tier of their own,
// one per speaker, since ELAN ties a word with no time to no sentence once the
// Word tier holds times. The property pairs each with its word by annotation
// id, "a7t:a7 a9t:a9". ELAN keeps both ids through a save. Only a file with
// the property has such tiers, known by their linguistic type: a tier keeps
// that when it is renamed.
export const ELAN_WORD_TIMES_PROPERTY = 'plaid-igt:wordTimes';
export const ELAN_WORD_TIME_TYPE = 'Word time';

/** The pairs as written, from `[{time, word}]`, two annotation ids. */
export const writeElanWordTimes = (pairs) =>
  pairs.map(({ time, word }) => `${time}:${word}`).join(' ');

/** The pairs as read: a Map of time id to word id, or null with no property. */
export const readElanWordTimes = (value) =>
  typeof value === 'string'
    ? new Map(
        value
          .split(/\s+/)
          .map((pair) => pair.split(':'))
          .filter((ids) => ids.length === 2 && ids.every(Boolean)),
      )
    : null;

// Each sentence's span in a document with no time at all, in milliseconds.
const PLACEHOLDER_MS = 2000;

/** The placeholder span the export gives sentence `i` (from 0, in text order). */
export const placeholderSpan = (i) => ({
  beginMs: i * PLACEHOLDER_MS,
  endMs: (i + 1) * PLACEHOLDER_MS,
});

/**
 * Whether a file's times are still all made-up ones, a fixed check: `spans`
 * are the times of the sentence annotations (those on tiers with no parent),
 * `slotValues` the value of every TIME_SLOT, null for one with none. True when
 * each sentence's span is exactly one of the spans placeholderSpan gives, no
 * two the same, and every slot holds a boundary of those spans (a multiple of
 * their length). So a sentence deleted in ELAN leaves the rest made up, its
 * slots kept or not, and so does a shift by exactly one span (Luke,
 * 2026-12-11). Any other time moved, or one added, makes it false.
 */
export function arePlaceholderTimes(spans, slotValues) {
  if (!spans.length) return false;
  const isBound = (ms) => ms != null && ms >= 0 && ms % PLACEHOLDER_MS === 0;
  const isSpan = ({ beginMs, endMs }) =>
    isBound(beginMs) && endMs === placeholderSpan(beginMs / PLACEHOLDER_MS).endMs;
  const begins = new Set(spans.map((s) => s.beginMs));
  return spans.every(isSpan) && begins.size === spans.length && slotValues.every(isBound);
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
