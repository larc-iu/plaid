// The FLEx export target writes one .flextext for the texts and one .lift (with its
// .lift-ranges) for the lexicon. It is judged here as run with a preset that maps every
// field and keeps the lexicon and citation forms on. The export is judged one way, by
// what FLEx reads: Plaid reads a .flextext back too (import/flex/flextextParser.js), but
// without its lexicon, and no round trip runs through it. So "carried" means the files
// hold the information where FLEx reads it back from, which a later check confirms by
// parsing them and validating against FlexInterlinear.xsd and the LIFT schema.

import { FILES, PARITY_RULING } from '../entries.js';

const TAGSET_RULING =
  'user, 2026-09-17: tagsets go to FLEx as lists where they can reasonably be seen as FLEx lists, and not where that takes a lot of coercion';

// Unreviewed work goes to FLEx as a guess. guessByStatisticalAnalysis names a
// guess a program made, which is what machine provenance records. A
// contributor's unreviewed work was made by a person and derived from nothing
// anyone approved, so guessByHumanApproved would misstate it, and the plain
// "guess" is the value that fits. FLEx's importer treats every value other
// than humanApproved the same way.
const GUESS_RULING =
  'user, 2026-09-17: unreviewed analyses go to FLEx as guesses, accepting that FLEx does not link their morphs to the lexicon';

const UNDECLARED_RULING =
  'user, 2026-09-17: metadata no field declares is exported by no format except the native archive';

const COMMENTS_RULED = {
  carried: false,
  kind: 'ruled',
  why: 'Comments stay in Plaid and go into no interchange format. The note and comment slots FLEx has are already bound to annotation fields and document metadata.',
  ruling:
    'plaid_comments.md, 2026-08-31, reaffirmed in eline_alpha_feedback_2026_09_09.md, 2026-09-10',
};

const GUIDELINES_RULED = {
  carried: false,
  kind: 'ruled',
  why: 'Guidelines ride the native archive only.',
  ruling: 'plaid_guidelines.md, 2026-09-15',
};

const NO_LIST_MODE = {
  carried: false,
  kind: 'inherent',
  why: 'A LIFT range carries no open or closed setting (FLEx neither writes nor reads one for a list in LIFT), and FLEx adds any value an import brings to the list.',
};

const PLAID_SETTING = {
  carried: false,
  kind: 'inherent',
  why: 'A Plaid application setting. Neither file has a place for it.',
};

