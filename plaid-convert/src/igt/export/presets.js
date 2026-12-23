// Named export presets, persisted per project at config.igt.export.presets
// (see plaid-igt CLAUDE.md for the igt config namespace conventions). The
// run-time scope (whole project / selected docs / this doc) is deliberately
// NOT part of a preset.

import { withStoredConfig } from '../../ui/domain/configCells.js';
import { IGT_NAMESPACE, SENTENCE_ROLES } from '../domain/igtConfig.js';
import { ENTRY_ROLES } from '../domain/vocabFields.js';
import { defaultCldfOptions } from './cldf.js';
import { defaultElanOptions } from './elan.js';
import { defaultLatexOptions } from './latexBook.js';
import { defaultTextGridOptions } from './textgrid.js';
import { defaultSubtitleOptions } from './subtitles.js';
import { isLangTag, parseFieldName, writingSystemTag } from '../domain/fieldNames.js';
import { msg } from '../../messages.js';

// Each export format and what the export does with it. Policy lives here, so
// a new format is one entry and runExport, newPreset, the preset editor and
// the runner read the same facts:
//
// - alwaysZip: a zip at every scope, even one document.
// - media: the preset's includeMedia option applies, so the recordings go in.
// - vocabularyTsvs: runExport adds the vocabularies as TSV files to a zip when
//   the preset's includeVocabularies is set, and the preset editor offers that
//   switch.
// - archive: the lossless archive, which reads every layer, the guidelines
//   and the comments, and exports a project with no documents.
// - keepsMediaName: a recording goes out under the name the document's Media
//   file field keeps.
// - dataset: the documents are assembled once, at the end, from all of them.
// - bareType: the content type of a lone document's bare file.
// - zipNote: what the runner says about the zip.
// - label and zipNote are messages, translated where they are shown.
// - defaultName is stored as the preset's name, so it stays English.
// - options(layers, languages): a new preset's options.
const plainTextOptions = (layers) => ({
  orthographies: [...layers.orthographies],
  wordFields: [...layers.wordFields],
  morphFields: [...layers.morphFields],
  sentFields: [...layers.sentFields],
  wordLine: 'segmented',
  numberSentences: true,
  includeHeader: true,
});

const FORMAT_DEFAULTS = {
  alwaysZip: false,
  media: false,
  vocabularyTsvs: false,
  archive: false,
  keepsMediaName: false,
  mediaBesideDocument: false,
  dataset: false,
  bareType: 'text/plain;charset=utf-8',
  zipNote: null,
};

