// ELAN Annotation Format (.eaf) serialization, schema version 2.8. Structure
// verified against the EAF 2.8 specification (The Language Archive, MPI-PL):
//
//   <ANNOTATION_DOCUMENT AUTHOR DATE VERSION FORMAT>
//     <HEADER TIME_UNITS="milliseconds"><MEDIA_DESCRIPTOR MEDIA_URL MIME_TYPE/>
//     <TIME_ORDER><TIME_SLOT TIME_SLOT_ID TIME_VALUE?/>          (ordered)
//     <TIER TIER_ID LINGUISTIC_TYPE_REF PARENT_REF? PARTICIPANT?>
//       <ANNOTATION><ALIGNABLE_ANNOTATION TIME_SLOT_REF1/2>      (top, Included_In)
//       <ANNOTATION><REF_ANNOTATION ANNOTATION_REF PREVIOUS_ANNOTATION?>
//     <LINGUISTIC_TYPE LINGUISTIC_TYPE_ID CONSTRAINTS? TIME_ALIGNABLE/>
//     <CONSTRAINT STEREOTYPE DESCRIPTION/>                       (all four, as ELAN writes)
//   </ANNOTATION_DOCUMENT>
//
// TIER TREE. ELAN is a forest of tiers where one root per branch carries the
// time and everything else hangs off it by stereotype. IGT maps on directly:
//
//   Sentence   top level, alignable    sentence tokens
//     Segment  Included_In             alignment tokens inside that sentence
//     Word     Symbolic_Subdivision    word tokens, chained by PREVIOUS_ANNOTATION
//       <orthography>  Symbolic_Association
//       <word field>   Symbolic_Association
//       Morph    Symbolic_Subdivision  morphemes, chained
//         <morph field> Symbolic_Association
//     Word time  Included_In           the times of words, only when there are any
//     <sentence field> Symbolic_Association
//
// THE TIMES OF WORDS stand on a tier of their own and the Word tier stays
// symbolic, so an untimed word stays tied to its sentence in ELAN. The tier is
// written only in a document with a word time to write, and a document without
// one is written as if there were no such tier. Each annotation holds its
// word's text, and the HEADER pairs it with its word by id
// (ELAN_WORD_TIMES_PROPERTY).
//
// WHY SENTENCES ARE THE ROOT, not the alignment layer: sentences always exist
// and always partition the baseline, while alignment tokens are an independent
// partition that is frequently absent. A sentence's interval is [min timeBegin,
// max timeEnd] over the alignment tokens WHOLLY INSIDE it, which is truthful in
// every configuration. The Media tab keeps text order and time order the same,
// but an import may bring times that run back or overlap, so buildModel checks
// both. An alignment token straddling a
// sentence boundary belongs to no sentence: it is dropped and its sentences stay
// unaligned, rather than being given a time that isn't theirs, and the export
// warns with the count. The Media tab refuses a merge that would make one, but
// a Tokenize split inside a segment, a selection across a break, or another
// client can still make one.
//
// PARTLY ALIGNED DOCUMENTS keep their gaps. TIME_VALUE is optional on
// TIME_SLOT precisely so partially aligned annotations can exist (EAF 2.8
// §2.4.1), so a sentence with no contained alignment, among sentences that
// have one, gets two value-less slots. ELAN places it between its neighbours.
//
// UNALIGNED DOCUMENTS get placeholder times. ELAN draws every annotation on a
// timeline, and with no time anywhere in the file it shows nothing at all
// (the file is valid and complete, but looks empty). So when NO sentence of a
// document has a time, sentence i (from 0, in text order) is given the fixed
// span [i * 2000, (i + 1) * 2000] ms (Luke, 2026-12-10). The spans touch and
// never overlap, so the per-speaker tiers, which take a subset of them, keep
// the no-overlap rule too. The HEADER says so with PLACEHOLDER_TIMES_PROPERTY,
// and our own import reads a file carrying it as if its slots had no values
// while every sentence still has one of these spans (arePlaceholderTimes, in
// domain/elanFieldNames.js beside placeholderSpan, so the two cannot drift).
// So Plaid to ELAN to Plaid leaves an unaligned document unaligned, a
// sentence deleted in ELAN included, and a file aligned in ELAN afterwards
// keeps the times it was given there, mark or not (Luke, 2026-12-11). The export warns once, with the number of
// documents (placeholderTimesWarning).
//
// The Segment tier is always written, one per speaker, so every document of
// one export has one tier structure. It holds annotations only when it carries
// information the Sentence tier does not, i.e. when some sentence contains two
// or more alignment tokens. At 1:1 it would be an exact duplicate of its parent,
// so it is left empty.
//
// Punctuation between words is NOT emitted on the Word tier: ELAN has no
// equivalent of FLEx's <item type="punct">, so it would be indistinguishable
// from a word in tier counts and searches.
//
// Pure functions: no DOM, no client, no Date (timestamps passed in).

