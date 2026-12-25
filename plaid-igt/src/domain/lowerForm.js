import { nfc } from '@ui/domain/collation';

// A word's lowercase form for suggestions, so a word that begins a sentence
// finds what its lowercase word was given. JavaScript lowercases a dotted
// capital İ to an i with a mark of its own, which is no word's spelling.
const lowerForm = (form) =>
  nfc(form ?? '')
    .replace(/\u0130/g, 'i')
    .toLowerCase();

// One rule for every language, since a word does not say which it is in: a
// capital I is the capital of i and of the dotless ı, and capital SS of ss and
// of ß. Small letters never stand for one another: "kir" is not "kır", and
// "Masse" is not "Maße". plaid-client-py's `small_letterings` is the same rule,
// and its tests/letter_case_cases.json holds both to it.
const READINGS = [
  (form) => form,
  (form) => form.replace(/I/g, 'ı'),
  (form) => form.replace(/SS/g, 'ß'),
];

// The spellings in small letters `form` can stand for: a Map from each to the
// function that writes a piece of the form the same way.
export const smallLetterings = (form) => {
  const out = new Map();
  for (const read of READINGS) {
    const write = (f) => lowerForm(read(nfc(f ?? '')));
    const small = write(form);
    if (!out.has(small)) out.set(small, write);
  }
  return out;
};

export const smallForms = (form) => [...smallLetterings(form).keys()];

// Whether two forms are spelled the same, letter case aside.
export const sameButForCase = (a, b) => {
  const forms = smallForms(a);
  return smallForms(b).some((f) => forms.includes(f));
};

// The spellings of `form` that differ in letter case alone, as counts are
// looked up by: as it stands, and for each spelling in small letters that one,
// with a capital first letter and all in capitals (a dotted İ and a capital ẞ
// too). Capitals inside a word ("McDonald") are found only from the same
// spelling.
export const caseSpellings = (form) => [
  ...new Set([
    nfc(form ?? ''),
    ...smallForms(form).flatMap((small) => [small, ...capitals(small)]),
  ]),
];

const capitals = (small) => {
  const [first = '', ...rest] = small;
  const tail = rest.join('');
  return [
    first.toUpperCase() + tail,
    ...(first === 'i' ? [`İ${tail}`] : []),
    small.toUpperCase(),
    small.replace(/i/g, 'İ').toUpperCase(),
    small.replace(/ß/g, 'ẞ').toUpperCase(),
  ];
};
