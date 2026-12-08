// The one order an export sorts text by, the same on every machine and in
// every language a person uses the app in: Unicode's root collation ('und'),
// never the browser's or the project's language (the owner's ruling on the
// standalone package, 2026-12-08). Pure.

const ROOT = new Intl.Collator('und');
const ROOT_NUMERIC = new Intl.Collator('und', { numeric: true, sensitivity: 'base' });

/** Two strings in the root collation's order. */
export const byText = (a, b) => ROOT.compare(a, b);

/** The same with digits read as numbers and case and accents alike. */
export const byTextNumeric = (a, b) => ROOT_NUMERIC.compare(a, b);
