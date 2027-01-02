// What a loss report says to a person: for each kind of data the catalog
// (./catalog.js) knows, a sentence saying the target format has no place for
// it (`lost`), one saying it keeps only some of it, with the number that came
// back (`partly`), and one saying it may not keep all of it where the number
// is not known (`maybe`), each with the count. A loss is information, not an
// error, so nothing here warns. Each sentence names what the catalog's
// detector counts, which is the feature's `unit` in the report
// (lossReport.js).
//
// A feature marked `implicit` is the state of everything nobody marked (a
// value with no provenance is a person's): the report leaves it out, since
// what a format loses of it is the other marks, which are reported.
//
// A feature marked `stamp` is what an import writes on what it makes (the
// tool named on a value or a link, "flex-import"): from any source but a
// Plaid project it is the conversion's own, and the report counts it, as it
// counts the `settings` group, only for a Plaid project (lossReport.js).
//
// The group of a feature puts it under a heading. The `settings` group holds
// Plaid's own project settings, which a project made by a converter only has
// because the conversion set the project up.
//
// The words follow the app's: a vocabulary holds entries, a headword is an
// entry with no parent, a sense is an entry under another. What the FLEx
// readers did not read keeps FLEx's own word, lexicon.
//
// The sentences are plaid-ui's messages (t()), English by default and French
// from src/locales/fr/losses.json, which the app's catalog leaves out until a
// screen of the app shows the report (src/locales/fr.js). The developer's
// account of each loss stays in the loss lists (./formats/), which the
// fidelity suite reads.

import { message, msg } from '../../messages.js';

export const LOSS_GROUPS = {
  project: {
    label: msg('Project description'),
    lost: msg(
      'Project description: {n, plural, one {# kind of data lost} other {# kinds of data lost}}.',
    ),
  },
  tagsets: {
    label: msg('Tag lists'),
    lost: msg('Tag lists: {n, plural, one {# kind of data lost} other {# kinds of data lost}}.'),
  },
  settings: {
    label: msg('Plaid settings'),
    lost: msg(
      'Plaid settings: {n, plural, one {# kind of data lost} other {# kinds of data lost}}.',
    ),
  },
  fields: {
    label: msg('Annotation fields'),
    lost: msg(
      'Annotation fields: {n, plural, one {# kind of data lost} other {# kinds of data lost}}.',
    ),
  },
  lexicon: {
    label: msg('Vocabularies'),
    lost: msg('Vocabularies: {n, plural, one {# kind of data lost} other {# kinds of data lost}}.'),
  },
  entries: {
    label: msg('Vocabulary entries'),
    lost: msg(
      'Vocabulary entries: {n, plural, one {# kind of data lost} other {# kinds of data lost}}.',
    ),
  },
  review: {
    label: msg('Maker'),
    lost: msg('Maker: {n, plural, one {# kind of data lost} other {# kinds of data lost}}.'),
  },
  documents: {
    label: msg('Documents'),
    lost: msg('Documents: {n, plural, one {# kind of data lost} other {# kinds of data lost}}.'),
  },
  text: {
    label: msg('Text'),
    lost: msg('Text: {n, plural, one {# kind of data lost} other {# kinds of data lost}}.'),
  },
  words: {
    label: msg('Sentences, words and morphemes'),
    lost: msg(
      'Sentences, words and morphemes: {n, plural, one {# kind of data lost} other {# kinds of data lost}}.',
    ),
  },
  times: {
    label: msg('Time alignment'),
    lost: msg(
      'Time alignment: {n, plural, one {# kind of data lost} other {# kinds of data lost}}.',
    ),
  },
  annotations: {
    label: msg('Annotation values'),
    lost: msg(
      'Annotation values: {n, plural, one {# kind of data lost} other {# kinds of data lost}}.',
    ),
  },
  links: {
    label: msg('Links to a vocabulary'),
    lost: msg(
      'Links to a vocabulary: {n, plural, one {# kind of data lost} other {# kinds of data lost}}.',
    ),
  },
  comments: {
    label: msg('Comments'),
    lost: msg('Comments: {n, plural, one {# kind of data lost} other {# kinds of data lost}}.'),
  },
  guidelines: {
    label: msg('Guidelines'),
    lost: msg('Guidelines: {n, plural, one {# kind of data lost} other {# kinds of data lost}}.'),
  },
  files: {
    label: msg('Project files'),
    lost: msg(
      'Project files: {n, plural, one {# kind of data lost} other {# kinds of data lost}}.',
    ),
  },
  otherApps: {
    label: msg('Other Plaid apps'),
    lost: msg(
      'Other Plaid apps: {n, plural, one {# kind of data lost} other {# kinds of data lost}}.',
    ),
  },
};