export default {
  id: 'flex',
  name: 'FLEx (.flextext and LIFT)',
  check: 'export',
  stamps: { projectConfig: [], documentMetadata: [], tokenMetadata: [], itemMetadata: [] },
  features: {
    // Project configuration
    'project.documentMetadataFields': {
      carried: false,
      kind: 'inherent',
      why: 'FLEx has a fixed set of text information fields, and neither file declares a list of them. The values are document.metadataConfigured.',
    },
    'project.documentMetadataTagset': {
      carried: false,
      kind: 'inherent',
      why: "FLEx keeps genres in a list, but a .flextext in FLEx 9.0 has no genre item and FLEx's LIFT range import skips the genres range, so no list for a text metadata field reaches FLEx.",
    },
    'project.documentMetadataInList': {
      carried: false,
      kind: 'ruled',
      ruling: PARITY_RULING,
      wart: true,
      why: 'A .flextext holds texts, not how an app lists them. The import shows no field in the document list.',
    },
    'project.tagset': {
      carried: 'changed',
      how: "A tagset that governs a word field mapped to pos, or a morpheme field mapped to msa, and splits no value into tags goes into the grammatical-info range of .lift-ranges: one <range-element id> per value, with <label> and <abbrev> in the field's writing system. That range is FLEx's part-of-speech list, which FLEx matches pos and msa items against. It travels with the lexicon, since .lift-ranges sits beside the .lift. No other project tagset is written: a gloss tagset would need its composite values broken into FLEx inflection features, and FLEx reads no list for a sentence field or text metadata.",
      ruling: TAGSET_RULING,
    },
    'project.tagsetModeSuggest': NO_LIST_MODE,
    'project.tagsetModeClosed': NO_LIST_MODE,
    'project.tagsetModeMixed': NO_LIST_MODE,
    'project.tagsetDelimiters': {
      carried: false,
      kind: 'ruled',
      why: 'A FLEx list item is one whole value. Carrying a delimited tagset would mean breaking every value into its tags and dropping the delimiters, so it is not written.',
      ruling: TAGSET_RULING,
    },
    'project.tagsetValueDescription': {
      carried: 'changed',
      how: "Written as <range-element><description><form lang><text> for a tagset that goes out as a FLEx list, which FLEx reads into the list item's description. A description in a tagset that is not written goes nowhere.",
      ruling: TAGSET_RULING,
    },
    'project.tagsetOrdered': {
      carried: 'changed',
      how: "A tagset that goes out as a list writes its <range-element>s in its own order, which FLEx keeps as the order of the list's items. Whether FLEx shows a list sorted is a setting of its own that LIFT does not carry.",
      ruling: TAGSET_RULING,
    },
    'project.languageObject': {
      carried: 'changed',
      drops: true,
      how: 'Only the writing-system tag travels. The preset takes it when made (the tag, else the ISO code, else a tag made from the name) and writes it as the lang of every vernacular <item type="txt">, <item type="punct"> and LIFT form, and as <languages><language vernacular="true">. The name, Glottocode and ISO code are not written.',
    },
    'project.languageMeta': {
      carried: 'changed',
      drops: true,
      how: 'Only the writing-system tag travels. The preset takes it when made and writes it as the lang of every gloss, translation, LIFT gloss and definition that records no language of its own, and as a <languages><language>. The name, Glottocode and ISO code are not written.',
    },
    'project.languageCoordinates': {
      carried: false,
      kind: 'inherent',
      why: 'Neither format has a place for a location.',
    },
    'project.speakers': {
      carried: false,
      kind: 'inherent',
      why: 'Neither format keeps a list of speakers. A speaker in use rides on its phrase (alignment.speaker).',
    },
    'project.serviceDefaults': PLAID_SETTING,
    'project.autoAnalysis': PLAID_SETTING,
    'project.trainedModelFields': PLAID_SETTING,
    'project.trainedModelSplit': PLAID_SETTING,
    'project.compose': {
      carried: false,
      kind: 'inherent',
      why: 'Plaid input settings. FLEx keeps keyboards on its writing systems, and neither file carries them.',
    },
    'project.exportPresets': {
      carried: false,
      kind: 'inherent',
      why: 'The preset shapes the files and is not written into them.',
    },
    'project.reviewedMembers': {
      carried: false,
      kind: 'inherent',
      why: 'Names Plaid users. Neither format has a place for whose work is reviewed.',
    },
    'project.plaidSettings': PLAID_SETTING,
    'project.researchOptIn': PLAID_SETTING,
    'project.foreignConfig': {
      carried: false,
      kind: 'foreign',
      why: 'Project config another app keeps.',
    },

    // Layers
    'layers.orthography': {
      carried: 'changed',
      how: 'An orthography becomes an extra vernacular writing system: a <languages><language vernacular="true"> and a second <word><item type="txt"> in the tag the preset gives it (by default made from the orthography name). The orthography name is not written.',
    },
    'layers.ignoredTokensPunctuation': {
      carried: false,
      kind: 'inherent',
      why: 'A .flextext declares no tokenization rule. FLEx decides punctuation from its writing-system definitions. What the rule decides for each token is token.ignoredWord.',
    },
    'layers.ignoredTokensLetterLike': {
      carried: false,
      kind: 'inherent',
      why: 'A .flextext declares no word-forming characters. FLEx keeps those on its writing systems, which the export does not write.',
    },
    'layers.ignoredTokensBlacklist': {
      carried: false,
      kind: 'inherent',
      why: 'A .flextext declares no tokenization rule.',
    },
    'layers.tokenizeNewTextOff': {
      carried: false,
      kind: 'inherent',
      why: 'A setting on the word layer. A .flextext has no place for it, and the import leaves it on.',
    },
    'layers.morphemesHidden': {
      carried: false,
      kind: 'inherent',
      why: 'A setting on the morpheme layer. A .flextext has no place for it, and the import leaves morphemes shown.',
    },
    'layers.fieldSentence': {
      carried: 'changed',
      how: 'Each sentence field goes out as the phrase <item type="gls">, <item type="lit"> or <item type="note"> the preset maps it to (by default lit for a name with "literal", gls for one with "translation" or "gloss", note otherwise). The field name is not written, only the item type and its writing system. Two translation fields, or two literal translation fields, that record no language are both written in the analysis writing system, and the import keeps the first of them and counts the second as not read.',
    },
    'layers.fieldWord': {
      carried: 'changed',
      how: 'Each word field goes out as the <word><item type="gls"> or <item type="pos"> the preset maps it to. The field name is not written, only the item type and its writing system.',
    },
    'layers.fieldMorpheme': {
      carried: 'changed',
      how: 'Each morpheme field goes out as the <morph><item type="gls"> or <item type="msa"> the preset maps it to. The field name is not written, only the item type and its writing system.',
    },
    'layers.fieldSameNameTwoScopes': {
      carried: true,
      where:
        'flextext <word><item type="gls"> and <morph><item type="gls">, told apart by the element that holds them',
    },
    'layers.fieldOrder': {
      carried: false,
      kind: 'inherent',
      why: 'FLEx orders interlinear lines by its own view configuration and does not read the order of <item> elements as one.',
    },
    'layers.fieldLang': {
      carried: true,
      where:
        "flextext lang attribute on each of the field's <item> elements, declared in <languages><language lang>",
    },
    'layers.fieldLexiconField': {
      carried: 'changed',
      how: 'Not written, since a .flextext item and a LIFT field name no pairing. The import gives each gloss field the lexicon key its language’s gloss is imported under, each POS field pos, and every other field none.',
    },
    'layers.fieldSentenceRole': {
      carried: 'changed',
      how: 'The export writes the sentence field holding the translation as a phrase <item type="gls">, the literal translation as lit, and every other sentence field as note. The import gives each sentence field the role of the item it holds, so a field with no role comes back holding a note.',
    },
    'layers.fieldTranslationLanguage': {
      carried: false,
      kind: 'ruled',
      ruling: PARITY_RULING,
      wart: true,
      why: 'The lang attribute of a phrase <item type="gls"> is the field’s writing system (layers.fieldLang), and nothing else in a .flextext records a language confirmed for a translation. The import confirms no language on any field.',
    },
    'layers.fieldInList': {
      carried: false,
      kind: 'ruled',
      ruling: PARITY_RULING,
      wart: true,
      why: 'A .flextext holds texts, not how an app lists them. The import puts no field in the document list.',
    },
    'layers.fieldTagset': {
      carried: 'changed',
      how: "FLEx itself ties a word field mapped to pos, or a morpheme field mapped to msa, to its part-of-speech list, and the field's tagset fills that list (project.tagset). A tagset on any other annotation field is not written, since a .flextext item names no list.",
      ruling: TAGSET_RULING,
    },
    'layers.splitOnSpace': {
      carried: 'changed',
      how: "Not written. The import's setup gives the word layer splitOnSpace, as setup gives every new project.",
    },
    'layers.foreignTokenLayer': {
      carried: false,
      kind: 'foreign',
      why: 'A token layer plaid-ud keeps.',
    },
    'layers.unscopedSpanLayer': {
      carried: false,
      kind: 'foreign',
      why: 'A span layer another app keeps.',
    },
    'layers.relationLayer': {
      carried: false,
      kind: 'foreign',
      why: 'plaid-ud dependencies.',
    },
    'layers.fieldEmpty': {
      carried: false,
      kind: 'inherent',
      why: 'A .flextext declares no fields, only values, so a field nobody filled writes no item. At most its writing system appears in <languages>.',
    },

    // Vocabularies: their schema
    'vocab.linked': {
      carried: 'changed',
      how: 'Its entries are written to the one .lift file. The vocabulary name is not written.',
    },
    'vocab.second': {
      carried: 'changed',
      how: 'Its entries go into the same .lift file as the first vocabulary, and nothing records which vocabulary an entry came from. FLEx has one lexicon per project.',
    },
    'vocab.customField': {
      carried: true,
      where:
        'lift <sense><field type="<name>"> declared in <header><fields><field tag="<name>">, or the <note> or <field> FLEx itself uses for a name that is one of its built-ins (Source, Comment, ScientificName and the like)',
    },
    'vocab.fieldNotInline': {
      carried: false,
      kind: 'inherent',
      why: 'A display setting. LIFT has no place for where a field is shown.',
    },
    'vocab.fieldTagset': {
      carried: 'changed',
      how: 'FLEx keeps part of speech and sense status as lists of its own, so a tagset on pos fills the grammatical-info range, and one on status fills the status range, with each entry\'s value as <sense><trait name="status" value>. On any other field, a closed tagset that splits no value into tags makes the field a FLEx custom list field: a <header><fields><field tag> whose qaa-x-spec form names Class LexSense (LexEntry for a headword-only field), Type ReferenceAtomic, DstCls CmPossibility and range <tagset name>, each value as <trait name="<field>" value>, and the list as <range id="<tagset name>" guid> in .lift-ranges. A field whose tagset is suggest or mixed stays a text <field> and its tagset is not written: its values are free text, and a list field would make every one of them a list item.',
      ruling: TAGSET_RULING,
    },
    'vocab.fieldRole': {
      carried: 'changed',
      how: 'Not written as such. The LIFT export writes each gloss, definition and part-of-speech field by its role, and the import gives the gloss, definition and part-of-speech fields it makes those roles. A status field comes back with none.',
    },
    'vocab.fieldLang': {
      carried: true,
      where: "lift lang attribute of the field's <gloss>, <definition><form> or <field><form>",
    },
    'vocab.fieldMultilingual': {
      carried: true,
      where:
        'lift one <gloss lang>, <definition><form lang> or <field type="<base name>"><form lang> per writing system',
    },
    'vocab.fieldItemRef': {
      carried: true,
      where:
        'lift <relation type="<field name>" ref>, listed in the lexical-relation range of .lift-ranges',
    },
    'vocab.fieldItemRefMany': {
      carried: true,
      where:
        'lift one <relation type="<field name>" ref> per target, listed in the lexical-relation range of .lift-ranges',
    },
    'vocab.fieldEntryScope': {
      carried: true,
      where:
        'lift the <entry> element rather than a <sense>: <entry><relation> for a reference field, <entry><field> for a text field',
    },
    'vocab.customTagset': {
      carried: 'changed',
      how: 'A tagset on pos or status fills the FLEx list for that field. Any other tagset goes out as a custom list, a <range id="<tagset name>" guid> of <range-element>s in .lift-ranges behind a custom list field (vocab.fieldTagset), when it is closed and splits no value into tags. A suggest or mixed tagset on another field is not written.',
      ruling: TAGSET_RULING,
    },
    'vocab.foreignConfig': {
      carried: false,
      kind: 'foreign',
      why: 'plaid-dict keeps its publication record there.',
    },
    'vocab.duplicateName': {
      carried: 'changed',
      how: 'Both vocabularies write their entries into the one .lift file, and neither name is written, so nothing shows that two shared a name.',
    },
    'vocab.fieldAliasName': {
      carried: true,
      where:
        'lift <sense><field type="<name>"> under the field\'s own name (Translation, Type, Number), declared in <header><fields>',
    },

    // Vocabularies: entries
    'item.gloss': { carried: true, where: 'lift <sense><gloss lang>' },
    'item.pos': {
      carried: true,
      where:
        'lift <sense><grammatical-info value>, listed in the grammatical-info range of .lift-ranges',
    },
    'item.morphType': { carried: true, where: 'lift <entry><trait name="morph-type" value>' },
    'item.definition': { carried: true, where: 'lift <sense><definition><form lang>' },
    'item.status': {
      carried: true,
      where:
        'lift <sense><trait name="status" value>, the value listed in the status range of .lift-ranges',
      ruling: TAGSET_RULING,
    },
    'item.lexemeForm': {
      carried: true,
      where:
        'lift <entry><lexical-unit>, with the entry form in <entry><citation> when the two differ',
    },
    'item.customFieldValue': {
      carried: true,
      where:
        'lift <sense><field type="<name>"><form lang>, or the <note> or <field> FLEx uses for one of its built-in names',
    },
    'item.multilingualValue': {
      carried: true,
      where:
        'lift <gloss lang>, <definition><form lang> or <field><form lang>, in the writing system the field records',
    },
    'item.roleTwiceInOneLanguage': {
      carried: false,
      kind: 'inherent',
      why: 'A LIFT sense holds one grammatical-info, and one gloss and one definition form per writing system. The export writes the first value of each in the vocabulary’s field order (the part of speech by the entry’s own key order), and a second gloss-role or definition-role field in the same writing system, two such fields recording none (both take the preset’s analysis tag), or a second part-of-speech field is not written. None of the real FLEx backups or prod vocabularies checked holds one (REV-CLDFFIX F6).',
    },
    'item.itemRefValue': {
      carried: true,
      where:
        'lift <relation type="<field name>" ref="<target entry or sense id>">, on the <entry> for a headword-only field and on the <sense> otherwise',
    },
    'item.itemRefManyValue': {
      carried: true,
      where: 'lift one <relation type="<field name>" ref> per target',
    },
    'item.sense': { carried: true, where: "lift <sense> inside its headword's <entry>" },
    'item.subsense': { carried: true, where: 'lift <subsense> inside its parent <sense>' },
    'item.senseOrder': {
      carried: true,
      where: 'lift document order of the <sense> and <subsense> elements',
    },
    'item.homonyms': {
      carried: true,
      where: 'lift two <entry> elements with the same <lexical-unit>, in server order',
    },
    'item.homographNumber': {
      carried: 'changed',
      how: 'lift <entry order> is the number the app shows: every headword spelled like another gets its place in that group, a stored number only ordering the group, and a headword spelled like no other gets none. A FLEx project that left same-form entries unnumbered (FieldWorks groups by form and morph type) comes back numbered. flextext <morph><item type="hn"> is numbered the way FieldWorks numbers it, among the entries with the same decorated citation form (morph-type class and citation form), which is what its import narrows a cf match by.',
    },
    'item.exampleCorpus': {
      carried: 'changed',
      how: "The reference becomes text: <sense><example> holds the sentence's baseline in <form> and its translation in <translation><form>. Which document and token it pointed at is not written, and a reference that no longer resolves is left out with a warning.",
    },
    'item.exampleText': {
      carried: true,
      where: 'lift <sense><example><form> and <sense><example><translation><form>',
    },
    'item.flexIdentity': {
      carried: true,
      where: 'lift <entry guid> for flexEntry and <sense id> for flexSense',
    },
    'item.provenance': {
      carried: false,
      kind: 'ruled',
      why: 'Entry provenance is metadata no field declares, which no format carries but the native archive.',
      ruling: UNDECLARED_RULING,
    },
    'item.zeroMorph': { carried: true, where: 'lift <lexical-unit><form><text> holding ∅' },
    'item.unlinked': {
      carried: true,
      where: 'lift <entry>, since the whole lexicon is written whatever the texts link to',
    },
    'item.extraMetadata': {
      carried: false,
      kind: 'ruled',
      why: 'Metadata no field declares goes into no format but the native archive.',
      ruling: UNDECLARED_RULING,
    },
    'item.markupChars': {
      carried: true,
      where:
        'lift <text> content and attribute values, XML-escaped, with a tab or line break in an attribute (such as <grammatical-info value>) written as a character reference so a parser keeps it',
    },
    'item.surroundingWhitespace': {
      carried: true,
      where: 'lift <text> content and attribute values, spaces as stored',
    },
    'item.offTagset': {
      carried: 'changed',
      how: 'The value goes out as it stands, and FLEx adds it to the list as a new item on import (a new category for pos), so in FLEx it is no longer outside the list.',
      ruling: TAGSET_RULING,
    },
    'item.containerHeadword': {
      carried: true,
      where:
        'lift the <entry> itself, with no <sense> of its own: its senses are its <sense> children and its own fields sit on the <entry>',
    },
    'item.exampleStale': {
      carried: false,
      kind: 'inherent',
      why: 'An example goes out as the text of the sentence it points into, and a token that no longer exists has none. The export leaves it out and warns.',
    },

    // Documents
    'document.metadataConfigured': {
      carried: 'changed',
      how: 'Title, Abbreviation, Source and Description go out as the text\'s <item type="title">, <item type="title-abbreviation">, <item type="source"> and <item type="comment">, in the writing system a tag in the name gives. Every other field becomes a "Name: value" line in the one comment item for the analysis writing system, the lines joined by " | ".',
    },
    'document.metadataUnconfigured': {
      carried: false,
      kind: 'ruled',
      why: 'A value under a name no field is switched on for goes into no format but the native archive.',
      ruling: UNDECLARED_RULING,
    },
    'document.textDirection': {
      carried: false,
      kind: 'inherent',
      why: 'FLEx keeps direction on the writing system, and a .flextext has no attribute for it.',
    },
    'document.speechDetection': {
      carried: false,
      kind: 'ruled',
      why: 'Detected cuts are proposals and never reach an export.',
      ruling: 'plaid_igt_speech_detection.md, amended 2026-09-09',
    },
    'document.media': {
      carried: false,
      kind: 'ruled',
      ruling: PARITY_RULING,
      wart: true,
      why: 'The recording is not in the archive. A document with a timed phrase gets <media-files><media location>, whose location is the document name because the server URL names no file. The ELAN and CLDF exports bundle the recording beside their files.',
    },
    'document.noText': {
      carried: true,
      where: 'flextext <interlinear-text> with its title and an empty <paragraphs>',
    },
    'document.untokenized': {
      carried: 'changed',
      how: 'Each sentence is a <phrase> whose whole text, trimmed, is one <word><item type="punct">, since no word covers any of it.',
    },
    'document.sameFileName': {
      carried: true,
      where:
        'flextext one <interlinear-text> each, in the one file, each with its own <item type="title">',
    },
    'document.nameSpecialChars': {
      carried: true,
      where: 'flextext <interlinear-text><item type="title">, XML-escaped',
    },
    'document.metadataLang': {
      carried: 'changed',
      how: 'The writing system in the name becomes the lang of the item. Title, Abbreviation, Source and Description go out as their own text items in it. Any other field becomes a "Name: value" line in the comment item for that writing system.',
    },
    'document.partlyAligned': {
      carried: true,
      where:
        'flextext begin-time-offset and end-time-offset on the aligned phrases only, the others without',
    },
    'document.differentFilledFields': {
      carried: true,
      where:
        'flextext each <interlinear-text> holding items only for the fields with values in that document',
    },

    // What the text is made of
    'text.astral': { carried: true, where: 'flextext <word><item type="txt">, UTF-8' },
    'text.combining': { carried: true, where: 'flextext <word><item type="txt">' },
    'text.rtlScript': { carried: true, where: 'flextext <word><item type="txt">' },
    'text.multiline': {
      carried: 'changed',
      how: 'A line break that closes a sentence starts a new <paragraph>. A line break inside a sentence is not written: a FLEx paragraph holds no line break and a segment cannot cross one.',
    },
    'text.blankLine': {
      carried: true,
      where: 'flextext an empty <paragraph><phrases></phrases></paragraph> for each blank line',
    },
    'text.markupChars': {
      carried: 'changed',
      how: '< & " and , are written XML-escaped in <item type="txt"> or <item type="punct">. A tab is spacing, and a .flextext records no spacing: FLEx joins the words with spaces of its own.',
    },
    'text.zeroMorph': { carried: true, where: 'flextext <word><item type="txt">' },

    // Tokens
    'token.sentence': { carried: true, where: 'flextext <phrase>' },
    'sentence.link': {
      carried: false,
      kind: 'inherent',
      why: 'A .flextext phrase has no link to another phrase.',
    },
    'token.word': { carried: true, where: 'flextext <word><item type="txt">' },
    'token.ignoredWord': {
      carried: true,
      where: 'flextext <word><item type="punct">, its morphemes and values not written (ruling 29)',
    },
    'token.untokenizedText': {
      carried: 'changed',
      how: 'In a sentence that has words, a run of text with whitespace or the phrase’s edge on both sides that holds a character other than punctuation, symbols and format characters is written as a <word><item type="txt"> with no morphemes, its leading and trailing punctuation outside it, and reads back as a word nobody analyzed. The rest of the text between words, including a run that touches a word, is one <word><item type="punct"> per stretch, trimmed, which the reader joins to its neighbours by FLEx’s spacing rule. In a sentence with no words the whole text is one punctuation item (document.untokenized). A run of whitespace alone is not written.',
    },
    'token.orthographyValue': {
      carried: true,
      where: 'flextext a second <word><item type="txt"> in the orthography\'s tag',
    },
    'token.orthographyUnconfigured': {
      carried: false,
      kind: 'ruled',
      why: 'A spelling under an orthography that is not configured goes into no format but the native archive.',
      ruling: UNDECLARED_RULING,
    },
    'token.wordExtraMetadata': {
      carried: false,
      kind: 'inherent',
      why: 'A .flextext word holds items, morphemes and a guid, nothing else.',
    },
    'token.wordTime': {
      carried: false,
      kind: 'inherent',
      why: 'A .flextext word holds items, morphemes and a guid, and no time. FLEx times whole phrases.',
    },
    'token.wordTimeUnusable': {
      carried: false,
      kind: 'inherent',
      why: 'A .flextext word holds items, morphemes and a guid, and no time. FLEx times whole phrases.',
    },
    'token.wordTimeProvenance': {
      carried: false,
      kind: 'inherent',
      why: 'A .flextext word holds items, morphemes and a guid, and no time. FLEx times whole phrases.',
    },
    'token.segmentedWord': {
      carried: true,
      where: 'flextext <word><morphemes> with one <morph> per morpheme, in order',
    },
    'token.singleStoredMorpheme': {
      carried: true,
      where: 'flextext <word><morphemes> with one <morph>',
    },
    'token.unanalyzedWord': {
      carried: 'changed',
      how: 'Written as <morphemes> holding one <morph> whose txt is the word, the morpheme the app shows. FLEx reads that as an analysis of the word into one morph.',
    },
    'token.morphemeForm': {
      carried: 'changed',
      how: 'Written as <morph><item type="txt"> with the affix markers of its morph type added ("-ar" for a suffix, "ka-" for a prefix, "=ni" for an enclitic), which is how FLEx spells a morph and matches it.',
    },
    'token.morphemeFormEmpty': {
      carried: 'changed',
      how: 'A <morph> with no <item type="txt">.',
    },
    'token.morphemeFormAbsent': {
      carried: 'changed',
      how: 'The <morph><item type="txt"> is the word\'s text with the affix markers of its morph type, so it reads the same as a form typed equal to the word.',
    },
    'token.morphemeZero': {
      carried: 'changed',
      how: 'Written as <morph><item type="txt"> holding ∅ with the affix markers of its morph type ("-∅" for a suffix). FLEx stores the zero morph as the same character.',
    },
    'token.morphTypeOnMorpheme': { carried: true, where: 'flextext <morph type>' },
    'token.provenance': {
      carried: false,
      kind: 'inherent',
      why: 'FLEx records no origin for a segment or a word. Its analysisStatus concerns analyses, not tokenization.',
    },
    'token.wordsInOneRun': {
      carried: 'changed',
      how: 'Written as two <word> elements. A .flextext records no spacing, and FLEx puts a space between words when it rebuilds the text, so "mediodía" reads back as "medio día".',
    },
    'token.wordEdgePunctuation': {
      carried: true,
      where: 'flextext <word><item type="txt"> holding the punctuation as part of the word',
    },
    'token.sentenceExtraMetadata': {
      carried: false,
      kind: 'inherent',
      why: 'A .flextext phrase holds items, words, times, a speaker and a media reference, nothing else.',
    },
    'token.morphemeProvenance': {
      carried: 'changed',
      how: 'A morpheme a machine made and nobody confirmed marks its word\'s <morphemes analysisStatus="guessByStatisticalAnalysis">, one a contributor made and nobody reviewed marks it analysisStatus="guess", and a confirmed one leaves no mark. FLEx imports no morph breakdown from a word marked as a guess. Plaid\'s own .flextext import reads a guess back as a machine\'s unconfirmed work named by its status, so a contributor\'s work comes back as machine work from flex-import:guess (PROVAUDIT B7).',
      ruling: GUESS_RULING,
    },
    'token.procliticBeforeMorpheme': {
      carried: true,
      where:
        'flextext <morph type="proclitic"> whose txt ends in "=", followed by the next <morph> of the word',
    },
    'token.morphemeInPieces': {
      carried: 'changed',
      drops: true,
      how: 'One <morph> a piece in its place, as FLEx writes a circumfix: the first typed prefix, the last suffix, any between them infix, each with the morpheme’s gloss and its entry’s citation form. Plaid’s own .flextext import joins them again where the entry is a circumfix, whose form is written with "..." between its pieces. The pieces of any other morpheme, or with citation forms left out, come back as morphemes of their own.',
    },
    'token.equalsTyped': {
      carried: 'changed',
      how: 'Written as "=" in front of the morph\'s txt, as FLEx writes an enclitic, so FLEx reads the morph as an enclitic. Before a morph typed as no clitic (a stem, a suffix) the "=" is not written, since FLEx cannot say it, and the morph keeps its own type and markers (REV-CLITIC CL-14, under the round-trip parity ruling).',
    },
    'alignment.provenance': {
      carried: false,
      kind: 'inherent',
      why: 'A .flextext phrase records no origin for its times.',
    },
    'alignment.severalInSentence': {
      carried: 'changed',
      drops: true,
      how: "FLEx times whole phrases. The phrase runs from the first segment's start to the last segment's end, and the boundaries between the segments are not written.",
    },
    'alignment.straddlesSentences': {
      carried: 'changed',
      drops: true,
      how: 'A sentence wholly inside the segment takes its times and speaker. A sentence the segment only partly covers takes nothing from it, since a phrase has one time span.',
    },
    'alignment.mixedSpeakersInSentence': {
      carried: false,
      kind: 'inherent',
      why: 'A phrase has one speaker attribute, so segments in one sentence that disagree about the speaker cannot all be written.',
    },
    'alignment.textAcrossLineBreak': {
      carried: 'changed',
      how: 'The words of the segment are written and its spacing is not. A run of spaces reads back as one space, and a line break becomes a paragraph break only where it closes a sentence.',
    },
    'alignment.times': {
      carried: true,
      where:
        'flextext <phrase begin-time-offset end-time-offset> in milliseconds, with media-file when the document has a recording',
    },
    'alignment.speaker': { carried: true, where: 'flextext <phrase speaker>' },
    'alignment.extraMetadata': {
      carried: false,
      kind: 'inherent',
      why: 'A phrase carries times, a speaker and a media reference, nothing else.',
    },
    'alignment.notSentenceExtent': {
      carried: 'changed',
      drops: true,
      how: "FLEx times whole phrases. A segment that contains a sentence gives that phrase its times and speaker, so a segment over several sentences gives each of them the same ones. Segments inside a sentence give the phrase the span from the first one's start to the last one's end. A segment that only partly covers a sentence gives it nothing.",
    },
    'alignment.overlappingTimes': {
      carried: true,
      where:
        "flextext each phrase's own begin-time-offset and end-time-offset, which may overlap another phrase's",
    },

    // Annotations (spans)
    'span.sentenceValue': {
      carried: true,
      where: 'flextext <phrase><item type="gls|lit|note"> after <words>',
    },
    'span.wordValue': { carried: true, where: 'flextext <word><item type="gls|pos">' },
    'span.morphemeValue': { carried: true, where: 'flextext <morph><item type="gls|msa">' },
    'span.multiToken': {
      carried: 'changed',
      how: 'The value is written on every token it covers, once each. Nothing records that it was one annotation.',
    },
    'span.onForeignLayer': {
      carried: false,
      kind: 'foreign',
      why: 'An annotation in another app’s span layer.',
    },
    'span.onAlignment': {
      carried: false,
      kind: 'inherent',
      why: 'FLEx has no time-aligned segment apart from the phrase.',
    },
    'span.provHuman': {
      carried: true,
      where:
        'flextext no analysisStatus on <morphemes> or <item>, which FLEx reads as humanApproved, as long as nothing else in the same word is unreviewed',
    },
    'span.provMachine': {
      carried: 'changed',
      how: 'An annotation a machine made and nobody confirmed is marked analysisStatus="guessByStatisticalAnalysis": on its word\'s <morphemes> for a morpheme annotation, and on the <word><item type="gls"> or <item type="pos"> itself for a word annotation. A sentence annotation carries no status, since FLEx reads none on a phrase. A word holding both machine and contributed work takes the machine value. FLEx imports no morph breakdown, word gloss or category from a word marked as a guess.',
      ruling: GUESS_RULING,
    },
    'span.provContributed': {
      carried: 'changed',
      how: 'An annotation a contributor made and nobody reviewed is marked analysisStatus="guess": on its word\'s <morphemes> for a morpheme annotation, and on the <word><item type="gls"> or <item type="pos"> itself for a word annotation. A sentence annotation carries no status, since FLEx reads none on a phrase. FLEx imports no morph breakdown, word gloss or category from a word marked as a guess. Plaid\'s own .flextext import reads a guess back as a machine\'s unconfirmed work named by its status, so a contributor\'s work comes back as machine work from flex-import:guess (PROVAUDIT B7).',
      ruling: GUESS_RULING,
    },
    'span.provVerified': {
      carried: 'changed',
      how: 'No mark is written, so FLEx reads it as humanApproved, the same as human work. That it began as a proposal is not written.',
    },
    'span.provSource': {
      carried: false,
      kind: 'inherent',
      why: 'A .flextext names no producer for an analysis.',
    },
    'span.provProb': {
      carried: false,
      kind: 'inherent',
      why: 'A .flextext has no place for a probability.',
    },
    'span.provDetail': {
      carried: false,
      kind: 'inherent',
      why: 'A .flextext has no place for prediction detail.',
    },
    'span.extraMetadata': {
      carried: false,
      kind: 'inherent',
      why: 'A .flextext item holds a value, a type, a lang and an analysisStatus, nothing else.',
    },
    'span.offTagset': {
      carried: 'changed',
      how: 'The value is written as it stands. For a word pos item FLEx creates a category when none matches, so in FLEx the value is no longer outside the list. A value in any other field has no list in FLEx to be outside of.',
      ruling: TAGSET_RULING,
    },
    'span.delimitedValue': {
      carried: true,
      where: "the field's flextext <item>, the value as stored",
    },
    'span.markupChars': { carried: true, where: "the field's flextext <item>, XML-escaped" },
    'span.multilineValue': {
      carried: true,
      where: "the field's flextext <item>, line breaks kept in the element text",
    },
    'span.emptyValue': {
      carried: false,
      kind: 'inherent',
      why: 'FLEx makes no difference between an empty value and none. The export leaves the item out.',
    },
    'span.valueWhitespace': {
      carried: true,
      where: "the field's flextext <item>, whitespace as stored",
    },

    // Vocabulary links
    'link.word': {
      carried: false,
      kind: 'ruled',
      ruling: PARITY_RULING,
      wart: true,
      why: 'The one morph written for a word with no morpheme of its own is the derived one, which carries no link, so no cf names the entry. FLEx links a whole word through a one-morph analysis whose cf does.',
    },
    'link.morpheme': {
      carried: true,
      where:
        'flextext <morph><item type="cf"> (the entry\'s lexeme form with its affix markers) and <morph><item type="hn">',
    },
    'link.mwe': {
      carried: false,
      kind: 'ruled',
      ruling: PARITY_RULING,
      wart: true,
      why: 'FlexInterlinear.xsd has <word type="phrase">, one word unit over adjacent words, and the export does not write it. It would replace the member words and their own analyses with one.',
    },
    'link.mweDiscontinuous': {
      carried: false,
      kind: 'inherent',
      why: 'A phrase in a FLEx text is contiguous.',
    },
    'link.mweAcrossSentences': {
      carried: false,
      kind: 'inherent',
      why: 'A phrase in a FLEx text cannot cross a segment boundary.',
    },
    'link.onSentence': {
      carried: false,
      kind: 'inherent',
      why: 'FLEx links lexical entries to morphs only.',
    },
    'link.toSense': {
      carried: 'changed',
      how: 'The morph\'s cf and hn name the headword, and FLEx picks the sense whose gloss matches the morph\'s <item type="gls">. Nothing in the file names the sense itself.',
    },
    'link.secondVocabulary': {
      carried: 'changed',
      how: 'cf names the entry by form in the one merged lexicon. Which vocabulary it belongs to is not written.',
    },
    'link.provHuman': {
      carried: true,
      where:
        'flextext cf on a morph whose <morphemes> has no analysisStatus, which FLEx reads as humanApproved and links',
    },
    'link.provMachine': {
      carried: 'changed',
      drops: true,
      how: 'A morpheme link a machine made and nobody confirmed marks its word\'s <morphemes analysisStatus="guessByStatisticalAnalysis">. The cf is still written, and FLEx makes no link from it.',
      ruling: GUESS_RULING,
    },
    'link.provContributed': {
      carried: 'changed',
      drops: true,
      how: "A morpheme link a contributor made and nobody reviewed marks its word's <morphemes analysisStatus=\"guess\">. The cf is still written, and FLEx makes no link from it. Plaid's own .flextext import reads a guess back as a machine's unconfirmed work named by its status, so a contributor's work comes back as machine work from flex-import:guess (PROVAUDIT B7).",
      ruling: GUESS_RULING,
    },
    'link.provVerified': {
      carried: 'changed',
      how: 'No mark is written, so FLEx reads it as humanApproved like any human link. That it began as a proposal is not written.',
    },
    'link.provSource': {
      carried: false,
      kind: 'inherent',
      why: 'A .flextext names no producer for a link.',
    },
    'link.provProb': {
      carried: false,
      kind: 'inherent',
      why: 'A .flextext has no place for a probability.',
    },
    'link.provDetail': {
      carried: false,
      kind: 'inherent',
      why: 'A .flextext has no place for prediction detail.',
    },
    'link.onSegment': {
      carried: false,
      kind: 'inherent',
      why: 'FLEx links lexical entries to morphs only, and a segment is not a FLEx object apart from its phrase.',
    },
    'link.entryMorphType': {
      carried: true,
      where:
        "flextext <morph type> and the affix markers on the morph's txt and cf, all taken from the entry's morph type",
    },

    // Relations (plaid-ud)
    'relation.value': { carried: false, kind: 'foreign', why: 'plaid-ud dependencies.' },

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
      why: 'A comment on a plaid-ud relation.',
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
