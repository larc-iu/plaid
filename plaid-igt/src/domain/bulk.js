// How many entities ride in one bulk request, and the slices a list is cut
// into: one home for the number in plaid-ui (bulkChunks.js says why).
import { CHUNK, chunk } from '@ui/domain/bulkChunks.js';
import { uuidv7 } from '@larc-iu/plaid-client';

export { CHUNK, chunk };

/**
 * `specs` for a bulk create, each under an id minted here unless it names
 * one. A request whose answer was lost past the client's resends then made
 * rows that can be named, rather than rows nothing knows the ids of.
 */
export const withMintedIds = (specs) => specs.map((s) => (s.id ? s : { ...s, id: uuidv7() }));
