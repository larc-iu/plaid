import { nfc } from '@ui/domain/collation';

// A word's lowercase form for suggestions, so a word that begins a sentence
// finds what its lowercase word was given. JavaScript lowercases a dotted
// capital İ to an i with a mark of its own, which is no word's spelling.
export const lowerForm = (form) =>
  nfc(form ?? '')
    .replace(/\u0130/g, 'i')
    .toLowerCase();
