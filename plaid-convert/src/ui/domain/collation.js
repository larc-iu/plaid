// Comparing and filing user text: forms, headwords, glosses, search queries.
//
// Two things every caller needs and nothing gets right by accident.
//
// NORMALIZATION. `ẹ` can be written U+1EB9 or as `e` plus U+0323, and the two
// strings are not equal, do not compare alike, and do not match each other as
// substrings. Where they come from is out of anyone's hands: a keyboard layout,
// a FLEx export, a paste out of a PDF. So every string entering a comparison is
// put in NFC first, which is what the FLEx importer already forces on the way
// in.
//
// ORDER. The screens' orders of user text and of names, in the person's
// language, are plaid-ui's own (plaid-ui/src/domain/collation.js). What the
// package returns or writes is ordered by igt/view/order.js alone.

/** A string in NFC. Null-safe, so a missing form reads as empty. */
export const nfc = (s) => String(s ?? '').normalize('NFC');

/**
 * What a string compares and matches AS: NFC, case dropped. One key serves
 * both the sort and the search box, so a list cannot order one way and filter
 * another.
 */
export const collationKey = (s) => nfc(s).toLowerCase();

/** Whether `query` occurs in `text`, either spelling of either one. */
export const textIncludes = (text, query) => collationKey(text).includes(collationKey(query));
