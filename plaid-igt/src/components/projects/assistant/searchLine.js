import { hitsLine, valuesLine } from '../search/searchTotals.js';

// What a search card says its search found, on the card and in the Markdown
// export.
export const searchLine = (card) => (card.kind === 'values' ? valuesLine(card) : hitsLine(card));
