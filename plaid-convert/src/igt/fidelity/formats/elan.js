// ELAN (.eaf), checked as a round trip: every document of a project is exported with a preset
// that selects every orthography and field and turns every option on (morphemes, affix markers,
// one tier set per speaker, media), the .eaf files are imported as a new project with the tier
// roles the importer suggests and each recording chosen beside the .eaf that names it, and the
// new project is compared with the old one. "Carried" means the feature comes back as it was,
// apart from the import's bookkeeping under `stamps`. An .eaf holds no running text, so the import
// rebuilds the baseline from the sentence annotations (token.sentence says how) and every offset
// is compared against that rebuilt text. The 'changed' entries say exactly how.

import { FILES, PARITY_RULING } from '../entries.js';

const carried = { carried: true };

const NO_LEXICON = {
  carried: false,
  kind: 'inherent',
  why: 'An .eaf holds no lexicon, and the ELAN import links no vocabulary to the project it makes.',
};

const NO_LINK = {
  carried: false,
  kind: 'inherent',
  why: 'An .eaf holds no lexicon for a link to point at, so no link is written or made.',
};

const PROJECT_SETTING = {
  carried: false,
  kind: 'inherent',
  why: 'A project setting. An .eaf describes one document and has no place for it.',
};

const NO_ANNOTATION_METADATA = {
  carried: false,
  kind: 'inherent',
  why: 'An EAF annotation holds a value (and, when alignable, two time slots) and nothing else, so metadata on it has no place.',
};

const PROV_LOST = {
  carried: false,
  kind: 'inherent',
  why: 'An EAF annotation holds no metadata, so the provenance marks are not written and the value comes back as a human one.',
};

const TOKEN_PROV_LOST = {
  carried: false,
  kind: 'inherent',
  why: 'An EAF annotation holds no metadata, so provenance on a token is not written and the token comes back unmarked.',
};

// Tagsets go out as EAF CONTROLLED_VOCABULARY elements where the shape is one. Evidence: the EAF
// 2.8 schema (a CV is CV_ID plus a sequence of CV_ENTRY_ML, each with CVE_VALUE text, a required
// LANG_REF and an optional DESCRIPTION, and a LINGUISTIC_TYPE names at most one CV through
// CONTROLLED_VOCABULARY_REF, while ANNOTATION_VALUE stays a free string with an optional CVE_REF)
// and the ELAN 6.3 manual. In 2.6.1 a CV is the predefined values an annotation is chosen from,
// each with a description, in an order the user moves entries up and down in. In 2.9.3 an entry
// is committed as the whole annotation value. In 2.6.8 the constraint is bypassed by Shift and
// double click. In 1.9.2.11 an annotation whose value is no longer in its CV keeps its value.
const TAGSET_RULING =
  'user, 2026-09-17: a tagset goes out as an ELAN controlled vocabulary where it can reasonably be seen as one, and not where that takes a lot of coercion';

const COMMENTS_RULED = {
  carried: false,
  kind: 'ruled',
  why: 'Comments go into no interchange format.',
  ruling: 'plaid_comments.md, 2026-08-31, commit 87cb70e3',
};

const GUIDELINES_RULED = {
  carried: false,
  kind: 'ruled',
  why: 'Guidelines ride the native archive only.',
  ruling: 'plaid_guidelines.md, 2026-09-15, commit 677a4efc',
};

// The one normalization every annotation value, orthography value and document property goes
// through on the way back in (readEaf.js PROPERTY, buildDocuments.js fieldValueOn).
const TRIMMED_VALUE = {
  carried: 'changed',
  how: 'The value comes back trimmed of leading and trailing whitespace, and a value that is empty once trimmed does not come back.',
};

