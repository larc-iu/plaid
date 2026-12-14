# Plaid IGT

The interlinear glossing app of Plaid. Its user guide is `docs/igt-guide.adoc`.

## Third-party data

- `src/domain/glottologLanguages.data.js` holds the languages of Glottolog
  (Hammarström, Forkel, Haspelmath and Bank, Max Planck Institute for
  Evolutionary Anthropology, https://glottolog.org), licensed CC BY 4.0
  (https://creativecommons.org/licenses/by/4.0/). It is taken from Glottolog's
  CLDF languages table (`cldf/languages.csv` of `glottolog/glottolog-cldf`,
  branch `master`, fetched 2026-12-14), trimmed to name, ISO 639-3 code and
  Glottocode.
