// Read one ELAN annotation file (.eaf) into a neutral IR. Pure: text in,
// structures out, no DOM (saxes, like the FLEx parser, so the same code runs
// in the browser and in node without a DOM shim).
//
// EAF is stand-off: TIME_ORDER holds every anchor, tiers hold annotations that
// either point at two time slots (ALIGNABLE_ANNOTATION) or at a parent
// annotation (REF_ANNOTATION). Resolving both here means nothing downstream has
// to know the wire format.
//
// TIER NAMES AND PARTICIPANTS. ELAN's convention is `basename@participant`, and
// a top tier is very often named after the speaker alone ("Ana"). Neither is
// stable across the files of one corpus, so every tier also gets a `baseName`
// with the participant normalized out:
//
//   id "mb@Ana", participant "Ana"  → "mb"     (the usual dependent tier)
//   id "Ana",    participant "Ana"  → ""       (a speaker-named top tier)
//   id "ref",    no participant     → "ref"
//
// That is what makes two files by different speakers compare as the same
// structure (see schema.js). The tier TYPE carries the rest of the meaning:
// LINGUISTIC_TYPE is, in the spec's own words, "a definition of a type of tier".

import { SaxesParser } from 'saxes';
import {
  ELAN_FIELD_NAMES_PROPERTY,
  ELAN_PLACEHOLDER_TIMES_PROPERTY,
  arePlaceholderTimes,
  readElanFieldNames,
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
 * A tier's name with its participant normalized out. Exported for the schema
 * comparison and for the mapping UI's labels.
 *
 * ELAN's own convention is the `name@participant` suffix, but corpora built for
 * FieldWorks put the speaker in FRONT (`A_Translation-gls-nl`, PARTICIPANT="A"),
 * which left one tier tree per speaker where there is one structure. A prefix
 * only comes off when it IS the tier's declared participant followed by a
 * separator, so this reads ELAN's own record of who is speaking rather than
 * guessing at a naming style.
 */
export function baseTierName(id, participant, { bareAt = true } = {}) {
  const tierId = String(id ?? '');
  const who = String(participant ?? '').trim();
  if (who) {
    if (tierId === who) return '';
    if (tierId.endsWith(`@${who}`)) return tierId.slice(0, -(who.length + 1));
    const prefix = tierId.slice(0, who.length);
    const separator = tierId.charAt(who.length);
    if (prefix === who && (separator === '_' || separator === '-')) {
      return tierId.slice(who.length + 1);
    }
  }
  if (!bareAt) return tierId;
  const at = tierId.lastIndexOf('@');
  return at > 0 ? tierId.slice(0, at) : tierId;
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
 *   tiers: Array<{id, baseName, participant, typeRef, parentRef, annotator, annotations}>,
 *   placeholderTimes: boolean,
 * }}
 * @param options.structural  read only what the file states, for the ELAN
 *   screen's table: a tier's name loses only its stated participant (no
 *   `@` taken off a tier of no participant), and no top tier is hung on
 *   another's times (hangSameTimes). The Praat and subtitle screens and the
 *   converter read as before.
 */
