// Read one ELAN annotation file (.eaf) into a neutral IR. Pure: text in,
// structures out, no DOM (saxes, like the FLEx parser, so the same code runs
// in the browser and in node without a DOM shim).
//
// EAF is stand-off: TIME_ORDER holds every anchor, tiers hold annotations that
// either point at two time slots (ALIGNABLE_ANNOTATION) or at a parent
// annotation (REF_ANNOTATION). Resolving both here means nothing downstream has
// to know the wire format.
//
// TIER NAMES AND PARTICIPANTS. Each tier keeps its id as written and the
// PARTICIPANT the file declares, nothing else. Which row a tier is on and
// whose it is are one rule, settings.js tierName.

import { SaxesParser } from 'saxes';
import {
  ELAN_FIELD_NAMES_PROPERTY,
  ELAN_PLACEHOLDER_TIMES_PROPERTY,
  ELAN_NO_WORDS_PROPERTY,
  ELAN_WORD_TIME_TYPE,
  ELAN_WORD_TIMES_PROPERTY,
  arePlaceholderTimes,
  readElanFieldNames,
  readElanWordTimes,
} from '../../domain/elanFieldNames.js';
import { FormatError, message } from '../../../messages.js';

export class EafError extends FormatError {
  constructor(m) {
    super(m);
    this.name = 'EafError';
  }
}

/** The four EAF stereotypes, plus null for an unconstrained (top) tier. */
const STEREOTYPES = Object.freeze({
  TIME_SUBDIVISION: 'Time_Subdivision',
  SYMBOLIC_SUBDIVISION: 'Symbolic_Subdivision',
  SYMBOLIC_ASSOCIATION: 'Symbolic_Association',
  INCLUDED_IN: 'Included_In',
});

/** Is this stereotype carried by ALIGNABLE_ANNOTATIONs? */
export const isAlignableStereotype = (s) =>
  s == null || s === STEREOTYPES.TIME_SUBDIVISION || s === STEREOTYPES.INCLUDED_IN;

/**
 * The speaker a tier's name gives by the one fixed rule, the same for ELAN
 * and TextGrid files: "base@speaker", split at the last "@", both parts
 * non-empty once trimmed, is the tier "base" of speaker "speaker". Any
 * other name gives none. No other separator is read.
 *
 * @returns {{base: string, speaker: string}|null}
 */
export function speakerOfName(name) {
  const text = String(name ?? '');
  const at = text.lastIndexOf('@');
  if (at < 0) return null;
  const base = text.slice(0, at).trim();
  const speaker = text.slice(at + 1).trim();
  return base && speaker ? { base, speaker } : null;
}

/**
 * Parse an .eaf document.
 *
 * @param {string} xmlText
 * @param {string} fileName  for error messages and the document name
 * @returns {{
 *   fileName: string,
 *   documentName: string,
 *   properties: Record<string,string>,
 *   media: Array<{url: string, relativeUrl: string, mimeType: string, timeOrigin: number|null, extractedFrom: string}>,
 *   linguisticTypes: Record<string, {constraint: string|null, timeAlignable: boolean}>,
 *   tiers: Array<{id, participant, typeRef, parentRef, annotator, annotations, wholeName?}>,
 *   placeholderTimes: boolean,
 *   wordTimes: Array<{tier: string, word: string|null, sentence?: string|null, value: string, beginMs: number|null, endMs: number|null}>,
 * }}
 *
 * Only what the file states is read. A top tier stays a top tier.
 */