import { piecesInOrder } from '../domain/igtExport.js';
import { MEDIA_FILE_FIELD } from '../domain/igtConfig.js';
import { joinerBetween } from '../domain/affixMarkers.js';
import { xmlEscape } from './xml.js';
import { containedIn, sentenceSpeaker, sentenceTiming } from '../domain/sentenceSegments.js';
import { hasValidTimes } from '../domain/alignmentTimes.js';
import { mediaTypeForName } from '../domain/media/mediaTypes.js';
import {
  ELAN_FIELD_NAMES_PROPERTY,
  ELAN_PLACEHOLDER_TIMES_PROPERTY,
  ELAN_NO_WORDS_PROPERTY,
  ELAN_WORD_TIME_TYPE,
  ELAN_WORD_TIMES_PROPERTY,
  placeholderSpan,
  writeElanFieldNames,
  writeElanWordTimes,
} from '../domain/elanFieldNames.js';
import { placedWordTimes, warnWordTimes, wordTimesOf } from './wordTimes.js';
import { message } from '../../messages.js';
import { userMetadata } from '../../ui/domain/textDirection.js';

const EAF_VERSION = '2.8';
const SCHEMA_URL = 'http://www.mpi.nl/tools/elan/EAFv2.8.xsd';

// The four predefined stereotypes. ELAN writes all of them into every document
// whether or not they are used, and so do we.
const CONSTRAINTS = [
  [
    'Time_Subdivision',
    "Time subdivision of parent annotation's time interval, no time gaps allowed within this interval",
  ],
  [
    'Symbolic_Subdivision',
    'Symbolic subdivision of a parent annotation. Annotations refering to the same parent are ordered',
  ],
  ['Symbolic_Association', '1-1 association with a parent annotation'],
  [
    'Included_In',
    "Time alignable annotations within the parent annotation's time interval, gaps are allowed",
  ],
];

// Linguistic types (EAF's "tier types"): one per stereotype, shared by every
// tier of that shape and by every speaker's copy of it.
const TYPE_SENTENCE = 'Sentence';
const TYPE_SEGMENT = 'Segment';
const TYPE_WORD = 'Word';
const TYPE_MORPH = 'Morph';
const TYPE_ASSOCIATION = 'Annotation';

// The type of a tier that a document without word times does not have.
const WORD_TIME_TYPE = { id: ELAN_WORD_TIME_TYPE, constraint: 'Included_In', alignable: true };

const LINGUISTIC_TYPES = [
  { id: TYPE_SENTENCE, constraint: null, alignable: true },
  { id: TYPE_SEGMENT, constraint: 'Included_In', alignable: true },
  { id: TYPE_WORD, constraint: 'Symbolic_Subdivision', alignable: false },
  { id: TYPE_MORPH, constraint: 'Symbolic_Subdivision', alignable: false },
  { id: TYPE_ASSOCIATION, constraint: 'Symbolic_Association', alignable: false },
];

/** Default tier names for the structural tiers. */
const DEFAULT_TIER_NAMES = Object.freeze({
  sentence: 'Sentence',
  segment: 'Segment',
  word: 'Word',
  morph: 'Morph',
  wordTime: 'Word time',
});

// ---- helpers ---------------------------------------------------------------

const attr = (name, value) =>
  value === null || value === undefined || value === '' ? '' : ` ${name}="${xmlEscape(value)}"`;

// A name allocator: TIER_ID is subject to an xsd:key, so a field named "Word"
// must not collide with the structural Word tier. `scope` is given for a
// field: the second field of a name (Gloss on words and on morphemes) is named
// for its scope, "Gloss (morpheme)" (Luke, 2026-10-16), and only a name taken
// that way too gets a number.
export const nameAllocator = () => {
  const used = new Set();
  return (candidate, fallback, scope = null) => {
    const base = String(candidate ?? '').trim() || fallback;
    const scoped = scope && used.has(base) ? `${base} (${scope.toLowerCase()})` : base;
    let name = scoped;
    for (let i = 2; used.has(name); i++) name = `${scoped}-${i}`;
    used.add(name);
    return name;
  };
};

// An "@" in a speaker's name is written as brackets in the tier names,
// "ana@radio" as "ana [radio]": what follows the last "@" of a tier's name is
// its speaker, to ELAN and to our import. The PARTICIPANT keeps the name as it
// is.
export const withoutAt = (name) =>
  String(name ?? '')
    .replace(/@([^@]*)/g, ' [$1]')
    .trim();

