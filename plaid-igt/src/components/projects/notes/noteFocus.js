// The buttons that open a part of a note to be written, by id, so that closing
// it puts the keyboard back on the one that opened it.

export const editId = (searchId) => `note-edit-${searchId}`;
export const addSearchId = (at) => `note-add-search-${at}`;
export const argumentId = (at) => `note-argument-${at}`;

/** The button of NotePage's `editing`. */
export const openerOf = ({ at, id, argument }) => {
  if (argument) return argumentId(at);
  return id === null ? addSearchId(at) : editId(id);
};
