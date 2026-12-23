// The machine-made mark on a part of a note: what the assistant wrote or
// changed and the person approved (assistant/notePlan.js). A claim's text, each
// search and each example carry the provenance keys themselves, an argument's
// are beside it in `argumentProv` and the title's in the note's `titleProv`. A
// part the person edits is theirs and loses them. Checking the claim, or
// accepting the part, confirms them.

import { PROV, PROVENANCE_KEYS, isMachine } from '@larc-iu/plaid-client';

export const machineMade = (part) => !!part && isMachine(part);

/** A part without its mark, once a person has edited it. */
export const asOwn = (part) =>
  PROVENANCE_KEYS.some((k) => k in part)
    ? Object.fromEntries(Object.entries(part).filter(([k]) => !PROVENANCE_KEYS.includes(k)))
    : part;

export const accepted = (part) =>
  machineMade(part) ? { ...part, [PROV.confirmedKey]: true } : part;

/** A claim with every machine-made part of it accepted. */
export const acceptedClaim = (claim) => ({
  ...accepted(claim),
  searches: claim.searches.map(accepted),
  examples: claim.examples.map(accepted),
  ...(claim.argumentProv ? { argumentProv: accepted(claim.argumentProv) } : {}),
});