// Per-morpheme display form, each joint written once, on the side of the
// bound form as FLEx's morph tiers write it: after a proclitic or a prefix
// ("s=", "me-"), else in front of the next morpheme ("-s", "=lo"). The
// importer reads "s=" back as a proclitic and "=lo" as an enclitic
// (import/elan buildDocuments.js readMorphForm), so a round trip keeps the
// forms, the joints and the clitics' kinds. Markers are display-only and
// never stored (see domain/affixMarkers.js). `pieces` are the word's in the
// order they are said (piecesInOrder), and a piece with more of its morpheme
// after it is written as a prefix is ("ge-", "sag", "-t").
// The joint each type writes after itself.
const AFTER = { proclitic: '=', prefix: '-' };
const morphText = (pieces, i, withMarkers) => {
  const { text } = pieces[i];
  if (!withMarkers) return text;
  // The joint between j and j + 1, and whether it is written after j.
  const joint = (j) => {
    const joiner = joinerBetween(pieces[j], pieces[j + 1]);
    const own = pieces[j].gapAfter ? '-' : AFTER[pieces[j].morphType];
    return { joiner, after: !!joiner && own === joiner };
  };
  const before = i > 0 ? joint(i - 1) : null;
  const after = i < pieces.length - 1 ? joint(i) : null;
  return (before && !before.after ? before.joiner : '') + text + (after?.after ? after.joiner : '');
};

// MIME_TYPE is required on MEDIA_DESCRIPTOR. When the caller has the served
// content type we use it; otherwise the file name says (domain/media/mediaTypes.js).
const mimeFor = (mediaType, location) => mediaType || mediaTypeForName(location);