export function readEaf(xmlText, fileName = 'file.eaf') {
  const parser = new SaxesParser({ xmlns: false });
  const timeSlots = new Map(); // id → ms | null
  const linguisticTypes = {};
  const properties = {};
  const media = [];
  let tiers = [];

  let currentTier = null;
  let currentAnnotation = null;
  let textBuffer = null; // non-null while inside a value-bearing element
  let propertyName = null;
  let sawRoot = false;
  let timeUnits = null;

  const num = (v) => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };

  parser.on('error', (err) => {
    throw new EafError(
      message('{file} is damaged and cannot be read ({reason}).', {
        file: fileName,
        reason: err.message,
      }),
    );
  });

  parser.on('opentag', (node) => {
    const a = node.attributes;
    switch (node.name) {
      case 'ANNOTATION_DOCUMENT':
        sawRoot = true;
        break;
      case 'HEADER':
        timeUnits = a.TIME_UNITS ?? null;
        break;
      case 'TIME_SLOT':
        timeSlots.set(a.TIME_SLOT_ID, num(a.TIME_VALUE));
        break;
      case 'MEDIA_DESCRIPTOR':
        media.push({
          url: a.MEDIA_URL ?? '',
          relativeUrl: a.RELATIVE_MEDIA_URL ?? '',
          mimeType: a.MIME_TYPE ?? '',
          // Where this file starts on the shared clock, in milliseconds, and
          // the file it was taken out of (an audio track pulled from a video).
          timeOrigin: num(a.TIME_ORIGIN),
          extractedFrom: a.EXTRACTED_FROM ?? '',
        });
        break;
      case 'PROPERTY':
        propertyName = a.NAME ?? '';
        textBuffer = '';
        break;
      case 'LINGUISTIC_TYPE':
        linguisticTypes[a.LINGUISTIC_TYPE_ID] = {
          // CONSTRAINTS is authoritative over TIME_ALIGNABLE per the spec.
          constraint: a.CONSTRAINTS ?? null,
          timeAlignable: a.TIME_ALIGNABLE === 'true',
        };
        break;
      case 'TIER':
        currentTier = {
          id: a.TIER_ID ?? '',
          participant: (a.PARTICIPANT ?? '').trim(),
          annotator: (a.ANNOTATOR ?? '').trim(),
          typeRef: a.LINGUISTIC_TYPE_REF ?? '',
          parentRef: a.PARENT_REF ?? null,
          annotations: [],
        };
        tiers.push(currentTier);
        break;
      case 'ALIGNABLE_ANNOTATION':
        currentAnnotation = {
          id: a.ANNOTATION_ID ?? '',
          kind: 'alignable',
          value: '',
          slot1: a.TIME_SLOT_REF1 ?? null,
          slot2: a.TIME_SLOT_REF2 ?? null,
          ref: null,
          previous: null,
        };
        currentTier?.annotations.push(currentAnnotation);
        break;
      case 'REF_ANNOTATION':
        currentAnnotation = {
          id: a.ANNOTATION_ID ?? '',
          kind: 'ref',
          value: '',
          slot1: null,
          slot2: null,
          ref: a.ANNOTATION_REF ?? null,
          previous: a.PREVIOUS_ANNOTATION ?? null,
        };
        currentTier?.annotations.push(currentAnnotation);
        break;
      case 'ANNOTATION_VALUE':
        textBuffer = '';
        break;
      default:
        break;
    }
  });

  // A value in a CDATA section is text as any other (A-H12).
  const onText = (t) => {
    if (textBuffer !== null) textBuffer += t;
  };
  parser.on('text', onText);
  parser.on('cdata', onText);

  parser.on('closetag', (node) => {
    switch (node.name) {
      case 'ANNOTATION_VALUE':
        // composed, as the server stores text, so the body and the tokens
        // measured on it are the text that is stored
        if (currentAnnotation) currentAnnotation.value = (textBuffer ?? '').normalize('NFC');
        textBuffer = null;
        break;
      case 'PROPERTY':
        // A name given twice keeps both values, one per line (M34).
        if (propertyName) {
          const value = (textBuffer ?? '').trim();
          properties[propertyName] = Object.hasOwn(properties, propertyName)
            ? `${properties[propertyName]}\n${value}`
            : value;
        }
        propertyName = null;
        textBuffer = null;
        break;
      case 'ALIGNABLE_ANNOTATION':
      case 'REF_ANNOTATION':
        currentAnnotation = null;
        break;
      case 'TIER':
        currentTier = null;
        break;
      default:
        break;
    }
  });

  try {
    parser.write(xmlText).close();
  } catch (err) {
    if (err instanceof EafError) throw err;
    throw new EafError(
      message('{file} could not be parsed: {reason}', {
        file: fileName,
        reason: err?.message ?? err,
      }),
    );
  }
  if (!sawRoot) {
    throw new EafError(
      message('{file} is not an ELAN file (no ANNOTATION_DOCUMENT element).', { file: fileName }),
    );
  }

  // EAF allows times in video frames as well, but ELAN itself only writes and
  // reads milliseconds, and an NTSC frame is no whole number of them. A file
  // in frames is refused rather than read as milliseconds.
  const units = String(timeUnits ?? '')
    .trim()
    .toLowerCase();
  if (units && units !== 'milliseconds') {
    throw new EafError(
      message(
        '{file} gives its times in {units}. Only a file timed in milliseconds can be imported.',
        {
          file: fileName,
          units: timeUnits,
        },
      ),
    );
  }

  // Each annotation is found by its id, by the annotations under it and by
  // its outcome: a file with an id missing or given twice is refused (H1).
  const ids = new Set();
  for (const tier of tiers) {
    for (const ann of tier.annotations) {
      if (!ann.id || ids.has(ann.id)) {
        throw new EafError(
          ann.id
            ? message('{file} has two annotations with the id {id}.', {
                file: fileName,
                id: ann.id,
              })
            : message('{file} has an annotation with no id.', { file: fileName }),
        );
      }
      ids.add(ann.id);
    }
  }

  // Our own exporter writes a field whose name holds an "@" as a tier of
  // that whole name in a file of no speakers, and names it in its record of
  // field names (ELAN_FIELD_NAMES_PROPERTY): such a tier is that field, its
  // row its whole id (settings.js tierName).
  const fieldNames = readElanFieldNames(properties[ELAN_FIELD_NAMES_PROPERTY]);
  for (const tier of tiers) {
    if (!tier.participant && tier.id.includes('@') && fieldNames.has(tier.id))
      tier.wholeName = true;
  }

  // Our own exporter gives a document with no time placeholder times, so that
  // ELAN shows it, and marks the file. Those times are not alignment: the
  // slots are read as if they had no values, but only while every time in the
  // file is still one the export would write (arePlaceholderTimes). A file
  // where a time was moved or a sentence added at other times keeps all of
  // them as real times, mark or not.
  const marked = properties[ELAN_PLACEHOLDER_TIMES_PROPERTY] === 'true';
  const placeholderTimes =
    marked &&
    arePlaceholderTimes(
      tiers
        .filter((t) => !t.parentRef)
        .flatMap((t) => t.annotations)
        .filter((a) => a.slot1 || a.slot2)
        .map((a) => ({
          beginMs: timeSlots.get(a.slot1) ?? null,
          endMs: timeSlots.get(a.slot2) ?? null,
        })),
      [...timeSlots.values()],
    );
  if (placeholderTimes) {
    for (const id of timeSlots.keys()) timeSlots.set(id, null);
  }

  // Resolve time slots now that TIME_ORDER has certainly been seen. A slot with
  // no TIME_VALUE is an unaligned anchor, which EAF allows on purpose, so the
  // annotation keeps its place in the tier and simply has no time.
  //
  // It still has a PLACE: TIME_ORDER lists an unaligned slot where it falls
  // among the others, and ELAN interpolates its time from its neighbours. So
  // each alignable annotation also gets `slotIndex` and `endSlotIndex`, its
  // start and end slots' positions in TIME_ORDER (place.js linkParents).
  const slotIndexOf = new Map([...timeSlots.keys()].map((id, i) => [id, i]));
  // Annotations naming a time slot TIME_ORDER does not have: no time.
  let missingSlots = 0;
  for (const tier of tiers) {
    for (const ann of tier.annotations) {
      if ([ann.slot1, ann.slot2].some((id) => id && !timeSlots.has(id))) missingSlots += 1;
      ann.slotIndex = ann.slot1 ? (slotIndexOf.get(ann.slot1) ?? null) : null;
      ann.endSlotIndex = ann.slot2 ? (slotIndexOf.get(ann.slot2) ?? null) : null;
      ann.beginMs = ann.slot1 ? (timeSlots.get(ann.slot1) ?? null) : null;
      ann.endMs = ann.slot2 ? (timeSlots.get(ann.slot2) ?? null) : null;
      delete ann.slot1;
      delete ann.slot2;
    }
  }

  // Our own exporter writes the times of words on tiers of their own and pairs
  // each with its word in a HEADER property. With the property they are times
  // and no tiers to import. `word` is null for one with no pair, such as one
  // added in ELAN.
  const wordOfTime = readElanWordTimes(properties[ELAN_WORD_TIMES_PROPERTY]);
  const isWordTimes = (tier) => !!wordOfTime && tier.typeRef === ELAN_WORD_TIME_TYPE;
  const wordTimes = tiers.filter(isWordTimes).flatMap((tier) =>
    tier.annotations.map(({ id, value, beginMs, endMs }) => ({
      tier: tier.id,
      word: wordOfTime.get(id) ?? null,
      value,
      beginMs,
      endMs,
    })),
  );
  tiers = tiers.filter((tier) => !isWordTimes(tier));

  referToParentTier(tiers);

  // The children of each annotation on a Symbolic_Subdivision tier in the
  // order of their PREVIOUS_ANNOTATION chain (chainOrder), in the places
  // the file gives them (H7).
  for (const tier of tiers) {
    if (linguisticTypes[tier.typeRef]?.constraint !== STEREOTYPES.SYMBOLIC_SUBDIVISION) continue;
    const siblings = new Map();
    for (const a of tier.annotations) {
      if (!siblings.has(a.ref)) siblings.set(a.ref, []);
      siblings.get(a.ref).push(a);
    }
    const moved = new Map();
    for (const list of siblings.values()) chainOrder(list).forEach((a, i) => moved.set(list[i], a));
    tier.annotations = tier.annotations.map((a) => moved.get(a));
  }

  const stem = String(fileName)
    .split('/')
    .pop()
    .replace(/\.eaf$/i, '');
  return {
    fileName,
    // Our own exporter records the original document name; otherwise the
    // filename is the only name an .eaf carries.
    documentName: properties.documentName || stem || 'Imported text', // i18n-ignore: a document name, stored
    properties,
    media,
    linguisticTypes,
    tiers,
    // The file carries our exporter's placeholder mark and its times are still
    // all the export's, so they were dropped.
    placeholderTimes,
    wordTimes,
    // Our exporter wrote a document with no words: its empty Word tier
    // means no words, not words from the text.
    noWords: properties[ELAN_NO_WORDS_PROPERTY] === 'true',
    // How many annotations name a time slot the file does not have.
    missingSlots,
  };
}

