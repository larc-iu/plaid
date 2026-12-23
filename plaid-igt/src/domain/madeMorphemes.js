import { stableKey } from '@ui/domain/pendingIds.js';

// The morphemes this page made for words nobody had analyzed: the id minted
// for each, to the virtual id it was shown under before (virtualMorpheme.js).
// The two name one row of the grid, before the write, while it is on its way,
// and again when it is refused and the word goes back to its virtual one. A
// morpheme someone else made is another row, and is not here.
const madeFor = new Map();

export const recordMade = (id, virtualId) => madeFor.set(id, virtualId);

/** The virtual id the morpheme `id` was made from by this page, or null. */
export const madeFrom = (id) => madeFor.get(id) ?? madeFor.get(stableKey(id)) ?? null;