// The media file name to reference when the caller has not computed a relative
// href. Same reasoning as the .flextext exporter: the server's mediaUrl is a
// bare endpoint path with no filename, so when its last segment carries no
// extension we fall back to the document name, a placeholder to name the media
// after when placing it beside the .eaf.
const derivedMediaName = (docData) => {
  const kept = docData.metadata?.[MEDIA_FILE_FIELD];
  if (typeof kept === 'string' && kept.trim()) return kept.trim();
  const path = String(docData.mediaUrl).split(/[?#]/)[0];
  const base =
    path
      .split('/')
      .filter((s) => s !== '')
      .at(-1) ?? '';
  return base.includes('.') ? base : docData.name || base || 'media';
};

const toMs = (seconds) => Math.round(seconds * 1000);

// ---- model -----------------------------------------------------------------

// Slots by time, one with no value after the latest time before it in the text.
// Behind the slot it follows, an unaligned sentence would lie inside a long one
// that another speaker's short one interrupts.
const inTimeOrder = (slots) => {
  let latest = -Infinity;
  return slots
    .map((slot) => {
      if (slot.value === null) return { slot, at: latest };
      latest = Math.max(latest, slot.value);
      return { slot, at: slot.value };
    })
    .sort((a, b) => (a.at === b.at ? 0 : a.at - b.at))
    .map(({ slot }) => slot);
};

/**
 * Walk the document once, minting every TIME_SLOT and ANNOTATION_ID up front.
 * Slots are allocated in text order: for each sentence, its begin slot, then
 * each contained segment's begin/end, then its end slot. Text order is mostly
 * time order but need not be (a FLEx import keeps the times it finds), so
 * TIME_ORDER is put in order at the end (inTimeOrder). Boundary slots repeat a
 * value rather than sharing a slot. Included_In forbids slot sharing, and EAF
 * explicitly allows several slots with the same TIME_VALUE.
 */
function buildModel(igtDoc, options, nextAnn) {
  const body = igtDoc.body ?? '';
  const chars = [...body];
  const slice = (b, e) => chars.slice(b, e).join('');
  const alignmentTokens = igtDoc.alignmentTokens || [];
  const validAlignment = alignmentTokens.filter(hasValidTimes);
  const withMarkers = options?.affixMarkers !== false;
  const wantMorphs = options?.segmentMorphemes !== false;

  const timeSlots = [];
  const nextSlot = (value) => {
    const id = `ts${timeSlots.length + 1}`;
    timeSlots.push({ id, value });
    return id;
  };

  // Pass 0: speaker, timing and contained segments per sentence, before any
  // slot is allocated, because whether a timing survives depends on which tier
  // the sentence lands on.
  const insideOf = containedIn(alignmentTokens);
  const validInside = containedIn(validAlignment);
  const prelim = (igtDoc.sortedSentences || []).map((sentence) => {
    const inside = validInside(sentence);
    return {
      sentence,
      speaker: sentenceSpeaker(sentence, alignmentTokens, insideOf(sentence)),
      timing: sentenceTiming(sentence, validAlignment, inside),
      inside,
    };
  });

  // One tier set per speaker when asked and speakers exist; otherwise one set.
  const speakers =
    options?.perSpeaker && prelim.some((p) => p.speaker)
      ? [...new Set(prelim.map((p) => p.speaker))]
      : [null];
  // Split, the speaker names the tier set, even when there is only one.
  const split = speakers.some((sp) => sp !== null);
  const groupOf = (p) => (split ? p.speaker : null);

  // EAF's base constraints, stated in the spec's prose rather than in the
  // schema: annotations on one tier may not overlap in time. Two people talking
  // over each other is ordinary, and with the tiers not split by speaker their
  // sentences land on the SAME tier, so the overlap is real and the file would
  // be one ELAN refuses. The later annotation keeps its text and loses its time
  // rather than asserting an interval that is not allowed: the same
  // degrade-to-less-precision rule the rest of this module follows. Its
  // segments go with it, since Included_In children need an aligned parent.
  // Compared in the order of their times, which need not be the order of the
  // text.
  for (const speaker of speakers) {
    let lastEnd = -Infinity;
    const timed = prelim
      .filter((p) => groupOf(p) === speaker && p.timing)
      .sort((a, b) => a.timing.beginMs - b.timing.beginMs);
    for (const p of timed) {
      if (p.timing.beginMs < lastEnd) {
        p.timing = null;
        p.inside = [];
        p.overlapped = true;
      } else {
        lastEnd = p.timing.endMs;
      }
    }
  }

  // A document where no sentence has a time gets placeholder times, one fixed
  // span per sentence in text order (see the header). It has no contained
  // segments, so the Segment tier stays empty.
  const placeholder = prelim.length > 0 && prelim.every((p) => !p.timing);
  if (placeholder) {
    prelim.forEach((p, i) => {
      p.timing = placeholderSpan(i);
    });
  }

  // The Segment tier earns its place only when it says something the Sentence
  // tier does not. Decided BEFORE slots are allocated, so a document that will
  // not have one does not carry time slots nothing references.
  const wantSegmentTier = prelim.some((p) => p.inside.length > 1);

  // The same rule on the Segment tier: two speakers at once inside one
  // sentence. A segment is its time, so the later one is left out and counted.
  let overlappedSegments = 0;
  if (wantSegmentTier) {
    for (const speaker of speakers) {
      let lastEnd = -Infinity;
      const dropped = new Set();
      const segments = prelim
        .filter((p) => groupOf(p) === speaker)
        .flatMap((p) => p.inside)
        .sort((a, b) => toMs(a.metadata.timeBegin) - toMs(b.metadata.timeBegin));
      for (const t of segments) {
        if (toMs(t.metadata.timeBegin) < lastEnd) dropped.add(t);
        else lastEnd = toMs(t.metadata.timeEnd);
      }
      if (!dropped.size) continue;
      overlappedSegments += dropped.size;
      for (const p of prelim) p.inside = p.inside.filter((t) => !dropped.has(t));
    }
  }

  // The times of words, on a tier for each speaker. None lies in a
  // placeholder time.
  const timesOfWords = wordTimesOf(igtDoc);
  const wordTimes = new Map(
    speakers.flatMap((speaker) => [
      ...placedWordTimes(
        prelim
          .filter((p) => groupOf(p) === speaker)
          .map(({ sentence, timing }) => ({
            tokens: sentence.tokens,
            span: !placeholder && timing && { begin: timing.beginMs, end: timing.endMs },
          })),
        timesOfWords.times,
        toMs,
      ),
    ]),
  );

  const sentences = prelim.map(({ sentence, speaker, timing, inside }) => {
    const beginSlot = nextSlot(timing ? timing.beginMs : null);
    const segments = (wantSegmentTier ? inside : []).map((t) => ({
      annId: nextAnn(),
      beginSlot: nextSlot(toMs(t.metadata.timeBegin)),
      endSlot: nextSlot(toMs(t.metadata.timeEnd)),
      value: slice(t.begin, t.end),
    }));
    const wordSlots = new Map(
      (sentence.tokens || [])
        .filter((token) => wordTimes.has(token.id))
        .map(({ id }) => {
          const { begin, end } = wordTimes.get(id);
          return [id, { beginSlot: nextSlot(begin), endSlot: nextSlot(end) }];
        }),
    );
    const endSlot = nextSlot(timing ? timing.endMs : null);

    const words = (sentence.tokens || []).map((token) => {
      const pieces = piecesInOrder(wantMorphs ? token.morphemes || [] : []);
      const annId = nextAnn();
      const slots = wordSlots.get(token.id);
      return {
        annId,
        time: slots ? { annId: `${annId}t`, ...slots } : null,
        value: token.content ?? '',
        orthographies: token.orthographies || {},
        annotations: token.annotations || {},
        // One annotation a piece, each with its morpheme's values.
        morphs: pieces.map(({ m }, i) => ({
          annId: nextAnn(),
          value: morphText(pieces, i, withMarkers),
          annotations: m.annotations || {},
        })),
      };
    });

    return {
      annId: nextAnn(),
      beginSlot,
      endSlot,
      value: slice(sentence.begin, sentence.end).trim(),
      speaker,
      segments,
      words,
      annotations: sentence.annotations || {},
    };
  });

  const overlapped = prelim.filter((p) => p.overlapped).length;
  // Segments that cross a sentence break: inside no sentence, so not written.
  const placed = new Set(prelim.flatMap((p) => validInside(p.sentence)));
  const straddling = validAlignment.filter((t) => !placed.has(t)).length;
  return {
    timeSlots: inTimeOrder(timeSlots),
    sentences,
    speakers,
    wantSegmentTier,
    overlapped,
    overlappedSegments,
    straddling,
    placeholder,
    timesOfWords,
    wordTimes: wordTimes.size,
  };
}

// ---- tier emission ---------------------------------------------------------

const alignable = (indent, annId, beginSlot, endSlot, value) => [
  `${indent}<ANNOTATION>`,
  `${indent}  <ALIGNABLE_ANNOTATION ANNOTATION_ID="${annId}" TIME_SLOT_REF1="${beginSlot}" TIME_SLOT_REF2="${endSlot}">`,
  `${indent}    <ANNOTATION_VALUE>${xmlEscape(value)}</ANNOTATION_VALUE>`,
  `${indent}  </ALIGNABLE_ANNOTATION>`,
  `${indent}</ANNOTATION>`,
];

const refAnnotation = (indent, annId, parentId, value, previousId = null) => [
  `${indent}<ANNOTATION>`,
  `${indent}  <REF_ANNOTATION ANNOTATION_ID="${annId}" ANNOTATION_REF="${parentId}"` +
    `${attr('PREVIOUS_ANNOTATION', previousId)}>`,
  `${indent}    <ANNOTATION_VALUE>${xmlEscape(value)}</ANNOTATION_VALUE>`,
  `${indent}  </REF_ANNOTATION>`,
  `${indent}</ANNOTATION>`,
];

// A tier is written even when it holds nothing. Every document of one export
// then has the same tiers, so an ELAN import of the corpus reads one tree and
// one mapping, and a field no sentence in THIS document fills is still a field
// of the project.
const tier = (id, typeRef, { parent = null, participant = null, annotations = [] }) => {
  return [
    `  <TIER TIER_ID="${xmlEscape(id)}" LINGUISTIC_TYPE_REF="${xmlEscape(typeRef)}"` +
      `${attr('PARENT_REF', parent)}${attr('PARTICIPANT', participant)}>`,
    ...annotations,
    '  </TIER>',
  ];
};

/**
 * A Symbolic_Association tier: at most one child per parent, and a parent whose
 * value is empty simply gets none. `rows` is [{parentId, annId, value}].
 */
const associationTier = (id, parentTier, participant, rows) =>
  tier(id, TYPE_ASSOCIATION, {
    parent: parentTier,
    participant,
    annotations: rows.flatMap((r) => refAnnotation('    ', r.annId, r.parentId, r.value)),
  });

// ---- document --------------------------------------------------------------

/**
 * One IGT document as a complete .eaf file.
 *
 * options:
 *   orthographies / wordFields / morphFields / sentFields: tier selection,
 *       the same keys the plain-text preset uses (so intersectSelection applies)
 *   segmentMorphemes  bool: emit the Morph tier and its fields
 *   affixMarkers      bool: prefix non-initial morphs with their -/= joint
 *   perSpeaker        bool: one tier set per speaker, suffixed "@Speaker", an
 *       "@" in the speaker's name written as brackets
 *   tierNames         {sentence, segment, word, morph, wordTime}: structural tier names
 *
 * context: { exportedAt, author, mediaHref, mediaType, onWarning, onPlaceholderTimes }
 *
 * onPlaceholderTimes() is called when the document had no time and was given
 * placeholder times. The caller counts the documents and warns once for the
 * whole export, with placeholderTimesWarning(n).
 */
export function buildEafDocument(igtDoc, options = {}, context = {}) {
  const {
    exportedAt,
    author = 'plaid-igt',
    mediaHref = null,
    mediaType = null,
    onWarning = null,
    onPlaceholderTimes = null,
  } = context;
  const docData = igtDoc.document || {};
  // ANNOTATION_ID is xsd:ID, so ids must be NCNames, never built from tier or
  // field names, which are free text. One counter serves the whole document.
  let annSeq = 0;
  const nextAnn = () => `a${++annSeq}`;
  const model = buildModel(igtDoc, options, nextAnn);
  if (model.placeholder && onPlaceholderTimes) onPlaceholderTimes();
  if (model.overlapped && onWarning) {
    onWarning(
      message(
        '{n, plural, one {# sentence overlap in time with another on the same tier, so they were written without times. Turn on "One tier set per speaker" to keep the alignment of overlapping speech.} other {# sentences overlap in time with another on the same tier, so they were written without times. Turn on "One tier set per speaker" to keep the alignment of overlapping speech.}}',
        { n: model.overlapped },
      ),
    );
  }

  if (model.overlappedSegments && onWarning) {
    onWarning(
      message(
        '{n, plural, one {# segment overlapping another inside one sentence was left out of the Segment tier.} other {# segments overlapping another inside one sentence were left out of the Segment tier.}}',
        { n: model.overlappedSegments },
      ),
    );
  }

  if (model.straddling && onWarning) {
    const n = model.straddling;
    onWarning(
      message(
        '{n, plural, one {# segment crosses a sentence break and was left out.} other {# segments cross a sentence break and were left out.}}',
        { n },
      ),
    );
  }

  warnWordTimes(model.timesOfWords, model.wordTimes, onWarning);

  // Tier names are allocated once, before the speaker suffix, so every
  // speaker's copy of a tier is named consistently.
  const alloc = nameAllocator();
  const names = { ...DEFAULT_TIER_NAMES, ...(options.tierNames || {}) };
  const wantMorphTier = options.segmentMorphemes !== false;
  // The user's names are allocated FIRST, so a collision renames our structural
  // tier and never their field. A field named "Word" written as "Word-2" comes
  // back from an import as a field called "Word-2": the value survives but the
  // key is corrupted, and the key is what the project's schema is made of. A
  // structural tier renamed to "Word-2" loses nothing, because it is identified
  // by its LINGUISTIC_TYPE and its name is only a label.
  // A field whose tier had to take another name is listed in the HEADER, so
  // the import gives the field its own name back (domain/elanFieldNames.js).
  const fieldOfTier = {};
  const fieldTiers = (fields, fallback, scope) =>
    new Map(
      (fields || []).map((n) => {
        const tierName = alloc(n, fallback, scope);
        fieldOfTier[tierName] = n;
        return [n, tierName];
      }),
    );
  const orthNames = fieldTiers(options.orthographies, 'Orthography', 'Orthography');
  const wordFieldNames = fieldTiers(options.wordFields, 'WordField', 'Word');
  const morphFieldNames = fieldTiers(
    wantMorphTier ? options.morphFields : [],
    'MorphField',
    'Morpheme',
  );
  const sentFieldNames = fieldTiers(options.sentFields, 'SentField', 'Sentence');
  const sentenceName = alloc(names.sentence, 'Sentence');
  // Written whether or not this document has segments, for the same reason an
  // empty field tier is: every document of one export has one structure.
  const segmentName = alloc(names.segment, 'Segment');
  const wordName = alloc(names.word, 'Word');
  const morphName = wantMorphTier ? alloc(names.morph, 'Morph') : null;
  const wordTimeName = model.wordTimes ? alloc(names.wordTime, 'Word time') : null;

  const lines = [];
  // A tier can be longer than a spread's argument limit, so it is appended by hand.
  const emit = (more) => {
    for (const line of more) lines.push(line);
  };
  const speakerAlloc = nameAllocator();
  // A document with no sentences still gets the tier set, under no speaker.
  for (const speaker of model.speakers.length ? model.speakers : ['']) {
    const suffix = speaker ? `@${speakerAlloc(withoutAt(speaker), 'Speaker')}` : '';
    const t = (base) => `${base}${suffix}`;
    const sentences =
      model.speakers.length === 1
        ? model.sentences
        : model.sentences.filter((s) => s.speaker === speaker);
    const words = sentences.flatMap((s) => s.words);
    const morphs = words.flatMap((w) => w.morphs);

    emit(
      tier(t(sentenceName), TYPE_SENTENCE, {
        participant: speaker,
        annotations: sentences.flatMap((s) =>
          alignable('    ', s.annId, s.beginSlot, s.endSlot, s.value),
        ),
      }),
    );

    if (segmentName) {
      emit(
        tier(t(segmentName), TYPE_SEGMENT, {
          parent: t(sentenceName),
          participant: speaker,
          annotations: sentences.flatMap((s) =>
            s.segments.flatMap((g) => alignable('    ', g.annId, g.beginSlot, g.endSlot, g.value)),
          ),
        }),
      );
    }

    // Symbolic_Subdivision children are an ordered chain per parent.
    emit(
      tier(t(wordName), TYPE_WORD, {
        parent: t(sentenceName),
        participant: speaker,
        annotations: sentences.flatMap((s) =>
          s.words.flatMap((w, i) =>
            refAnnotation('    ', w.annId, s.annId, w.value, i > 0 ? s.words[i - 1].annId : null),
          ),
        ),
      }),
    );

    if (wordTimeName) {
      emit(
        tier(t(wordTimeName), ELAN_WORD_TIME_TYPE, {
          parent: t(sentenceName),
          participant: speaker,
          annotations: words
            .filter((w) => w.time)
            .flatMap((w) =>
              alignable('    ', w.time.annId, w.time.beginSlot, w.time.endSlot, w.value),
            ),
        }),
      );
    }

    for (const [field, tierName] of orthNames) {
      emit(
        associationTier(
          t(tierName),
          t(wordName),
          speaker,
          words
            .filter((w) => (w.orthographies?.[field] ?? '') !== '')
            .map((w) => ({ parentId: w.annId, annId: nextAnn(), value: w.orthographies[field] })),
        ),
      );
    }
    for (const [field, tierName] of wordFieldNames) {
      emit(
        associationTier(
          t(tierName),
          t(wordName),
          speaker,
          words
            .filter((w) => (w.annotations?.[field]?.value ?? '') !== '')
            .map((w) => ({
              parentId: w.annId,
              annId: nextAnn(),
              value: w.annotations[field].value,
            })),
        ),
      );
    }

    if (morphName) {
      emit(
        tier(t(morphName), TYPE_MORPH, {
          parent: t(wordName),
          participant: speaker,
          annotations: words.flatMap((w) =>
            w.morphs.flatMap((m, i) =>
              refAnnotation(
                '    ',
                m.annId,
                w.annId,
                m.value,
                i > 0 ? w.morphs[i - 1].annId : null,
              ),
            ),
          ),
        }),
      );
      for (const [field, tierName] of morphFieldNames) {
        emit(
          associationTier(
            t(tierName),
            t(morphName),
            speaker,
            morphs
              .filter((m) => (m.annotations?.[field]?.value ?? '') !== '')
              .map((m) => ({
                parentId: m.annId,
                annId: nextAnn(),
                value: m.annotations[field].value,
              })),
          ),
        );
      }
    }

    for (const [field, tierName] of sentFieldNames) {
      emit(
        associationTier(
          t(tierName),
          t(sentenceName),
          speaker,
          sentences
            .filter((s) => (s.annotations?.[field]?.value ?? '') !== '')
            .map((s) => ({
              parentId: s.annId,
              annId: nextAnn(),
              value: s.annotations[field].value,
            })),
        ),
      );
    }
  }

  const header = ['  <HEADER TIME_UNITS="milliseconds">'];
  if (docData.mediaUrl) {
    // MEDIA_URL is the bare name (ELAN's absolute-path slot, which is not
    // meaningful for an exported archive); RELATIVE_MEDIA_URL is the path that
    // actually resolves, computed by the caller for the layout it is building.
    const href = mediaHref || `./${derivedMediaName(docData)}`;
    const fileName = href.split('/').pop();
    header.push(
      `    <MEDIA_DESCRIPTOR MEDIA_URL="${xmlEscape(fileName)}"` +
        ` RELATIVE_MEDIA_URL="${xmlEscape(href)}"` +
        ` MIME_TYPE="${xmlEscape(mimeFor(mediaType, fileName))}"/>`,
    );
  }
  // Document name and configured metadata ride along as HEADER properties,
  // the only general-purpose key/value slot EAF offers. The Media file field
  // is the recording's name, which the MEDIA_DESCRIPTOR above already says.
  header.push(`    <PROPERTY NAME="documentName">${xmlEscape(docData.name ?? '')}</PROPERTY>`);
  // The reserved `plaid` key (a text direction) is no one's field.
  for (const [key, value] of Object.entries(userMetadata(docData.metadata))) {
    if (value === null || value === undefined || value === '') continue;
    if (key === MEDIA_FILE_FIELD && docData.mediaUrl) continue;
    if (
      key === ELAN_FIELD_NAMES_PROPERTY ||
      key === ELAN_PLACEHOLDER_TIMES_PROPERTY ||
      key === ELAN_NO_WORDS_PROPERTY ||
      key === ELAN_WORD_TIMES_PROPERTY
    )
      continue;
    header.push(`    <PROPERTY NAME="${xmlEscape(key)}">${xmlEscape(value)}</PROPERTY>`);
  }
  const renamedFields = writeElanFieldNames(fieldOfTier);
  if (renamedFields) {
    header.push(
      `    <PROPERTY NAME="${ELAN_FIELD_NAMES_PROPERTY}">${xmlEscape(renamedFields)}</PROPERTY>`,
    );
  }
  if (model.placeholder) {
    header.push(`    <PROPERTY NAME="${ELAN_PLACEHOLDER_TIMES_PROPERTY}">true</PROPERTY>`);
  }
  if (model.sentences.length && model.sentences.every((s) => !s.words.length)) {
    header.push(`    <PROPERTY NAME="${ELAN_NO_WORDS_PROPERTY}">true</PROPERTY>`);
  }
  if (model.wordTimes) {
    const pairs = model.sentences
      .flatMap((s) => s.words)
      .filter((w) => w.time)
      .map((w) => ({ time: w.time.annId, word: w.annId }));
    header.push(
      `    <PROPERTY NAME="${ELAN_WORD_TIMES_PROPERTY}">${xmlEscape(writeElanWordTimes(pairs))}</PROPERTY>`,
    );
  }
  header.push('  </HEADER>');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<ANNOTATION_DOCUMENT AUTHOR="${xmlEscape(author)}" DATE="${xmlEscape(exportedAt)}"` +
      ` FORMAT="${EAF_VERSION}" VERSION="${EAF_VERSION}"` +
      ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"' +
      ` xsi:noNamespaceSchemaLocation="${SCHEMA_URL}">`,
    ...header,
    '  <TIME_ORDER>',
    ...model.timeSlots.map(
      (s) =>
        `    <TIME_SLOT TIME_SLOT_ID="${s.id}"${s.value === null ? '' : ` TIME_VALUE="${s.value}"`}/>`,
    ),
    '  </TIME_ORDER>',
    ...lines,
    ...[...LINGUISTIC_TYPES, ...(model.wordTimes ? [WORD_TIME_TYPE] : [])].map(
      (t) =>
        `  <LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="${t.id}" TIME_ALIGNABLE="${t.alignable}"` +
        `${attr('CONSTRAINTS', t.constraint)} GRAPHIC_REFERENCES="false"/>`,
    ),
    ...CONSTRAINTS.map(
      ([stereotype, description]) =>
        `  <CONSTRAINT STEREOTYPE="${stereotype}" DESCRIPTION="${xmlEscape(description)}"/>`,
    ),
    '</ANNOTATION_DOCUMENT>',
    '',
  ].join('\n');
}

/**
 * The one warning of an export in which `n` documents had no time and were
 * given placeholder times.
 */
export const placeholderTimesWarning = (n) =>
  message(
    '{n, plural, one {# document has no times. Its sentences were given placeholder times of 2 seconds each.} other {# documents have no times. Their sentences were given placeholder times of 2 seconds each.}}',
    { n },
  );

/**
 * What the chosen options will and won't carry, reported BEFORE the export runs
 * (the same contract as cldfLossSummary). ELAN has a tier for everything, so
 * nothing is silently narrowed: the only losses are tiers left unselected and
 * the morpheme layer when segmentation is off.
 */
export function elanLossSummary(layers, options) {
  const tiers = [];
  const dropped = [];
  const label = (name, kind) => {
    switch (kind) {
      case 'orthography':
        return message('{name} (orthography)', { name });
      case 'word field':
        return message('{name} (word field)', { name });
      case 'morpheme field':
        return message('{name} (morpheme field)', { name });
      default:
        return message('{name} (sentence field)', { name });
    }
  };
  const bucket = (available, selected, kind, force) => {
    for (const name of available || []) {
      if (!force && (selected || []).includes(name)) tiers.push(label(name, kind));
      else dropped.push(label(name, kind));
    }
  };
  bucket(layers?.orthographies, options?.orthographies, 'orthography');
  bucket(layers?.wordFields, options?.wordFields, 'word field');
  bucket(
    layers?.morphFields,
    options?.morphFields,
    'morpheme field',
    options?.segmentMorphemes === false,
  );
  bucket(layers?.sentFields, options?.sentFields, 'sentence field');
  return {
    tiers,
    dropped,
    morphemesDropped: !!layers?.hasMorphemes && options?.segmentMorphemes === false,
  };
}

/**
 * A fresh preset's options: every tier selected, morphemes segmented where
 * the project shows them.
 */
export const defaultElanOptions = (layers) => ({
  orthographies: [...(layers?.orthographies || [])],
  wordFields: [...(layers?.wordFields || [])],
  morphFields: [...(layers?.morphFields || [])],
  sentFields: [...(layers?.sentFields || [])],
  segmentMorphemes: !!layers?.morphemesShown,
  affixMarkers: true,
  perSpeaker: true,
});
