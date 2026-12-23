// How FieldWorks spells a circumfix's lexeme form: its pieces with "..."
// between them, hyphens and spaces around the dots as whoever typed it had
// them ("ge-...-t", "m... na", "m-...-t na"). Plaid's form holds "_" there
// ("ge_t", ui/domain/pieces.js), and an imported entry keeps FieldWorks'
// spelling in `lexemeForm`.

import { entryForm } from '../../client/entryForms.js';
import { PIECE_SEPARATOR } from '../../ui/domain/pieces.js';

const DOTS = /[-\s]*(?:\.{3,}|…)[-\s]*/u;

/**
 * The pieces of a form FieldWorks writes with "..." between them, each
 * cleaned of markers as any entry's form is, or null for a form that is not
 * one: no dots, nothing on one side of them, or a "_" of its own, which the
 * joined form could not tell from the one between pieces.
 */
export const piecesOfFlexForm = (form) => {
  if (typeof form !== 'string' || form.includes(PIECE_SEPARATOR)) return null;
  const pieces = form.split(DOTS).map((piece) => entryForm(null, piece.trim()).form);
  return pieces.length > 1 && pieces.every((piece) => piece !== '') ? pieces : null;
};

/** An entry's form as Plaid stores it, given its type and FieldWorks' form. */
export const formFromFlex = (morphType, form) =>
  (morphType === 'circumfix' && piecesOfFlexForm(form)?.join(PIECE_SEPARATOR)) || form;

/** The pieces of a circumfix entry's form, null for any other entry. */
export const piecesOfEntry = (morphType, form) => {
  const pieces = morphType === 'circumfix' ? String(form ?? '').split(PIECE_SEPARATOR) : [];
  return pieces.length > 1 && pieces.every((piece) => piece !== '') ? pieces : null;
};

/** An entry's form as FieldWorks writes it: "ge_t" of a circumfix is "ge-...-t". */
export const formForFlex = (morphType, form) =>
  piecesOfEntry(morphType, form)?.join('-...-') ?? form;

/**
 * The morph type FieldWorks gives piece `i` of `n`: a circumfix's first piece
 * is a prefix there, its last a suffix, and any between them an infix.
 */
export const flexTypeOfPiece = (i, n) => (i === 0 ? 'prefix' : i === n - 1 ? 'suffix' : 'infix');
