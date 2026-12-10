// Ids are the caller's (the owner's ruling): the package reads no clock and
// no chance, so the same input gives the same bytes.

/**
 * `mint` when it is an id source (a function answering a fresh id each
 * call), else a TypeError naming `who`. The package mints no id of its own:
 * the caller passes one, the client's uuidv7 in the app and the converter's
 * tool, sequentialIds where the same input must give the same ids.
 */
export function requireMint(mint, who) {
  if (typeof mint !== 'function') {
    throw new TypeError(`${who}: mint, a function that makes each id, is required`);
  }
  return mint;
}