/**
 * Point a reference that names an annotation of another tier than its tier's
 * parent at the annotation of the parent tier it belongs to. EAF says a
 * REF_ANNOTATION names an annotation of the parent tier, and some tools write
 * one that names another annotation of the same tree instead: one on a tier
 * beside the parent, under an annotation of it, or one above the parent tier,
 * which one annotation of the parent tier belongs to. Two fixed rules, read
 * off the references as the file writes them:
 *
 *   - up: the named annotation, or one it refers to in turn, is on the parent
 *     tier. The reference is pointed at that one.
 *   - down: exactly one annotation of the parent tier refers, in turn, to the
 *     named one. The reference is pointed at that one.
 *
 * Any other reference of a tier with a parent tier, one into another branch
 * or to no annotation, is cut: its annotation has no link and no times, and
 * the build counts it as in no unit (H11). A tier with no parent tier keeps
 * its references as written: some exporters time a top tier that way.
 * Changes the tiers' annotations in place.
 */
function referToParentTier(tiers) {
  const byId = new Map();
  for (const tier of tiers) for (const ann of tier.annotations) byId.set(ann.id, { ann, tier });
  const written = new Map([...byId].map(([id, { ann }]) => [id, ann.ref]));
  // An annotation and those it refers to in turn, as written.
  const chain = (id) => {
    const out = [];
    for (let cur = id; cur && byId.has(cur) && !out.includes(cur) && out.length < 50; ) {
      out.push(cur);
      cur = written.get(cur);
    }
    return out;
  };
  const tierById = new Map();
  for (const tier of tiers) if (!tierById.has(tier.id)) tierById.set(tier.id, tier);
  for (const tier of tiers) {
    const parent = tier.parentRef ? tierById.get(tier.parentRef) : null;
    // The parent tier's annotations by each annotation they refer to in turn.
    let below = null;
    for (const ann of tier.annotations) {
      if (ann.kind !== 'ref') continue;
      const named = ann.ref ? byId.get(ann.ref) : null;
      if (!parent || (named && named.tier === parent)) continue;
      if (!named) {
        ann.ref = null;
        continue;
      }
      const up = chain(ann.ref).find((id) => byId.get(id).tier === parent);
      if (up) {
        ann.ref = up;
        continue;
      }
      if (!below) {
        below = new Map();
        for (const p of parent.annotations) {
          for (const id of chain(p.id).slice(1)) {
            if (!below.has(id)) below.set(id, []);
            below.get(id).push(p.id);
          }
        }
      }
      const under = below.get(ann.ref) ?? [];
      ann.ref = under.length === 1 ? under[0] : null;
    }
  }
}