export const FEATURE_COPY = {
  'project.documentMetadataFields': {
    group: 'project',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# document metadata field} other {# document metadata fields}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# document metadata field} other {# document metadata fields}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# document metadata field} other {# document metadata fields}}.',
    ),
  },
  'project.languageObject': {
    group: 'project',
    unit: 'language',
    lost: msg('This format has no place for the name and codes of the language documented.'),
    maybe: msg('This format may keep only part of the name and codes of the language documented.'),
  },
  'project.languageMeta': {
    group: 'project',
    unit: 'language',
    lost: msg(
      'This format has no place for the name and codes of the language of the glosses and translations.',
    ),
    maybe: msg(
      'This format may keep only part of the name and codes of the language of the glosses and translations.',
    ),
  },
  'project.languageCoordinates': {
    group: 'project',
    unit: 'language',
    lost: msg(
      'This format has no place for the coordinates of {n, plural, one {# language} other {# languages}}.',
    ),
    partly: msg(
      'This format keeps the coordinates of {n, plural, one {# language} other {# languages}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the coordinates of {n, plural, one {# language} other {# languages}} in every case.',
    ),
  },
  'project.speakers': {
    group: 'project',
    unit: 'speaker',
    lost: msg(
      'This format has no place for the list of {n, plural, one {# speaker} other {# speakers}}.',
    ),
    partly: msg(
      'This format keeps the list of {n, plural, one {# speaker} other {# speakers}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the list of {n, plural, one {# speaker} other {# speakers}} in every case.',
    ),
  },
  'project.documentMetadataTagset': {
    group: 'tagsets',
    unit: 'field',
    lost: msg(
      'This format has no place for the tag lists of {n, plural, one {# document metadata field} other {# document metadata fields}}.',
    ),
    partly: msg(
      'This format keeps the tag lists of {n, plural, one {# document metadata field} other {# document metadata fields}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the tag lists of {n, plural, one {# document metadata field} other {# document metadata fields}} in every case.',
    ),
  },
  'project.documentMetadataInList': {
    group: 'fields',
    unit: 'field',
    lost: msg(
      'This format does not record that {n, plural, one {# document metadata field is shown} other {# document metadata fields are shown}} in the document list.',
    ),
  },
  'project.tagset': {
    group: 'tagsets',
    unit: 'tagset',
    lost: msg('This format has no place for {n, plural, one {# tag list} other {# tag lists}}.'),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# tag list} other {# tag lists}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# tag list} other {# tag lists}}.',
    ),
  },
  'project.tagsetModeSuggest': {
    group: 'tagsets',
    unit: 'tagset',
    lost: msg(
      'This format has no place for {n, plural, one {# open tag list} other {# open tag lists}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# open tag list} other {# open tag lists}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# open tag list} other {# open tag lists}}.',
    ),
  },
  'project.tagsetModeClosed': {
    group: 'tagsets',
    unit: 'tagset',
    lost: msg(
      'This format has no place for {n, plural, one {# closed tag list} other {# closed tag lists}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# closed tag list} other {# closed tag lists}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# closed tag list} other {# closed tag lists}}.',
    ),
  },
  'project.tagsetModeMixed': {
    group: 'tagsets',
    unit: 'tagset',
    lost: msg(
      'This format has no place for {n, plural, one {# tag list closed except for lexical glosses} other {# tag lists closed except for lexical glosses}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# tag list closed except for lexical glosses} other {# tag lists closed except for lexical glosses}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# tag list closed except for lexical glosses} other {# tag lists closed except for lexical glosses}}.',
    ),
  },
  'project.tagsetDelimiters': {
    group: 'tagsets',
    unit: 'tagset',
    lost: msg(
      'This format has no place for {n, plural, one {# tag list whose tags combine with delimiters} other {# tag lists whose tags combine with delimiters}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# tag list whose tags combine with delimiters} other {# tag lists whose tags combine with delimiters}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# tag list whose tags combine with delimiters} other {# tag lists whose tags combine with delimiters}}.',
    ),
  },
  'project.tagsetValueDescription': {
    group: 'tagsets',
    unit: 'tag',
    lost: msg(
      'This format has no place for the descriptions of {n, plural, one {# tag} other {# tags}}.',
    ),
    partly: msg(
      'This format keeps the descriptions of {n, plural, one {# tag} other {# tags}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the descriptions of {n, plural, one {# tag} other {# tags}} in every case.',
    ),
  },
  'project.tagsetOrdered': {
    group: 'tagsets',
    unit: 'tagset',
    lost: msg(
      'This format has no place for the tag order of {n, plural, one {# tag list} other {# tag lists}}.',
    ),
    partly: msg(
      'This format keeps the tag order of {n, plural, one {# tag list} other {# tag lists}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the tag order of {n, plural, one {# tag list} other {# tag lists}} in every case.',
    ),
  },
  'layers.fieldTagset': {
    group: 'tagsets',
    unit: 'field',
    lost: msg(
      'This format has no place for the tag lists of {n, plural, one {# annotation field} other {# annotation fields}}.',
    ),
    partly: msg(
      'This format keeps the tag lists of {n, plural, one {# annotation field} other {# annotation fields}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the tag lists of {n, plural, one {# annotation field} other {# annotation fields}} in every case.',
    ),
  },
  'vocab.fieldTagset': {
    group: 'tagsets',
    unit: 'field',
    lost: msg(
      'This format has no place for the tag lists of {n, plural, one {# vocabulary field} other {# vocabulary fields}}.',
    ),
    partly: msg(
      'This format keeps the tag lists of {n, plural, one {# vocabulary field} other {# vocabulary fields}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the tag lists of {n, plural, one {# vocabulary field} other {# vocabulary fields}} in every case.',
    ),
  },
  'vocab.customTagset': {
    group: 'tagsets',
    unit: 'tagset',
    lost: msg(
      'This format has no place for {n, plural, one {# tag list of a vocabulary} other {# tag lists of vocabularies}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# tag list of a vocabulary} other {# tag lists of vocabularies}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# tag list of a vocabulary} other {# tag lists of vocabularies}}.',
    ),
  },
  'project.serviceDefaults': {
    group: 'settings',
    unit: 'setting',
    lost: msg('This format has no place for the default settings of services.'),
  },
  'project.autoAnalysis': {
    group: 'settings',
    unit: 'setting',
    lost: msg('This format has no place for the automatic analysis settings.'),
  },
  'project.trainedModelFields': {
    group: 'settings',
    unit: 'field',
    lost: msg(
      'This format has no place for the model training switch on {n, plural, one {# field} other {# fields}}.',
    ),
  },
  'project.trainedModelSplit': {
    group: 'settings',
    unit: 'document',
    lost: msg(
      'This format has no place for the train or test side chosen for {n, plural, one {# document} other {# documents}}.',
    ),
  },
  'project.compose': {
    group: 'settings',
    unit: 'code',
    lost: msg(
      'This format has no place for {n, plural, one {# compose code} other {# compose codes}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# compose code} other {# compose codes}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# compose code} other {# compose codes}}.',
    ),
  },
  'project.exportPresets': {
    group: 'settings',
    unit: 'preset',
    lost: msg(
      'This format has no place for {n, plural, one {# export preset} other {# export presets}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# export preset} other {# export presets}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# export preset} other {# export presets}}.',
    ),
  },
  'project.reviewedMembers': {
    group: 'settings',
    unit: 'setting',
    lost: msg('This format has no place for the list of members whose work is reviewed.'),
  },
  'project.plaidSettings': {
    group: 'settings',
    unit: 'setting',
    lost: msg('This format has no place for the display and confidence settings.'),
  },
  'project.researchOptIn': {
    group: 'settings',
    unit: 'setting',
    lost: msg('This format has no place for the research participation setting.'),
  },
  'layers.ignoredTokensPunctuation': {
    group: 'settings',
    unit: 'setting',
    lost: msg('This format has no place for the rule that skips words made of punctuation.'),
  },
  'layers.ignoredTokensLetterLike': {
    group: 'settings',
    unit: 'character',
    lost: msg(
      'This format has no place for {n, plural, one {# punctuation character treated as a letter} other {# punctuation characters treated as letters}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# punctuation character treated as a letter} other {# punctuation characters treated as letters}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# punctuation character treated as a letter} other {# punctuation characters treated as letters}}.',
    ),
  },
  'layers.ignoredTokensBlacklist': {
    group: 'settings',
    unit: 'setting',
    lost: msg('This format has no place for the list of words to skip.'),
  },
  'layers.tokenizeNewTextOff': {
    group: 'settings',
    unit: 'setting',
    lost: msg(
      'This format has no place for the setting that stops new text being split into words.',
    ),
  },
  'layers.morphemesHidden': {
    group: 'settings',
    unit: 'setting',
    lost: msg('This format has no place for the setting that hides morphemes in Analyze.'),
  },
  'layers.splitOnSpace': {
    group: 'settings',
    unit: 'setting',
    lost: msg(
      'This format has no place for the setting that makes words follow the spaces in the text.',
    ),
  },
  'document.speechDetection': {
    group: 'settings',
    unit: 'document',
    lost: msg(
      'This format has no place for the speech detection results of {n, plural, one {# document} other {# documents}}.',
    ),
    partly: msg(
      'This format keeps the speech detection results of {n, plural, one {# document} other {# documents}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the speech detection results of {n, plural, one {# document} other {# documents}} in every case.',
    ),
  },
  'layers.orthography': {
    group: 'fields',
    unit: 'orthography',
    lost: msg(
      'This format has no place for {n, plural, one {# orthography} other {# orthographies}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# orthography} other {# orthographies}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# orthography} other {# orthographies}}.',
    ),
  },
  'layers.fieldSentence': {
    group: 'fields',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# sentence field} other {# sentence fields}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# sentence field} other {# sentence fields}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# sentence field} other {# sentence fields}}.',
    ),
  },
  'layers.fieldWord': {
    group: 'fields',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# word field} other {# word fields}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# word field} other {# word fields}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# word field} other {# word fields}}.',
    ),
  },
  'layers.fieldMorpheme': {
    group: 'fields',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# morpheme field} other {# morpheme fields}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# morpheme field} other {# morpheme fields}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# morpheme field} other {# morpheme fields}}.',
    ),
  },
  'layers.fieldSameNameTwoScopes': {
    group: 'fields',
    unit: 'name',
    lost: msg(
      'This format does not keep {n, plural, one {# field name used at two levels} other {# field names used at two levels}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# field name used at two levels} other {# field names used at two levels}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# field name used at two levels} other {# field names used at two levels}}.',
    ),
  },
  'layers.fieldOrder': {
    group: 'fields',
    unit: 'level',
    lost: msg(
      'This format has no place for the order of the fields at {n, plural, one {# level} other {# levels}}.',
    ),
    partly: msg(
      'This format keeps the order of the fields at {n, plural, one {# level} other {# levels}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the order of the fields at {n, plural, one {# level} other {# levels}} in every case.',
    ),
  },
  'layers.fieldLang': {
    group: 'fields',
    unit: 'field',
    lost: msg(
      'This format has no place for the writing system of {n, plural, one {# annotation field} other {# annotation fields}}.',
    ),
    partly: msg(
      'This format keeps the writing system of {n, plural, one {# annotation field} other {# annotation fields}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the writing system of {n, plural, one {# annotation field} other {# annotation fields}} in every case.',
    ),
  },
  'layers.fieldLexiconField': {
    group: 'fields',
    unit: 'field',
    lost: msg(
      'This format has no place for the vocabulary field paired with {n, plural, one {# annotation field} other {# annotation fields}}.',
    ),
    partly: msg(
      'This format keeps the vocabulary field paired with {n, plural, one {# annotation field} other {# annotation fields}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the vocabulary field paired with {n, plural, one {# annotation field} other {# annotation fields}} in every case.',
    ),
  },
  'layers.fieldSentenceRole': {
    group: 'fields',
    unit: 'field',
    lost: msg(
      'This format does not record what {n, plural, one {# sentence field holds} other {# sentence fields hold}} (translation, literal translation or note).',
    ),
  },
  'layers.fieldTranslationLanguage': {
    group: 'fields',
    unit: 'field',
    lost: msg(
      'This format has no place for the confirmed language of {n, plural, one {# translation field} other {# translation fields}}.',
    ),
  },
  'layers.fieldInList': {
    group: 'fields',
    unit: 'field',
    lost: msg(
      'This format does not record that the progress of {n, plural, one {# annotation field} other {# annotation fields}} is shown in the document list.',
    ),
  },
  'layers.fieldEmpty': {
    group: 'fields',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# empty field} other {# empty fields}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# empty field} other {# empty fields}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# empty field} other {# empty fields}}.',
    ),
  },
  'vocab.linked': {
    group: 'lexicon',
    unit: 'vocabulary',
    lost: msg(
      'This format has no place for {n, plural, one {# vocabulary} other {# vocabularies}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# vocabulary} other {# vocabularies}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# vocabulary} other {# vocabularies}}.',
    ),
  },
  'vocab.second': {
    group: 'lexicon',
    unit: 'vocabulary',
    lost: msg('This format has no place for more than one vocabulary.'),
  },
  'vocab.customField': {
    group: 'lexicon',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# vocabulary field beyond the standard ones} other {# vocabulary fields beyond the standard ones}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# vocabulary field beyond the standard ones} other {# vocabulary fields beyond the standard ones}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# vocabulary field beyond the standard ones} other {# vocabulary fields beyond the standard ones}}.',
    ),
  },
  'vocab.fieldNotInline': {
    group: 'lexicon',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# vocabulary field shown only in the entry details} other {# vocabulary fields shown only in the entry details}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# vocabulary field shown only in the entry details} other {# vocabulary fields shown only in the entry details}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# vocabulary field shown only in the entry details} other {# vocabulary fields shown only in the entry details}}.',
    ),
  },
  'vocab.fieldLang': {
    group: 'lexicon',
    unit: 'field',
    lost: msg(
      'This format has no place for the writing system of {n, plural, one {# vocabulary field} other {# vocabulary fields}}.',
    ),
    partly: msg(
      'This format keeps the writing system of {n, plural, one {# vocabulary field} other {# vocabulary fields}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the writing system of {n, plural, one {# vocabulary field} other {# vocabulary fields}} in every case.',
    ),
  },
  'vocab.fieldRole': {
    group: 'lexicon',
    unit: 'field',
    lost: msg(
      'This format does not record what {n, plural, one {# vocabulary field holds} other {# vocabulary fields hold}} (gloss, definition, part of speech or status).',
    ),
  },
  'vocab.fieldMultilingual': {
    group: 'lexicon',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# vocabulary field in a second writing system} other {# vocabulary fields in a second writing system}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# vocabulary field in a second writing system} other {# vocabulary fields in a second writing system}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# vocabulary field in a second writing system} other {# vocabulary fields in a second writing system}}.',
    ),
  },
  'vocab.fieldItemRef': {
    group: 'lexicon',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# vocabulary field that points to another entry} other {# vocabulary fields that point to another entry}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# vocabulary field that points to another entry} other {# vocabulary fields that point to another entry}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# vocabulary field that points to another entry} other {# vocabulary fields that point to another entry}}.',
    ),
  },
  'vocab.fieldItemRefMany': {
    group: 'lexicon',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# vocabulary field that points to several entries} other {# vocabulary fields that point to several entries}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# vocabulary field that points to several entries} other {# vocabulary fields that point to several entries}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# vocabulary field that points to several entries} other {# vocabulary fields that point to several entries}}.',
    ),
  },
  'vocab.fieldEntryScope': {
    group: 'lexicon',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# vocabulary field shown on headwords only} other {# vocabulary fields shown on headwords only}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# vocabulary field shown on headwords only} other {# vocabulary fields shown on headwords only}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# vocabulary field shown on headwords only} other {# vocabulary fields shown on headwords only}}.',
    ),
  },
  'vocab.duplicateName': {
    group: 'lexicon',
    unit: 'vocabulary',
    lost: msg('This format has no place for two vocabularies with one name.'),
  },
  'vocab.fieldAliasName': {
    group: 'lexicon',
    unit: 'field',
    lost: msg(
      'This format does not keep the names of {n, plural, one {# vocabulary field} other {# vocabulary fields}} called Translation, Type or Number unchanged.',
    ),
  },
  'item.gloss': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the gloss of {n, plural, one {# entry} other {# entries}}.',
    ),
    partly: msg(
      'This format keeps the gloss of {n, plural, one {# entry} other {# entries}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the gloss of {n, plural, one {# entry} other {# entries}} in every case.',
    ),
  },
  'item.pos': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the part of speech of {n, plural, one {# entry} other {# entries}}.',
    ),
    partly: msg(
      'This format keeps the part of speech of {n, plural, one {# entry} other {# entries}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the part of speech of {n, plural, one {# entry} other {# entries}} in every case.',
    ),
  },
  'item.morphType': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the morph type of {n, plural, one {# entry} other {# entries}}.',
    ),
    partly: msg(
      'This format keeps the morph type of {n, plural, one {# entry} other {# entries}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the morph type of {n, plural, one {# entry} other {# entries}} in every case.',
    ),
  },
  'item.definition': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the definition of {n, plural, one {# entry} other {# entries}}.',
    ),
    partly: msg(
      'This format keeps the definition of {n, plural, one {# entry} other {# entries}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the definition of {n, plural, one {# entry} other {# entries}} in every case.',
    ),
  },
  'item.status': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the status of {n, plural, one {# entry} other {# entries}}.',
    ),
    partly: msg(
      'This format keeps the status of {n, plural, one {# entry} other {# entries}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the status of {n, plural, one {# entry} other {# entries}} in every case.',
    ),
  },
  'item.lexemeForm': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the lexeme form of {n, plural, one {# entry} other {# entries}}.',
    ),
    partly: msg(
      'This format keeps the lexeme form of {n, plural, one {# entry} other {# entries}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the lexeme form of {n, plural, one {# entry} other {# entries}} in every case.',
    ),
  },
  'item.customFieldValue': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the values of {n, plural, one {# entry} other {# entries}} in fields beyond the standard ones.',
    ),
    partly: msg(
      'This format keeps the values of {n, plural, one {# entry} other {# entries}} in fields beyond the standard ones for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the values of {n, plural, one {# entry} other {# entries}} in fields beyond the standard ones in every case.',
    ),
  },
  'item.multilingualValue': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the values of {n, plural, one {# entry} other {# entries}} in a second writing system.',
    ),
    partly: msg(
      'This format keeps the values of {n, plural, one {# entry} other {# entries}} in a second writing system for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the values of {n, plural, one {# entry} other {# entries}} in a second writing system in every case.',
    ),
  },
  'item.roleTwiceInOneLanguage': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for a second gloss or definition in one writing system, or a second part of speech, on {n, plural, one {# entry} other {# entries}}.',
    ),
    partly: msg(
      'This format keeps a second gloss or definition in one writing system, or a second part of speech, on only {kept, number} of {n, plural, one {# entry} other {# entries}}.',
    ),
    maybe: msg(
      'This format may not keep a second gloss or definition in one writing system, or a second part of speech, on {n, plural, one {# entry} other {# entries}}.',
    ),
  },
  'item.itemRefValue': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for {n, plural, one {# entry pointing to another entry} other {# entries pointing to other entries}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# entry pointing to another entry} other {# entries pointing to other entries}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# entry pointing to another entry} other {# entries pointing to other entries}}.',
    ),
  },
  'item.itemRefManyValue': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for {n, plural, one {# entry pointing to a list of entries} other {# entries pointing to lists of entries}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# entry pointing to a list of entries} other {# entries pointing to lists of entries}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# entry pointing to a list of entries} other {# entries pointing to lists of entries}}.',
    ),
  },
  'item.sense': {
    group: 'entries',
    unit: 'sense',
    lost: msg('This format has no place for {n, plural, one {# sense} other {# senses}}.'),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# sense} other {# senses}}.',
    ),
    maybe: msg('This format may not keep all of {n, plural, one {# sense} other {# senses}}.'),
  },
  'item.subsense': {
    group: 'entries',
    unit: 'sense',
    lost: msg('This format has no place for {n, plural, one {# subsense} other {# subsenses}}.'),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# subsense} other {# subsenses}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# subsense} other {# subsenses}}.',
    ),
  },
  'item.senseOrder': {
    group: 'entries',
    unit: 'sense',
    lost: msg(
      'This format has no place for the order of {n, plural, one {# sense} other {# senses}} set by hand.',
    ),
    partly: msg(
      'This format keeps the order of {n, plural, one {# sense} other {# senses}} set by hand for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the order of {n, plural, one {# sense} other {# senses}} set by hand in every case.',
    ),
  },
  'item.homonyms': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format does not keep {n, plural, one {# headword spelled like another} other {# headwords spelled like another}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# headword spelled like another} other {# headwords spelled like another}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# headword spelled like another} other {# headwords spelled like another}}.',
    ),
  },
  'item.homographNumber': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the entry number of {n, plural, one {# headword} other {# headwords}}.',
    ),
    partly: msg(
      'This format keeps the entry number of {n, plural, one {# headword} other {# headwords}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the entry number of {n, plural, one {# headword} other {# headwords}} in every case.',
    ),
  },
  'item.exampleCorpus': {
    group: 'entries',
    unit: 'example',
    lost: msg(
      'This format has no place for {n, plural, one {# example taken from the texts} other {# examples taken from the texts}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# example taken from the texts} other {# examples taken from the texts}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# example taken from the texts} other {# examples taken from the texts}}.',
    ),
  },
  'item.exampleText': {
    group: 'entries',
    unit: 'example',
    lost: msg(
      'This format has no place for {n, plural, one {# example with its translation} other {# examples with their translations}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# example with its translation} other {# examples with their translations}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# example with its translation} other {# examples with their translations}}.',
    ),
  },
  'item.flexIdentity': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the FLEx identifiers of {n, plural, one {# entry} other {# entries}}.',
    ),
    partly: msg(
      'This format keeps the FLEx identifiers of {n, plural, one {# entry} other {# entries}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the FLEx identifiers of {n, plural, one {# entry} other {# entries}} in every case.',
    ),
  },
  'item.zeroMorph': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format does not keep {n, plural, one {# entry whose form is the zero morph} other {# entries whose form is the zero morph}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# entry whose form is the zero morph} other {# entries whose form is the zero morph}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# entry whose form is the zero morph} other {# entries whose form is the zero morph}}.',
    ),
  },
  'item.unlinked': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for {n, plural, one {# entry no word or morpheme links to} other {# entries no word or morpheme links to}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# entry no word or morpheme links to} other {# entries no word or morpheme links to}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# entry no word or morpheme links to} other {# entries no word or morpheme links to}}.',
    ),
  },
  'item.extraMetadata': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the values {n, plural, one {# entry holds} other {# entries hold}} outside the vocabulary’s fields.',
    ),
  },
  'item.markupChars': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format does not keep {n, plural, one {# entry with a tab, a line break or a leading double quote} other {# entries with a tab, a line break or a leading double quote}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# entry with a tab, a line break or a leading double quote} other {# entries with a tab, a line break or a leading double quote}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# entry with a tab, a line break or a leading double quote} other {# entries with a tab, a line break or a leading double quote}}.',
    ),
  },
  'item.surroundingWhitespace': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format does not keep {n, plural, one {# entry with spaces at the start or end of a value} other {# entries with spaces at the start or end of a value}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# entry with spaces at the start or end of a value} other {# entries with spaces at the start or end of a value}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# entry with spaces at the start or end of a value} other {# entries with spaces at the start or end of a value}}.',
    ),
  },
  'item.offTagset': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format does not keep {n, plural, one {# entry value outside its tag list} other {# entry values outside their tag lists}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# entry value outside its tag list} other {# entry values outside their tag lists}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# entry value outside its tag list} other {# entry values outside their tag lists}}.',
    ),
  },
  'item.containerHeadword': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format does not keep {n, plural, one {# headword with no gloss, definition or part of speech of its own} other {# headwords with no gloss, definition or part of speech of their own}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# headword with no gloss, definition or part of speech of its own} other {# headwords with no gloss, definition or part of speech of their own}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# headword with no gloss, definition or part of speech of its own} other {# headwords with no gloss, definition or part of speech of their own}}.',
    ),
  },
  'item.exampleStale': {
    group: 'entries',
    unit: 'example',
    lost: msg(
      'This format has no place for {n, plural, one {# example whose sentence no longer exists} other {# examples whose sentences no longer exist}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# example whose sentence no longer exists} other {# examples whose sentences no longer exist}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# example whose sentence no longer exists} other {# examples whose sentences no longer exist}}.',
    ),
  },
  'item.provenance': {
    group: 'review',
    unit: 'entry',
    lost: msg(
      'This format has no place for the record of the maker of {n, plural, one {# entry} other {# entries}}.',
    ),
    partly: msg(
      'This format keeps the record of the maker of {n, plural, one {# entry} other {# entries}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the record of the maker of {n, plural, one {# entry} other {# entries}} in every case.',
    ),
  },
  'token.provenance': {
    group: 'review',
    unit: 'token',
    lost: msg(
      'This format has no place for the record of the maker of {n, plural, one {# sentence or word} other {# sentences and words}}.',
    ),
    partly: msg(
      'This format keeps the record of the maker of {n, plural, one {# sentence or word} other {# sentences and words}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the record of the maker of {n, plural, one {# sentence or word} other {# sentences and words}} in every case.',
    ),
  },
  'token.morphemeProvenance': {
    group: 'review',
    unit: 'morpheme',
    lost: msg(
      'This format has no place for the record of the maker of {n, plural, one {# morpheme} other {# morphemes}}.',
    ),
    partly: msg(
      'This format keeps the record of the maker of {n, plural, one {# morpheme} other {# morphemes}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the record of the maker of {n, plural, one {# morpheme} other {# morphemes}} in every case.',
    ),
  },
  'alignment.provenance': {
    group: 'review',
    unit: 'segment',
    lost: msg(
      'This format has no place for the record of the maker of {n, plural, one {# segment} other {# segments}}.',
    ),
    partly: msg(
      'This format keeps the record of the maker of {n, plural, one {# segment} other {# segments}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the record of the maker of {n, plural, one {# segment} other {# segments}} in every case.',
    ),
  },
  'span.provHuman': {
    implicit: true,
    group: 'review',
    unit: 'annotation',
    lost: msg(
      'This format has no place for the mark on {n, plural, one {# annotation value entered} other {# annotation values entered}} by a person.',
    ),
    partly: msg(
      'This format keeps the mark on {n, plural, one {# annotation value entered} other {# annotation values entered}} by a person for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the mark on {n, plural, one {# annotation value entered} other {# annotation values entered}} by a person in every case.',
    ),
  },
  'span.provMachine': {
    group: 'review',
    unit: 'annotation',
    lost: msg(
      'This format has no place for the mark on {n, plural, one {# machine-made annotation value} other {# machine-made annotation values}}.',
    ),
    partly: msg(
      'This format keeps the mark on {n, plural, one {# machine-made annotation value} other {# machine-made annotation values}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the mark on {n, plural, one {# machine-made annotation value} other {# machine-made annotation values}} in every case.',
    ),
  },
  'span.provContributed': {
    group: 'review',
    unit: 'annotation',
    lost: msg(
      'This format has no place for the mark on {n, plural, one {# contributed annotation value} other {# contributed annotation values}}.',
    ),
    partly: msg(
      'This format keeps the mark on {n, plural, one {# contributed annotation value} other {# contributed annotation values}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the mark on {n, plural, one {# contributed annotation value} other {# contributed annotation values}} in every case.',
    ),
  },
  'span.provVerified': {
    group: 'review',
    unit: 'annotation',
    lost: msg(
      'This format has no place for the mark on {n, plural, one {# confirmed annotation value} other {# confirmed annotation values}}.',
    ),
    partly: msg(
      'This format keeps the mark on {n, plural, one {# confirmed annotation value} other {# confirmed annotation values}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the mark on {n, plural, one {# confirmed annotation value} other {# confirmed annotation values}} in every case.',
    ),
  },
  'span.provSource': {
    stamp: true,
    group: 'review',
    unit: 'annotation',
    lost: msg(
      'This format has no place for the tool named on {n, plural, one {# annotation value} other {# annotation values}}.',
    ),
    partly: msg(
      'This format keeps the tool named on {n, plural, one {# annotation value} other {# annotation values}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the tool named on {n, plural, one {# annotation value} other {# annotation values}} in every case.',
    ),
  },
  'span.provProb': {
    group: 'review',
    unit: 'annotation',
    lost: msg(
      'This format has no place for the confidence score of {n, plural, one {# annotation value} other {# annotation values}}.',
    ),
    partly: msg(
      'This format keeps the confidence score of {n, plural, one {# annotation value} other {# annotation values}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the confidence score of {n, plural, one {# annotation value} other {# annotation values}} in every case.',
    ),
  },
  'span.provDetail': {
    stamp: true,
    group: 'review',
    unit: 'annotation',
    lost: msg(
      'This format has no place for the tool details on {n, plural, one {# annotation value} other {# annotation values}}.',
    ),
    partly: msg(
      'This format keeps the tool details on {n, plural, one {# annotation value} other {# annotation values}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the tool details on {n, plural, one {# annotation value} other {# annotation values}} in every case.',
    ),
  },
  'link.provHuman': {
    implicit: true,
    group: 'review',
    unit: 'link',
    lost: msg(
      'This format has no place for the mark on {n, plural, one {# link to a vocabulary made} other {# links to a vocabulary made}} by a person.',
    ),
    partly: msg(
      'This format keeps the mark on {n, plural, one {# link to a vocabulary made} other {# links to a vocabulary made}} by a person for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the mark on {n, plural, one {# link to a vocabulary made} other {# links to a vocabulary made}} by a person in every case.',
    ),
  },
  'link.provMachine': {
    group: 'review',
    unit: 'link',
    lost: msg(
      'This format has no place for the mark on {n, plural, one {# machine-made link to a vocabulary} other {# machine-made links to a vocabulary}}.',
    ),
    partly: msg(
      'This format keeps the mark on {n, plural, one {# machine-made link to a vocabulary} other {# machine-made links to a vocabulary}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the mark on {n, plural, one {# machine-made link to a vocabulary} other {# machine-made links to a vocabulary}} in every case.',
    ),
  },
  'link.provContributed': {
    group: 'review',
    unit: 'link',
    lost: msg(
      'This format has no place for the mark on {n, plural, one {# contributed link to a vocabulary} other {# contributed links to a vocabulary}}.',
    ),
    partly: msg(
      'This format keeps the mark on {n, plural, one {# contributed link to a vocabulary} other {# contributed links to a vocabulary}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the mark on {n, plural, one {# contributed link to a vocabulary} other {# contributed links to a vocabulary}} in every case.',
    ),
  },
  'link.provVerified': {
    group: 'review',
    unit: 'link',
    lost: msg(
      'This format has no place for the mark on {n, plural, one {# confirmed link to a vocabulary} other {# confirmed links to a vocabulary}}.',
    ),
    partly: msg(
      'This format keeps the mark on {n, plural, one {# confirmed link to a vocabulary} other {# confirmed links to a vocabulary}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the mark on {n, plural, one {# confirmed link to a vocabulary} other {# confirmed links to a vocabulary}} in every case.',
    ),
  },
  'link.provSource': {
    stamp: true,
    group: 'review',
    unit: 'link',
    lost: msg(
      'This format has no place for the tool named on {n, plural, one {# link to a vocabulary} other {# links to a vocabulary}}.',
    ),
    partly: msg(
      'This format keeps the tool named on {n, plural, one {# link to a vocabulary} other {# links to a vocabulary}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the tool named on {n, plural, one {# link to a vocabulary} other {# links to a vocabulary}} in every case.',
    ),
  },
  'link.provProb': {
    group: 'review',
    unit: 'link',
    lost: msg(
      'This format has no place for the confidence score of {n, plural, one {# link to a vocabulary} other {# links to a vocabulary}}.',
    ),
    partly: msg(
      'This format keeps the confidence score of {n, plural, one {# link to a vocabulary} other {# links to a vocabulary}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the confidence score of {n, plural, one {# link to a vocabulary} other {# links to a vocabulary}} in every case.',
    ),
  },
  'link.provDetail': {
    stamp: true,
    group: 'review',
    unit: 'link',
    lost: msg(
      'This format has no place for the tool details on {n, plural, one {# link to a vocabulary} other {# links to a vocabulary}}.',
    ),
    partly: msg(
      'This format keeps the tool details on {n, plural, one {# link to a vocabulary} other {# links to a vocabulary}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the tool details on {n, plural, one {# link to a vocabulary} other {# links to a vocabulary}} in every case.',
    ),
  },
  'document.metadataConfigured': {
    group: 'documents',
    unit: 'value',
    lost: msg(
      'This format has no place for {n, plural, one {# document metadata value} other {# document metadata values}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# document metadata value} other {# document metadata values}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# document metadata value} other {# document metadata values}}.',
    ),
  },
  'document.metadataUnconfigured': {
    group: 'documents',
    unit: 'value',
    lost: msg(
      'This format has no place for {n, plural, one {# document metadata value outside the fields switched on} other {# document metadata values outside the fields switched on}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# document metadata value outside the fields switched on} other {# document metadata values outside the fields switched on}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# document metadata value outside the fields switched on} other {# document metadata values outside the fields switched on}}.',
    ),
  },
  'document.textDirection': {
    group: 'documents',
    unit: 'document',
    lost: msg(
      'This format has no place for the right-to-left setting of {n, plural, one {# document} other {# documents}}.',
    ),
    partly: msg(
      'This format keeps the right-to-left setting of {n, plural, one {# document} other {# documents}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the right-to-left setting of {n, plural, one {# document} other {# documents}} in every case.',
    ),
  },
  'document.media': {
    group: 'documents',
    unit: 'document',
    lost: msg('This format has no place for {n, plural, one {# recording} other {# recordings}}.'),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# recording} other {# recordings}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# recording} other {# recordings}}.',
    ),
  },
  'document.noText': {
    group: 'documents',
    unit: 'document',
    lost: msg(
      'This format has no place for {n, plural, one {# document with no text} other {# documents with no text}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# document with no text} other {# documents with no text}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# document with no text} other {# documents with no text}}.',
    ),
  },
  'document.untokenized': {
    group: 'documents',
    unit: 'document',
    lost: msg(
      'This format has no place for {n, plural, one {# document with sentences but no words} other {# documents with sentences but no words}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# document with sentences but no words} other {# documents with sentences but no words}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# document with sentences but no words} other {# documents with sentences but no words}}.',
    ),
  },
  'document.sameFileName': {
    group: 'documents',
    unit: 'document',
    lost: msg(
      'This format does not keep {n, plural, one {# document whose name makes the same file name as another} other {# documents whose names make the same file name as another}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# document whose name makes the same file name as another} other {# documents whose names make the same file name as another}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# document whose name makes the same file name as another} other {# documents whose names make the same file name as another}}.',
    ),
  },
  'document.nameSpecialChars': {
    group: 'documents',
    unit: 'document',
    lost: msg(
      'This format does not keep {n, plural, one {# document name with characters a file name cannot hold} other {# document names with characters a file name cannot hold}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# document name with characters a file name cannot hold} other {# document names with characters a file name cannot hold}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# document name with characters a file name cannot hold} other {# document names with characters a file name cannot hold}}.',
    ),
  },
  'document.metadataLang': {
    group: 'documents',
    unit: 'value',
    lost: msg(
      'This format has no place for the writing system of {n, plural, one {# document metadata value} other {# document metadata values}}.',
    ),
    partly: msg(
      'This format keeps the writing system of {n, plural, one {# document metadata value} other {# document metadata values}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the writing system of {n, plural, one {# document metadata value} other {# document metadata values}} in every case.',
    ),
  },
  'document.partlyAligned': {
    group: 'documents',
    unit: 'document',
    lost: msg(
      'This format does not keep {n, plural, one {# partly time-aligned document} other {# partly time-aligned documents}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# partly time-aligned document} other {# partly time-aligned documents}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# partly time-aligned document} other {# partly time-aligned documents}}.',
    ),
  },
  'document.differentFilledFields': {
    group: 'documents',
    unit: 'fieldSet',
    lost: msg(
      'This format does not keep annotation fields that only some documents fill unchanged.',
    ),
  },
  'text.astral': {
    group: 'text',
    unit: 'document',
    lost: msg(
      'This format does not keep {n, plural, one {# document with characters beyond U+FFFF, as in some scripts and emoji} other {# documents with characters beyond U+FFFF, as in some scripts and emoji}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# document with characters beyond U+FFFF, as in some scripts and emoji} other {# documents with characters beyond U+FFFF, as in some scripts and emoji}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# document with characters beyond U+FFFF, as in some scripts and emoji} other {# documents with characters beyond U+FFFF, as in some scripts and emoji}}.',
    ),
  },
  'text.combining': {
    group: 'text',
    unit: 'document',
    lost: msg(
      'This format does not keep {n, plural, one {# document with combining marks} other {# documents with combining marks}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# document with combining marks} other {# documents with combining marks}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# document with combining marks} other {# documents with combining marks}}.',
    ),
  },
  'text.rtlScript': {
    group: 'text',
    unit: 'document',
    lost: msg(
      'This format does not keep {n, plural, one {# document in a right-to-left script} other {# documents in a right-to-left script}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# document in a right-to-left script} other {# documents in a right-to-left script}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# document in a right-to-left script} other {# documents in a right-to-left script}}.',
    ),
  },
  'text.multiline': {
    group: 'text',
    unit: 'document',
    lost: msg(
      'This format does not keep {n, plural, one {# document whose text runs over several lines} other {# documents whose text runs over several lines}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# document whose text runs over several lines} other {# documents whose text runs over several lines}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# document whose text runs over several lines} other {# documents whose text runs over several lines}}.',
    ),
  },
  'text.blankLine': {
    group: 'text',
    unit: 'document',
    lost: msg(
      'This format does not keep {n, plural, one {# document with blank lines} other {# documents with blank lines}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# document with blank lines} other {# documents with blank lines}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# document with blank lines} other {# documents with blank lines}}.',
    ),
  },
  'text.markupChars': {
    group: 'text',
    unit: 'document',
    lost: msg(
      'This format does not keep {n, plural, one {# document with markup characters (angle brackets, ampersands, quotes, commas or tabs)} other {# documents with markup characters (angle brackets, ampersands, quotes, commas or tabs)}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# document with markup characters (angle brackets, ampersands, quotes, commas or tabs)} other {# documents with markup characters (angle brackets, ampersands, quotes, commas or tabs)}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# document with markup characters (angle brackets, ampersands, quotes, commas or tabs)} other {# documents with markup characters (angle brackets, ampersands, quotes, commas or tabs)}}.',
    ),
  },
  'text.zeroMorph': {
    group: 'text',
    unit: 'document',
    lost: msg(
      'This format does not keep {n, plural, one {# document with the zero morph in its text} other {# documents with the zero morph in their text}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# document with the zero morph in its text} other {# documents with the zero morph in their text}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# document with the zero morph in its text} other {# documents with the zero morph in their text}}.',
    ),
  },
  'token.sentence': {
    group: 'words',
    unit: 'sentence',
    lost: msg('This format has no place for {n, plural, one {# sentence} other {# sentences}}.'),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# sentence} other {# sentences}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# sentence} other {# sentences}}.',
    ),
  },
  'sentence.link': {
    group: 'words',
    unit: 'link',
    lost: msg(
      'This format has no place for {n, plural, one {# link between two sentences} other {# links between sentences}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# link between two sentences} other {# links between sentences}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# link between two sentences} other {# links between sentences}}.',
    ),
  },
  'token.word': {
    group: 'words',
    unit: 'word',
    lost: msg('This format has no place for {n, plural, one {# word} other {# words}}.'),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# word} other {# words}}.',
    ),
    maybe: msg('This format may not keep all of {n, plural, one {# word} other {# words}}.'),
  },
  'token.ignoredWord': {
    group: 'words',
    unit: 'word',
    lost: msg(
      'This format does not keep {n, plural, one {# word of punctuation} other {# words of punctuation}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# word of punctuation} other {# words of punctuation}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# word of punctuation} other {# words of punctuation}}.',
    ),
  },
  'token.untokenizedText': {
    group: 'words',
    unit: 'document',
    lost: msg(
      'This format does not keep the text outside words in {n, plural, one {# document} other {# documents}}.',
    ),
  },
  'token.orthographyValue': {
    group: 'words',
    unit: 'word',
    lost: msg(
      'This format has no place for the spellings of {n, plural, one {# word} other {# words}} in other orthographies.',
    ),
    partly: msg(
      'This format keeps the spellings of {n, plural, one {# word} other {# words}} in other orthographies for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the spellings of {n, plural, one {# word} other {# words}} in other orthographies in every case.',
    ),
  },
  'token.orthographyUnconfigured': {
    group: 'words',
    unit: 'word',
    lost: msg(
      'This format has no place for the spellings of {n, plural, one {# word} other {# words}} in orthographies the project does not list.',
    ),
    partly: msg(
      'This format keeps the spellings of {n, plural, one {# word} other {# words}} in orthographies the project does not list for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the spellings of {n, plural, one {# word} other {# words}} in orthographies the project does not list in every case.',
    ),
  },
  'token.wordExtraMetadata': {
    group: 'words',
    unit: 'word',
    lost: msg(
      'This format has no place for extra data on {n, plural, one {# word} other {# words}}.',
    ),
    partly: msg(
      'This format keeps extra data on {n, plural, one {# word} other {# words}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep extra data on {n, plural, one {# word} other {# words}} in every case.',
    ),
  },
  'token.wordTime': {
    group: 'times',
    unit: 'word',
    lost: msg(
      'This format has no place for the times of {n, plural, one {# word} other {# words}}.',
    ),
    partly: msg(
      'This format keeps the times of {n, plural, one {# word} other {# words}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the times of {n, plural, one {# word} other {# words}} in every case.',
    ),
  },
  'token.wordTimeUnusable': {
    group: 'times',
    unit: 'word',
    lost: msg(
      'This format does not take the times of {n, plural, one {# word} other {# words}}, which are out of date or outside their segments.',
    ),
    partly: msg(
      'This format keeps the times of {n, plural, one {# word} other {# words}}, which are out of date or outside their segments, for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the times of {n, plural, one {# word} other {# words}}, which are out of date or outside their segments, in every case.',
    ),
  },
  'token.wordTimeProvenance': {
    group: 'times',
    unit: 'word',
    lost: msg(
      'This format does not record which of the times of {n, plural, one {# word} other {# words}} were set by a machine.',
    ),
    partly: msg(
      'This format records which times were set by a machine for only {kept, number} of {n, plural, one {# word} other {# words}}.',
    ),
    maybe: msg(
      'This format may not record in every case which of the times of {n, plural, one {# word} other {# words}} were set by a machine.',
    ),
  },
  'token.segmentedWord': {
    group: 'words',
    unit: 'word',
    lost: msg(
      'This format has no place for the morpheme breaks of {n, plural, one {# word} other {# words}}.',
    ),
    partly: msg(
      'This format keeps the morpheme breaks of {n, plural, one {# word} other {# words}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the morpheme breaks of {n, plural, one {# word} other {# words}} in every case.',
    ),
  },
  'token.singleStoredMorpheme': {
    group: 'words',
    unit: 'word',
    lost: msg(
      'This format does not keep {n, plural, one {# word analyzed as one morpheme} other {# words analyzed as one morpheme}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# word analyzed as one morpheme} other {# words analyzed as one morpheme}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# word analyzed as one morpheme} other {# words analyzed as one morpheme}}.',
    ),
  },
  'token.unanalyzedWord': {
    group: 'words',
    unit: 'word',
    lost: msg(
      'This format does not keep {n, plural, one {# word not yet analyzed} other {# words not yet analyzed}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# word not yet analyzed} other {# words not yet analyzed}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# word not yet analyzed} other {# words not yet analyzed}}.',
    ),
  },
  'token.morphemeForm': {
    group: 'words',
    unit: 'morpheme',
    lost: msg(
      'This format has no place for the form of {n, plural, one {# morpheme} other {# morphemes}}.',
    ),
    partly: msg(
      'This format keeps the form of {n, plural, one {# morpheme} other {# morphemes}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the form of {n, plural, one {# morpheme} other {# morphemes}} in every case.',
    ),
  },
  'token.morphemeFormEmpty': {
    group: 'words',
    unit: 'morpheme',
    lost: msg(
      'This format does not keep {n, plural, one {# morpheme with an empty form} other {# morphemes with an empty form}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# morpheme with an empty form} other {# morphemes with an empty form}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# morpheme with an empty form} other {# morphemes with an empty form}}.',
    ),
  },
  'token.morphemeFormAbsent': {
    group: 'words',
    unit: 'morpheme',
    lost: msg(
      'This format does not keep {n, plural, one {# morpheme with no form of its own} other {# morphemes with no form of their own}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# morpheme with no form of its own} other {# morphemes with no form of their own}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# morpheme with no form of its own} other {# morphemes with no form of their own}}.',
    ),
  },
  'token.morphemeZero': {
    group: 'words',
    unit: 'morpheme',
    lost: msg(
      'This format has no place for {n, plural, one {# zero morpheme} other {# zero morphemes}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# zero morpheme} other {# zero morphemes}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# zero morpheme} other {# zero morphemes}}.',
    ),
  },
  'token.morphTypeOnMorpheme': {
    group: 'words',
    unit: 'morpheme',
    lost: msg(
      'This format has no place for the morph type of {n, plural, one {# morpheme} other {# morphemes}}.',
    ),
    partly: msg(
      'This format keeps the morph type of {n, plural, one {# morpheme} other {# morphemes}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the morph type of {n, plural, one {# morpheme} other {# morphemes}} in every case.',
    ),
  },
  'token.wordsInOneRun': {
    group: 'words',
    unit: 'pair',
    lost: msg(
      'This format does not keep {n, plural, one {# pair of words written with no space between them} other {# pairs of words written with no space between them}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# pair of words written with no space between them} other {# pairs of words written with no space between them}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# pair of words written with no space between them} other {# pairs of words written with no space between them}}.',
    ),
  },
  'token.wordEdgePunctuation': {
    group: 'words',
    unit: 'word',
    lost: msg(
      'This format does not keep {n, plural, one {# word that starts or ends with punctuation} other {# words that start or end with punctuation}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# word that starts or ends with punctuation} other {# words that start or end with punctuation}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# word that starts or ends with punctuation} other {# words that start or end with punctuation}}.',
    ),
  },
  'token.sentenceExtraMetadata': {
    group: 'words',
    unit: 'sentence',
    lost: msg(
      'This format has no place for extra data on {n, plural, one {# sentence} other {# sentences}}.',
    ),
    partly: msg(
      'This format keeps extra data on {n, plural, one {# sentence} other {# sentences}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep extra data on {n, plural, one {# sentence} other {# sentences}} in every case.',
    ),
  },
  'token.procliticBeforeMorpheme': {
    group: 'words',
    unit: 'word',
    lost: msg(
      'This format does not keep {n, plural, one {# word with a proclitic before another morpheme} other {# words with a proclitic before another morpheme}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# word with a proclitic before another morpheme} other {# words with a proclitic before another morpheme}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# word with a proclitic before another morpheme} other {# words with a proclitic before another morpheme}}.',
    ),
  },
  'token.morphemeInPieces': {
    group: 'words',
    unit: 'morpheme',
    lost: msg(
      'This format does not keep {n, plural, one {# morpheme in several pieces} other {# morphemes in several pieces}} as one morpheme each.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# morpheme in several pieces} other {# morphemes in several pieces}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# morpheme in several pieces} other {# morphemes in several pieces}}.',
    ),
  },
  'token.equalsTyped': {
    group: 'words',
    unit: 'morpheme',
    lost: msg(
      'This format does not keep {n, plural, one {# morpheme after a typed "="} other {# morphemes after a typed "="}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# morpheme after a typed "="} other {# morphemes after a typed "="}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# morpheme after a typed "="} other {# morphemes after a typed "="}}.',
    ),
  },
  'alignment.times': {
    group: 'times',
    unit: 'segment',
    lost: msg(
      'This format has no place for {n, plural, one {# time-aligned segment} other {# time-aligned segments}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# time-aligned segment} other {# time-aligned segments}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# time-aligned segment} other {# time-aligned segments}}.',
    ),
  },
  'alignment.speaker': {
    group: 'times',
    unit: 'segment',
    lost: msg(
      'This format has no place for the speaker of {n, plural, one {# segment} other {# segments}}.',
    ),
    partly: msg(
      'This format keeps the speaker of {n, plural, one {# segment} other {# segments}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the speaker of {n, plural, one {# segment} other {# segments}} in every case.',
    ),
  },
  'alignment.extraMetadata': {
    group: 'times',
    unit: 'segment',
    lost: msg(
      'This format has no place for extra data on {n, plural, one {# segment} other {# segments}}.',
    ),
    partly: msg(
      'This format keeps extra data on {n, plural, one {# segment} other {# segments}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep extra data on {n, plural, one {# segment} other {# segments}} in every case.',
    ),
  },
  'alignment.severalInSentence': {
    group: 'times',
    unit: 'sentence',
    lost: msg(
      'This format does not keep {n, plural, one {# sentence holding several segments} other {# sentences holding several segments}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# sentence holding several segments} other {# sentences holding several segments}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# sentence holding several segments} other {# sentences holding several segments}}.',
    ),
  },
  'alignment.straddlesSentences': {
    group: 'times',
    unit: 'segment',
    lost: msg(
      'This format does not keep {n, plural, one {# segment across a sentence boundary} other {# segments across a sentence boundary}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# segment across a sentence boundary} other {# segments across a sentence boundary}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# segment across a sentence boundary} other {# segments across a sentence boundary}}.',
    ),
  },
  'alignment.mixedSpeakersInSentence': {
    group: 'times',
    unit: 'sentence',
    lost: msg(
      'This format does not keep {n, plural, one {# sentence with segments from different speakers} other {# sentences with segments from different speakers}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# sentence with segments from different speakers} other {# sentences with segments from different speakers}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# sentence with segments from different speakers} other {# sentences with segments from different speakers}}.',
    ),
  },
  'alignment.textAcrossLineBreak': {
    group: 'times',
    unit: 'segment',
    lost: msg(
      'This format does not keep {n, plural, one {# segment whose text holds a line break or several spaces} other {# segments whose text holds a line break or several spaces}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# segment whose text holds a line break or several spaces} other {# segments whose text holds a line break or several spaces}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# segment whose text holds a line break or several spaces} other {# segments whose text holds a line break or several spaces}}.',
    ),
  },
  'alignment.notSentenceExtent': {
    group: 'times',
    unit: 'segment',
    lost: msg(
      'This format does not keep {n, plural, one {# segment that is not a whole sentence} other {# segments that are not whole sentences}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# segment that is not a whole sentence} other {# segments that are not whole sentences}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# segment that is not a whole sentence} other {# segments that are not whole sentences}}.',
    ),
  },
  'alignment.overlappingTimes': {
    group: 'times',
    unit: 'segment',
    lost: msg(
      'This format does not keep {n, plural, one {# segment overlapping another in time} other {# segments overlapping another in time}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# segment overlapping another in time} other {# segments overlapping another in time}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# segment overlapping another in time} other {# segments overlapping another in time}}.',
    ),
  },
  'span.sentenceValue': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format has no place for {n, plural, one {# sentence annotation value} other {# sentence annotation values}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# sentence annotation value} other {# sentence annotation values}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# sentence annotation value} other {# sentence annotation values}}.',
    ),
  },
  'span.wordValue': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format has no place for {n, plural, one {# word annotation value} other {# word annotation values}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# word annotation value} other {# word annotation values}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# word annotation value} other {# word annotation values}}.',
    ),
  },
  'span.morphemeValue': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format has no place for {n, plural, one {# morpheme annotation value} other {# morpheme annotation values}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# morpheme annotation value} other {# morpheme annotation values}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# morpheme annotation value} other {# morpheme annotation values}}.',
    ),
  },
  'span.multiToken': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format does not keep {n, plural, one {# annotation value over several words or morphemes} other {# annotation values over several words or morphemes}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# annotation value over several words or morphemes} other {# annotation values over several words or morphemes}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# annotation value over several words or morphemes} other {# annotation values over several words or morphemes}}.',
    ),
  },
  'span.onAlignment': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format has no place for {n, plural, one {# annotation value on a time-aligned segment} other {# annotation values on time-aligned segments}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# annotation value on a time-aligned segment} other {# annotation values on time-aligned segments}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# annotation value on a time-aligned segment} other {# annotation values on time-aligned segments}}.',
    ),
  },
  'span.extraMetadata': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format has no place for extra data on {n, plural, one {# annotation value} other {# annotation values}}.',
    ),
    partly: msg(
      'This format keeps extra data on {n, plural, one {# annotation value} other {# annotation values}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep extra data on {n, plural, one {# annotation value} other {# annotation values}} in every case.',
    ),
  },
  'span.offTagset': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format does not keep {n, plural, one {# annotation value outside its tag list} other {# annotation values outside their tag lists}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# annotation value outside its tag list} other {# annotation values outside their tag lists}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# annotation value outside its tag list} other {# annotation values outside their tag lists}}.',
    ),
  },
  'span.delimitedValue': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format does not keep {n, plural, one {# annotation value made of several tags} other {# annotation values made of several tags}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# annotation value made of several tags} other {# annotation values made of several tags}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# annotation value made of several tags} other {# annotation values made of several tags}}.',
    ),
  },
  'span.markupChars': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format does not keep {n, plural, one {# annotation value with markup characters (angle brackets, ampersands, quotes, commas or tabs)} other {# annotation values with markup characters (angle brackets, ampersands, quotes, commas or tabs)}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# annotation value with markup characters (angle brackets, ampersands, quotes, commas or tabs)} other {# annotation values with markup characters (angle brackets, ampersands, quotes, commas or tabs)}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# annotation value with markup characters (angle brackets, ampersands, quotes, commas or tabs)} other {# annotation values with markup characters (angle brackets, ampersands, quotes, commas or tabs)}}.',
    ),
  },
  'span.multilineValue': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format does not keep {n, plural, one {# annotation value over several lines} other {# annotation values over several lines}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# annotation value over several lines} other {# annotation values over several lines}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# annotation value over several lines} other {# annotation values over several lines}}.',
    ),
  },
  'span.emptyValue': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format has no place for {n, plural, one {# empty annotation value} other {# empty annotation values}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# empty annotation value} other {# empty annotation values}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# empty annotation value} other {# empty annotation values}}.',
    ),
  },
  'span.valueWhitespace': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format does not keep {n, plural, one {# annotation value with spaces at the start or end} other {# annotation values with spaces at the start or end}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# annotation value with spaces at the start or end} other {# annotation values with spaces at the start or end}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# annotation value with spaces at the start or end} other {# annotation values with spaces at the start or end}}.',
    ),
  },
  'link.word': {
    group: 'links',
    unit: 'link',
    lost: msg(
      'This format has no place for {n, plural, one {# link from a word to a vocabulary} other {# links from words to a vocabulary}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# link from a word to a vocabulary} other {# links from words to a vocabulary}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# link from a word to a vocabulary} other {# links from words to a vocabulary}}.',
    ),
  },
  'link.morpheme': {
    group: 'links',
    unit: 'link',
    lost: msg(
      'This format has no place for {n, plural, one {# link from a morpheme to a vocabulary} other {# links from morphemes to a vocabulary}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# link from a morpheme to a vocabulary} other {# links from morphemes to a vocabulary}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# link from a morpheme to a vocabulary} other {# links from morphemes to a vocabulary}}.',
    ),
  },
  'link.mwe': {
    group: 'links',
    unit: 'link',
    lost: msg(
      'This format has no place for {n, plural, one {# multi-word expression} other {# multi-word expressions}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# multi-word expression} other {# multi-word expressions}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# multi-word expression} other {# multi-word expressions}}.',
    ),
  },
  'link.mweDiscontinuous': {
    group: 'links',
    unit: 'link',
    lost: msg(
      'This format has no place for {n, plural, one {# multi-word expression with a word between its parts} other {# multi-word expressions with a word between their parts}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# multi-word expression with a word between its parts} other {# multi-word expressions with a word between their parts}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# multi-word expression with a word between its parts} other {# multi-word expressions with a word between their parts}}.',
    ),
  },
  'link.mweAcrossSentences': {
    group: 'links',
    unit: 'link',
    lost: msg(
      'This format has no place for {n, plural, one {# multi-word expression across sentences} other {# multi-word expressions across sentences}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# multi-word expression across sentences} other {# multi-word expressions across sentences}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# multi-word expression across sentences} other {# multi-word expressions across sentences}}.',
    ),
  },
  'link.onSentence': {
    group: 'links',
    unit: 'link',
    lost: msg(
      'This format has no place for {n, plural, one {# link from a whole sentence to a vocabulary} other {# links from whole sentences to a vocabulary}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# link from a whole sentence to a vocabulary} other {# links from whole sentences to a vocabulary}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# link from a whole sentence to a vocabulary} other {# links from whole sentences to a vocabulary}}.',
    ),
  },
  'link.toSense': {
    group: 'links',
    unit: 'link',
    lost: msg(
      'This format has no place for {n, plural, one {# link to a sense} other {# links to senses}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# link to a sense} other {# links to senses}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# link to a sense} other {# links to senses}}.',
    ),
  },
  'link.secondVocabulary': {
    group: 'links',
    unit: 'vocabulary',
    lost: msg('This format has no place for links into more than one vocabulary.'),
  },
  'link.onSegment': {
    group: 'links',
    unit: 'link',
    lost: msg(
      'This format has no place for {n, plural, one {# link from a time-aligned segment to a vocabulary} other {# links from time-aligned segments to a vocabulary}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# link from a time-aligned segment to a vocabulary} other {# links from time-aligned segments to a vocabulary}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# link from a time-aligned segment to a vocabulary} other {# links from time-aligned segments to a vocabulary}}.',
    ),
  },
  'link.entryMorphType': {
    group: 'links',
    unit: 'link',
    lost: msg(
      'This format does not keep {n, plural, one {# morpheme whose morph type comes from its entry} other {# morphemes whose morph type comes from their entry}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# morpheme whose morph type comes from its entry} other {# morphemes whose morph type comes from their entry}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# morpheme whose morph type comes from its entry} other {# morphemes whose morph type comes from their entry}}.',
    ),
  },
  'comment.document': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for {n, plural, one {# comment on a document} other {# comments on documents}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# comment on a document} other {# comments on documents}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# comment on a document} other {# comments on documents}}.',
    ),
  },
  'comment.text': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for {n, plural, one {# comment on a text} other {# comments on texts}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# comment on a text} other {# comments on texts}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# comment on a text} other {# comments on texts}}.',
    ),
  },
  'comment.sentence': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for {n, plural, one {# comment on a sentence} other {# comments on sentences}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# comment on a sentence} other {# comments on sentences}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# comment on a sentence} other {# comments on sentences}}.',
    ),
  },
  'comment.word': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for {n, plural, one {# comment on a word} other {# comments on words}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# comment on a word} other {# comments on words}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# comment on a word} other {# comments on words}}.',
    ),
  },
  'comment.morpheme': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for {n, plural, one {# comment on a morpheme} other {# comments on morphemes}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# comment on a morpheme} other {# comments on morphemes}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# comment on a morpheme} other {# comments on morphemes}}.',
    ),
  },
  'comment.segment': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for {n, plural, one {# comment on a segment} other {# comments on segments}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# comment on a segment} other {# comments on segments}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# comment on a segment} other {# comments on segments}}.',
    ),
  },
  'comment.annotation': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for {n, plural, one {# comment on an annotation value} other {# comments on annotation values}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# comment on an annotation value} other {# comments on annotation values}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# comment on an annotation value} other {# comments on annotation values}}.',
    ),
  },
  'comment.entry': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for {n, plural, one {# comment on a vocabulary entry} other {# comments on vocabulary entries}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# comment on a vocabulary entry} other {# comments on vocabulary entries}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# comment on a vocabulary entry} other {# comments on vocabulary entries}}.',
    ),
  },
  'comment.orphaned': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for {n, plural, one {# comment whose subject was deleted} other {# comments whose subjects were deleted}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# comment whose subject was deleted} other {# comments whose subjects were deleted}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# comment whose subject was deleted} other {# comments whose subjects were deleted}}.',
    ),
  },
  'comment.edited': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for the edited mark on {n, plural, one {# comment} other {# comments}}.',
    ),
    partly: msg(
      'This format keeps the edited mark on {n, plural, one {# comment} other {# comments}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the edited mark on {n, plural, one {# comment} other {# comments}} in every case.',
    ),
  },
  'comment.anchorLabel': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for the caption of {n, plural, one {# comment} other {# comments}}.',
    ),
    partly: msg(
      'This format keeps the caption of {n, plural, one {# comment} other {# comments}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the caption of {n, plural, one {# comment} other {# comments}} in every case.',
    ),
  },
  'comment.secondAuthor': {
    group: 'comments',
    unit: 'author',
    lost: msg('This format has no place for comments by more than one person.'),
  },
  'comment.markdown': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format does not keep {n, plural, one {# comment over several lines} other {# comments over several lines}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# comment over several lines} other {# comments over several lines}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# comment over several lines} other {# comments over several lines}}.',
    ),
  },
  'guideline.present': {
    group: 'guidelines',
    unit: 'guideline',
    lost: msg('This format has no place for {n, plural, one {# guideline} other {# guidelines}}.'),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# guideline} other {# guidelines}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# guideline} other {# guidelines}}.',
    ),
  },
  'guideline.pinned': {
    group: 'guidelines',
    unit: 'guideline',
    lost: msg(
      'This format has no place for {n, plural, one {# pinned guideline} other {# pinned guidelines}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# pinned guideline} other {# pinned guidelines}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# pinned guideline} other {# pinned guidelines}}.',
    ),
  },
  'guideline.emptyBody': {
    group: 'guidelines',
    unit: 'guideline',
    lost: msg(
      'This format has no place for {n, plural, one {# guideline with a title only} other {# guidelines with a title only}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# guideline with a title only} other {# guidelines with a title only}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# guideline with a title only} other {# guidelines with a title only}}.',
    ),
  },
  'guideline.duplicateTitle': {
    group: 'guidelines',
    unit: 'guideline',
    lost: msg(
      'This format does not keep {n, plural, one {# guideline titled like another} other {# guidelines titled like another}} unchanged.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# guideline titled like another} other {# guidelines titled like another}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# guideline titled like another} other {# guidelines titled like another}}.',
    ),
  },
  'files.present': {
    group: 'files',
    unit: 'file',
    lost: msg(
      'This format has no place for {n, plural, one {# project file} other {# project files}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# project file} other {# project files}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# project file} other {# project files}}.',
    ),
  },
  'project.foreignConfig': {
    group: 'otherApps',
    unit: 'app',
    lost: msg(
      'This format has no place for the project settings of {n, plural, one {# other Plaid app} other {# other Plaid apps}}.',
    ),
    partly: msg(
      'This format keeps the project settings of {n, plural, one {# other Plaid app} other {# other Plaid apps}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the project settings of {n, plural, one {# other Plaid app} other {# other Plaid apps}} in every case.',
    ),
  },
  'layers.foreignTokenLayer': {
    group: 'otherApps',
    unit: 'layer',
    lost: msg(
      'This format has no place for {n, plural, one {# kind of unit from another Plaid app, such as syntactic words} other {# kinds of unit from other Plaid apps, such as syntactic words}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# kind of unit from another Plaid app, such as syntactic words} other {# kinds of unit from other Plaid apps, such as syntactic words}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# kind of unit from another Plaid app, such as syntactic words} other {# kinds of unit from other Plaid apps, such as syntactic words}}.',
    ),
  },
  'layers.unscopedSpanLayer': {
    group: 'otherApps',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# annotation field of another Plaid app} other {# annotation fields of other Plaid apps}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# annotation field of another Plaid app} other {# annotation fields of other Plaid apps}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# annotation field of another Plaid app} other {# annotation fields of other Plaid apps}}.',
    ),
  },
  'layers.relationLayer': {
    group: 'otherApps',
    unit: 'layer',
    lost: msg(
      'This format has no place for {n, plural, one {# kind of relation from another Plaid app} other {# kinds of relation from other Plaid apps}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# kind of relation from another Plaid app} other {# kinds of relation from other Plaid apps}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# kind of relation from another Plaid app} other {# kinds of relation from other Plaid apps}}.',
    ),
  },
  'span.onForeignLayer': {
    group: 'otherApps',
    unit: 'annotation',
    lost: msg(
      'This format has no place for {n, plural, one {# annotation value from another Plaid app} other {# annotation values from other Plaid apps}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# annotation value from another Plaid app} other {# annotation values from other Plaid apps}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# annotation value from another Plaid app} other {# annotation values from other Plaid apps}}.',
    ),
  },
  'relation.value': {
    group: 'otherApps',
    unit: 'relation',
    lost: msg(
      'This format has no place for {n, plural, one {# relation from another Plaid app, such as a dependency} other {# relations from other Plaid apps, such as dependencies}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# relation from another Plaid app, such as a dependency} other {# relations from other Plaid apps, such as dependencies}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# relation from another Plaid app, such as a dependency} other {# relations from other Plaid apps, such as dependencies}}.',
    ),
  },
  'vocab.foreignConfig': {
    group: 'otherApps',
    unit: 'vocabulary',
    lost: msg(
      'This format has no place for the settings another Plaid app keeps on {n, plural, one {# vocabulary} other {# vocabularies}}.',
    ),
    partly: msg(
      'This format keeps the settings another Plaid app keeps on {n, plural, one {# vocabulary} other {# vocabularies}} for only {kept, number}.',
    ),
    maybe: msg(
      'This format may not keep the settings another Plaid app keeps on {n, plural, one {# vocabulary} other {# vocabularies}} in every case.',
    ),
  },
  'comment.relation': {
    group: 'otherApps',
    unit: 'comment',
    lost: msg(
      'This format has no place for {n, plural, one {# comment on a relation} other {# comments on relations}}.',
    ),
    partly: msg(
      'This format keeps only {kept, number} of {n, plural, one {# comment on a relation} other {# comments on relations}}.',
    ),
    maybe: msg(
      'This format may not keep all of {n, plural, one {# comment on a relation} other {# comments on relations}}.',
    ),
  },
};