export const EXPORT_FORMATS = [
  {
    ...FORMAT_DEFAULTS,
    id: 'plaintext',
    label: msg('Plain text'),
    ext: 'txt',
    defaultName: 'Plain text', // i18n-ignore: a stored preset name
    vocabularyTsvs: true,
    options: plainTextOptions,
  },
  {
    ...FORMAT_DEFAULTS,
    id: 'flextext',
    label: 'FLEx (.flextext + .lift)',
    ext: 'flextext',
    defaultName: 'FLEx',
    zipNote: msg(
      'This format produces one .flextext for the whole run. With the lexicon included (set in the preset) it becomes a .zip pairing that file with the lexicon as LIFT.',
    ),
    options: (layers, languages) => {
      const langs = {
        // The writing-system tag is the fact itself; the ISO code and the
        // name are guesses at it, in that order.
        baseline:
          languages?.object?.tag ||
          languages?.object?.iso639P3 ||
          tagify(languages?.object?.name) ||
          'und',
        analysis:
          languages?.meta?.tag ||
          languages?.meta?.iso639P3 ||
          tagify(languages?.meta?.name) ||
          'en',
        fieldOverrides: {},
      };
      return {
        langs: {
          ...langs,
          orthographies: orthographyTags(layers.orthographies, langs.baseline),
        },
        fieldMap: defaultFieldMap(layers),
        metadataMap: proposeMetadataMap(layers.documentMetadata),
        citationForms: true,
        lexicon: true,
      };
    },
  },
  {
    ...FORMAT_DEFAULTS,
    id: 'cldf',
    label: msg('CLDF TextCorpus (.zip dataset)'),
    ext: 'csv',
    defaultName: 'CLDF',
    alwaysZip: true,
    media: true,
    dataset: true,
    zipNote: msg(
      'This format always produces a .zip dataset (one CSV per CLDF component table) for any scope. Whether the lexicon is included is set in the preset.',
    ),
    // The dataset always carries the vocabularies it needs for EntryTable, so
    // the TSV flag does not apply. Languages come from project config at run
    // time rather than being frozen into the preset. The meta language picks
    // the fields the preset starts with where several hold one role.
    options: (layers, languages) => ({
      ...defaultCldfOptions(layers, languages),
      includeMedia: true,
    }),
  },
  {
    ...FORMAT_DEFAULTS,
    id: 'elan',
    label: msg('ELAN annotation file (.eaf)'),
    ext: 'eaf',
    defaultName: 'ELAN',
    media: true,
    vocabularyTsvs: true,
    keepsMediaName: true,
    bareType: 'text/xml;charset=utf-8',
    // Media rides along in the zip so the .eaf's MEDIA_URL resolves next to it.
    options: (layers) => ({ ...defaultElanOptions(layers), includeMedia: true }),
  },
  {
    ...FORMAT_DEFAULTS,
    id: 'textgrid',
    label: 'Praat TextGrid (.TextGrid)', // i18n-ignore: a format name
    ext: 'TextGrid',
    defaultName: 'Praat',
    media: true,
    vocabularyTsvs: true,
    // The recording rides in the zip, so Praat can open the two together. A
    // TextGrid names no recording, so the recording is named after the
    // document, as the TextGrid is, and an import pairs the two by name.
    options: (layers) => defaultTextGridOptions(layers),
  },
  // Subtitles, one cue per time-aligned segment (subtitles.js). The recording
  // sits beside the subtitle file in documents/, under the same name, since a
  // video player looks for subtitles only in the recording's own folder.
  {
    ...FORMAT_DEFAULTS,
    id: 'srt',
    label: msg('SubRip subtitles (.srt)'),
    ext: 'srt',
    defaultName: 'SubRip', // i18n-ignore: a stored preset name
    media: true,
    mediaBesideDocument: true,
    options: () => defaultSubtitleOptions('srt'),
  },
  {
    ...FORMAT_DEFAULTS,
    id: 'vtt',
    label: msg('WebVTT subtitles (.vtt)'),
    ext: 'vtt',
    defaultName: 'WebVTT', // i18n-ignore: a stored preset name
    media: true,
    mediaBesideDocument: true,
    bareType: 'text/vtt;charset=utf-8',
    options: () => defaultSubtitleOptions('vtt'),
  },
  {
    ...FORMAT_DEFAULTS,
    id: 'latex',
    label: msg('LaTeX book (.zip)'),
    ext: 'tex',
    defaultName: 'LaTeX',
    alwaysZip: true,
    zipNote: msg(
      'This format always produces a .zip of LaTeX source, one chapter per document, for any scope.',
    ),
    // A book of every document in the run, so the TSV flag does not apply.
    options: (layers) => defaultLatexOptions(layers),
  },
  {
    ...FORMAT_DEFAULTS,
    id: 'plaid-igt-json',
    label: msg('Plaid IGT JSON (lossless .zip archive)'),
    ext: 'json',
    defaultName: 'Plaid IGT JSON', // i18n-ignore: a stored preset name
    alwaysZip: true,
    media: true,
    archive: true,
    zipNote: msg(
      'This format always produces a .zip archive including all vocabularies and the project configuration, for any scope.',
    ),
    // Lossless archive: vocabularies are always included (runExport forces
    // this regardless of the flag); the only option is media embedding.
    options: () => ({ includeMedia: true }),
  },
];

/** A format's entry, and plain text's for an id no entry has. */
export const exportFormat = (format) =>
  EXPORT_FORMATS.find((f) => f.id === format) ?? EXPORT_FORMATS[0];

export const formatExt = (format) => EXPORT_FORMATS.find((f) => f.id === format)?.ext ?? 'txt';

/**
 * The name to pre-fill when creating a preset in this format.
 *
 * The first preset of a format can just be called after the format, which is
 * what people name them anyway. Once one exists the generic name is taken and
 * would only invite duplicates called "ELAN" and "ELAN", so the field is left
 * empty and the user has to say what makes this one different.
 */
export const suggestPresetName = (format, presets = []) =>
  presets.some((p) => p.format === format)
    ? ''
    : (EXPORT_FORMATS.find((f) => f.id === format)?.defaultName ?? '');

export const readExportPresets = (project) => {
  const presets = project?.config?.[IGT_NAMESPACE]?.export?.presets;
  return Array.isArray(presets) ? presets : [];
};

/**
 * The same write applied to a project object in hand, so a page that holds one
 * does not have to refetch it (or know where presets live) to stay in step with
 * what it just saved.
 */