/** The stereotype governing a tier, or null for an unconstrained top tier. */
export const stereotypeOf = (eaf, tier) => eaf.linguisticTypes?.[tier.typeRef]?.constraint ?? null;

/**
 * Order a set of sibling REF_ANNOTATIONs by their PREVIOUS_ANNOTATION chain.
 * Symbolic_Subdivision children are an ordered sequence and the chain is how
 * EAF records that order, but real files are not always complete, so a broken
 * or absent chain falls back to document order rather than dropping anything.
 */
export function chainOrder(annotations) {
  const items = [...annotations];
  if (items.length < 2) return items;
  const byId = new Map(items.map((a) => [a.id, a]));
  const heads = items.filter((a) => !a.previous || !byId.has(a.previous));
  if (heads.length !== 1) return items;
  const nextOf = new Map();
  for (const a of items) {
    if (a.previous && byId.has(a.previous)) {
      // A fork means the chain is not a simple sequence; give up on it.
      if (nextOf.has(a.previous)) return items;
      nextOf.set(a.previous, a);
    }
  }
  const ordered = [];
  const seen = new Set();
  let cur = heads[0];
  while (cur && !seen.has(cur.id)) {
    ordered.push(cur);
    seen.add(cur.id);
    cur = nextOf.get(cur.id);
  }
  return ordered.length === items.length ? ordered : items;
}
