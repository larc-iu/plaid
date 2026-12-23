import { nfc } from '@ui/domain/collation';

// A word's lowercase form for suggestions, so a word that begins a sentence
// finds what its lowercase word was given. JavaScript lowercases a dotted
// capital İ to an i with a mark of its own, which is no word's spelling.
export const lowerForm = (form) =>
  nfc(form ?? '')
    .replace(/\u0130/g, 'i')
    .toLowerCase();

// The spellings of `form` that differ in letter case alone, as counts are
// looked up by: as it stands, in small letters, with a capital first letter
// (a dotted İ too) and all in capitals. Capitals inside a word ("McDonald")
// are found only from the same spelling.
export const caseSpellings = (form) => {
  const lower = lowerForm(form);
  const [first = '', ...rest] = lower;
  const tail = rest.join('');
  return [
    ...new Set([
      nfc(form ?? ''),
      lower,
      first.toUpperCase() + tail,
      ...(first === 'i' ? [`\u0130${tail}`] : []),
      lower.toUpperCase(),
    ]),
  ];
};
