import { isImeKey } from '@ui/lib/chords.js';

// The buttons that open a part of a note to be written, by id, so that closing
// it puts the keyboard back on the one that opened it.

export const editId = (searchId) => `note-edit-${searchId}`;
export const addSearchId = (at) => `note-add-search-${at}`;
export const argumentId = (at) => `note-argument-${at}`;

/** Escape leaves the title or the text of a claim, as it does the other texts.
 * It undoes nothing, since what is typed is kept as it is typed. */
export const leaveOnEscape = (e) => {
  if (e.key === 'Escape' && !isImeKey(e)) e.currentTarget.blur();
};

/** What stays usable while a text is written: a search and its results, and an
 * example, whose words are linked in the text. */
export const EVIDENCE = '[data-search], [data-example]';

/** The button of NotePage's `editing`. */
export const openerOf = ({ at, id, argument }) => {
  if (argument) return argumentId(at);
  return id === null ? addSearchId(at) : editId(id);
};
