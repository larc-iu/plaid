// Extra search names for the language inputs (languageTable.js): the plain
// English name of a language whose Glottolog name people do not type, so that
// `chinese` finds Mandarin Chinese and `persian` Iranian Persian, and ranks
// them as a name match.
//
// The languages are those of the translation model's table (LANGUAGES in
// plaid-models/src/plaid_models/plugins/nllb.py), each as the Glottolog row
// its NLLB code names. The name is the one the Models tab shows for it, the
// browser's English name of the table's code (Intl.DisplayNames), kept where
// it differs from Glottolog's name and is no other Glottolog language's name.
// Written once by a script on 2026-12-14, then `Farsi` added by hand.
// languageTable.test.js checks a query for each name.
//
// ISO 639-3 code of the Glottolog row -> its extra names. Pure.

// i18n-ignore: language names are data
export const LANGUAGE_SEARCH_NAMES = Object.freeze({
  als: ['Albanian'], // Northern Tosk Albanian
  arb: ['Arabic'], // Standard Arabic
  ayr: ['Aymara'], // Central Aymara
  azj: ['Azerbaijani'], // North Azerbaijani
  ben: ['Bangla'], // Bengali
  cmn: ['Chinese'], // Mandarin Chinese
  ell: ['Greek'], // Modern Greek
  gaz: ['Oromo'], // West Central Oromo
  gug: ['Guarani'], // Paraguayan Guaraní
  hat: ['Haitian Creole'], // Haitian
  heb: ['Hebrew'], // Modern Hebrew
  hye: ['Armenian'], // Eastern Armenian
  ind: ['Indonesian'], // Standard Indonesian
  khk: ['Mongolian'], // Halh Mongolian
  khm: ['Khmer'], // Central Khmer
  kir: ['Kyrgyz'], // Kirghiz
  kmr: ['Kurdish'], // Northern Kurdish
  lin: ['Lingala'], // Kinshasa Lingala
  ltz: ['Luxembourgish'], // Moselle Franconian
  pan: ['Punjabi'], // Eastern Panjabi
  pbt: ['Pashto'], // Southern Pashto
  pes: ['Persian', 'Farsi'], // Iranian Persian
  plt: ['Malagasy'], // Plateau Malagasy
  quy: ['Quechua'], // Ayacucho Quechua
  uig: ['Uyghur'], // Uighur
  uzn: ['Uzbek'], // Northern Uzbek
  yue: ['Cantonese'], // Yue Chinese
  zsm: ['Malay'], // Standard Malay
});