export default {
  id: 'elan',
  name: 'ELAN',
  check: 'roundTrip',
  // A round trip's other question: does a project that has been through one
  // stop changing? ELAN's does not, for one reason, known and tolerated
  // (user, 2026-09-17: ELAN round-trip nits do not matter): two documents of
  // one file name trade places every pass, as document.sameFileName describes. A
  // morpheme form spelling its own joint used to be a second reason, and is
  // not: it loses the joint on the FIRST pass (token.morphemeForm) and is
  // then stable.
  settles: false,
  stamps: {
    // Project setup marks the project initialized, and the import record under `import` stays
    // until the run reports finishing.
    projectConfig: ['initialized', 'import'],
    // src/import/stamps.js: the .eaf file name, the mark "Add ELAN documents" finds a file
    // an earlier import brought in by. `Media file`
    // is the recording's file name as the .eaf's MEDIA_DESCRIPTOR gives it
    // (buildDocuments.js), written on every document whose .eaf names a recording unless the
    // person clears that option, and read back by the export as the recording's name.
    documentMetadata: ['importSource', 'Media file'],
    tokenMetadata: [],
    itemMetadata: [],
  },
  features: {
    // Project configuration
    'project.documentMetadataFields': {
      carried: 'changed',
      how: 'The list is rebuilt from the HEADER properties of the files: a field comes back only when at least one document has a non-empty value in it, as {name} alone, in the order the names first appear across the files. A field named documentName, lastUsedAnnotationId or URN does not come back. When any document has a recording, a field named `Media file` is added last (see stamps), unless the person clears that option on the import screen. The round trip keeps the option on.',
      ruling:
        'user, 2026-09-17: keep the Media file field, let the person opt out, and have the ELAN export name the recording by it instead of writing it as a header property',
    },
    'project.documentMetadataTagset': {
      carried: false,
      kind: 'inherent',
      why: 'A HEADER PROPERTY is a bare name and value with no vocabulary behind it, and the import writes each field as {name} alone.',
    },
    'project.documentMetadataInList': {
      carried: false,
      kind: 'ruled',
      ruling: PARITY_RULING,
      wart: true,
      why: 'An .eaf holds one text, not how an app lists texts. The import shows no field in the document list.',
    },
    'project.tagset': {
      carried: false,
      kind: 'ruled',
      why: 'Nothing writes one. EAF has controlled vocabularies and the ruling below says which tagsets could reasonably go out as one — closed mode with no delimiters, as a CONTROLLED_VOCABULARY whose CV_ID is the tagset’s name and one CV_ENTRY_ML per value — but neither the export nor the import handles a CONTROLLED_VOCABULARY, so a project imported from .eaf has no tagsets at all. The three keys below say why the other modes would not be written even then.',
      ruling: TAGSET_RULING,
    },
    'project.tagsetModeSuggest': {
      carried: false,
      kind: 'ruled',
      why: 'EAF has no mode, and ELAN treats a CV as the list an annotation is chosen from (manual 6.3, 2.6.1 and 2.9.3), bypassed only by Shift and double click (2.6.8). A suggest tagset written as a CV would come back closed and start refusing values the project accepts, so it is not written.',
      ruling: TAGSET_RULING,
    },
    'project.tagsetModeClosed': {
      carried: false,
      kind: 'ruled',
      why: 'The one mode a CV could carry, and nothing writes one (project.tagset).',
      ruling: TAGSET_RULING,
    },
    'project.tagsetModeMixed': {
      carried: false,
      kind: 'ruled',
      why: 'Mixed mode accepts any part with a lowercase letter besides the listed values, which a CV cannot express. Written as a CV it would come back closed and refuse every stem, so it is not written.',
      ruling: TAGSET_RULING,
    },
    'project.tagsetDelimiters': {
      carried: false,
      kind: 'ruled',
      why: 'An ELAN CV entry is committed as the whole annotation value (manual 6.3, 2.9.3). A tagset with delimiters lists parts, so a value like 3-PL.PRS is several entries at once, which ELAN can neither offer nor check. A tagset with delimiters is not written.',
      ruling: TAGSET_RULING,
    },
    'project.tagsetValueDescription': {
      carried: false,
      kind: 'ruled',
      why: 'A CV_ENTRY_ML has a DESCRIPTION to hold it, and nothing writes one (project.tagset).',
      ruling: TAGSET_RULING,
    },
    'project.tagsetOrdered': {
      carried: false,
      kind: 'inherent',
      why: 'No tagset comes back at all (project.tagset), and EAF has no flag saying whether an order is meant to be shown as it stands: CV entries simply keep the order they are written in (CV_ENTRY_ML is a sequence, and ELAN lets a user move entries, manual 6.3, 2.6.1).',
    },
    'project.languageObject': {
      carried: false,
      kind: 'ruled',
      ruling: PARITY_RULING,
      wart: true,
      why: 'EAF 2.8 declares languages (LANGUAGE, with LANG_REF on a tier), which could name the language of the sentence tier. The export declares none, and the import reads the language documented only from a FieldWorks-shaped name on the sentence tier (Transcription-txt-oni), which the export never writes.',
    },
    'project.languageMeta': {
      carried: false,
      kind: 'ruled',
      ruling: PARITY_RULING,
      wart: true,
      why: 'EAF 2.8 LANGUAGE and LANG_REF could name the language of the translation and gloss tiers. The export declares none, and the import reads the meta language only from a FieldWorks-shaped field tier name (Translation-gls-nl), which the export never writes.',
    },
    'project.languageCoordinates': {
      carried: false,
      kind: 'inherent',
      why: 'An EAF LANGUAGE has an identifier, a definition and a label, and nowhere to record a latitude and longitude.',
    },
    'project.speakers': {
      carried: false,
      kind: 'ruled',
      ruling: PARITY_RULING,
      wart: true,
      why: 'The speakers named on segments travel as tier PARTICIPANTs and come back on the segments (alignment.speaker), but the import does not write the project’s speaker list, so the list is empty afterwards.',
    },
    'project.serviceDefaults': {
      carried: false,
      kind: 'ruled',
      ruling: PARITY_RULING,
      wart: true,
      why: "Not written. The import's setup proposes the default service fields from the fields it makes, by their new ids.",
    },
    'project.autoAnalysis': PROJECT_SETTING,
    'project.trainedModelFields': PROJECT_SETTING,
    'project.trainedModelSplit': PROJECT_SETTING,
    'project.compose': PROJECT_SETTING,
    'project.exportPresets': PROJECT_SETTING,
    'project.reviewedMembers': {
      carried: false,
      kind: 'inherent',
      why: 'Names project members, which an .eaf has no place for.',
    },
    'project.plaidSettings': PROJECT_SETTING,
    'project.researchOptIn': PROJECT_SETTING,
    'project.foreignConfig': {
      carried: false,
      kind: 'foreign',
      why: 'Another app’s project config. The export reads only the IGT layers.',
    },

    // Layers
    'layers.orthography': {
      carried: 'changed',
      how: 'An orthography goes out as its own tier over the words, and comes back as a word-scope FIELD of the same name holding the same values: an .eaf says nothing about a tier being another spelling of the words, so the import cannot tell one from a field. Those fields come before the other word fields, in the order of the orthographies, since their tiers are written first.',
    },
    'layers.ignoredTokensPunctuation': {
      carried: 'changed',
      how: "The import writes the default rule the setup wizard and the FLEx import write, {type: 'unicodePunctuation', whitelist: []}, whatever rule the exported project had. Letter-like characters and a blacklist are lost (see the next two keys).",
      ruling:
        'user, 2026-09-17: the CLDF and ELAN imports give a new project the same default ignored-tokens rule as the setup wizard',
    },
    'layers.ignoredTokensLetterLike': {
      carried: false,
      kind: 'inherent',
      why: 'A setting on the word layer. An .eaf has no place for it, and the import writes the default rule, which has no letter-like characters.',
    },
    'layers.ignoredTokensBlacklist': {
      carried: false,
      kind: 'inherent',
      why: 'A setting on the word layer. An .eaf has no place for it, and the import writes the default punctuation rule in place of a blacklist.',
    },
    'layers.tokenizeNewTextOff': {
      carried: false,
      kind: 'inherent',
      why: 'A setting on the word layer. An .eaf has no place for it, and the import leaves it on.',
    },
    'layers.morphemesHidden': {
      carried: false,
      kind: 'inherent',
      why: 'A setting on the morpheme layer. An .eaf has no place for it, and the import leaves morphemes shown.',
    },
    'layers.fieldSentence': carried,
    'layers.fieldWord': carried,
    'layers.fieldMorpheme': carried,
    'layers.fieldSameNameTwoScopes': carried,
    'layers.fieldOrder': carried,
    'layers.fieldLang': {
      carried: false,
      kind: 'ruled',
      ruling: PARITY_RULING,
      wart: true,
      why: 'EAF 2.8 could name a tier’s language through LANGUAGE and LANG_REF, as project.languageObject and project.languageMeta say. The export declares none, so a field comes back with no language.',
    },
    'layers.fieldLexiconField': {
      carried: false,
      kind: 'ruled',
      ruling: PARITY_RULING,
      wart: true,
      why: 'A tier records no lexicon field. The import gives each word and morpheme field the Lexicon field its name proposes among a new vocabulary’s fields, and a field whose name proposes none gets none.',
    },
    'layers.fieldSentenceRole': {
      carried: false,
      kind: 'ruled',
      ruling: PARITY_RULING,
      wart: true,
      why: 'A tier records no role. The import gives each sentence field the role its name proposes, and a field whose name proposes none gets none.',
    },
    'layers.fieldTranslationLanguage': {
      carried: false,
      kind: 'ruled',
      ruling: PARITY_RULING,
      wart: true,
      why: 'EAF 2.8 could name a tier’s language through LANG_REF, and the export declares none (layers.fieldLang). The import confirms no language on any field.',
    },
    'layers.fieldInList': {
      carried: false,
      kind: 'ruled',
      ruling: PARITY_RULING,
      wart: true,
      why: 'An .eaf holds one text, not how an app lists texts. The import puts no field in the document list.',
    },
    'layers.fieldTagset': {
      carried: false,
      kind: 'ruled',
      why: 'A LINGUISTIC_TYPE could name a tagset through CONTROLLED_VOCABULARY_REF, and no tagset is written for it to name (project.tagset), so a field comes back governed by none.',
      ruling: TAGSET_RULING,
    },
    'layers.splitOnSpace': {
      carried: 'changed',
      how: "Not written. The import's setup gives the word layer splitOnSpace, as setup gives every new project.",
    },
    'layers.foreignTokenLayer': {
      carried: false,
      kind: 'foreign',
      why: 'A token layer with a role plaid-igt does not use is not part of the exported tier tree.',
    },
    'layers.unscopedSpanLayer': {
      carried: false,
      kind: 'foreign',
      why: 'A span layer with no IGT scope is not discovered by the export (exportLayers.js).',
    },
    'layers.relationLayer': {
      carried: false,
      kind: 'foreign',
      why: 'plaid-ud’s relation layers have no tier in the export.',
    },
    'layers.fieldEmpty': carried,

    // Vocabularies: their schema
    'vocab.linked': NO_LEXICON,
    'vocab.second': NO_LEXICON,
    'vocab.customField': NO_LEXICON,
    'vocab.fieldNotInline': NO_LEXICON,
    'vocab.fieldTagset': NO_LEXICON,
    'vocab.fieldLang': NO_LEXICON,
    'vocab.fieldRole': NO_LEXICON,
    'vocab.fieldMultilingual': NO_LEXICON,
    'vocab.fieldItemRef': NO_LEXICON,
    'vocab.fieldItemRefMany': NO_LEXICON,
    'vocab.fieldEntryScope': NO_LEXICON,
    'vocab.customTagset': NO_LEXICON,
    'vocab.foreignConfig': {
      carried: false,
      kind: 'foreign',
      why: 'Vocabulary config another app keeps. An .eaf holds no lexicon in any case.',
    },
    'vocab.duplicateName': NO_LEXICON,
    'vocab.fieldAliasName': NO_LEXICON,

    // Vocabularies: entries
    'item.gloss': NO_LEXICON,
    'item.pos': NO_LEXICON,
    'item.morphType': NO_LEXICON,
    'item.definition': NO_LEXICON,
    'item.status': NO_LEXICON,
    'item.lexemeForm': NO_LEXICON,
    'item.customFieldValue': NO_LEXICON,
    'item.multilingualValue': NO_LEXICON,
    'item.roleTwiceInOneLanguage': NO_LEXICON,
    'item.itemRefValue': NO_LEXICON,
    'item.itemRefManyValue': NO_LEXICON,
    'item.sense': NO_LEXICON,
    'item.subsense': NO_LEXICON,
    'item.senseOrder': NO_LEXICON,
    'item.homonyms': NO_LEXICON,
    'item.homographNumber': NO_LEXICON,
    'item.exampleCorpus': NO_LEXICON,
    'item.exampleText': NO_LEXICON,
    'item.flexIdentity': NO_LEXICON,
    'item.provenance': NO_LEXICON,
    'item.zeroMorph': NO_LEXICON,
    'item.unlinked': NO_LEXICON,
    'item.extraMetadata': NO_LEXICON,
    'item.markupChars': NO_LEXICON,
    'item.surroundingWhitespace': NO_LEXICON,
    'item.offTagset': NO_LEXICON,
    'item.containerHeadword': NO_LEXICON,
    'item.exampleStale': NO_LEXICON,

    // Documents
    'document.metadataConfigured': {
      carried: 'changed',
      how: 'Each value comes back trimmed of leading and trailing whitespace, and a key whose value is the empty string does not come back. A field named lastUsedAnnotationId or URN does not come back. A field named documentName does not come back either, and its value becomes the document’s name.',
    },
    'document.metadataUnconfigured': {
      carried: false,
      kind: 'ruled',
      why: 'Only the document metadata the project has switched on is written as HEADER properties.',
      ruling:
        'user, 2026-09-17: metadata no field declares is exported by no format except the native archive',
    },
    'document.textDirection': {
      carried: false,
      kind: 'ruled',
      why: 'The reserved plaid object in document metadata is kept by the native archive only.',
      ruling:
        'plaid_rtl_support.md: exporters that walk metadata leave the plaid object out, and the native archive keeps metadata whole on purpose',
    },
    'document.speechDetection': {
      carried: false,
      kind: 'ruled',
      why: 'Kept speech-detection cuts are proposals, not segments, and reach no export.',
      ruling: 'plaid_igt_speech_detection.md, amended 2026-09-09: nothing reaches an export',
    },
    'document.media': carried,
    'document.noText': carried,
    'document.untokenized': carried,
    // Each document keeps the documentName its .eaf gives it (user, 2026-09-17:
    // "whatever's reasonable", after the import renamed them "<name> (n)" in file-read order).
    'document.sameFileName': {
      carried: 'changed',
      how: 'Both documents come back under their own names, but in another order: the export writes the second as "<file name> (2).eaf", and a batch is imported in the order the files are listed in, where "<file name> (2).eaf" sorts before "<file name>.eaf".',
    },
    'document.nameSpecialChars': carried,
    'document.metadataLang': {
      carried: 'changed',
      how: 'A value under a switched-on field comes back under the same name, tag included, trimmed as document.metadataConfigured describes. One under a name no field is switched on for stays behind, as document.metadataUnconfigured says.',
    },
    'document.partlyAligned': carried,
    'document.differentFilledFields': carried,

    // What the text is made of
    'text.astral': carried,
    'text.combining': carried,
    'text.rtlScript': carried,
    'text.multiline': {
      carried: 'changed',
      how: 'A line break inside a sentence becomes a space, and exactly one newline separates consecutive sentences, as token.sentence describes.',
    },
    'text.blankLine': {
      carried: false,
      kind: 'inherent',
      why: 'An .eaf holds each sentence’s value and no running text between sentences, and the import joins sentences with one newline, so an empty line has nothing to come back from.',
    },
    'text.markupChars': {
      carried: 'changed',
      how: 'The characters < & " and , come back unchanged. A tab becomes a space under the whitespace rule token.sentence describes.',
    },
    'text.zeroMorph': carried,

    // Tokens
    'token.sentence': {
      carried: 'changed',
      how: 'The baseline is rebuilt from the sentences in document order. Each sentence’s text is trimmed and every run of whitespace inside it (spaces, tabs, line breaks) becomes one space. A sentence left empty is dropped together with its annotations. The texts are joined with a single newline, each sentence token covers its text and the newline after it, and the last one runs to the end of the body. Every other token’s offsets are re-derived against this body.',
    },
    'sentence.link': {
      carried: false,
      kind: 'inherent',
      why: 'An .eaf has no link from one annotation to another outside its own tier hierarchy.',
    },
    'token.word': {
      carried: 'changed',
      how: 'The same words come back in the same order, each over the same text, with offsets re-derived against the rebuilt baseline as token.sentence describes.',
    },
    'token.ignoredWord': {
      carried: false,
      kind: 'inherent',
      why: 'The export reads a word the project skips as the text it covers, as every export but the native archive does (ruling 29), so it comes back as text no word covers (token.untokenizedText), with no morpheme and no value.',
    },
    'token.untokenizedText': {
      carried: 'changed',
      how: 'The text comes back inside its sentence, outside every word, under the whitespace rule token.sentence describes.',
    },
    'token.orthographyValue': {
      carried: 'changed',
      how: 'The value comes back under orthog:<name>, trimmed of leading and trailing whitespace.',
    },
    'token.orthographyUnconfigured': {
      carried: false,
      kind: 'ruled',
      why: 'The export writes a tier only for an orthography the word layer lists, so a value under any other name stays behind.',
      ruling:
        'user, 2026-09-17: metadata no field declares is exported by no format except the native archive',
    },
    'token.wordExtraMetadata': NO_ANNOTATION_METADATA,
    'token.wordTime': {
      carried: 'changed',
      drops: true,
      how: 'Comes back from the Word time tier, its begin and end rounded to whole milliseconds. A time is written where it lies inside the time its sentence has in the file and meets no other word’s on the same tier, so a word whose sentence is written without a time loses its own (alignment.times).',
    },
    'token.wordTimeUnusable': {
      carried: false,
      kind: 'ruled',
      why: 'A time that is out of date or out of place is not written, and the export counts it.',
      ruling:
        'word times design, 2027-01-02: out-of-date times are left out of every export but the native archive',
    },
    'token.wordTimeProvenance': PROV_LOST,
    'token.segmentedWord': carried,
    'token.singleStoredMorpheme': {
      carried: 'changed',
      drops: true,
      how: 'Comes back, unless its form (or, with no form, its word’s text) is then the word’s text and no field holds a value on it once trimmed. The import reads such a morpheme as no analysis, and its word comes back unanalyzed (token.unanalyzedWord).',
    },
    'token.unanalyzedWord': {
      carried: 'changed',
      how: 'Comes back unanalyzed. The export writes the word’s derived morpheme as a Morph annotation on purpose (plaid_igt_virtual_morpheme.md), and the import reads a word’s only morph that is the word’s text again, with no value, as no analysis. That holds for a word that spells its own leading or trailing - or = too (a truncated “go-”), since the morph is compared as written as well as with its joints taken off.',
    },
    'token.morphemeForm': {
      carried: 'changed',
      how: 'The form comes back trimmed of leading and trailing whitespace, and loses a leading or trailing - or =, which the import reads as an affix marker. Every morpheme, not only the first: the export writes the joint the chain calls for in front of a non-initial morpheme and the import takes one leading joint off what it reads, which cancel out, but a form that spells its own joint is written with no joint in front of it (so that a marker a person typed is not doubled on screen) and the import takes that very character off. A morph tier cannot tell the two apart.',
    },
    'token.morphemeFormEmpty': {
      carried: false,
      kind: 'inherent',
      why: 'An annotation is written only for a morpheme with a form, so a morpheme whose form was set empty has no annotation to come back from and its word comes back with one morpheme fewer.',
    },
    'token.morphemeFormAbsent': {
      carried: 'changed',
      how: 'The morpheme comes back with metadata.form set to its word’s text, which is what it showed, unless it is its word’s only morpheme and holds no value (token.singleStoredMorpheme).',
    },
    'token.morphemeZero': carried,
    'token.morphTypeOnMorpheme': {
      carried: false,
      kind: 'ruled',
      ruling: PARITY_RULING,
      wart: true,
      why: 'Only the joint is written, on the side of the bound form: with affix markers on, a proclitic is written “se=” and comes back as “se” with morphType proclitic, a morpheme written after = comes back with morphType enclitic, a prefix is written “me-” and a suffix “-s”, and no other morph type comes back. EAF could hold morph types on a tier of their own under Morph.',
    },
    'token.provenance': TOKEN_PROV_LOST,
    'token.wordsInOneRun': carried,
    'token.wordEdgePunctuation': carried,
    'token.sentenceExtraMetadata': NO_ANNOTATION_METADATA,
    'token.morphemeProvenance': TOKEN_PROV_LOST,
    'token.morphemeInPieces': {
      carried: false,
      kind: 'inherent',
      why: 'Each piece is an annotation of its own in its place, with the morpheme’s values under it, and an .eaf has nothing that says two of them are one morpheme, so each piece comes back a morpheme of its own.',
    },
    'token.equalsTyped': {
      carried: false,
      kind: 'ruled',
      ruling: PARITY_RULING,
      wart: true,
      why: 'The = joint is written in front of the morpheme, after a proclitic, and it comes back as morphType enclitic on it (token.morphTypeOnMorpheme), not as the record of a typed =.',
    },
    'token.procliticBeforeMorpheme': carried,
    'alignment.provenance': TOKEN_PROV_LOST,
    'alignment.severalInSentence': carried,
    'alignment.straddlesSentences': {
      carried: false,
      kind: 'ruled',
      why: 'A segment crossing a sentence boundary belongs to no sentence, so it is not written and the sentences it touched come back unaligned rather than borrowing its time.',
      ruling:
        'commit 55334458 and the src/export/elan.js header: an alignment straddling a sentence boundary is dropped and its sentences stay unaligned',
    },
    'alignment.mixedSpeakersInSentence': {
      carried: false,
      kind: 'ruled',
      ruling: PARITY_RULING,
      wart: true,
      why: 'A sentence’s tiers are filed under one speaker, so its segments come back with that one speaker as alignment.speaker describes: a segment with none gains the other’s name, and segments naming two speakers all come back with none. EAF could file each segment’s tier under its own PARTICIPANT beneath the sentence tier.',
    },
    'alignment.textAcrossLineBreak': {
      carried: 'changed',
      how: 'The segment comes back over the same stretch of text, which the rebuilt baseline normalizes as token.sentence describes (a line break or a run of spaces becomes one space).',
    },
    'alignment.times': {
      carried: 'changed',
      drops: true,
      how: 'timeBegin and timeEnd come back rounded to whole milliseconds (Math.round(t * 1000) / 1000). A segment is written only when it lies wholly inside one sentence and has a finite timeEnd no earlier than its timeBegin. A segment straddling a sentence boundary is dropped and those sentences come back unaligned (commit 55334458). A sentence whose time span overlaps an earlier sentence filed under the same speaker is written without a time, and its segments are dropped with it. A document with no timed sentence is written with placeholder times, 2 seconds per sentence, and a HEADER mark (plaid-igt:placeholderTimes). The import reads them as no times while every sentence still has one of those 2-second spans, no two the same, and every time slot is on one of their boundaries (arePlaceholderTimes, which shares placeholderSpan with the export), so it comes back unaligned. A file where a time was moved or a sentence added at other times in ELAN keeps them all. Plaid\u2019s import keeps one time range for each sentence, its own annotation\u2019s (the owner\u2019s ruling of 2026-12-20), so the segments written inside a sentence come back as one over its text, from the first to the last.',
    },
    'alignment.speaker': {
      carried: 'changed',
      drops: true,
      how: 'A speaker travels as the PARTICIPANT of a sentence’s tier set, so each segment comes back with its sentence’s speaker, trimmed: the one non-blank speaker named by the segments inside the sentence. A segment with no speaker in a sentence where another segment names one gains that name, and the segments of a sentence that name two different speakers all come back with none.',
    },
    'alignment.extraMetadata': NO_ANNOTATION_METADATA,
    'alignment.notSentenceExtent': {
      carried: 'changed',
      drops: true,
      how: 'A segment’s extent is re-derived against the rebuilt baseline as token.sentence describes. A sentence there covers the newline after its text and a segment does not, so a segment that covered its whole sentence no longer coincides with it, unless that sentence is the last in the document.',
    },
    'alignment.overlappingTimes': carried,

    // Annotations (spans)
    'span.sentenceValue': TRIMMED_VALUE,
    'span.wordValue': TRIMMED_VALUE,
    'span.morphemeValue': TRIMMED_VALUE,
    'span.multiToken': {
      carried: false,
      kind: 'inherent',
      why: 'A Symbolic_Association annotation has exactly one parent. A span over several tokens is written once on each of its tokens, and comes back as that many single-token annotations.',
    },
    'span.onForeignLayer': {
      carried: false,
      kind: 'foreign',
      why: 'A span layer with no IGT scope is not discovered by the export.',
    },
    'span.onAlignment': {
      carried: false,
      kind: 'ruled',
      ruling: PARITY_RULING,
      wart: true,
      why: 'The export writes no tier for an annotation on a time-aligned segment. EAF could hold one as a Symbolic_Association tier under Segment.',
    },
    'span.provHuman': carried,
    'span.provMachine': PROV_LOST,
    'span.provContributed': PROV_LOST,
    'span.provVerified': PROV_LOST,
    'span.provSource': NO_ANNOTATION_METADATA,
    'span.provProb': NO_ANNOTATION_METADATA,
    'span.provDetail': NO_ANNOTATION_METADATA,
    'span.extraMetadata': NO_ANNOTATION_METADATA,
    'span.offTagset': {
      carried: false,
      kind: 'ruled',
      why: 'The value itself comes back as it was — ANNOTATION_VALUE is a free string whose CVE_REF is optional, and ELAN keeps a value its CV no longer lists (manual 6.3, 1.9.2.11 and 2.6.8) — but with no tagset on the field (layers.fieldTagset) nothing makes it off-tagset.',
      ruling: TAGSET_RULING,
    },
    'span.delimitedValue': {
      carried: false,
      kind: 'ruled',
      why: 'The value comes back verbatim, but a tagset with delimiters is not written (project.tagsetDelimiters), so nothing splits it into tags.',
      ruling: TAGSET_RULING,
    },
    'span.markupChars': carried,
    'span.multilineValue': carried,
    'span.emptyValue': {
      carried: false,
      kind: 'ruled',
      why: 'An empty value is neither written nor read. Clearing an annotation deletes it, so an empty-string span is not something the app means to keep.',
      ruling:
        'plaid_igt_alpha_2026_08_rulings.md: clearing an annotation cell deletes the span, never store an empty value',
    },
    'span.valueWhitespace': TRIMMED_VALUE,

    // Vocabulary links
    'link.word': NO_LINK,
    'link.morpheme': NO_LINK,
    'link.mwe': NO_LINK,
    'link.mweDiscontinuous': NO_LINK,
    'link.mweAcrossSentences': NO_LINK,
    'link.onSentence': NO_LINK,
    'link.toSense': NO_LINK,
    'link.secondVocabulary': NO_LINK,
    'link.provHuman': NO_LINK,
    'link.provMachine': NO_LINK,
    'link.provContributed': NO_LINK,
    'link.provVerified': NO_LINK,
    'link.provSource': NO_LINK,
    'link.provProb': NO_LINK,
    'link.provDetail': NO_LINK,
    'link.onSegment': NO_LINK,
    'link.entryMorphType': NO_LINK,

    // Relations (plaid-ud)
    'relation.value': {
      carried: false,
      kind: 'foreign',
      why: 'plaid-ud’s relations have no tier in the export.',
    },

    // Comments
    'comment.document': COMMENTS_RULED,
    'comment.text': COMMENTS_RULED,
    'comment.sentence': COMMENTS_RULED,
    'comment.word': COMMENTS_RULED,
    'comment.morpheme': COMMENTS_RULED,
    'comment.segment': COMMENTS_RULED,
    'comment.annotation': COMMENTS_RULED,
    'comment.entry': COMMENTS_RULED,
    'comment.relation': {
      carried: false,
      kind: 'foreign',
      why: 'A comment on a plaid-ud relation, which has no tier in the export. Comments go into no interchange format in any case.',
    },
    'comment.orphaned': COMMENTS_RULED,
    'comment.edited': COMMENTS_RULED,
    'comment.anchorLabel': COMMENTS_RULED,
    'comment.secondAuthor': COMMENTS_RULED,
    'comment.markdown': COMMENTS_RULED,

    // Guidelines
    'guideline.present': GUIDELINES_RULED,
    'guideline.pinned': GUIDELINES_RULED,
    'guideline.emptyBody': GUIDELINES_RULED,
    'guideline.duplicateTitle': GUIDELINES_RULED,

    // Project files
    'files.present': FILES,
  },
};