const SENTENCES = {
  summaryFiles: msg(
    '{present, plural, one {Of the # kind of data read from these files} other {Of the # kinds of data read from these files}}, this format keeps {kept, number} unchanged, changes {changed, number}{dropped, plural, =0 {} other {, keeps only part of #}} and loses {lost, number}.',
  ),
  summaryProject: msg(
    '{present, plural, one {Of the # kind of data in this project} other {Of the # kinds of data in this project}}, this format keeps {kept, number} unchanged, changes {changed, number}{dropped, plural, =0 {} other {, keeps only part of #}} and loses {lost, number}.',
  ),
  noList: msg('This format has not been checked.'),
  scope: msg(
    'Only the {n, plural, one {# kind of data} other {# kinds of data}} Plaid checks for are counted.',
  ),
  leftOut: msg(
    '{n, plural, one {# value} other {# values}} in {fields, plural, one {# field} other {# fields}} left out of the export.',
  ),
};

export const NOT_READ_COPY = {
  tiersOff: {
    unit: 'value',
    sentence: msg(
      '{n, plural, one {# value} other {# values}} on {tiers, plural, one {# tier} other {# tiers}} not read: {names}.',
    ),
  },
  notPlaced: {
    unit: 'value',
    sentence: msg(
      '{n, plural, one {# value} other {# values}} on {tiers, plural, one {# tier} other {# tiers}} not imported, in no sentence, word or morpheme: {names}.',
    ),
  },
  overUnits: {
    unit: 'value',
    sentence: msg(
      '{n, plural, one {# value} other {# values}} on {tiers, plural, one {# tier} other {# tiers}} not imported, in two or more sentences, words or morphemes: {names}.',
    ),
  },
  otherSpeaker: {
    unit: 'value',
    sentence: msg(
      '{n, plural, one {# value} other {# values}} on {tiers, plural, one {# tier} other {# tiers}} not imported, only in another speaker’s sentences: {names}.',
    ),
  },
  tooLongValues: {
    unit: 'value',
    sentence: msg(
      '{n, plural, one {# value} other {# values}} on {tiers, plural, one {# tier} other {# tiers}} not imported, not fitting in their fields: {names}.',
    ),
  },
  notTypes: {
    unit: 'value',
    sentence: msg(
      '{n, plural, one {# value} other {# values}} on {tiers, plural, one {# tier} other {# tiers}} not imported, not a morpheme type: {names}.',
    ),
  },
  textsOff: { unit: 'text', sentence: msg('{n, plural, one {# text} other {# texts}} not read.') },
  writingSystemsOff: {
    unit: 'writingSystem',
    sentence: msg(
      '{n, plural, one {# analysis writing system} other {# analysis writing systems}} not read.',
    ),
  },
  lexiconFieldsOff: {
    unit: 'value',
    sentence: msg(
      '{n, plural, one {# value} other {# values}} in {fields, plural, one {# lexicon field} other {# lexicon fields}} not read.',
    ),
  },
  variantsOff: {
    unit: 'entry',
    sentence: msg(
      'The variant and complex form links of {n, plural, one {# entry} other {# entries}} not read.',
    ),
  },
  pronunciations: {
    unit: 'pronunciation',
    sentence: msg('{n, plural, one {# pronunciation} other {# pronunciations}} not read.'),
  },
  etymologies: {
    unit: 'etymology',
    sentence: msg('{n, plural, one {# etymology} other {# etymologies}} not read.'),
  },
  allomorphs: {
    unit: 'allomorph',
    sentence: msg('{n, plural, one {# allomorph} other {# allomorphs}} not read.'),
  },
  semanticDomains: {
    unit: 'sense',
    sentence: msg('The semantic domains of {n, plural, one {# sense} other {# senses}} not read.'),
  },
  customFields: {
    unit: 'value',
    sentence: msg('{n, plural, one {# value} other {# values}} of custom lexicon fields not read.'),
  },
  senseStatus: {
    unit: 'sense',
    sentence: msg('The Status of {n, plural, one {# sense} other {# senses}} not read.'),
  },
  reversals: {
    unit: 'entry',
    sentence: msg('{n, plural, one {# reversal entry} other {# reversal entries}} not read.'),
  },
  pictures: {
    unit: 'picture',
    sentence: msg('{n, plural, one {# picture} other {# pictures}} not read.'),
  },
  lexicalRelations: {
    unit: 'relation',
    sentence: msg('{n, plural, one {# lexical relation} other {# lexical relations}} not read.'),
  },
  charts: {
    unit: 'chart',
    sentence: msg('{n, plural, one {# constituent chart} other {# constituent charts}} not read.'),
  },
  mediaFiles: {
    unit: 'file',
    sentence: msg('{n, plural, one {# media file} other {# media files}} not read.'),
  },
  spellings: {
    unit: 'word',
    sentence: msg('The spelling in {ws} of {n, plural, one {# word} other {# words}} not read.'),
  },
  flextextUnread: {
    unit: 'occurrence',
    sentence: msg('{label}: {n, plural, one {# not read} other {# not read}}.'),
  },
  liftEntries: {
    unit: 'entry',
    sentence: msg('{n, plural, one {# entry} other {# entries}} of a LIFT lexicon not read.'),
  },
  columnsOff: {
    unit: 'value',
    sentence: msg(
      '{n, plural, one {# value} other {# values}} in {columns, plural, one {# column} other {# columns}} of the examples not read.',
    ),
  },
  tablesUnread: {
    unit: 'row',
    sentence: msg(
      '{n, plural, one {# row} other {# rows}} in {tables, plural, one {# table} other {# tables}} not read.',
    ),
  },
  tableColumnsOff: {
    unit: 'value',
    sentence: msg(
      '{n, plural, one {# value} other {# values}} in {columns, plural, one {# column} other {# columns}} not read.',
    ),
  },
  rowsNotWritten: {
    unit: 'row',
    sentence: msg('{n, plural, one {# row} other {# rows}} not written.'),
  },
  rowsWithValuesLeftOut: {
    unit: 'row',
    sentence: msg('{n, plural, one {# row} other {# rows}} with values left out.'),
  },
  messages: {
    unit: 'message',
    sentence: msg(
      '{n, plural, one {# message from the import} other {# messages from the import}}.',
    ),
  },
};