export function readEaf(xmlText, fileName = 'file.eaf', { structural = false } = {}) {
  const parser = new SaxesParser({ xmlns: false });
  const timeSlots = new Map(); // id → ms | null
  const linguisticTypes = {};
  const properties = {};
  const media = [];
  const tiers = [];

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
        currentTier.baseName = baseTierName(currentTier.id, currentTier.participant, {
          bareAt: !structural,
        });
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

  parser.on('text', (t) => {
    if (textBuffer !== null) textBuffer += t;
  });

  parser.on('closetag', (node) => {
    switch (node.name) {
      case 'ANNOTATION_VALUE':
        // composed, as the server stores text, so the body and the tokens
        // measured on it are the text that is stored
        if (currentAnnotation) currentAnnotation.value = (textBuffer ?? '').normalize('NFC');
        textBuffer = null;
        break;
      case 'PROPERTY':
        if (propertyName) properties[propertyName] = (textBuffer ?? '').trim();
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

  // Our own exporter names the second tier of a field name for its scope
  // ("Gloss (morpheme)") and says in the HEADER which field it is. Read here so
  // every later step sees the field's own name. The record is keyed by the
  // tier name without its speaker suffix, which is the whole TIER_ID when the
  // tier has no participant (so "Gloss@en" is looked up as written).
  const fieldNames = readElanFieldNames(properties[ELAN_FIELD_NAMES_PROPERTY]);
  for (const tier of tiers) {
    const field = fieldNames.get(tier.participant ? tier.baseName : tier.id);
    if (field !== undefined) tier.baseName = field;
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
  // start and end slots' positions in TIME_ORDER (see orderUtterances and
  // liesIn in buildDocuments.js).
  const slotIndexOf = new Map([...timeSlots.keys()].map((id, i) => [id, i]));
  // Annotations naming a time slot TIME_ORDER does not have: no time.
  let missingSlots = 0;
  // A tier of an id an earlier tier has: ELAN keeps tier ids apart, so it is
  // read under the first, and its values are said as not imported.
  const seenIds = new Set();
  const duplicateTiers = [];
  for (const tier of tiers) {
    if (seenIds.has(tier.id)) {
      duplicateTiers.push({
        id: tier.id,
        values: tier.annotations.filter((a) => String(a.value ?? '').trim()).length,
      });
    }
    seenIds.add(tier.id);
  }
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

  referToParentTier(tiers);
  if (!structural) hangSameTimes(tiers, linguisticTypes);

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
    // How many annotations name a time slot the file does not have.
    missingSlots,
    // The later tiers of an id an earlier one has, `{id, values}`.
    duplicateTiers,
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
 * Anything else is left as written, and the build counts it as not imported.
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
    if (!parent) continue;
    // The parent tier's annotations by each annotation they refer to in turn.
    let below = null;
    for (const ann of tier.annotations) {
      const named = ann.kind === 'ref' && ann.ref ? byId.get(ann.ref) : null;
      if (!named || named.tier === parent) continue;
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
      if (under.length === 1) [ann.ref] = under;
    }
  }
}

/**
 * Hang a top tier on the times of another top tier under it, one value per
 * annotation, as the TextGrid reader does (readTextGrid.js): a translation
 * written as a top tier of its own, as ELAN's import of delimited text writes
 * one, is then a sentence field of the transcription. Fixed rules, all of,
 * whatever the order of the tiers in the file:
 *
 *   - the tier has no parent and no tier under it;
 *   - the other tier has no parent and has tiers under it (the words of the
 *     transcription). Where neither has, both stay top tiers, for a person
 *     to choose between;
 *   - both have more than one annotation holding text, every annotation
 *     with both its times, no two at the same times;
 *   - the other tier is of the same participant and has as many
 *     annotations;
 *   - every annotation of the tier has the very times of one of the other
 *     tier's;
 *   - every other top tier of its type with nothing under it is hung so too;
 *   - no third top tier is on those times too. Three tiers on one set of
 *     times (a template's language, source and utterance tiers, each line
 *     at one time) say nothing about which one the others belong to.
 *
 * A tier of one annotation is a title or a name more often than a
 * translation (the sentence tier's choice says the same, schema.js
 * rankRoots), and a tier of blank annotations holds nothing, so two
 * annotations with text at least. The tier gets a type
 * of its own, its type's name and "(same times)", Symbolic_Association, and
 * its annotations refer to the earlier tier's. Changes the tiers in place.
 */
function hangSameTimes(tiers, linguisticTypes) {
  const parents = new Set(tiers.map((t) => t.parentRef).filter(Boolean));
  const timesOf = (ann) => `${ann.beginMs}\u0000${ann.endMs}`;
  // A tier's annotations by their times, or null when it is not such a tier.
  const index = new Map();
  const byTimes = (tier) => {
    if (!index.has(tier)) {
      const ok =
        !tier.parentRef &&
        tier.annotations.filter((a) => a.value.trim()).length > 1 &&
        tier.annotations.every(
          (a) => a.kind === 'alignable' && a.beginMs != null && a.endMs != null,
        );
      const map = ok ? new Map(tier.annotations.map((a) => [timesOf(a), a])) : null;
      index.set(tier, map && map.size === tier.annotations.length ? map : null);
    }
    return index.get(tier);
  };
  // Each tier's top tiers on its very times, read before any tier is hung.
  const on = (tier) =>
    tiers.filter(
      (h) =>
        h !== tier &&
        h.participant === tier.participant &&
        h.annotations.length === tier.annotations.length &&
        byTimes(h) &&
        tier.annotations.every((a) => byTimes(h).has(timesOf(a))),
    );
  const hosts = new Map(
    tiers.map((tier) => [tier, !parents.has(tier.id) && byTimes(tier) ? on(tier) : []]),
  );
  const hostOf = new Map();
  for (const tier of tiers) {
    const [host, ...more] = hosts.get(tier);
    if (host && !more.length && parents.has(host.id)) hostOf.set(tier, host);
  }
  for (const [tier, host] of hostOf) {
    // Every top tier of its type with nothing under it, or none: one
    // signer's or speaker's tier of a type is not a field where another's of
    // that type is a tier of its own.
    const alike = (t) => t.typeRef === tier.typeRef && !t.parentRef && !parents.has(t.id);
    if (tiers.some((t) => alike(t) && !hostOf.has(t))) continue;
    const type = `${tier.typeRef} (same times)`; // i18n-ignore: a tier type's name, as a file's are
    const taken = linguisticTypes[type];
    if (taken && taken.constraint !== STEREOTYPES.SYMBOLIC_ASSOCIATION) continue;
    linguisticTypes[type] = { constraint: STEREOTYPES.SYMBOLIC_ASSOCIATION, timeAlignable: false };
    const at = byTimes(host);
    tier.parentRef = host.id;
    tier.typeRef = type;
    // It keeps its times, so a person may still take it for the sentences
    // in place of the tier it hangs from (table.js).
    tier.sameTimes = true;
    tier.annotations = tier.annotations.map((a) => ({
      id: a.id,
      kind: 'ref',
      value: a.value,
      ref: at.get(timesOf(a)).id,
      previous: null,
      slotIndex: a.slotIndex ?? null,
      endSlotIndex: a.endSlotIndex ?? null,
      beginMs: a.beginMs,
      endMs: a.endMs,
    }));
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
