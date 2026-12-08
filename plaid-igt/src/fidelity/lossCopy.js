// What a loss report says to a person: one sentence for each kind of data the
// catalog (./catalog.js) knows, saying the target format has no place for it,
// with the count. A loss is information, not an error, so nothing here warns.
// Each sentence names what the catalog's detector counts, which is the
// feature's `unit` in the report (lossReport.js).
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
// because the conversion set the project up: lossReport.js counts them only
// when asked to (a Plaid project's own export, or a Plaid IGT archive read).
//
// The sentences are plaid-ui's messages (t()), English by default and French
// from src/locales/fr/losses.json. The developer's account of each loss stays
// in the loss lists (./formats/), which the fidelity suite reads.

import { msg, t } from '@ui/lib/i18n.js';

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
    label: msg('Lexicon'),
    lost: msg('Lexicon: {n, plural, one {# kind of data lost} other {# kinds of data lost}}.'),
  },
  entries: {
    label: msg('Lexicon entries'),
    lost: msg(
      'Lexicon entries: {n, plural, one {# kind of data lost} other {# kinds of data lost}}.',
    ),
  },
  review: {
    label: msg('Who or what made it'),
    lost: msg(
      'Who or what made it: {n, plural, one {# kind of data lost} other {# kinds of data lost}}.',
    ),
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
    label: msg('Links to the lexicon'),
    lost: msg(
      'Links to the lexicon: {n, plural, one {# kind of data lost} other {# kinds of data lost}}.',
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
  },
  'project.languageObject': {
    group: 'project',
    unit: 'language',
    lost: msg('This format has no place for the name and codes of the language documented.'),
  },
  'project.languageMeta': {
    group: 'project',
    unit: 'language',
    lost: msg(
      'This format has no place for the name and codes of the language of the glosses and translations.',
    ),
  },
  'project.languageCoordinates': {
    group: 'project',
    unit: 'language',
    lost: msg(
      'This format has no place for the coordinates of {n, plural, one {# language} other {# languages}}.',
    ),
  },
  'project.speakers': {
    group: 'project',
    unit: 'speaker',
    lost: msg(
      'This format has no place for the list of {n, plural, one {# speaker} other {# speakers}}.',
    ),
  },
  'project.documentMetadataTagset': {
    group: 'tagsets',
    unit: 'field',
    lost: msg(
      'This format has no place for the tag lists of {n, plural, one {# document metadata field} other {# document metadata fields}}.',
    ),
  },
  'project.tagset': {
    group: 'tagsets',
    unit: 'tagset',
    lost: msg('This format has no place for {n, plural, one {# tag list} other {# tag lists}}.'),
  },
  'project.tagsetModeSuggest': {
    group: 'tagsets',
    unit: 'tagset',
    lost: msg(
      'This format has no place for {n, plural, one {# open tag list} other {# open tag lists}}.',
    ),
  },
  'project.tagsetModeClosed': {
    group: 'tagsets',
    unit: 'tagset',
    lost: msg(
      'This format has no place for {n, plural, one {# closed tag list} other {# closed tag lists}}.',
    ),
  },
  'project.tagsetModeMixed': {
    group: 'tagsets',
    unit: 'tagset',
    lost: msg(
      'This format has no place for {n, plural, one {# tag list closed except for lexical glosses} other {# tag lists closed except for lexical glosses}}.',
    ),
  },
  'project.tagsetDelimiters': {
    group: 'tagsets',
    unit: 'tagset',
    lost: msg(
      'This format has no place for {n, plural, one {# tag list whose tags combine with delimiters} other {# tag lists whose tags combine with delimiters}}.',
    ),
  },
  'project.tagsetValueDescription': {
    group: 'tagsets',
    unit: 'tag',
    lost: msg(
      'This format has no place for the descriptions of {n, plural, one {# tag} other {# tags}}.',
    ),
  },
  'project.tagsetOrdered': {
    group: 'tagsets',
    unit: 'tagset',
    lost: msg(
      'This format has no place for the tag order of {n, plural, one {# tag list} other {# tag lists}}.',
    ),
  },
  'layers.fieldTagset': {
    group: 'tagsets',
    unit: 'field',
    lost: msg(
      'This format has no place for the tag lists of {n, plural, one {# annotation field} other {# annotation fields}}.',
    ),
  },
  'vocab.fieldTagset': {
    group: 'tagsets',
    unit: 'field',
    lost: msg(
      'This format has no place for the tag lists of {n, plural, one {# lexicon field} other {# lexicon fields}}.',
    ),
  },
  'vocab.customTagset': {
    group: 'tagsets',
    unit: 'tagset',
    lost: msg(
      'This format has no place for {n, plural, one {# tag list} other {# tag lists}} of a lexicon.',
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
  'project.compose': {
    group: 'settings',
    unit: 'code',
    lost: msg(
      'This format has no place for {n, plural, one {# compose code} other {# compose codes}}.',
    ),
  },
  'project.exportPresets': {
    group: 'settings',
    unit: 'preset',
    lost: msg(
      'This format has no place for {n, plural, one {# export preset} other {# export presets}}.',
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
  },
  'layers.ignoredTokensBlacklist': {
    group: 'settings',
    unit: 'setting',
    lost: msg('This format has no place for the list of tokens to skip.'),
  },
  'layers.tokenizeNewTextOff': {
    group: 'settings',
    unit: 'setting',
    lost: msg('This format has no place for the setting that leaves new text without words.'),
  },
  'layers.morphemesHidden': {
    group: 'settings',
    unit: 'setting',
    lost: msg('This format has no place for the setting that hides morphemes in Analyze.'),
  },
  'layers.splitOnSpace': {
    group: 'settings',
    unit: 'setting',
    lost: msg('This format has no place for the setting that splits a word at a typed space.'),
  },
  'document.speechDetection': {
    group: 'settings',
    unit: 'document',
    lost: msg(
      'This format has no place for the speech detection results of {n, plural, one {# document} other {# documents}}.',
    ),
  },
  'layers.orthography': {
    group: 'fields',
    unit: 'orthography',
    lost: msg(
      'This format has no place for {n, plural, one {# orthography} other {# orthographies}}.',
    ),
  },
  'layers.fieldSentence': {
    group: 'fields',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# sentence field} other {# sentence fields}}.',
    ),
  },
  'layers.fieldWord': {
    group: 'fields',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# word field} other {# word fields}}.',
    ),
  },
  'layers.fieldMorpheme': {
    group: 'fields',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# morpheme field} other {# morpheme fields}}.',
    ),
  },
  'layers.fieldSameNameTwoScopes': {
    group: 'fields',
    unit: 'name',
    lost: msg(
      'This format does not keep {n, plural, one {# field name used at two levels} other {# field names used at two levels}} unchanged.',
    ),
  },
  'layers.fieldOrder': {
    group: 'fields',
    unit: 'level',
    lost: msg(
      'This format has no place for the order of the fields at {n, plural, one {# level} other {# levels}}.',
    ),
  },
  'layers.fieldLang': {
    group: 'fields',
    unit: 'field',
    lost: msg(
      'This format has no place for the writing system of {n, plural, one {# annotation field} other {# annotation fields}}.',
    ),
  },
  'layers.fieldLexiconField': {
    group: 'fields',
    unit: 'field',
    lost: msg(
      'This format has no place for the lexicon field paired with {n, plural, one {# annotation field} other {# annotation fields}}.',
    ),
  },
  'layers.fieldSentenceRole': {
    group: 'fields',
    unit: 'field',
    lost: msg(
      'This format has no place for what {n, plural, one {# sentence field holds} other {# sentence fields hold}} (translation, literal translation, note).',
    ),
  },
  'layers.fieldEmpty': {
    group: 'fields',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# empty field} other {# empty fields}}.',
    ),
  },
  'vocab.linked': {
    group: 'lexicon',
    unit: 'lexicon',
    lost: msg('This format has no place for {n, plural, one {# lexicon} other {# lexicons}}.'),
  },
  'vocab.second': {
    group: 'lexicon',
    unit: 'lexicon',
    lost: msg('This format has no place for more than one lexicon.'),
  },
  'vocab.customField': {
    group: 'lexicon',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# lexicon field beyond the standard ones} other {# lexicon fields beyond the standard ones}}.',
    ),
  },
  'vocab.fieldNotInline': {
    group: 'lexicon',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# lexicon field shown only in the entry details} other {# lexicon fields shown only in the entry details}}.',
    ),
  },
  'vocab.fieldLang': {
    group: 'lexicon',
    unit: 'field',
    lost: msg(
      'This format has no place for the writing system of {n, plural, one {# lexicon field} other {# lexicon fields}}.',
    ),
  },
  'vocab.fieldRole': {
    group: 'lexicon',
    unit: 'field',
    lost: msg(
      'This format has no place for what {n, plural, one {# lexicon field holds} other {# lexicon fields hold}} (gloss, definition, part of speech, status).',
    ),
  },
  'vocab.fieldMultilingual': {
    group: 'lexicon',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# lexicon field in a second writing system} other {# lexicon fields in a second writing system}}.',
    ),
  },
  'vocab.fieldItemRef': {
    group: 'lexicon',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# lexicon field that points to another entry} other {# lexicon fields that point to another entry}}.',
    ),
  },
  'vocab.fieldItemRefMany': {
    group: 'lexicon',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# lexicon field that points to several entries} other {# lexicon fields that point to several entries}}.',
    ),
  },
  'vocab.fieldEntryScope': {
    group: 'lexicon',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# lexicon field shown on headwords only} other {# lexicon fields shown on headwords only}}.',
    ),
  },
  'vocab.duplicateName': {
    group: 'lexicon',
    unit: 'lexicon',
    lost: msg('This format has no place for two lexicons with one name.'),
  },
  'vocab.fieldAliasName': {
    group: 'lexicon',
    unit: 'field',
    lost: msg(
      'This format does not keep {n, plural, one {# lexicon field named like a standard column} other {# lexicon fields named like a standard column}} unchanged.',
    ),
  },
  'item.gloss': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the gloss of {n, plural, one {# entry} other {# entries}}.',
    ),
  },
  'item.pos': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the part of speech of {n, plural, one {# entry} other {# entries}}.',
    ),
  },
  'item.morphType': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the morph type of {n, plural, one {# entry} other {# entries}}.',
    ),
  },
  'item.definition': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the definition of {n, plural, one {# entry} other {# entries}}.',
    ),
  },
  'item.status': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the status of {n, plural, one {# entry} other {# entries}}.',
    ),
  },
  'item.lexemeForm': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the lexeme form of {n, plural, one {# entry} other {# entries}}.',
    ),
  },
  'item.customFieldValue': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the values of {n, plural, one {# entry} other {# entries}} in fields beyond the standard ones.',
    ),
  },
  'item.multilingualValue': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the values of {n, plural, one {# entry} other {# entries}} in a second writing system.',
    ),
  },
  'item.itemRefValue': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for {n, plural, one {# entry pointing to another entry} other {# entries pointing to other entries}}.',
    ),
  },
  'item.itemRefManyValue': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for {n, plural, one {# entry pointing to a list of entries} other {# entries pointing to lists of entries}}.',
    ),
  },
  'item.sense': {
    group: 'entries',
    unit: 'sense',
    lost: msg('This format has no place for {n, plural, one {# sense} other {# senses}}.'),
  },
  'item.subsense': {
    group: 'entries',
    unit: 'sense',
    lost: msg('This format has no place for {n, plural, one {# subsense} other {# subsenses}}.'),
  },
  'item.senseOrder': {
    group: 'entries',
    unit: 'sense',
    lost: msg(
      'This format has no place for the order of {n, plural, one {# sense} other {# senses}} set by hand.',
    ),
  },
  'item.homonyms': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format does not keep {n, plural, one {# headword spelled like another} other {# headwords spelled like another}} unchanged.',
    ),
  },
  'item.homographNumber': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the entry number of {n, plural, one {# headword} other {# headwords}}.',
    ),
  },
  'item.exampleCorpus': {
    group: 'entries',
    unit: 'example',
    lost: msg(
      'This format has no place for {n, plural, one {# example taken from the texts} other {# examples taken from the texts}}.',
    ),
  },
  'item.exampleText': {
    group: 'entries',
    unit: 'example',
    lost: msg(
      'This format has no place for {n, plural, one {# example with its translation} other {# examples with their translations}}.',
    ),
  },
  'item.flexIdentity': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the FLEx identifiers of {n, plural, one {# entry} other {# entries}}.',
    ),
  },
  'item.zeroMorph': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format does not keep {n, plural, one {# entry whose form is the zero morph} other {# entries whose form is the zero morph}} unchanged.',
    ),
  },
  'item.unlinked': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for {n, plural, one {# entry no word or morpheme links to} other {# entries no word or morpheme links to}}.',
    ),
  },
  'item.extraMetadata': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format has no place for the values outside any field of {n, plural, one {# entry} other {# entries}}.',
    ),
  },
  'item.markupChars': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format does not keep {n, plural, one {# entry with a tab, a line break or a leading double quote} other {# entries with a tab, a line break or a leading double quote}} unchanged.',
    ),
  },
  'item.surroundingWhitespace': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format does not keep {n, plural, one {# entry with spaces at the start or end of a value} other {# entries with spaces at the start or end of a value}} unchanged.',
    ),
  },
  'item.offTagset': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format does not keep {n, plural, one {# entry value outside its tag list} other {# entry values outside their tag lists}} unchanged.',
    ),
  },
  'item.containerHeadword': {
    group: 'entries',
    unit: 'entry',
    lost: msg(
      'This format does not keep {n, plural, one {# headword with only senses under it} other {# headwords with only senses under them}} unchanged.',
    ),
  },
  'item.exampleStale': {
    group: 'entries',
    unit: 'example',
    lost: msg(
      'This format has no place for {n, plural, one {# example whose sentence no longer exists} other {# examples whose sentences no longer exist}}.',
    ),
  },
  'item.provenance': {
    group: 'review',
    unit: 'entry',
    lost: msg(
      'This format has no place for the record of who or what made {n, plural, one {# entry} other {# entries}}.',
    ),
  },
  'token.provenance': {
    group: 'review',
    unit: 'token',
    lost: msg(
      'This format has no place for the record of who or what made {n, plural, one {# sentence or word} other {# sentences and words}}.',
    ),
  },
  'token.morphemeProvenance': {
    group: 'review',
    unit: 'morpheme',
    lost: msg(
      'This format has no place for the record of who or what made {n, plural, one {# morpheme} other {# morphemes}}.',
    ),
  },
  'alignment.provenance': {
    group: 'review',
    unit: 'segment',
    lost: msg(
      'This format has no place for the record of who or what made {n, plural, one {# segment} other {# segments}}.',
    ),
  },
  'span.provHuman': {
    implicit: true,
    group: 'review',
    unit: 'annotation',
    lost: msg(
      'This format has no place for the mark on {n, plural, one {# annotation value entered} other {# annotation values entered}} by a person.',
    ),
  },
  'span.provMachine': {
    group: 'review',
    unit: 'annotation',
    lost: msg(
      'This format has no place for the mark on {n, plural, one {# machine-made annotation value} other {# machine-made annotation values}}.',
    ),
  },
  'span.provContributed': {
    group: 'review',
    unit: 'annotation',
    lost: msg(
      'This format has no place for the mark on {n, plural, one {# contributed annotation value} other {# contributed annotation values}}.',
    ),
  },
  'span.provVerified': {
    group: 'review',
    unit: 'annotation',
    lost: msg(
      'This format has no place for the mark on {n, plural, one {# confirmed annotation value} other {# confirmed annotation values}}.',
    ),
  },
  'span.provSource': {
    stamp: true,
    group: 'review',
    unit: 'annotation',
    lost: msg(
      'This format has no place for the tool named on {n, plural, one {# annotation value} other {# annotation values}}.',
    ),
  },
  'span.provProb': {
    group: 'review',
    unit: 'annotation',
    lost: msg(
      'This format has no place for the confidence score of {n, plural, one {# annotation value} other {# annotation values}}.',
    ),
  },
  'span.provDetail': {
    stamp: true,
    group: 'review',
    unit: 'annotation',
    lost: msg(
      'This format has no place for the tool details on {n, plural, one {# annotation value} other {# annotation values}}.',
    ),
  },
  'link.provHuman': {
    implicit: true,
    group: 'review',
    unit: 'link',
    lost: msg(
      'This format has no place for the mark on {n, plural, one {# link to the lexicon made} other {# links to the lexicon made}} by a person.',
    ),
  },
  'link.provMachine': {
    group: 'review',
    unit: 'link',
    lost: msg(
      'This format has no place for the mark on {n, plural, one {# machine-made link to the lexicon} other {# machine-made links to the lexicon}}.',
    ),
  },
  'link.provContributed': {
    group: 'review',
    unit: 'link',
    lost: msg(
      'This format has no place for the mark on {n, plural, one {# contributed link to the lexicon} other {# contributed links to the lexicon}}.',
    ),
  },
  'link.provVerified': {
    group: 'review',
    unit: 'link',
    lost: msg(
      'This format has no place for the mark on {n, plural, one {# confirmed link to the lexicon} other {# confirmed links to the lexicon}}.',
    ),
  },
  'link.provSource': {
    stamp: true,
    group: 'review',
    unit: 'link',
    lost: msg(
      'This format has no place for the tool named on {n, plural, one {# link to the lexicon} other {# links to the lexicon}}.',
    ),
  },
  'link.provProb': {
    group: 'review',
    unit: 'link',
    lost: msg(
      'This format has no place for the confidence score of {n, plural, one {# link to the lexicon} other {# links to the lexicon}}.',
    ),
  },
  'link.provDetail': {
    stamp: true,
    group: 'review',
    unit: 'link',
    lost: msg(
      'This format has no place for the tool details on {n, plural, one {# link to the lexicon} other {# links to the lexicon}}.',
    ),
  },
  'document.metadataConfigured': {
    group: 'documents',
    unit: 'value',
    lost: msg(
      'This format has no place for {n, plural, one {# document metadata value} other {# document metadata values}}.',
    ),
  },
  'document.metadataUnconfigured': {
    group: 'documents',
    unit: 'value',
    lost: msg(
      'This format has no place for {n, plural, one {# document metadata value outside the fields switched on} other {# document metadata values outside the fields switched on}}.',
    ),
  },
  'document.textDirection': {
    group: 'documents',
    unit: 'document',
    lost: msg(
      'This format has no place for the right-to-left setting of {n, plural, one {# document} other {# documents}}.',
    ),
  },
  'document.media': {
    group: 'documents',
    unit: 'document',
    lost: msg('This format has no place for {n, plural, one {# recording} other {# recordings}}.'),
  },
  'document.noText': {
    group: 'documents',
    unit: 'document',
    lost: msg(
      'This format has no place for {n, plural, one {# document with no text} other {# documents with no text}}.',
    ),
  },
  'document.untokenized': {
    group: 'documents',
    unit: 'document',
    lost: msg(
      'This format has no place for {n, plural, one {# document with sentences but no words} other {# documents with sentences but no words}}.',
    ),
  },
  'document.sameFileName': {
    group: 'documents',
    unit: 'document',
    lost: msg(
      'This format does not keep {n, plural, one {# document whose name makes the same file name as another} other {# documents whose names make the same file name as another}} unchanged.',
    ),
  },
  'document.nameSpecialChars': {
    group: 'documents',
    unit: 'document',
    lost: msg(
      'This format does not keep {n, plural, one {# document name with characters a file name cannot hold} other {# document names with characters a file name cannot hold}} unchanged.',
    ),
  },
  'document.metadataLang': {
    group: 'documents',
    unit: 'value',
    lost: msg(
      'This format has no place for the writing system of {n, plural, one {# document metadata value} other {# document metadata values}}.',
    ),
  },
  'document.partlyAligned': {
    group: 'documents',
    unit: 'document',
    lost: msg(
      'This format does not keep {n, plural, one {# partly time-aligned document} other {# partly time-aligned documents}} unchanged.',
    ),
  },
  'document.differentFilledFields': {
    group: 'documents',
    unit: 'document',
    lost: msg(
      'This format does not keep {n, plural, one {# document whose filled fields differ from the others} other {# documents whose filled fields differ from the others}} unchanged.',
    ),
  },
  'text.astral': {
    group: 'text',
    unit: 'document',
    lost: msg(
      'This format does not keep {n, plural, one {# document with characters outside the Basic Multilingual Plane} other {# documents with characters outside the Basic Multilingual Plane}} unchanged.',
    ),
  },
  'text.combining': {
    group: 'text',
    unit: 'document',
    lost: msg(
      'This format does not keep {n, plural, one {# document with combining marks} other {# documents with combining marks}} unchanged.',
    ),
  },
  'text.rtlScript': {
    group: 'text',
    unit: 'document',
    lost: msg(
      'This format does not keep {n, plural, one {# document in a right-to-left script} other {# documents in a right-to-left script}} unchanged.',
    ),
  },
  'text.multiline': {
    group: 'text',
    unit: 'document',
    lost: msg(
      'This format does not keep {n, plural, one {# document whose text runs over several lines} other {# documents whose text runs over several lines}} unchanged.',
    ),
  },
  'text.blankLine': {
    group: 'text',
    unit: 'document',
    lost: msg(
      'This format does not keep {n, plural, one {# document with blank lines} other {# documents with blank lines}} unchanged.',
    ),
  },
  'text.markupChars': {
    group: 'text',
    unit: 'document',
    lost: msg(
      'This format does not keep {n, plural, one {# document with markup characters (angle brackets, ampersands, quotes, commas or tabs)} other {# documents with markup characters (angle brackets, ampersands, quotes, commas or tabs)}} unchanged.',
    ),
  },
  'text.zeroMorph': {
    group: 'text',
    unit: 'document',
    lost: msg(
      'This format does not keep {n, plural, one {# document with the zero morph in its text} other {# documents with the zero morph in their text}} unchanged.',
    ),
  },
  'token.sentence': {
    group: 'words',
    unit: 'sentence',
    lost: msg('This format has no place for {n, plural, one {# sentence} other {# sentences}}.'),
  },
  'token.word': {
    group: 'words',
    unit: 'word',
    lost: msg('This format has no place for {n, plural, one {# word} other {# words}}.'),
  },
  'token.ignoredWord': {
    group: 'words',
    unit: 'word',
    lost: msg(
      'This format does not keep {n, plural, one {# word of punctuation} other {# words of punctuation}} unchanged.',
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
  },
  'token.orthographyUnconfigured': {
    group: 'words',
    unit: 'word',
    lost: msg(
      'This format has no place for the spellings of {n, plural, one {# word} other {# words}} in orthographies the project does not list.',
    ),
  },
  'token.wordExtraMetadata': {
    group: 'words',
    unit: 'word',
    lost: msg(
      'This format has no place for extra data on {n, plural, one {# word} other {# words}}.',
    ),
  },
  'token.segmentedWord': {
    group: 'words',
    unit: 'word',
    lost: msg(
      'This format has no place for {n, plural, one {# word split into morphemes} other {# words split into morphemes}}.',
    ),
  },
  'token.singleStoredMorpheme': {
    group: 'words',
    unit: 'word',
    lost: msg(
      'This format does not keep {n, plural, one {# word analyzed as one morpheme} other {# words analyzed as one morpheme}} unchanged.',
    ),
  },
  'token.unanalyzedWord': {
    group: 'words',
    unit: 'word',
    lost: msg(
      'This format does not keep {n, plural, one {# word not yet analyzed} other {# words not yet analyzed}} unchanged.',
    ),
  },
  'token.morphemeForm': {
    group: 'words',
    unit: 'morpheme',
    lost: msg(
      'This format has no place for the form of {n, plural, one {# morpheme} other {# morphemes}}.',
    ),
  },
  'token.morphemeFormEmpty': {
    group: 'words',
    unit: 'morpheme',
    lost: msg(
      'This format does not keep {n, plural, one {# morpheme with an empty form} other {# morphemes with an empty form}} unchanged.',
    ),
  },
  'token.morphemeFormAbsent': {
    group: 'words',
    unit: 'morpheme',
    lost: msg(
      'This format does not keep {n, plural, one {# morpheme with no form of its own} other {# morphemes with no form of their own}} unchanged.',
    ),
  },
  'token.morphemeZero': {
    group: 'words',
    unit: 'morpheme',
    lost: msg(
      'This format has no place for {n, plural, one {# zero morpheme} other {# zero morphemes}}.',
    ),
  },
  'token.morphTypeOnMorpheme': {
    group: 'words',
    unit: 'morpheme',
    lost: msg(
      'This format has no place for the morph type of {n, plural, one {# morpheme} other {# morphemes}}.',
    ),
  },
  'token.wordsInOneRun': {
    group: 'words',
    unit: 'pair',
    lost: msg(
      'This format does not keep {n, plural, one {# pair of words written with no space between them} other {# pairs of words written with no space between them}} unchanged.',
    ),
  },
  'token.wordEdgePunctuation': {
    group: 'words',
    unit: 'word',
    lost: msg(
      'This format does not keep {n, plural, one {# word that starts or ends with punctuation} other {# words that start or end with punctuation}} unchanged.',
    ),
  },
  'token.sentenceExtraMetadata': {
    group: 'words',
    unit: 'sentence',
    lost: msg(
      'This format has no place for extra data on {n, plural, one {# sentence} other {# sentences}}.',
    ),
  },
  'token.procliticBeforeMorpheme': {
    group: 'words',
    unit: 'word',
    lost: msg(
      'This format does not keep {n, plural, one {# word with a proclitic before another morpheme} other {# words with a proclitic before another morpheme}} unchanged.',
    ),
  },
  'token.equalsTyped': {
    group: 'words',
    unit: 'morpheme',
    lost: msg(
      'This format does not keep {n, plural, one {# morpheme after a typed =} other {# morphemes after a typed =}} unchanged.',
    ),
  },
  'alignment.times': {
    group: 'times',
    unit: 'segment',
    lost: msg(
      'This format has no place for {n, plural, one {# time-aligned segment} other {# time-aligned segments}}.',
    ),
  },
  'alignment.speaker': {
    group: 'times',
    unit: 'segment',
    lost: msg(
      'This format has no place for the speaker of {n, plural, one {# segment} other {# segments}}.',
    ),
  },
  'alignment.extraMetadata': {
    group: 'times',
    unit: 'segment',
    lost: msg(
      'This format has no place for extra data on {n, plural, one {# segment} other {# segments}}.',
    ),
  },
  'alignment.severalInSentence': {
    group: 'times',
    unit: 'sentence',
    lost: msg(
      'This format does not keep {n, plural, one {# sentence holding several segments} other {# sentences holding several segments}} unchanged.',
    ),
  },
  'alignment.straddlesSentences': {
    group: 'times',
    unit: 'segment',
    lost: msg(
      'This format does not keep {n, plural, one {# segment across a sentence boundary} other {# segments across a sentence boundary}} unchanged.',
    ),
  },
  'alignment.mixedSpeakersInSentence': {
    group: 'times',
    unit: 'sentence',
    lost: msg(
      'This format does not keep {n, plural, one {# sentence with segments from different speakers} other {# sentences with segments from different speakers}} unchanged.',
    ),
  },
  'alignment.textAcrossLineBreak': {
    group: 'times',
    unit: 'segment',
    lost: msg(
      'This format does not keep {n, plural, one {# segment whose text holds a line break or several spaces} other {# segments whose text holds a line break or several spaces}} unchanged.',
    ),
  },
  'alignment.notSentenceExtent': {
    group: 'times',
    unit: 'segment',
    lost: msg(
      'This format does not keep {n, plural, one {# segment that is not a whole sentence} other {# segments that are not whole sentences}} unchanged.',
    ),
  },
  'alignment.overlappingTimes': {
    group: 'times',
    unit: 'segment',
    lost: msg(
      'This format does not keep {n, plural, one {# segment overlapping another in time} other {# segments overlapping another in time}} unchanged.',
    ),
  },
  'span.sentenceValue': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format has no place for {n, plural, one {# sentence annotation value} other {# sentence annotation values}}.',
    ),
  },
  'span.wordValue': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format has no place for {n, plural, one {# word annotation value} other {# word annotation values}}.',
    ),
  },
  'span.morphemeValue': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format has no place for {n, plural, one {# morpheme annotation value} other {# morpheme annotation values}}.',
    ),
  },
  'span.multiToken': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format does not keep {n, plural, one {# annotation value over several words or morphemes} other {# annotation values over several words or morphemes}} unchanged.',
    ),
  },
  'span.onAlignment': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format has no place for {n, plural, one {# annotation value on a time-aligned segment} other {# annotation values on time-aligned segments}}.',
    ),
  },
  'span.extraMetadata': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format has no place for extra data on {n, plural, one {# annotation value} other {# annotation values}}.',
    ),
  },
  'span.offTagset': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format does not keep {n, plural, one {# annotation value outside its tag list} other {# annotation values outside their tag lists}} unchanged.',
    ),
  },
  'span.delimitedValue': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format does not keep {n, plural, one {# annotation value made of several tags} other {# annotation values made of several tags}} unchanged.',
    ),
  },
  'span.markupChars': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format does not keep {n, plural, one {# annotation value with markup characters (angle brackets, ampersands, quotes, commas or tabs)} other {# annotation values with markup characters (angle brackets, ampersands, quotes, commas or tabs)}} unchanged.',
    ),
  },
  'span.multilineValue': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format does not keep {n, plural, one {# annotation value over several lines} other {# annotation values over several lines}} unchanged.',
    ),
  },
  'span.emptyValue': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format has no place for {n, plural, one {# empty annotation value} other {# empty annotation values}}.',
    ),
  },
  'span.valueWhitespace': {
    group: 'annotations',
    unit: 'annotation',
    lost: msg(
      'This format does not keep {n, plural, one {# annotation value with spaces at the start or end} other {# annotation values with spaces at the start or end}} unchanged.',
    ),
  },
  'link.word': {
    group: 'links',
    unit: 'link',
    lost: msg(
      'This format has no place for {n, plural, one {# link from a word to the lexicon} other {# links from words to the lexicon}}.',
    ),
  },
  'link.morpheme': {
    group: 'links',
    unit: 'link',
    lost: msg(
      'This format has no place for {n, plural, one {# link from a morpheme to the lexicon} other {# links from morphemes to the lexicon}}.',
    ),
  },
  'link.mwe': {
    group: 'links',
    unit: 'link',
    lost: msg(
      'This format has no place for {n, plural, one {# multi-word expression} other {# multi-word expressions}}.',
    ),
  },
  'link.mweDiscontinuous': {
    group: 'links',
    unit: 'link',
    lost: msg(
      'This format has no place for {n, plural, one {# multi-word expression with a word between its parts} other {# multi-word expressions with a word between their parts}}.',
    ),
  },
  'link.mweAcrossSentences': {
    group: 'links',
    unit: 'link',
    lost: msg(
      'This format has no place for {n, plural, one {# multi-word expression across sentences} other {# multi-word expressions across sentences}}.',
    ),
  },
  'link.onSentence': {
    group: 'links',
    unit: 'link',
    lost: msg(
      'This format has no place for {n, plural, one {# link from a whole sentence to the lexicon} other {# links from whole sentences to the lexicon}}.',
    ),
  },
  'link.toSense': {
    group: 'links',
    unit: 'link',
    lost: msg(
      'This format has no place for {n, plural, one {# link to a sense} other {# links to senses}}.',
    ),
  },
  'link.secondVocabulary': {
    group: 'links',
    unit: 'lexicon',
    lost: msg('This format has no place for links into more than one lexicon.'),
  },
  'link.onSegment': {
    group: 'links',
    unit: 'link',
    lost: msg(
      'This format has no place for {n, plural, one {# link from a time-aligned segment to the lexicon} other {# links from time-aligned segments to the lexicon}}.',
    ),
  },
  'link.entryMorphType': {
    group: 'links',
    unit: 'link',
    lost: msg(
      'This format does not keep {n, plural, one {# morpheme whose morph type comes from its entry} other {# morphemes whose morph type comes from their entry}} unchanged.',
    ),
  },
  'comment.document': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for {n, plural, one {# comment on a document} other {# comments on documents}}.',
    ),
  },
  'comment.text': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for {n, plural, one {# comment on a text} other {# comments on texts}}.',
    ),
  },
  'comment.sentence': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for {n, plural, one {# comment on a sentence} other {# comments on sentences}}.',
    ),
  },
  'comment.word': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for {n, plural, one {# comment on a word} other {# comments on words}}.',
    ),
  },
  'comment.morpheme': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for {n, plural, one {# comment on a morpheme} other {# comments on morphemes}}.',
    ),
  },
  'comment.segment': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for {n, plural, one {# comment on a segment} other {# comments on segments}}.',
    ),
  },
  'comment.annotation': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for {n, plural, one {# comment on an annotation value} other {# comments on annotation values}}.',
    ),
  },
  'comment.entry': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for {n, plural, one {# comment on a lexicon entry} other {# comments on lexicon entries}}.',
    ),
  },
  'comment.orphaned': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for {n, plural, one {# comment whose subject was deleted} other {# comments whose subjects were deleted}}.',
    ),
  },
  'comment.edited': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for the edited mark on {n, plural, one {# comment} other {# comments}}.',
    ),
  },
  'comment.anchorLabel': {
    group: 'comments',
    unit: 'comment',
    lost: msg(
      'This format has no place for the caption of {n, plural, one {# comment} other {# comments}}.',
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
  },
  'guideline.present': {
    group: 'guidelines',
    unit: 'guideline',
    lost: msg('This format has no place for {n, plural, one {# guideline} other {# guidelines}}.'),
  },
  'guideline.pinned': {
    group: 'guidelines',
    unit: 'guideline',
    lost: msg(
      'This format has no place for {n, plural, one {# pinned guideline} other {# pinned guidelines}}.',
    ),
  },
  'guideline.emptyBody': {
    group: 'guidelines',
    unit: 'guideline',
    lost: msg(
      'This format has no place for {n, plural, one {# guideline with a title only} other {# guidelines with a title only}}.',
    ),
  },
  'guideline.duplicateTitle': {
    group: 'guidelines',
    unit: 'guideline',
    lost: msg(
      'This format does not keep {n, plural, one {# guideline titled like another} other {# guidelines titled like another}} unchanged.',
    ),
  },
  'project.foreignConfig': {
    group: 'otherApps',
    unit: 'app',
    lost: msg(
      'This format has no place for the project settings of {n, plural, one {# other Plaid app} other {# other Plaid apps}}.',
    ),
  },
  'layers.foreignTokenLayer': {
    group: 'otherApps',
    unit: 'layer',
    lost: msg(
      'This format has no place for {n, plural, one {# kind of token from another Plaid app} other {# kinds of token from other Plaid apps}}.',
    ),
  },
  'layers.unscopedSpanLayer': {
    group: 'otherApps',
    unit: 'field',
    lost: msg(
      'This format has no place for {n, plural, one {# annotation field of another Plaid app} other {# annotation fields of other Plaid apps}}.',
    ),
  },
  'layers.relationLayer': {
    group: 'otherApps',
    unit: 'layer',
    lost: msg(
      'This format has no place for {n, plural, one {# kind of relation from another Plaid app} other {# kinds of relation from other Plaid apps}}.',
    ),
  },
  'span.onForeignLayer': {
    group: 'otherApps',
    unit: 'annotation',
    lost: msg(
      'This format has no place for {n, plural, one {# annotation value from another Plaid app} other {# annotation values from other Plaid apps}}.',
    ),
  },
  'relation.value': {
    group: 'otherApps',
    unit: 'relation',
    lost: msg(
      'This format has no place for {n, plural, one {# relation from another Plaid app, such as a dependency} other {# relations from other Plaid apps, such as dependencies}}.',
    ),
  },
  'vocab.foreignConfig': {
    group: 'otherApps',
    unit: 'lexicon',
    lost: msg(
      'This format has no place for the settings another Plaid app keeps on {n, plural, one {# lexicon} other {# lexicons}}.',
    ),
  },
  'comment.relation': {
    group: 'otherApps',
    unit: 'comment',
    lost: msg(
      'This format has no place for {n, plural, one {# comment on a relation} other {# comments on relations}}.',
    ),
  },
};

const SENTENCES = {
  leftOut: msg(
    '{n, plural, one {# value} other {# values}} in {fields, plural, one {# field} other {# fields}} left out of the export.',
  ),
  summary: msg(
    '{present, plural, one {Of the # kind of data in this project} other {Of the # kinds of data in this project}}, this format keeps {kept} and loses {lost}.',
  ),
  summaryChanged: msg(
    '{present, plural, one {Of the # kind of data in this project} other {Of the # kinds of data in this project}}, this format keeps {kept} unchanged, changes {changed} and loses {lost}.',
  ),
  noList: msg('What this format keeps has not been checked.'),
  scope: msg(
    'Only the {n, plural, one {# kind of data} other {# kinds of data}} Plaid checks for are counted.',
  ),
};

export const NOT_READ_COPY = {
  tiersOff: {
    unit: 'value',
    sentence: msg(
      '{n, plural, one {# value} other {# values}} on {tiers, plural, one {# tier} other {# tiers}} not read.',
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
  reversals: {
    unit: 'entry',
    sentence: msg('{n, plural, one {# reversal entry} other {# reversal entries}} not read.'),
  },
  pictures: {
    unit: 'picture',
    sentence: msg('{n, plural, one {# picture} other {# pictures}} not read.'),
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
export const lostSentence = ({ id, count }) => t(FEATURE_COPY[id].lost, { n: count });

/** A group's heading. */
export const groupLabel = (group) => t(LOSS_GROUPS[group].label);

/** The sentence for a group, `n` kinds of its data lost. */
export const groupSentence = (group, n) => t(LOSS_GROUPS[group].lost, { n });

/**
 * A target's summary, from its `summary` counts, or the sentence saying
 * nothing is known when the format has no loss list.
 */
export const summarySentence = (summary) => {
  if (!summary.checked) return t(SENTENCES.noList);
  const { present, kept, changed, lost } = summary;
  return changed
    ? t(SENTENCES.summaryChanged, { present, kept, changed, lost })
    : t(SENTENCES.summary, { present, kept, lost });
};

/** The sentence for the values an export's settings leave out, `{count, fields}`. */
export const leftOutSentence = ({ count, fields }) => t(SENTENCES.leftOut, { n: count, fields });

/** What a report cannot know: it counts only the `n` kinds of data in the catalog. */
export const scopeSentence = (n) => t(SENTENCES.scope, { n });

/** The sentence for something the source reader did not read, `{id, count, ...}`. */
export const notReadSentence = ({ id, count, ...values }) =>
  t(NOT_READ_COPY[id].sentence, { ...values, n: count });