export const applyExportPresets = (project, presets) =>
  withStoredConfig(project, IGT_NAMESPACE, 'export', { presets });

// Sanitize a language tag-ish string: keep letters/digits/hyphens.
const tagify = (name) =>
  String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '')
    .slice(0, 30);

/**
 * The tag each orthography starts with: its name as a tag, or, when the name
 * gives none (Кириллица) or one that is taken, a private-use one by the first
 * number from its place on that is free, `qaa-x-orth2`. FLEx keeps one value
 * per writing system, so no two may share a tag, the baseline's included.
 */
function orthographyTags(names, baseline) {
  const taken = new Set([writingSystemTag(baseline).toLowerCase()]);
  // What the names give is taken first: a FLEx import names an orthography by
  // its tag, `qaa-x-orth2` among them.
  const own = names.map((name) => {
    const tag = writingSystemTag(tagify(name));
    if (!tag || taken.has(tag)) return null;
    taken.add(tag);
    return tagify(name);
  });
  return Object.fromEntries(
    names.map((name, i) => {
      let tag = own[i];
      for (let n = i + 1; tag === null; n += 1) {
        if (!taken.has(`qaa-x-orth${n}`)) taken.add((tag = `qaa-x-orth${n}`));
      }
      return [name, tag];
    }),
  );
}

// Pre-fill the flextext field→item-type mapping from the fields' stored roles
// (`layers.fieldRoles`, see exportLayers.js), the exact inverse of the FLEx
// importer's: a sentence field holding the translation is gls, the literal
// translation lit, and any other sentence field a note. A word or morpheme
// field whose Lexicon field holds the gloss role is gls, the part-of-speech
// role pos (msa on a morpheme). Never a field's name. Unmapped fields are
// omitted from the output.
export function defaultFieldMap(layers) {
  const roles = layers.fieldRoles || {};
  const sentence = {};
  for (const f of layers.sentFields) {
    const role = roles[`Sentence:${f}`];
    if (role === SENTENCE_ROLES.LITERAL_TRANSLATION) sentence[f] = 'lit';
    else if (role === SENTENCE_ROLES.TRANSLATION) sentence[f] = 'gls';
    else sentence[f] = 'note';
  }
  const word = {};
  for (const f of layers.wordFields) {
    const role = roles[`Word:${f}`];
    if (role === ENTRY_ROLES.GLOSS) word[f] = 'gls';
    else if (role === ENTRY_ROLES.POS) word[f] = 'pos';
  }
  const morpheme = {};
  for (const f of layers.morphFields) {
    const role = roles[`Morpheme:${f}`];
    if (role === ENTRY_ROLES.GLOSS) morpheme[f] = 'gls';
    else if (role === ENTRY_ROLES.POS) morpheme[f] = 'msa';
  }
  return { sentence, word, morpheme };
}

// The FLEx text fields a document metadata field's name proposes, the inverse
// of the FLEx importer's naming. Proposed once, when a preset is made or a
// preset without a mapping is first opened, and stored on the preset.
const METADATA_TYPE_BY_NAME = {
  title: 'title',
  abbreviation: 'title-abbreviation',
  source: 'source',
  description: 'comment',
};

/**
 * The .flextext `metadataMap` a set of document metadata field names
 * proposes: `{field: {type, lang?}}` for each field whose name, without its
 * language suffix, is Title, Abbreviation, Source or Description, with the
 * language its suffix names. Every other field is left out (a comment).
 */
export function proposeMetadataMap(names) {
  const out = {};
  for (const name of names || []) {
    const { base, ws } = parseFieldName(name);
    const type = METADATA_TYPE_BY_NAME[base.trim().toLowerCase()];
    if (!type) continue;
    out[name] = { type, ...(ws && isLangTag(ws) ? { lang: ws } : {}) };
  }
  return out;
}

/**
 * A fresh preset with everything selected and heuristic defaults. `languages`
 * is the project's configured {object, meta} identity (see readLanguages); it
 * seeds the .flextext writing-system tags so the same fact is not typed twice.
 * `id` is the preset's id (no export writes it), required: the package
 * mints none. plaid-igt's newPreset makes a random one unless given.
 */
export function newPreset(
  format,
  layers,
  name = 'New preset', // i18n-ignore: a stored preset name
  languages = null,
  id,
) {
  if (typeof id !== 'string') throw new TypeError('newPreset: id is required');
  return {
    id,
    name,
    format,
    includeVocabularies: exportFormat(format).archive,
    options: exportFormat(format).options(layers, languages),
  };
}