/** The sentence for a feature lost, `{id, count}` as the report gives it. */
export const lostSentence = ({ id, count }) => message(FEATURE_COPY[id].lost, { n: count });

/**
 * The sentence for a feature a format keeps only some of: `kept` of `count`
 * when the number that came back is known, else that it may not keep all.
 * Null for a feature that has no such sentence (one counted as a whole).
 */
export const partlySentence = ({ id, count, kept = null }) => {
  const copy = FEATURE_COPY[id];
  const said = kept == null ? copy.maybe : copy.partly;
  return said ? message(said, { n: count, kept }) : null;
};

/** A group's heading. */
export const groupLabel = (group) => message(LOSS_GROUPS[group].label);

/** The sentence for a group, `n` kinds of its data lost. */
export const groupSentence = (group, n) => message(LOSS_GROUPS[group].lost, { n });

/**
 * A target's counts as a sentence, of "these files" or of "this project"
 * (`source`), or the sentence saying nothing is known when the format has no
 * loss list.
 */
export const summarySentence = (summary, source = 'files') => {
  if (!summary.checked) return message(SENTENCES.noList);
  const { present, kept, changed, dropped, lost } = summary;
  return message(source === 'project' ? SENTENCES.summaryProject : SENTENCES.summaryFiles, {
    present,
    kept,
    changed,
    dropped,
    lost,
  });
};

/** The sentence for the values an export's settings leave out, `{count, fields}`. */
export const leftOutSentence = ({ count, fields }) =>
  message(SENTENCES.leftOut, { n: count, fields });

/** What a report cannot know: it counts only the `n` kinds of data in the catalog. */
export const scopeSentence = (n) => message(SENTENCES.scope, { n });

/** The sentence for something the source reader did not read, `{id, count, ...}`. */
export const notReadSentence = ({ id, count, tiers, fields, columns, tables, label, names }) =>
  message(NOT_READ_COPY[id].sentence, { n: count, tiers, fields, columns, tables, label, names });
