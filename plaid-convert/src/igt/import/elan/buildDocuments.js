// Parsed .eaf files + a tier mapping → importable document models. Pure.
//
// The hard part of ELAN import is that EAF HAS NO TEXT. There is no baseline
// string anywhere in the file: the text lives distributed across annotations,
// and everything below the utterance is a reference to a parent annotation
// rather than a character range. So the baseline is SYNTHESIZED here by joining
// the utterance values with newlines, and every offset below it is re-derived:
//
//   utterance  → one sentence token over its slice of the synthesized body
//   words      → aligned inside that slice (../align.js, via alignWords), the
//                same problem the CLDF and FLEx importers already solve
//   morphemes  → no alignment needed; a Plaid morpheme shares its word's whole
//                extent and carries metadata.form
//
// Newline as the joiner is deliberate: it is what the .flextext exporter reads
// as a paragraph break, and it keeps one utterance per line so the synthesized
// body is legible in the baseline editor.
//
// UTTERANCE ORDER is by start time, stably, so a multi-speaker file interleaves
// correctly instead of emitting all of one speaker and then all of the next.
// EAF allows unaligned annotations (a time slot with no TIME_VALUE), and those
// have no place in a time ordering, so they keep their document order and
// follow the timed ones.
//
// TIME goes back to seconds: EAF stores milliseconds, Plaid's alignment layer
// stores seconds in metadata.timeBegin/timeEnd.

import {
  makeCpIndexer,
  matchesAt,
  alignWords,
  alignSurfaces,
  cutsAWord,
  composeOnEdges,
  placingSpelling,
} from '../align.js';
import {
  ROLES,
  nodeLabel,
  shownLabels,
  topFieldOnSentences,
  timeIn,
  holderOfAnnotation,
  placeAmong,
  isMark,
  groupRoles,
  groupValues,
  namedFiles,
} from './schema.js';
import { readAffixMarkers } from '../../domain/affixMarkers.js';
import { entryForm } from '../../../client/entryForms.js';
import { joinPhrase } from '../flex/flextextParser.js';
import { chainOrder, isAlignableStereotype, stereotypeOf } from './readEaf.js';
import {
  ELAN_FIELD_NAMES_PROPERTY,
  ELAN_PLACEHOLDER_TIMES_PROPERTY,
  ELAN_NO_WORDS_PROPERTY,
} from '../../domain/elanFieldNames.js';
import {
  DEFAULT_IGNORED_TOKENS,
  MEDIA_FILE_FIELD,
  orthographyKey,
} from '../../domain/igtConfig.js';
import { tokenizeText } from '../../utils/tokenizationUtils.js';
import { isTokenIgnored } from '../../../ui/domain/igtWordBreaks.js';
import { byCodePoint } from '../../view/order.js';
import { cpLength, cpSlice } from '../../../client/codepoint.js';
import { keepTimeRule, timeProblem } from '../../domain/alignmentTimes.js';
import { nameKey, sameName } from '../../../ui/lib/nameKey.js';
import { isolate } from '../../../ui/lib/bidi.js';
import { FormatError, message } from '../../../messages.js';
import { CHANGE, change } from './changes.js';

// A value that is only punctuation (or symbols), as FLEx's punctuation is.
const PUNCTUATION = /^[\p{P}\p{S}]+$/u;
// A letter, mark, digit or joiner ("_") at the end or start of a string: a
// word, or an id, goes on. Not in a script written without spaces between
// words (Chinese, Japanese, Thai, Lao, Khmer, Burmese, Tibetan), where every
// word has letters on both sides and only the forms divide the text.
const UNSPACED =
  '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}\\p{Script=Tibetan}';
// Ordinary whitespace, collapsed to one space in a text: a no-break space
// (French punctuation) and a narrow one (which joins a Mongolian stem and
// its suffix) are part of the text and stay.
const SPACES = /[^\S\u00A0\u202F]+/g;
const ENDS_IN_WORD = new RegExp(`(?![${UNSPACED}])[\\p{L}\\p{M}\\p{N}\\p{Pc}]$`, 'u');
const STARTS_IN_WORD = new RegExp(`^(?![${UNSPACED}])[\\p{L}\\p{M}\\p{N}\\p{Pc}]`, 'u');

/** EAF milliseconds → Plaid seconds. */
const toSeconds = (ms) => Math.round(ms) / 1000;

// An annotation's times in seconds: a TextGrid's own, which are finer than a
// millisecond, else its milliseconds.
const beginOf = (ann) => ann.beginSeconds ?? toSeconds(ann.beginMs);
const endOf = (ann) => ann.endSeconds ?? toSeconds(ann.endMs);
// One side's time, or null where the file gives it none.
const timeOf = (ann, side) => {
  const seconds = ann[`${side}Seconds`];
  const ms = ann[`${side}Ms`];
  return seconds ?? (ms == null ? null : toSeconds(ms));
};

/**
 * The times of an utterance's segments, in order, as `[begin, end]` each. A
 * time subdivision may leave the slot between two segments unaligned, which
 * ELAN shows evenly spaced between the times either side of it, and so it is
 * here. The utterance's own times stand at either end. Read as 0 s, such a
 * side overlapped every utterance before it.
 */
function segmentSides(segments, utterance) {
  // A side with no time shares its point with the side of the segment
  // beside it, as the two share one slot.
  const points = [];
  const at = segments.map((seg, i) => {
    const begin = timeOf(seg, 'begin');
    const before = points[points.length - 1];
    let b;
    if (i > 0 && (begin == null || before.t == null)) {
      before.t ??= begin;
      b = before;
    } else {
      b = { t: begin };
      points.push(b);
    }
    const e = { t: timeOf(seg, 'end') };
    points.push(e);
    return [b, e];
  });
  if (points.length) {
    points[0].t ??= timeOf(utterance, 'begin') ?? 0;
    points[points.length - 1].t ??= timeOf(utterance, 'end') ?? 0;
  }
  for (let i = 1; i < points.length - 1; i += 1) {
    if (points[i].t != null) continue;
    let j = i;
    while (points[j].t == null) j += 1;
    const from = points[i - 1].t;
    const step = (points[j].t - from) / (j - i + 1);
    for (let k = i; k < j; k += 1) points[k].t = toSeconds((from + step * (k - i + 1)) * 1000);
  }
  return at.map(([b, e]) => [b.t, e.t]);
}

// HEADER properties ELAN maintains for itself. They are not annotation and a
// user would only ever see them as noise in the document metadata panel.
// So are the exporter's record of which field a tier is and its mark of
// placeholder times.
const INTERNAL_PROPERTIES = new Set([
  // ELAN's own counter, by both names its versions write (RP16 L7).
  'lastUsedAnnotationId',
  'lastUsedAnnotation',
  'URN',
  ELAN_FIELD_NAMES_PROPERTY,
  ELAN_PLACEHOLDER_TIMES_PROPERTY,
  ELAN_NO_WORDS_PROPERTY,
]);

/**
 * The HEADER properties of `files` a build keeps as document fields, by
 * name, in the files' order: every one but the document's name and ELAN's
 * own bookkeeping, and only where some file gives it a value.
 */
export const headerPropertiesOf = (files) => [
  ...new Set(
    (files ?? []).flatMap((eaf) =>
      Object.entries(eaf.properties || {})
        .filter(([key, value]) => key !== 'documentName' && !INTERNAL_PROPERTIES.has(key) && value)
        .map(([key]) => key),
    ),
  ),
];

/**
 * Strip a leading and a trailing Leipzig joint from a morph form and read a
 * morph type off them.
 *
 * Interlinear morph tiers write attachment markers into the form ("-s", "=lo",
 * and a prefix or proclitic as "me-", "se="), including the ones our own .eaf
 * exporter emits in front of a morpheme. The marker is display-only in Plaid,
 * so it comes off here. Only "=" implies anything storable: it says a clitic
 * boundary is present, an enclitic before the form and a proclitic after it,
 * which inverts the exporter's joiner rule exactly, so a round trip reproduces
 * the same joint. "-" says a boundary exists but not what sits on either
 * side, so it asserts no type. Same reasoning, and the same outcome, as the
 * CLDF importer.
 */
export function readMorphForm(value) {
  const m = /^([-=]?)(.*?)([-=]?)$/s.exec(String(value ?? '').trim());
  const [, lead, form, trail] = m;
  const morphType = lead === '=' ? 'enclitic' : !lead && trail === '=' ? 'proclitic' : null;
  return { form: form.trim(), morphType };
}

/**
 * The type a morph form's "-" and "=" markers give an entry, as every entry
 * writer reads them (entryForm): "-s" a suffix, "s-" a prefix. Null for a
 * form they name no type for. The morpheme itself keeps readMorphForm's type:
 * this is only what a vocabulary made from the import gives its entries.
 */
export const markedTypeOf = (value) =>
  entryForm(null, String(value ?? '').trim()).morphType ?? null;

/**
 * Place an ordered list of multi-word strings inside a slice of the body.
 *
 * NOT alignWords: that one walks whitespace-delimited runs and hands back one
 * run per form, which is right for words and wrong here, where a segment is
 * usually several words ("los perros"). Segments partition their utterance in
 * order, so a forward scan from a cursor is enough, case-folded through
 * matchesAt for the same reasons the word matcher folds.
 *
 * A segment whose text is not in the utterance as whole words gets a null
 * span: its time is real but no character range can be claimed for it
 * truthfully.
 */
export function alignSegments(body, begin, end, texts) {
  const spans = [];
  let cursor = begin;
  for (const text of texts) {
    const form = String(text ?? '').trim();
    if (!form) {
      spans.push(null);
      continue;
    }
    // Only on whole words of the text: a segment "a" is not the a of
    // "svan" in a sentence whose text is an id.
    let found = null;
    for (let at = cursor; at < end; at += 1) {
      const past = matchesAt(body, at, form);
      if (
        past &&
        past <= end &&
        !ENDS_IN_WORD.test(body.slice(Math.max(begin, at - 4), at)) &&
        !STARTS_IN_WORD.test(body.slice(past, Math.min(end, past + 4)))
      ) {
        found = { beginU16: at, endU16: past };
        break;
      }
    }
    spans.push(found);
    if (found) cursor = found.endU16;
  }
  return spans;
}

/** The last path segment of a URL as written, or '' when there is none. */
const lastSegment = (url) =>
  String(url || '')
    .split(/[\\/]/)
    .pop() || '';

/**
 * A name percent-decoded ("Market%20talk.wav" is "Market talk.wav",
 * H2-13-1), or null when it has no escape or a malformed one.
 */
const decodedName = (name) => {
  if (!name.includes('%')) return null;
  try {
    const decoded = decodeURIComponent(name);
    return decoded === name ? null : decoded;
  } catch {
    return null;
  }
};

/** The last path segment of a media descriptor's URL, or '' when there is none. */
const descriptorName = (d) => lastSegment(d?.relativeUrl || d?.url);

/**
 * The recordings a file names that stand on their own: a descriptor whose
 * EXTRACTED_FROM names another descriptor is the audio already inside that
 * one, and is left out. Each is `{ name, decoded?, mimeType, timeOrigin }`,
 * `decoded` the name with its escapes read out when it has any, the
 * origin in milliseconds or null.
 */
export const mediaDescriptors = (eaf) => {
  const named = new Set((eaf?.media || []).map((d) => descriptorName(d)).filter(Boolean));
  return (eaf?.media || [])
    .filter((d) => {
      const from = lastSegment(d.extractedFrom);
      return !(from && named.has(from));
    })
    .map((d) => {
      const name = descriptorName(d);
      const decoded = decodedName(name);
      return {
        name,
        // A URL's escapes read out, tried after the name as written, so a
        // file really named with "%20" in it still matches (REV-G3-4).
        ...(decoded ? { decoded } : {}),
        mimeType: d.mimeType || '',
        timeOrigin: d.timeOrigin ?? null,
      };
    })
    .filter((d) => d.name);
};

/**
 * A file name as matching compares it: case-folded, and in one Unicode
 * normalization, since macOS writes `ó` as `o` plus a combining accent where
 * Windows (and so FieldWorks and most .eaf files) writes one character.
 */
export const matchKey = (name) => nameKey(name).toLowerCase();

/** A file name without its path or extension. */
const rawStem = (name) =>
  String(name || '')
    .split(/[\\/]/)
    .pop()
    .replace(/\.[^.]*$/, '');

/** A file name without its extension, as matchKey compares it. */
const stem = (name) => matchKey(rawStem(name));

/**
 * Pair picked media files with the .eaf files that reference them.
 *
 * The .eaf names its recording in MEDIA_DESCRIPTOR, so that name is the key: a
 * file called `oni-lifestory-ah-c.mp4` belongs to `oni-lifestory-ah.eaf`
 * because the .eaf says so, not because the names look alike.
 *
 * The extension is not part of that: `oni-lifestory-ah-c.mp3` is still the
 * recording the .eaf names, whether it was converted here (a video too large
 * to upload becomes audio) or outside Plaid before it arrived. Failing both, a
 * media file whose stem matches the .eaf's OWN name is taken as its recording,
 * which is the other convention corpora follow.
 *
 * Each file is claimed once, so two .eafs cannot take the same recording.
 * With `shared`, a file goes to every entry that names it instead: FLEx texts
 * cut from one long session are each timed against the whole recording.
 *
 * A file naming several recordings (one per speaker, say) has each matched:
 * `tracks` lists them in the file's order, each with the File chosen for it
 * or null. `byFile` holds the one file of a file naming one recording, and
 * the first matched of a file naming several.
 *
 * @returns {{byFile: Map<string, File>, tracks: Map<string, Array<{name, mimeType, timeOrigin, file}>>,
 *   byOwnName: Set<string>, unmatched: File[], missing: string[]}}
 *   byOwnName = the .eaf files whose recording was found by the file's own
 *   name, which the Files step says.
 *   missing = the media names .eaf files reference but nothing supplied, each
 *   once.
 */
export function matchMediaFiles(eafs, mediaFiles, { shared = false } = {}) {
  const pool = [...(mediaFiles || [])];
  const taken = new Set();
  const byFile = new Map();
  const tracks = new Map();
  const missing = [];
  // The files whose recording was found by the file's own name.
  const byOwnName = new Set();
  const claim = (predicate) => pool.find((f, i) => (shared || !taken.has(i)) && predicate(f, i));
  // A name is matched as written (in one Unicode normalization) before it is
  // matched in any case, so of two recordings whose names differ only in
  // case, such as Story.wav and story.wav, each goes to the file that names
  // it in that case.
  const claimName = (n) =>
    claim((f) => nameKey(f.name) === nameKey(n)) || claim((f) => matchKey(f.name) === matchKey(n));
  const claimStem = (n) =>
    claim((f) => nameKey(rawStem(f.name)) === nameKey(rawStem(n))) ||
    claim((f) => stem(f.name) === stem(n));
  const miss = (name) => {
    if (name && !missing.some((m) => matchKey(m) === matchKey(name))) missing.push(name);
  };
  for (const eaf of eafs || []) {
    const ownName = (n) => {
      const pick = claimStem(n);
      if (pick) byOwnName.add(eaf.fileName);
      return pick;
    };
    const descriptors = mediaDescriptors(eaf);
    const matched = descriptors.map((d) => {
      const names = d.decoded ? [d.name, d.decoded] : [d.name];
      const pick =
        names.reduce((p, n) => p || claimName(n), null) ||
        names.reduce((p, n) => p || claimStem(n), null) ||
        // A file naming one recording may be named after it instead.
        (descriptors.length === 1 ? ownName(eaf.fileName) : null);
      if (pick) taken.add(pool.indexOf(pick));
      else miss(d.name);
      return { ...d, file: pick ?? null };
    });
    // A file naming no recording may still be named after one.
    if (!descriptors.length) {
      const pick = ownName(eaf.fileName);
      if (pick) {
        taken.add(pool.indexOf(pick));
        matched.push({ name: pick.name, mimeType: '', timeOrigin: null, file: pick });
      }
    }
    tracks.set(eaf.fileName, matched);
    const first = matched.find((t) => t.file);
    if (first) byFile.set(eaf.fileName, first.file);
  }
  return {
    byFile,
    tracks,
    byOwnName,
    unmatched: pool.filter((_, i) => !taken.has(i)),
    missing,
  };
}

/**
 * The speaker of a recording among several on one file: the participant
 * whose name is the recording's file name without its extension, else none.
 * Only that exact match, so nothing is read into a name that merely
 * resembles a participant: the person sets the rest on the Media tab.
 */
export function trackSpeaker(fileName, participants) {
  const key = stem(fileName);
  const hits = [...new Set((participants || []).filter(Boolean))].filter(
    (p) => matchKey(p) === key,
  );
  return hits.length === 1 ? hits[0] : '';
}

/**
 * Whether the chosen recordings of one file (matchMediaFiles tracks with a
 * file) are mixed into one: two or more, all audio. A descriptor whose
 * MIME_TYPE is a video's is never mixed: the file's recording is then the
 * first chosen, as with one, and the rest are not used.
 */
export const mixesTracks = (chosen) =>
  chosen.length >= 2 && !chosen.some((t) => /^video\//i.test(t.mimeType || ''));

/**
 * The recordings of one file as the import uploads them: `mediaTracks`
 * (`[{file, offset, speaker, name}]`) when they are mixed (mixesTracks), each
 * with a channel of one recording, else null and `mediaFile` as before.
 * `name` is the name the file gives the recording that was chosen (the first
 * of a mix), null with none chosen. `warnings` gets a line when some were
 * not chosen or not used.
 */
function documentMedia(eaf, mediaByFile, mediaTracks, warnings) {
  const listed = mediaTracks?.get(eaf.fileName) ?? [];
  const chosen = listed.filter((t) => t.file);
  const mixed = mixesTracks(chosen);
  if (listed.length >= 2 && chosen.length < listed.length) {
    const notChosen = listed.filter((t) => !t.file).map((t) => t.name);
    const values = { n: notChosen.length, total: listed.length, names: notChosen.join(', ') };
    warnings.push(
      mixed
        ? change(
            message(
              '{n} of the {total} recordings the file names {n, plural, one {was} other {were}} not chosen ({names}). The others are mixed into its recording.',
              values,
            ),
            CHANGE.RECORDINGS_NOT_CHOSEN,
            { n: notChosen.length, names: notChosen },
          )
        : chosen.length === 1
          ? change(
              message(
                '{n} of the {total} recordings the file names {n, plural, one {was} other {were}} not chosen ({names}). Its recording is the one chosen.',
                values,
              ),
              CHANGE.RECORDINGS_NOT_CHOSEN,
              { n: notChosen.length, names: notChosen },
            )
          : chosen.length
            ? change(
                message(
                  '{n} of the {total} recordings the file names {n, plural, one {was} other {were}} not chosen ({names}).',
                  values,
                ),
                CHANGE.RECORDINGS_NOT_CHOSEN,
                { n: notChosen.length, names: notChosen },
              )
            : change(
                message(
                  '{n} of the {total} recordings the file names {n, plural, one {was} other {were}} not chosen ({names}). The document is imported without media.',
                  values,
                ),
                CHANGE.RECORDINGS_NOT_CHOSEN,
                { n: notChosen.length, names: notChosen },
              ),
    );
  }
  // A TIME_ORIGIN is the stretch of a file before ELAN's timeline starts:
  // timeline time t plays the file at t + origin. Mixed, each file's start is
  // cut by its origin. Alone, the times move onto the file (`origin`, in ms).
  if (!mixed) {
    const mediaFile = mediaByFile?.get(eaf.fileName) ?? null;
    const own = mediaFile
      ? chosen.find((t) => t.file === mediaFile)
      : listed.length === 1
        ? listed[0]
        : null;
    const unused = chosen.filter((t) => t !== own);
    if (own && unused.length) {
      warnings.push(
        change(
          message('Its recording is {name}. Not used: {unused}.', {
            name: own.name,
            unused: unused.map((u) => u.name).join(', '),
          }),
          CHANGE.RECORDING_NOT_USED,
          { n: unused.length, names: unused.map((u) => u.name) },
        ),
      );
    }
    return {
      mediaFile,
      mediaTracks: null,
      origin: own?.timeOrigin ?? 0,
      name: (mediaFile && own?.name) || null,
    };
  }
  const participants = eaf.tiers.map((t) => t.participant);
  return {
    mediaFile: null,
    mediaTracks: chosen.map((t) => ({
      file: t.file,
      name: t.name,
      offset: t.timeOrigin ? -t.timeOrigin / 1000 : 0,
      speaker: trackSpeaker(t.file.name, participants),
    })),
    origin: 0,
    name: chosen[0].name,
  };
}

/**
 * Default target name for a field/orthography node: the tier's base name.
 * Tiers named after their participants give one field, of a fixed name.
 */
export const defaultFieldName = (node) =>
  nameKey(node.baseName || (node.tierIds?.length === 1 ? node.tierIds[0] : '(speaker tier)')); // i18n-ignore: a stored field name

/**
 * Whether a time-aligned child annotation (Time_Subdivision, Included_In)
 * lies in a parent annotation. With both timed, by the child's midpoint, so
 * a child whose edge slips a few milliseconds past its parent's still has
 * one parent: the one its middle is in, the end excluded so a child is never
 * in two neighbours. A point is in the interval that holds it, on a boundary
 * the one that ends there (schema.js timeIn). Otherwise by TIME_ORDER: the child's slots between the
 * parent's own. ELAN writes the inner boundaries of a Time_Subdivision as
 * slots with no time, between the slots the first and last child share with
 * their parent, so the words of a tier nobody aligned are found this way. A
 * child whose start slot does not come before its end slot lies in nothing.
 */
const isTimed = (a) => a.beginMs != null && a.endMs != null;
const isSlotted = (a) => a.slotIndex != null && a.endSlotIndex != null;
function liesIn(child, parent) {
  if (isTimed(child) && isTimed(parent)) return timeIn(child, parent);
  if (!isSlotted(child) || !isSlotted(parent)) return false;
  return (
    child.slotIndex < child.endSlotIndex &&
    child.slotIndex >= parent.slotIndex &&
    child.endSlotIndex <= parent.endSlotIndex
  );
}

// The word forms found in the text in order, up to the text's capitals
// where the exact spelling is not (a sentence's first letter, RP24 M4): the
// text is kept, and a word spelled otherwise is said (the text wins). Only
// where folding keeps every length, so the spans stay the text's.
function foldedSurfaces(body, begin, end, forms) {
  const exact = alignSurfaces(body, begin, end, forms);
  if (exact) return exact;
  const piece = body.slice(begin, end);
  const fold = (x) => x.toLowerCase();
  // Words written in lower case only, as RINCO's: capitals in the words
  // (a sign gloss, FRIEND) are never matched to a text in lower case.
  if (fold(piece).length !== piece.length || forms.some((f) => fold(f) !== f)) return null;
  const found = alignSurfaces(fold(piece), 0, piece.length, forms.map(fold));
  return (
    found && {
      ...found,
      spans: found.spans.map((x) => ({ beginU16: x.beginU16 + begin, endU16: x.endU16 + begin })),
    }
  );
}

/**
 * The parent each annotation of a time-aligned child tier lies in, found once
 * for a pair of tiers rather than by scanning the child tier per parent. The
 * annotations of one tier do not overlap, so a child has one candidate: the
 * last parent starting at or before its midpoint, else the last starting at
 * or before its start slot, of those that start together the longest.
 * liesIn decides. `childrenOf` maps a parent's id to its children in file
 * order (containedIn puts them in order), and `placed` holds every child
 * that has a parent.
 */
export function placeChildren(childTier, parentTier) {
  const lastAtOrBefore = (list, keyOf, value) => {
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (keyOf(list[mid]) <= value) lo = mid + 1;
      else hi = mid;
    }
    return lo ? list[lo - 1] : null;
  };
  const byTime = parentTier.annotations
    .filter(isTimed)
    .sort((a, b) => a.beginMs - b.beginMs || a.endMs - b.endMs);
  const bySlot = parentTier.annotations
    .filter(isSlotted)
    .sort((a, b) => a.slotIndex - b.slotIndex || a.endSlotIndex - b.endSlotIndex);
  const childrenOf = new Map();
  const placed = new Set();
  // A time subdivision is a chain of shared slots: the first child starts on
  // its parent's start slot and each next one on the slot the one before it
  // ends on. ELAN's FLEx import lists the inner slots, which have no time,
  // after the parent's end slot in TIME_ORDER, where neither the times nor
  // the order place them, so a child the two rules leave out is placed by
  // the slot it starts on: the parent that starts there, or the parent of
  // the child that ends there. It must end on a slot with no time or on its
  // parent's end slot, so a child running on into the next parent lies in
  // none.
  const chain = new Map(bySlot.map((p) => [p.slotIndex, p]));
  // By its midpoint, a point by where it falls (schema.js timeIn).
  const timedHolder = holderOfAnnotation(byTime);
  for (const child of childTier.annotations) {
    // No unit of its level takes it (table.js timesPlan, rule N).
    if (child.noHolder) continue;
    let parent = null;
    if (isTimed(child)) parent = timedHolder(child);
    if (!parent && isSlotted(child)) {
      const p = lastAtOrBefore(bySlot, (a) => a.slotIndex, child.slotIndex);
      if (p && liesIn(child, p)) parent = p;
    }
    if (!parent && isSlotted(child) && child.slotIndex !== child.endSlotIndex) {
      const p = chain.get(child.slotIndex) ?? null;
      if (p && (child.endMs == null || child.endSlotIndex === p.endSlotIndex)) parent = p;
    }
    if (!parent) continue;
    if (isSlotted(child) && child.endSlotIndex !== parent.endSlotIndex) {
      chain.set(child.endSlotIndex, parent);
    }
    placed.add(child);
    if (!childrenOf.has(parent.id)) childrenOf.set(parent.id, []);
    childrenOf.get(parent.id).push(child);
  }
  return { childrenOf, placed };
}

/** Resolve the mapping to role → the schema nodes holding it. */
function resolveMapping(nodes, roles) {
  const byRole = new Map();
  for (const node of nodes) {
    const role = roles[node.key] ?? ROLES.OFF;
    if (role === ROLES.OFF) continue;
    if (!byRole.has(role)) byRole.set(role, []);
    byRole.get(role).push(node);
  }
  return { byRole };
}

/**
 * Tiers of one parsed file occupying any of the given schema nodes. A role can
 * hold SEVERAL nodes: a corpus may give each speaker a whole tier tree of their
 * own, named by prefix (`W-Spch`, `K-Spch`) rather than by `@participant`.
 * Children are found by ANNOTATION_REF from a specific parent, so pooling the
 * tiers of one role cannot mix two speakers up.
 */
const tiersOfNodes = (eaf, nodeList) => {
  const ids = new Set(nodeList.flatMap((n) => n.tierIds));
  return eaf.tiers.filter((t) => ids.has(t.id));
};

/**
 * The speaker each utterance tier with no PARTICIPANT names, when the
 * utterance role holds several tiers: a corpus that gives each speaker a tier
 * tree of its own names them by prefix (`W-Spch`, `K-Spch`). The parts of the
 * name every such tier shares (`Spch`) are the tier's type, and what is left
 * is the speaker (`W`). A name with nothing left is the speaker whole. One
 * tier alone is one voice, and names none. Nor does a tier named as a
 * participant's tier is without the participant (`Sentence` beside
 * `Sentence@Ana`): that is the tier of whoever was not named, as this app's
 * own export writes it. A map of tier id to speaker.
 */
function tierSpeakers(tiers) {
  const partsOf = (name) => name.split(/[-_@.\s]+/).filter(Boolean);
  const plain = new Set(
    tiers
      .filter((t) => t.participant)
      .map((t) => {
        const who = new Set(partsOf(t.participant));
        return partsOf(t.id)
          .filter((part) => !who.has(part))
          .join('-');
      })
      .filter(Boolean),
  );
  const unnamed = tiers.filter((t) => !t.participant && !plain.has(partsOf(t.id).join('-')));
  if (tiers.length < 2 || !unnamed.length) return new Map();
  const parts = unnamed.map((t) => partsOf(t.id));
  const shared =
    unnamed.length < 2
      ? new Set()
      : new Set(parts[0].filter((part) => parts.every((ps) => ps.includes(part))));
  // What is left is cut from the name as written, its own separators kept.
  const leftOf = (id) => {
    const pieces = id.split(/([-_@.\s]+)/);
    const kept = [];
    for (let i = 0; i < pieces.length; i += 2) {
      if (!pieces[i] || shared.has(pieces[i])) continue;
      if (kept.length) kept.push(pieces[i - 1]);
      kept.push(pieces[i]);
    }
    return kept.join('');
  };
  return new Map(unnamed.map((t) => [t.id, shared.size ? leftOf(t.id) || t.id : t.id]));
}

/**
 * Utterances in reading order. The aligned ones go by start time. An
 * unaligned one has no time, but TIME_ORDER still places its slot among the
 * others (`slotIndex`), so it follows the aligned utterance whose start slot
 * comes last before its own, and one with no such utterance leads. That keeps
 * a document part way through alignment in its own order, even where two
 * speakers overlap and the times alone disagree with TIME_ORDER. One with no
 * slot at all (a reference annotation) comes last. Ties keep tier order.
 */
function orderUtterances(utterances) {
  const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  const timed = utterances
    .filter((u) => u.ann.beginMs != null)
    .sort(
      (a, b) =>
        cmp(a.ann.beginMs, b.ann.beginMs) ||
        cmp(a.ann.slotIndex ?? Infinity, b.ann.slotIndex ?? Infinity),
    );
  const placed = utterances.filter((u) => u.ann.beginMs == null && u.ann.slotIndex != null);
  const loose = utterances.filter((u) => u.ann.beginMs == null && u.ann.slotIndex == null);
  const after = new Map([[null, []], ...timed.map((u) => [u, []])]);
  for (const u of placed) {
    let anchor = null;
    for (const t of timed) {
      const at = t.ann.slotIndex ?? Infinity;
      if (at < u.ann.slotIndex && (anchor === null || at > anchor.ann.slotIndex)) anchor = t;
    }
    after.get(anchor).push(u);
  }
  const bySlot = (list) => list.sort((a, b) => a.ann.slotIndex - b.ann.slotIndex);
  return [
    ...bySlot(after.get(null)),
    ...timed.flatMap((t) => [t, ...bySlot(after.get(t))]),
    ...loose,
  ];
}

/**
 * Build importable documents from files that share one tier tree.
 *
 * @param files  parsed .eaf objects (readEaf output)
 * @param nodes  the agreed schema (schema.js tierSchema, one shared shape)
 * @param roles  {nodeKey: ROLES.*}
 * @param options {fieldNames: {nodeKey: string}, mediaByFile, recordMediaName: boolean,
 *   ignoredTokens}
 *   keepProperties (default true) keeps the HEADER properties as document
 *   fields (headerPropertiesOf), and
 *   recordMediaName (default true) records each recording's file name in a
 *   Media file metadata field. ignoredTokens is the stored ignored-tokens rule
 *   of the project the documents go into (null for a project that has none),
 *   which splits an utterance into words when no tier holds them. Left out, it
 *   is the rule a new project starts with. textFromWords is the node keys of
 *   the sentence tiers whose text is written from their words (none if left
 *   out).
 * @returns {{documents, schema, stats, warnings}}
 */
export function buildElanDocuments(files, nodes, roles, options = {}) {
  return {
    ...buildGroup(files, nodes, roles, options),
    warnings: batchWarnings(files, options.mediaByFile || null),
  };
}

/**
 * The documents' warnings, one line for each kind: a message said in several
 * documents with the same values but its count `n` (a plural argument) is
 * one line whose count is their sum. Anything else is one line for each
 * distinct text. Each `{text, documents}`, the documents by name, in order.
 */
function lossLines(documents) {
  const lines = new Map();
  for (const doc of documents) {
    for (const text of doc.warnings) {
      const plain = typeof text === 'string';
      const { n, ...rest } = plain ? {} : text.values;
      const counted = !plain && typeof n === 'number' && text.message.includes('{n, plural');
      // A kind counted once for each file, its message with no count of its
      // own (placeholder times): the line's count is the files'.
      const own = plain ? null : text.values.change;
      const perFile = !counted && typeof own?.n === 'number';
      const values = perFile ? { ...text.values, change: { ...own, n: null } } : text.values;
      const key = JSON.stringify(plain ? text : [text.message, counted ? rest : values]);
      const line = lines.get(key);
      if (!line) lines.set(key, { text, documents: [doc.name] });
      else {
        if (counted) {
          const merged = message(text.message, { ...rest, n: line.text.values.n + n });
          const c = merged.values.change;
          line.text = c ? change(merged, c.kind, { ...c, n: merged.values.n }) : merged;
        } else if (perFile) {
          const c = line.text.values.change;
          line.text = change(line.text, c.kind, { ...c, n: c.n + own.n });
        }
        if (!line.documents.includes(doc.name)) line.documents.push(doc.name);
      }
    }
  }
  return [...lines.values()];
}

/**
 * Build a whole batch, whose files may fall into several tier trees: each
 * group is built on its own tree under the mapping chosen on the rows
 * (schema.js compareSchemas, groupRoles), and the results are put together as
 * one build over the files in the order they were chosen.
 *
 * @param comparison  compareSchemas output, consistent
 * @param roles  {rowKey: ROLES.*}
 * @param options  as buildElanDocuments, with fieldNames filed by row key,
 *   and textFromWords the row keys of the sentence tiers whose text is
 *   written from their words. `stats.textSource` is by row key.
 */
export function buildElanBatch(comparison, roles, options = {}) {
  const fromWords = new Set(options.textFromWords ?? []);
  const fromWordsIn = new Set(options.textFromWordsIn ?? []);
  // Files whose sentences are not chosen yet are built once they are: the
  // preview shows the rest (sessionBuild's `notChosen`).
  const ready = options.notChosen
    ? comparison.groups.filter((group) =>
        Object.values(groupRoles(group, roles)).includes(ROLES.UTTERANCE),
      )
    : comparison.groups;
  const parts = ready.map((group) => ({
    group,
    built: buildGroup(group.files, group.nodes, groupRoles(group, roles), {
      ...options,
      fieldNames: groupValues(group, options.fieldNames || {}),
      notChosen: groupValues(
        group,
        Object.fromEntries([...(options.notChosen ?? [])].map((k) => [k, true])),
      ),
      textFromWords: group.nodes
        .filter((n) => fromWords.has(group.rowOf.get(n.key)))
        .map((n) => n.key),
      textFromWordsIn: group.files.flatMap((f) =>
        group.nodes
          .filter((n) => fromWordsIn.has(`${f.fileName}\u0000${group.rowOf.get(n.key)}`))
          .map((n) => `${f.fileName}\u0000${n.key}`),
      ),
    }),
  }));
  const textSource = {};
  for (const { group, built } of parts) {
    for (const [nodeKey, text] of Object.entries(built.stats.textSource)) {
      const row = group.rowOf.get(nodeKey);
      const sum = textSource[row] ?? { sentences: 0, fromWords: 0, differs: 0, files: [] };
      textSource[row] = {
        sentences: sum.sentences + text.sentences,
        fromWords: sum.fromWords + text.fromWords,
        differs: sum.differs + (text.differs ?? 0),
        first: sum.first ?? text.first ?? null,
        files: [...sum.files, ...text.files],
      };
    }
  }
  const order = new Map(comparison.files.map((f, i) => [f, i]));
  const documents = parts
    .flatMap(({ group, built }) => built.documents.map((doc, i) => ({ doc, file: group.files[i] })))
    .sort((a, b) => order.get(a.file) - order.get(b.file))
    .map(({ doc }) => doc);
  // One field per scope and name, where the largest group's tree puts it.
  const mergeFields = (list) => {
    const byName = new Map();
    for (const f of list) {
      const key = `${f.scope}:${f.name}`;
      if (!byName.has(key)) byName.set(key, { ...f });
    }
    return [...byName.values()];
  };
  const unique = (list, keyOf) => [...new Map(list.map((x) => [keyOf(x), x])).values()];
  const schemas = parts.map((p) => p.built.schema);
  const stats = parts.map((p) => p.built.stats);
  const sum = (key) => stats.reduce((n, s) => n + s[key], 0);
  const skipped = new Map();
  for (const s of stats.flatMap((x) => x.skipped)) {
    const prev = skipped.get(s.label) || {
      label: s.label,
      values: 0,
      tiers: new Set(),
      files: new Set(),
    };
    prev.values += s.values;
    for (const t of s.tiers) prev.tiers.add(t);
    for (const f of s.files) prev.files.add(f);
    skipped.set(s.label, prev);
  }
  return {
    documents,
    schema: {
      fields: mergeFields(schemas.flatMap((s) => s.fields)),
      orthographies: [...new Set(schemas.flatMap((s) => s.orthographies))],
      documentMetadata: unique(
        schemas.flatMap((s) => s.documentMetadata),
        (m) => m.name,
      ),
    },
    stats: {
      files: sum('files'),
      sentences: sum('sentences'),
      words: sum('words'),
      morphemes: sum('morphemes'),
      alignments: sum('alignments'),
      wordTimes: sum('wordTimes'),
      morphTimes: sum('morphTimes'),
      textSource,
      keptReplaced: {
        values: stats.reduce((n, s) => n + s.keptReplaced.values, 0),
        fields: [...new Set(stats.flatMap((s) => s.keptReplaced.fields))].sort(byCodePoint),
      },
      speakers: [...new Set(stats.flatMap((s) => s.speakers))].sort(byCodePoint),
      skipped: [...skipped.values()]
        .map((x) => ({
          label: x.label,
          values: x.values,
          tiers: [...x.tiers].sort(byCodePoint),
          files: comparison.files.map((f) => f.fileName).filter((f) => x.files.has(f)),
        }))
        .sort((a, b) => b.values - a.values),
    },
    warnings: [
      ...batchWarnings(comparison.files, options.mediaByFile || null),
      ...noSentences(parts, comparison.files),
    ],
    // What each document's build found, the losses it knows of among them,
    // in the documents' order, `{text, document}` with the document's name
    // as the import plan words them (plan.js): for the review to show before
    // anything is written.
    documentWarnings: documents.flatMap((doc) =>
      doc.warnings.map((text) => ({ text, document: doc.name })),
    ),
    // The same, one line for each kind across the documents (lossLines).
    losses: lossLines(documents),
  };
}

/**
 * The files that import with no sentences, named: a sentence tier filled in
 * some files of a tree shape can be empty in others, and those files become
 * empty documents. Said, not refused: an export of documents with no text
 * reads back as such.
 */
function noSentences(parts, files) {
  const empty = parts.flatMap(({ group, built }) =>
    built.documents.flatMap((doc, i) => (doc.sentences.length ? [] : [group.files[i]])),
  );
  if (!empty.length) return [];
  const order = new Map(files.map((f, i) => [f, i]));
  const names = empty.sort((a, b) => order.get(a) - order.get(b)).map((f) => f.fileName);
  return [
    change(
      message(
        '{n, plural, one {# of {total} files has} other {# of {total} files have}} no sentences: {files}.',
        { n: names.length, total: files.length, files: namedFiles(names) },
      ),
      CHANGE.NO_SENTENCES,
      { n: names.length, files: names },
    ),
  ];
}

// What is said once for a whole batch rather than once per document.
function batchWarnings(files, mediaByFile) {
  const warnings = [];
  // ANNOTATOR is per-tier in EAF and Plaid has nowhere per-tier to put it, so it
  // is not imported. Saying so beats dropping a curation record in silence.
  const annotators = [
    ...new Set(files.flatMap((f) => f.tiers.map((t) => t.annotator).filter(Boolean))),
  ].sort(byCodePoint);
  if (annotators.length) {
    warnings.push(
      change(
        message(
          'The .eaf files name an annotator on some tiers ({names}). ELAN records that per tier, which has no equivalent here, so it is not imported.',
          { names: annotators.join(', ') },
        ),
        CHANGE.ANNOTATORS,
        { names: annotators },
      ),
    );
  }

  // Only the recordings nobody supplied: one that was picked rides along with
  // its document (mediaFile) and needs no warning.
  const unsupplied = files.filter((f) => f.media.length && !mediaByFile?.get(f.fileName));
  if (unsupplied.length) {
    warnings.push(
      files.length === 1
        ? change(
            message(
              'This file names a recording that was not chosen. The document is imported without media, which can be attached on the Media tab afterwards.',
            ),
            CHANGE.NO_RECORDING,
            { n: 1, files: unsupplied.map((f) => f.fileName) },
          )
        : change(
            message(
              '{n} of {total} files name a recording that was not chosen. Those documents are imported without media, which can be attached on the Media tab afterwards.',
              { n: unsupplied.length, total: files.length },
            ),
            CHANGE.NO_RECORDING,
            { n: unsupplied.length, files: unsupplied.map((f) => f.fileName) },
          ),
    );
  }
  return warnings;
}

function buildGroup(files, nodes, roles, options = {}) {
  const fieldNames = options.fieldNames || {};
  const mediaByFile = options.mediaByFile || null;
  const mediaTracks = options.mediaTracks || null;
  // The recording's original file name goes in a Media file metadata field
  // unless the person turns that off.
  const recordMediaName = options.recordMediaName !== false;
  const keepProperties = options.keepProperties !== false;
  const ignoredTokens =
    options.ignoredTokens === undefined ? DEFAULT_IGNORED_TOKENS : options.ignoredTokens;
  const { byRole } = resolveMapping(nodes, roles);
  // The tiers whose values the mapping takes in, for the losses below.
  const mappedTiers = new Set([...byRole.values()].flat().flatMap((n) => n.tierIds));

  const utteranceNodes = byRole.get(ROLES.UTTERANCE) || [];
  if (!utteranceNodes.length) throw new FormatError(message('No tier is mapped to the sentences.'));
  const alignmentNodes = byRole.get(ROLES.ALIGNMENT) || [];
  const wordNodes = byRole.get(ROLES.WORD) || [];
  const morphNodes = byRole.get(ROLES.MORPHEME) || [];
  const sentFieldNodes = byRole.get(ROLES.SENTENCE_FIELD) || [];
  const wordFieldNodes = byRole.get(ROLES.WORD_FIELD) || [];
  const morphFieldNodes = byRole.get(ROLES.MORPH_FIELD) || [];
  const orthographyNodes = byRole.get(ROLES.ORTHOGRAPHY) || [];
  const documentFieldNodes = byRole.get(ROLES.DOCUMENT_FIELD) || [];
  const morphTypeNodes = byRole.get(ROLES.MORPH_TYPE) || [];
  // The sentence tiers whose text is written from their words, as the
  // person chose or the fixed rule says (session.js sessionBuild). Only
  // where some tier is the words. Their own values are kept as a sentence
  // field, named as a field tier is (nameOf).
  // `textFromWordsIn` names them for one file, `${fileName}\u0000${key}`:
  // a tier written from its words in some files of the row and not others,
  // as each file reads alone (session.js).
  const fromWordsKeys = new Set(wordNodes.length ? (options.textFromWords ?? []) : []);
  const fromWordsIn = new Set(wordNodes.length ? (options.textFromWordsIn ?? []) : []);
  const fromWordsNodes = utteranceNodes.filter(
    (n) =>
      fromWordsKeys.has(n.key) || files.some((f) => fromWordsIn.has(`${f.fileName}\u0000${n.key}`)),
  );
  const keptNodes = fromWordsNodes;
  // The tiers written from their words in one file, and those kept.
  const fromWordsTiersIn = (eaf) =>
    new Set(
      utteranceNodes
        .filter((n) => fromWordsKeys.has(n.key) || fromWordsIn.has(`${eaf.fileName}\u0000${n.key}`))
        .flatMap((n) => n.tierIds),
    );
  const nodeOfTier = new Map(utteranceNodes.flatMap((n) => n.tierIds.map((id) => [id, n])));
  const alignmentNodeOf = new Map(alignmentNodes.flatMap((n) => n.tierIds.map((id) => [id, n])));
  // A field below another field (validateRoles, anchorOf) is reached from its
  // sentence, word or morpheme through the tiers between: the path of nodes
  // from just below the anchor down to the field itself.
  const nodeByKey = new Map(nodes.map((n) => [n.key, n]));
  const pathCache = new Map();
  const pathTo = (anchorTier, node) => {
    const cacheKey = `${anchorTier.id}\u0000${node.key}`;
    if (pathCache.has(cacheKey)) return pathCache.get(cacheKey);
    const path = [node];
    let cur = node.parentKey ? nodeByKey.get(node.parentKey) : null;
    while (cur && !cur.tierIds.includes(anchorTier.id) && path.length < 50) {
      path.unshift(cur);
      cur = cur.parentKey ? nodeByKey.get(cur.parentKey) : null;
    }
    // Not below this tier at all: look for it directly, which finds nothing.
    const found = cur ? path : [node];
    pathCache.set(cacheKey, found);
    return found;
  };
  // A field nobody named is called after its tier.
  const nameOf = (node) => nameKey(fieldNames[node.key] || defaultFieldName(node)).trim();

  const documents = [];
  const stats = {
    files: files.length,
    sentences: 0,
    words: 0,
    morphemes: 0,
    alignments: 0,
    // Words and morphemes whose own times are not kept.
    wordTimes: 0,
    morphTimes: 0,
    speakers: new Set(),
    // Each sentence tier's sentences, how many of them take their text from
    // their words, and the files of those.
    textSource: {},
    // The kept values of a sentence tier written from its words that a
    // field tier of the same name replaced, and the fields.
    keptReplaced: { values: 0, fields: new Set() },
  };

  // What the mapping leaves behind. A tier with no role is silently dropped
  // otherwise: the counts above only describe what IS imported, so a corpus can
  // lose a whole second speaker or an entire gesture stream and still look like
  // a clean import. Counted here so the review screen can say so out loud.
  const skipped = new Map();
  const labels = shownLabels(nodes);
  // A row's name as the table shows it (vcm@FA1 beside vcm@FA2), so a
  // warning names one row.
  const shownLabel = (node) => labels.get(node.key) ?? nodeLabel(node);
  for (const eaf of files) {
    for (const tier of eaf.tiers) {
      const node = nodes.find((n) => n.tierIds?.includes(tier.id));
      const key = node ? node.key : null;
      const role = key ? (roles[key] ?? ROLES.OFF) : ROLES.OFF;
      // A Times only tier's text, which no document keeps, is left out too.
      if (role !== ROLES.OFF && role !== ROLES.ALIGNMENT) continue;
      // A row not chosen yet is not left out: the import waits for it.
      if (key && options.notChosen?.[key]) continue;
      const filled = tier.annotations.filter((a) => String(a.value ?? '').trim()).length;
      if (!filled) continue;
      const label = node ? labels.get(node.key) : tier.baseName || tier.id;
      const prev = skipped.get(label) || { label, values: 0, tiers: new Set(), files: new Set() };
      prev.values += filled;
      prev.tiers.add(tier.id);
      prev.files.add(eaf.fileName);
      skipped.set(label, prev);
    }
  }

  // Sentence rows some of whose sentences took their text from their words
  // (differing), whose own values are then a field.
  const differed = new Set();
  for (const eaf of files) {
    // What the reader of a subtitle file could not read comes first.
    const docWarnings = [...(eaf.warnings || [])];
    const fromWordsTiers = fromWordsTiersIn(eaf);
    const keptTiers = fromWordsTiers;

    // Both indexes are built ONCE per file. tierOfAnnotation used to be rebuilt
    // inside the per-utterance loop, which re-scanned every annotation in the
    // document for every utterance in it.
    const tierOfAnnotation = new Map();
    const annotationById = new Map();
    for (const tier of eaf.tiers) {
      for (const ann of tier.annotations) {
        tierOfAnnotation.set(ann.id, tier);
        annotationById.set(ann.id, ann);
      }
    }
    // Index every annotation's children by parent id.
    const childrenByParent = new Map();
    for (const tier of eaf.tiers) {
      for (const ann of tier.annotations) {
        if (!ann.ref) continue;
        if (!childrenByParent.has(ann.ref)) childrenByParent.set(ann.ref, []);
        childrenByParent.get(ann.ref).push({ ann, tier });
      }
    }
    // Children of one annotation, on the tiers of the given nodes.
    //
    // EAF records parentage TWO different ways and the stereotype decides which.
    // Symbolic_Subdivision and Symbolic_Association children are REF_ANNOTATIONs
    // that name their parent. Time_Subdivision and Included_In children are
    // ALIGNABLE_ANNOTATIONs with no ANNOTATION_REF at all: they belong to the
    // annotation whose time interval contains them, on the tier that declares it
    // as parent. Real corpora use the time-aligned form for words as often as
    // the symbolic one, so getting this wrong loses every word in the file.
    // Contained means liesIn: by the midpoint, or by TIME_ORDER when a time
    // is missing, and then in that order. Placed once per pair of tiers.
    const placements = new Map();
    const placementOf = (childTier, parentTier) => {
      const key = `${childTier.id}\u0000${parentTier.id}`;
      if (!placements.has(key)) placements.set(key, placeChildren(childTier, parentTier));
      return placements.get(key);
    };
    // A tier of a node is read by its own type: tiers of one name under one
    // parent are one node whatever their types (schema.js tierSchema), so one
    // speaker's words may be in time and another's divide their sentences.
    const timedTier = (tier) => {
      const st = stereotypeOf(eaf, tier);
      return Boolean(st) && isAlignableStereotype(st);
    };
    const containedIn = (parentAnn, parentTier, tiers) => {
      const out = [];
      for (const tier of tiers) {
        // A part of a tier across two speakers' turns (table.js) holds the
        // file's tiers under that tier, not the tiers hung by times, which
        // are split with it.
        if (
          tier.parentRef &&
          tier.parentRef !== parentTier.id &&
          !(parentTier.splitFrom === tier.parentRef && !tier.hungByTimes)
        )
          continue;
        // A loop, not push(...): one parent may hold more children than the
        // engine takes as arguments.
        for (const c of placementOf(tier, parentTier).childrenOf.get(parentAnn.id) || [])
          out.push(c);
      }
      return out.every(isTimed)
        ? out.sort((a, b) => a.beginMs - b.beginMs)
        : out.sort((a, b) => a.slotIndex - b.slotIndex);
    };
    const childrenOn = (parentAnn, parentTier, nodeList) => {
      if (!nodeList || !nodeList.length) return [];
      const out = [];
      for (const node of nodeList) {
        const tiers = tiersOfNodes(eaf, [node]);
        const timed = tiers.filter(timedTier);
        if (timed.length) for (const c of containedIn(parentAnn, parentTier, timed)) out.push(c);
        const ids = new Set(tiers.filter((t) => !timedTier(t)).map((t) => t.id));
        if (!ids.size) continue;
        const kids = (childrenByParent.get(parentAnn.id) || [])
          .filter((c) => ids.has(c.tier.id))
          .map((c) => c.ann);
        for (const c of chainOrder(kids)) out.push(c);
      }
      return out;
    };
    // The annotations on the way from `ann` of `tier` down to the tier
    // above `node` (pathTo), each with its tier: every one of them, none
    // dropped, where a step holds more than one.
    const throughPath = (ann, tier, node) => {
      let at = [[ann, tier]];
      for (const step of pathTo(tier, node).slice(0, -1)) {
        at = at.flatMap(([a, tr]) =>
          childrenOn(a, tr, [step]).map((c) => [c, tierOfAnnotation.get(c.id) ?? tr]),
        );
        if (!at.length) break;
      }
      return at;
    };
    // The words of a sentence: on its tier, or on a one-to-one tier under it
    // (a text under a tier of ids), read through that tier (pathTo).
    const wordsOn = (ann, tier) => {
      const out = [];
      for (const node of wordNodes) {
        let a = ann;
        let at = tier;
        for (const step of pathTo(tier, node).slice(0, -1)) {
          a = childrenOn(a, at, [step])[0];
          if (!a) break;
          at = tierOfAnnotation.get(a.id) ?? at;
        }
        if (a) for (const w of childrenOn(a, at, [node])) out.push(w);
      }
      return out;
    };
    // A Symbolic_Association holds at most one child per parent. A tier with
    // more, chosen as a field, gives each parent its values joined with a
    // space, in their order, none dropped, and is said once per tier with
    // the number of parents (severalJoined).
    const severalJoined = new Map();
    // Joined means two or more values: a blank beside one value is none.
    const filledOf = (anns) => anns.filter((a) => String(a.value ?? '').trim()).length;
    // Every annotation a field took its value from: what a field tier holds
    // beyond them is said as not imported (notReached), so every value is
    // imported or counted.
    const fieldRead = new Set();
    // Every annotation another line already counts as not imported.
    const countedAnns = new Set();
    const counting = (anns) => {
      for (const a of anns) countedAnns.add(a);
      return anns.length;
    };
    // A top tier chosen as a sentence field is on the very times of the
    // sentences (table.js offers it only so): its value on a sentence is the
    // one of the same speaker at the same times.
    const onTimes = new Map();
    // And each one's annotations by speaker, for a sentence on no annotation's
    // very times: the one whose midpoint lies in it, or that holds it by its
    // midpoint, where it holds no other sentence (the owner's ruling of
    // 2026-12-19). One over several sentences (an id over a story) is on
    // none of them, and counted (notReached).
    const aroundOf = new Map();
    const utteranceTierSet = new Set(utteranceNodes.flatMap((n) => n.tierIds));
    // Where each value goes (placeAmong, the owner's rules A, M and N of
    // 2026-12-20): never over the midpoints of two or more sentences of
    // every Sentences tier together, else in the sentence of its own speaker
    // holding its midpoint, else in the shortest sentence holding it, else
    // the one sentence it holds where its midpoint lies in none (an id over a
    // story of one sentence).
    let placer = null;
    const placeOf = () =>
      (placer ??= placeAmong(
        eaf.tiers
          .filter((x) => utteranceTierSet.has(x.id))
          .map((x) => ({
            id: x.id,
            participant: x.participant ?? '',
            annotations: x.annotations
              .map((a) => (a.beginMs == null && a.ref ? (annotationById.get(a.ref) ?? a) : a))
              .filter((a) => a.beginMs != null && a.endMs != null),
          })),
        { orHeld: true },
      ));
    const sentenceOf = new Map();
    const placedIn = (a, who) => {
      if (!sentenceOf.has(a)) sentenceOf.set(a, placeOf()(a, who)?.span ?? null);
      return sentenceOf.get(a);
    };
    // The values of a top field tier on each sentence, by sentence.
    const bySentence = new Map();
    const aroundAll = (node, who, sentence) => {
      if (!bySentence.has(node)) {
        const m = new Map();
        for (const x of aroundOf.get(node) ?? []) {
          const at = placedIn(x.a, x.who);
          if (!at) continue;
          if (!m.has(at)) m.set(at, []);
          m.get(at).push(x.a);
        }
        bySentence.set(node, m);
      }
      return bySentence.get(node).get(sentence) ?? [];
    };
    const around = (node, who, sentence, sentenceTier) =>
      aroundAll(node, who, sentence, sentenceTier)[0] ?? null;
    for (const node of sentFieldNodes) {
      if (node.parentKey) continue;
      // Only on the very times of the sentences (validateRoles refuses the
      // rest): never a field whose values would all be dropped.
      if (!topFieldOnSentences(files, nodes, roles, node)) {
        throw new FormatError(
          message('"{tier}" is a sentence field, so it must sit under the sentences.', {
            tier: nodeLabel(node),
          }),
        );
      }
      const at = new Map();
      for (const tier of tiersOfNodes(eaf, [node])) {
        for (const a of tier.annotations) {
          if (a.beginMs == null || a.endMs == null) continue;
          at.set(`${tier.participant ?? ''}\u0000${a.beginMs}\u0000${a.endMs}`, a);
        }
      }
      onTimes.set(node, at);
      aroundOf.set(
        node,
        tiersOfNodes(eaf, [node]).flatMap((tier) =>
          tier.annotations
            .filter((a) => a.beginMs != null && a.endMs != null)
            .map((a) => ({ who: tier.participant ?? '', a })),
        ),
      );
    }
    // Each of those top tiers' annotations goes on one sentence: where two
    // sentences have its times (two tiers of one speaker set to Sentences),
    // the first in reading order, and the others are counted (onTwice).
    const claimedBy = new Map();
    const onTwice = new Map();
    const claim = (top, ann, parentAnn) => {
      if (!ann) return null;
      const by = claimedBy.get(ann);
      if (by === undefined) claimedBy.set(ann, parentAnn);
      else if (by !== parentAnn) {
        if (String(ann.value ?? '').trim()) onTwice.set(top, (onTwice.get(top) ?? 0) + 1);
        return null;
      }
      return ann;
    };
    // Several values of a field in one sentence: a mark beside a value (a
    // "<p:>" beside a translation) is not joined into it (RP25 M2), and is
    // counted (marksDropped). Marks alone are kept.
    const marksDropped = new Map();
    const withoutMarks = (node, anns) => {
      const filled = anns.filter((a) => String(a.value ?? '').trim());
      if (filled.length < 2 || filled.every((a) => isMark(a.value))) return anns;
      const marks = filled.filter((a) => isMark(a.value));
      if (!marks.length) return anns;
      for (const a of marks) fieldRead.add(a);
      marksDropped.set(node, (marksDropped.get(node) ?? 0) + marks.length);
      return anns.filter((a) => !marks.includes(a));
    };
    const fieldValueOn = (parentAnn, parentTier, node) => {
      // A sentence on a one-to-one tier has the times of the annotation it
      // refers to (a transcription under a tier of ids).
      const timed =
        parentAnn.beginMs == null && parentAnn.ref
          ? (annotationById.get(parentAnn.ref) ?? parentAnn)
          : parentAnn;
      const timesKey = `${parentTier.participant ?? ''}\u0000${timed.beginMs}\u0000${timed.endMs}`;
      const who = parentTier.participant ?? '';
      // The annotation of a top field tier on the sentence's very times,
      // claimed by one sentence, else the one the sentence lies inside, on
      // each sentence inside it.
      const topOn = (top) => {
        const exact = onTimes.get(top).get(timesKey);
        if (exact) return claim(top, exact, parentAnn);
        if (timed.beginMs == null) return null;
        return claim(top, around(top, who, timed, parentTier), parentAnn);
      };
      if (onTimes.has(node)) {
        // Every value of the sentence, joined in time order and counted
        // (RP21 H5: a translation beside a pause mark in one sentence).
        const exact = onTimes.get(node).get(timesKey);
        const all =
          timed.beginMs == null
            ? []
            : aroundAll(node, who, timed, parentTier).filter((a) => a !== exact);
        const own = withoutMarks(
          node,
          [exact, ...all]
            .filter(Boolean)
            .map((a) => claim(node, a, parentAnn))
            .filter(Boolean)
            .sort((x, y) => x.beginMs - y.beginMs),
        );
        for (const a of own) fieldRead.add(a);
        if (filledOf(own) > 1) severalJoined.set(node, (severalJoined.get(node) ?? 0) + 1);
        return own
          .map((a) => String(a.value ?? '').trim())
          .filter(Boolean)
          .join(' ');
      }
      let ann = parentAnn;
      let tier = parentTier;
      // A tier under such a top tier (a comment on an id) is read through
      // that tier's annotation on the sentence's times.
      const top = node.parentKey ? nodeByKey.get(node.parentKey) : null;
      // A tier with times of its own under it: each value on the sentence
      // its midpoint lies in, never one value on every sentence the top
      // tier's annotation holds (RP20 H1).
      if (top && onTimes.has(top) && timed.beginMs != null) {
        const own = tiersOfNodes(eaf, [node]).filter(timedTier);
        if (own.length) {
          const found = own
            .flatMap((x) => x.annotations)
            .filter(
              (a) =>
                a.beginMs != null &&
                placedIn(a, tierOfAnnotation.get(a.id)?.participant ?? '') === timed &&
                !fieldRead.has(a),
            )
            .sort((x, y) => x.beginMs - y.beginMs);
          const kept = withoutMarks(node, found);
          for (const a of found) fieldRead.add(a);
          if (filledOf(kept) > 1) severalJoined.set(node, (severalJoined.get(node) ?? 0) + 1);
          return kept
            .map((a) => String(a.value ?? '').trim())
            .filter(Boolean)
            .join(' ');
        }
      }
      if (top && onTimes.has(top)) {
        const topAnn = topOn(top);
        if (!topAnn) return '';
        ann = topAnn;
        tier = tierOfAnnotation.get(topAnn.id) ?? tier;
      }
      const all = throughPath(ann, tier, node).flatMap(([a, tr]) => childrenOn(a, tr, [node]));
      for (const a of all) fieldRead.add(a);
      const found = withoutMarks(node, all);
      if (found.length > 1) {
        if (filledOf(found) > 1) severalJoined.set(node, (severalJoined.get(node) ?? 0) + 1);
        return found
          .map((a) => String(a.value ?? '').trim())
          .filter(Boolean)
          .join(' ');
      }
      return found[0]?.value?.trim() ?? '';
    };

    // One phrase's text and its words, from the word tier. A word with no
    // text of its own whose annotation directly below holds only punctuation
    // is punctuation (FLEx's, which ELAN's import writes on a tier below the
    // word): it goes into the text as punctuation and is not a word. Word
    // spans are where the join put each word, found in order, so nothing is
    // matched.
    const rebuildFromWords = (uttAnn, uttTier) => {
      const pieces = [];
      const words = [];
      let unplaced = 0;
      for (const w of wordsOn(uttAnn, uttTier)) {
        const form = String(w.value ?? '')
          .replace(SPACES, ' ')
          .trim();
        if (form) {
          pieces.push({ kind: 'word', text: form });
          words.push({ ann: w, form });
          continue;
        }
        const punct = (childrenByParent.get(w.id) || [])
          .map(({ ann }) => String(ann.value ?? '').trim())
          .find((v) => PUNCTUATION.test(v));
        if (punct) pieces.push({ kind: 'punct', text: punct });
        else unplaced += 1;
      }
      const text = joinPhrase(pieces).trimEnd();
      const at = [];
      let cursor = 0;
      for (const piece of pieces) {
        const found = text.indexOf(piece.text, cursor);
        if (piece.kind === 'word') at.push(found);
        cursor = found + piece.text.length;
      }
      return {
        text,
        words: words.map(({ ann, form }, i) => ({ ann, at: at[i], length: form.length })),
        unplaced,
      };
    };

    // --- what the file holds that no parent reaches ----------------------
    // Counted on the mapped tiers below the sentences only: an unmapped tier
    // is counted whole as skipped, and an utterance is read from its own tier.
    const utteranceTierIds = new Set(utteranceNodes.flatMap((n) => n.tierIds));
    const counted = (tier) => mappedTiers.has(tier.id) && !utteranceTierIds.has(tier.id);
    const filled = (ann) => String(ann.value ?? '').trim() !== '';
    const tierById = new Map(eaf.tiers.map((tier) => [tier.id, tier]));
    // A tier named as the other warnings name it, by its row in Tiers.
    const labelOf = (tier) => {
      const node = nodes.find((n) => n.tierIds?.includes(tier.id));
      return node ? shownLabel(node) : tier.baseName || tier.id;
    };
    const timeChildTiers = new Map();
    for (const tier of eaf.tiers) {
      const st = stereotypeOf(eaf, tier);
      if (!tier.parentRef || !st || !isAlignableStereotype(st)) continue;
      if (!timeChildTiers.has(tier.parentRef)) timeChildTiers.set(tier.parentRef, []);
      timeChildTiers.get(tier.parentRef).push(tier);
    }
    // The values on mapped tiers anywhere below one annotation.
    const lostUnder = (ann, tier, seen = new Set()) => {
      if (seen.has(ann.id)) return 0;
      seen.add(ann.id);
      const kids = [
        ...(childrenByParent.get(ann.id) || []),
        ...(timeChildTiers.get(tier.splitFrom ?? tier.id) || []).flatMap((ct) =>
          (placementOf(ct, tier).childrenOf.get(ann.id) || []).map((a) => ({ ann: a, tier: ct })),
        ),
      ];
      return kids.reduce(
        (n, k) =>
          n +
          (counted(k.tier) && filled(k.ann) ? counting([k.ann]) : 0) +
          lostUnder(k.ann, k.tier, seen),
        0,
      );
    };
    // Per mapped tier: a time-aligned annotation in no annotation of its
    // parent tier, a reference to an annotation the file does not have, and a
    // time-aligned annotation on a dependent tier whose type the file does not
    // declare, which is read by reference and so never found.
    const unreadAnnotations = () => {
      const out = [];
      for (const tier of eaf.tiers) {
        if (!counted(tier)) continue;
        const parent = tier.parentRef ? tierById.get(tier.parentRef) : null;
        const st = stereotypeOf(eaf, tier);
        const anns = tier.annotations.filter(filled);
        if (parent && st && isAlignableStereotype(st)) {
          const { placed } = placementOf(tier, parent);
          const n = counting(anns.filter((a) => a.kind === 'alignable' && !placed.has(a)));
          if (n) {
            out.push(
              change(
                message(
                  '{tier}: {n, plural, one {# value lies} other {# values lie}} in no annotation of {parent}, so {n, plural, one {it is} other {they are}} not imported.',
                  { tier: labelOf(tier), n, parent: labelOf(parent) },
                ),
                CHANGE.NOT_HELD,
                { n, names: [labelOf(tier)] },
              ),
            );
          }
        }
        const dangling = counting(anns.filter((a) => a.ref && !tierOfAnnotation.has(a.ref)));
        if (dangling) {
          out.push(
            change(
              message(
                '{tier}: skipped {n, plural, one {# annotation that refers} other {# annotations that refer}} to an annotation the file does not have.',
                { tier: labelOf(tier), n: dangling },
              ),
              CHANGE.STRAY_ANNOTATIONS,
              { n: dangling, names: [labelOf(tier)] },
            ),
          );
        }
        // A reference to an annotation of another tier that readEaf could not
        // point at one of the parent tier (referToParentTier).
        const astray = parent
          ? counting(
              anns.filter(
                (a) =>
                  a.kind === 'ref' &&
                  a.ref &&
                  tierOfAnnotation.has(a.ref) &&
                  (tierOfAnnotation.get(a.ref).splitFrom ?? tierOfAnnotation.get(a.ref).id) !==
                    tier.parentRef,
              ),
            )
          : 0;
        if (astray) {
          out.push(
            change(
              message(
                '{tier}: skipped {n, plural, one {# annotation that refers} other {# annotations that refer}} to an annotation outside {parent}.',
                { tier: labelOf(tier), n: astray, parent: labelOf(parent) },
              ),
              CHANGE.STRAY_ANNOTATIONS,
              { n: astray, names: [labelOf(tier)] },
            ),
          );
        }
        if (parent && !Object.hasOwn(eaf.linguisticTypes || {}, tier.typeRef)) {
          const n = counting(anns.filter((a) => a.kind === 'alignable'));
          if (n) {
            out.push(
              change(
                message(
                  '{tier}: skipped {n, plural, one {# annotation} other {# annotations}}. Its tier type {type} is not declared in the file.',
                  { tier: labelOf(tier), n, type: tier.typeRef },
                ),
                CHANGE.STRAY_ANNOTATIONS,
                { n, names: [labelOf(tier)] },
              ),
            );
          }
        }
      }
      return out;
    };

    // Word forms: the mapped tier, whitespace collapsed as the utterance's
    // is, so a word holding a tab or a line break is still found in the text.
    const formsOf = (anns) =>
      anns.map((a) =>
        String(a.value ?? '')
          .replace(SPACES, ' ')
          .trim(),
      );
    // Whether the word forms that hold text are all found in `text`, in
    // order, none cutting a word of it (as the words are then placed).
    const exactly = (t, forms) => {
      const exact = foldedSurfaces(t, 0, t.length, forms);
      return exact && !cutsAWord(t, exact.spans) ? exact.spans : null;
    };
    const placesExactly = (text, forms) => {
      const spelled = placingSpelling(text, forms, exactly);
      return exactly(spelled.text, spelled.forms) !== null;
    };
    // --- collect the utterances, in the order TIME_ORDER places them -------
    // A sentence tier whose text is written from its words (fromWordsTiers)
    // takes each sentence's text from the word tier, as FLEx writes a phrase
    // and as the .flextext importer rebuilds one. The sentence tier's own
    // value may be an id (DoReCo's `ref`), a segment number, or another
    // spelling of the text that leaves out the words an analysis adds ("[0]")
    // and joins what the words split ("jama" for "ja-ma"), so no word could
    // be placed in it faithfully: it is kept as a field instead. A sentence
    // with no words takes its own value as its text.
    //
    // A sentence of a tier read from its own values whose words are not all
    // found in its text, in order, takes its text from its words, whatever a
    // person chose: a word is never placed by position on text it does not
    // match, which put glosses under the wrong words and dropped the last
    // ones. Its own value is kept as a field, and the sentences are counted
    // (differing). Only that sentence: a word tier that leaves a word blank
    // in another sentence still has it placed in that sentence's text.
    const utterances = [];
    const blankUtterances = [];
    const differing = new Map();
    let unplacedWords = 0;
    const utteranceTiers = tiersOfNodes(eaf, utteranceNodes);
    // A sentence tier with a word tier somewhere under it.
    const underWords = new Set();
    for (const w of tiersOfNodes(eaf, wordNodes)) {
      // An empty word tier changes nothing in its file: the words are made
      // from the text, as in a file with no word tier (the owner's rule J).
      // Our own export of a document with no words says so (noWords).
      if (!w.annotations.length && !eaf.noWords) continue;
      let up = w.parentRef ? tierById.get(w.parentRef) : null;
      for (let guard = 0; up && guard < 50; guard += 1) {
        underWords.add(up.id);
        up = up.parentRef ? tierById.get(up.parentRef) : null;
      }
    }
    const hasWordTier = (tier) => underWords.has(tier.id);
    const speakerOfTier = tierSpeakers(utteranceTiers);
    for (const tier of utteranceTiers) {
      const ownTier = !fromWordsTiers.has(tier.id) && wordNodes.length > 0;
      for (const ann of tier.annotations) {
        let differs = false;
        if (ownTier) {
          const own = String(ann.value ?? '')
            .replace(SPACES, ' ')
            .trim();
          if (own) {
            const forms = formsOf(wordsOn(ann, tier));
            const named = forms.filter(Boolean);
            differs = named.length > 0 && !placesExactly(own, named);
          }
        }
        const fromWords = fromWordsTiers.has(tier.id) || differs;
        const built = fromWords ? rebuildFromWords(ann, tier) : null;
        if (differs && built?.text) {
          const node = nodeOfTier.get(tier.id);
          differing.set(node, (differing.get(node) ?? 0) + 1);
        }
        if (built) unplacedWords += built.unplaced;
        const rebuilt = built?.text ? built : null;
        // A blank annotation is a placeholder ELAN users leave behind. It has
        // no transcription to anchor a sentence to, and keeping one would put a
        // zero-width token in the sentence partition (which the server refuses)
        // or a sentence holding nothing but the newline joining its neighbours.
        if (!(rebuilt ? rebuilt.text : String(ann.value ?? '').trim())) {
          blankUtterances.push({ ann, tier });
          continue;
        }
        const speaker = tier.participant || speakerOfTier.get(tier.id) || null;
        // A sentence of such a tier with no words takes its own value as its
        // text, and has no words: its value is not lined up with a blank word.
        utterances.push({
          ann,
          tier,
          speaker,
          rebuilt,
          ownText: fromWords && !rebuilt,
          differs: differs && !!rebuilt,
        });
      }
    }
    if (blankUtterances.length) {
      // The sentence tiers by the names the file gives them, and the file,
      // since a batch's warnings are read together.
      const blankTiers = [...new Set(blankUtterances.map((u) => u.tier.id))];
      const where = {
        tierCount: blankTiers.length,
        tiers: blankTiers.map((id) => `"${id}"`).join(', '),
        file: eaf.fileName,
      };
      docWarnings.push(
        change(
          message(
            'Skipped {n, plural, one {# empty annotation} other {# empty annotations}} on {tierCount, plural, one {the tier} other {the tiers}} {tiers} in {file}.',
            { n: blankUtterances.length, ...where },
          ),
          CHANGE.EMPTY_ANNOTATIONS,
          { n: blankUtterances.length, names: blankTiers },
        ),
      );
      // A top tier set to a value on each sentence by its times (an id)
      // loses its value on an empty sentence too, and what hangs under it.
      const onBlank = (u, seen) =>
        [...onTimes.values()].reduce((n, at) => {
          const a = at.get(`${u.tier.participant ?? ''}\u0000${u.ann.beginMs}\u0000${u.ann.endMs}`);
          if (!a || claimedBy.has(a)) return n;
          return (
            n +
            (filled(a) ? counting([a]) : 0) +
            lostUnder(a, tierOfAnnotation.get(a.id) ?? u.tier, seen)
          );
        }, 0);
      // One set of annotations seen for each sentence: a sentence tier in
      // time under its id tier is not counted twice.
      const under = blankUtterances.reduce((n, u) => {
        const seen = new Set();
        return n + lostUnder(u.ann, u.tier, seen) + onBlank(u, seen);
      }, 0);
      if (under) {
        docWarnings.push(
          change(
            message(
              'Skipped {n, plural, one {# annotation} other {# annotations}} under empty annotations on {tierCount, plural, one {the tier} other {the tiers}} {tiers} in {file}.',
              { n: under, ...where },
            ),
            CHANGE.UNDER_EMPTY,
            { n: under, names: blankTiers },
          ),
        );
      }
    }
    docWarnings.push(...unreadAnnotations());
    // A sentence that is only a mark, of no letter or digit or all in angle
    // brackets as a pause mark ("<p:>") is, is kept as it is, and said, with
    // the marks it is made of.
    const markOnly = utterances.filter((u) => {
      const text = (u.rebuilt ? u.rebuilt.text : String(u.ann.value ?? '')).trim();
      return !/[\p{L}\p{N}]/u.test(text) || /^<[^<>]*>$/u.test(text);
    });
    if (markOnly.length) {
      const markTiers = [...new Set(markOnly.map((u) => u.tier.id))];
      const marks = [
        ...new Set(
          markOnly.map((u) => (u.rebuilt ? u.rebuilt.text : String(u.ann.value ?? '')).trim()),
        ),
      ];
      docWarnings.push(
        change(
          message(
            '{n, plural, one {# sentence is} other {# sentences are}} only a mark, such as {marks}, on {tierCount, plural, one {the tier} other {the tiers}} {tiers}.',
            {
              n: markOnly.length,
              marks: marks
                .slice(0, 3)
                .map((m) => `"${m}"`)
                .join(', '),
              tierCount: markTiers.length,
              tiers: markTiers.map((id) => `"${id}"`).join(', '),
            },
          ),
          CHANGE.MARKS_ONLY,
          { n: markOnly.length, names: markTiers },
        ),
      );
    }
    if (unplacedWords) {
      docWarnings.push(
        change(
          message(
            'Skipped {n, plural, one {# empty word that is} other {# empty words that are}} not punctuation.',
            { n: unplacedWords },
          ),
          CHANGE.EMPTY_WORDS,
          { n: unplacedWords },
        ),
      );
    }

    // --- synthesize the baseline -------------------------------------------
    const pieces = [];
    let bodyU16 = '';
    for (const u of orderUtterances(utterances)) {
      let text = u.rebuilt
        ? u.rebuilt.text
        : String(u.ann.value ?? '')
            .replace(SPACES, ' ')
            .trim();
      // A word that begins or ends inside a character of the utterance (a
      // tone mark that is a word of its own) is found in it only decomposed
      // (placingSpelling), and the piece is then read decomposed throughout.
      let decomposed = false;
      if (!u.rebuilt && wordNodes.length && text) {
        const forms = formsOf(wordsOn(u.ann, u.tier));
        const spelled = placingSpelling(text, forms, exactly);
        ({ text, decomposed } = spelled);
      }
      const beginU16 = bodyU16.length;
      bodyU16 += text;
      pieces.push({ ...u, text, decomposed, beginU16, endU16: bodyU16.length });
      bodyU16 += '\n';
    }
    // As the piece is spelled: decomposed where it was read so.
    const spelledAs = (piece, s) => (piece.decomposed ? String(s ?? '').normalize('NFD') : s);
    for (const piece of pieces) {
      const key = nodeOfTier.get(piece.tier.id).key;
      const text = (stats.textSource[key] ??= {
        sentences: 0,
        fromWords: 0,
        differs: 0,
        first: null,
        files: [],
      });
      text.sentences += 1;
      if (piece.rebuilt) {
        text.fromWords += 1;
        if (!text.files.includes(eaf.fileName)) text.files.push(eaf.fileName);
      }
      // A sentence whose own text does not hold its words takes its text
      // from them though "Text from this tier" is chosen: counted on the
      // row, and the first shown on asking (the owner's ruling of
      // 2026-12-19).
      if (piece.differs) {
        text.differs += 1;
        text.first ??= { file: eaf.fileName, annotation: piece.ann.id };
      }
    }
    const body = bodyU16.replace(/\n$/, '');
    const toCp = makeCpIndexer(body);
    // The sentence layer PARTITIONS the text, so the sentence tokens have to
    // tile [0, len) exactly. Each sentence therefore absorbs the newline that
    // joins it to the next one, and the last runs to the end of the body. The
    // piece's own endU16 stays the text-only extent, which is what words and
    // alignments are placed against.
    pieces.forEach((piece, i) => {
      piece.sentEndU16 = i + 1 < pieces.length ? pieces[i + 1].beginU16 : body.length;
    });

    // --- sentences, words, morphemes ---------------------------------------
    const sentences = [];
    // Sentences whose kept value a field tier of the same name replaced.
    const keptOverwritten = { sentences: 0, fields: new Set() };
    const words = [];
    // Words whose text holds a space, from a tier that has them so.
    let spaced = 0;
    // A word tier that carries its own times (Included_In or Time_Subdivision)
    // gives the words and nothing finer: the sentence keeps one segment, and
    // each word's own start and end are not kept. Left out for now by the
    // owner's ruling of 2026-12-17. In the long term Plaid is to hold
    // alignments arbitrarily finer than the phrase (per word and below), and
    // this is where a timed word tier would give them.
    const alignments = [];
    // The utterance each segment is in, by number, for the time rule's warnings.
    const alignmentUtterances = [];
    // Time segments that match no word of their sentence, by their tier's
    // label, said once for each tier.
    const unplacedSegments = new Map();
    // Words and morphemes imported from a tier with times of its own, whose
    // times are not kept, said once each.
    let wordTimes = 0;
    let morphTimes = 0;
    // Sentences of a time-aligned annotation whose slot holds no time.
    let untimed = 0;
    const pushAlignment = (si, a) => {
      alignments.push(a);
      alignmentUtterances.push(si + 1);
    };

    pieces.forEach((piece, si) => {
      const fields = {};
      // The own value of a sentence tier written from its words, when the
      // words made the text. A field tier of the same name is the same field:
      // its value is written after, and a sentence where both have one is
      // counted and said (keptOverwritten).
      let kept = null;
      if (piece.rebuilt && (keptTiers.has(piece.tier.id) || piece.differs)) {
        const own = String(piece.ann.value ?? '').trim();
        kept = nameOf(nodeOfTier.get(piece.tier.id));
        if (own) fields[kept] = own;
        else kept = null;
      }
      for (const node of sentFieldNodes) {
        const v = fieldValueOn(piece.ann, piece.tier, node);
        if (!v) continue;
        const name = nameOf(node);
        if (name === kept && fields[name] !== v) {
          keptOverwritten.sentences += 1;
          keptOverwritten.fields.add(name);
          stats.keptReplaced.values += 1;
          stats.keptReplaced.fields.add(name);
        }
        fields[name] = v;
      }
      // `annotation` names the file's annotation the sentence is, which the
      // import screen draws beside it. The plan writes none of it.
      sentences.push({
        begin: toCp(piece.beginU16),
        end: toCp(piece.sentEndU16),
        fields,
        annotation: piece.ann.id,
      });
      if (piece.speaker) stats.speakers.add(piece.speaker);

      // Time alignment: a dedicated tier when one is mapped, else the utterance
      // itself. Segments carry their own times but no text position, so they
      // are placed inside the utterance the same way words are.
      if (
        piece.text &&
        piece.ann.slotIndex != null &&
        (piece.ann.beginMs == null || piece.ann.endMs == null)
      ) {
        untimed += 1;
      }
      if (!alignmentNodes.length) {
        if (piece.ann.beginMs !== null && piece.ann.endMs !== null && piece.text) {
          pushAlignment(si, {
            begin: toCp(piece.beginU16),
            end: toCp(piece.endU16),
            timeBegin: beginOf(piece.ann),
            timeEnd: endOf(piece.ann),
            speaker: piece.speaker,
          });
        }
      } else {
        // Included_In / Time_Subdivision children are alignable annotations, so
        // they hold no ANNOTATION_REF: they belong to the utterance whose time
        // interval contains them, on the tier that declares it as parent.
        const segments = childrenOn(piece.ann, piece.tier, alignmentNodes);
        const spans = alignSegments(
          body,
          piece.beginU16,
          piece.endU16,
          segments.map((s) => spelledAs(piece, s.value)),
        );
        // A segment whose time is no stretch of the recording is left out
        // here, before the utterance's own time is fallen back on, and said
        // once for the utterance.
        // A segment that matches no word of its sentence, such as a pause
        // mark or a blank, is skipped and counted on its tier's row, and the
        // others keep their times (the owner's ruling of 2026-12-19). The
        // sentence then runs from its first to its last timed segment. There
        // is no list of marks: the only test is the match.
        let badTimes = 0;
        const sides = segmentSides(segments, piece.ann);
        const found = [];
        segments.forEach((seg, i) => {
          const span = spans[i];
          if (!span || span.beginU16 >= span.endU16) {
            const of = tierOfAnnotation.get(seg.id);
            const node = alignmentNodeOf.get(of?.id) ?? alignmentNodeOf.get(of?.splitFrom);
            const label = node ? shownLabel(node) : '';
            unplacedSegments.set(label, (unplacedSegments.get(label) ?? 0) + 1);
            return;
          }
          const times = { timeBegin: sides[i][0], timeEnd: sides[i][1] };
          if (timeProblem(times)) {
            badTimes += 1;
            return;
          }
          found.push({
            begin: toCp(span.beginU16),
            end: toCp(span.endU16),
            ...times,
            speaker: piece.speaker,
          });
        });
        const placed = found.length;
        found.forEach((a) => pushAlignment(si, a));
        if (badTimes) {
          docWarnings.push(
            change(
              message(
                '{bad, plural, one {Utterance {n}: # of its time segments ends before or where it starts, or starts before 0. Its time is not imported.} other {Utterance {n}: # of its time segments end before or where they start, or start before 0. Their times are not imported.}}',
                { n: si + 1, bad: badTimes },
              ),
              CHANGE.BAD_TIMES,
              { n: badTimes },
            ),
          );
        }
        // A segment tier that shares no text with the utterance (an independent
        // transcription rather than a subdivision of this one) leaves the
        // utterance unaligned, so fall back to its own coarser time span rather
        // than losing the alignment altogether.
        if (placed === 0 && piece.ann.beginMs !== null && piece.ann.endMs !== null && piece.text) {
          pushAlignment(si, {
            begin: toCp(piece.beginU16),
            end: toCp(piece.endU16),
            timeBegin: beginOf(piece.ann),
            timeEnd: endOf(piece.ann),
            speaker: piece.speaker,
          });
        }
      }

      if (!piece.text) return;

      // Word forms: the mapped tier, or the Tokenize tab's words of the
      // utterance when the corpus has no word tier at all (very common: a
      // transcription and a translation, nothing else).
      let wordSpans;
      let wordAnns = [];
      if (piece.ownText) {
        wordSpans = [];
      } else if (piece.rebuilt) {
        wordAnns = piece.rebuilt.words.map((w) => w.ann);
        wordSpans = piece.rebuilt.words.map((w) => ({
          beginU16: piece.beginU16 + w.at,
          endU16: piece.beginU16 + w.at + w.length,
        }));
      } else if (wordNodes.length && hasWordTier(piece.tier)) {
        wordAnns = wordsOn(piece.ann, piece.tier);
        const forms = formsOf(wordAnns).map((f) => spelledAs(piece, f));
        // Our own export writes each word as it stands in the text, so a word
        // that holds a space ("West Bengal") is placed where its text is. When
        // the forms are not all there in order, or would cut a word of the
        // text in two, the words are aligned run by run instead.
        const exact = foldedSurfaces(body, piece.beginU16, piece.endU16, forms);
        const aligned =
          exact && !cutsAWord(body, exact.spans)
            ? exact
            : alignWords(body, piece.beginU16, piece.endU16, forms);
        wordSpans = aligned.spans;
        // One sentence aligned by position, however many lines it has.
        aligned.warnings.forEach((w, k) => {
          docWarnings.push(
            change(
              message('Utterance {n}: {warning}', { n: si + 1, warning: w }),
              CHANGE.ALIGNED_BY_POSITION,
              { n: k ? 0 : 1 },
            ),
          );
        });
        // A Plaid word token is a RANGE over the baseline, not a form of its
        // own, and the matcher case-folds. So when the word tier spells a word
        // differently from the transcription it sits in, the transcription
        // wins and the word tier's spelling is gone. Say so: the alternative is
        // that "Oranje" becomes "oranje" and nothing anywhere mentions it.
        // Only worth saying when the alignment was otherwise clean. Once
        // alignWords has fallen back to position, every word after the first
        // discrepancy is sitting on the wrong text and would be reported here
        // as a respelling, which is both noise and a misdescription of what
        // happened. That case already has its own warning.
        if (!aligned.warnings.length) {
          const respelled = [];
          aligned.spans.forEach((span, wi) => {
            if (!span) return;
            const inText = body.slice(span.beginU16, span.endU16);
            const onTier = forms[wi];
            if (onTier && inText && !sameName(inText, onTier)) {
              respelled.push(`${isolate(nameKey(onTier))} → ${isolate(nameKey(inText))}`);
            }
          });
          if (respelled.length) {
            docWarnings.push(
              change(
                message(
                  'Utterance {n}: the word tier spells {words, plural, one {# word} other {# words}} differently from the text, and the text wins ({examples}).',
                  {
                    n: si + 1,
                    words: respelled.length,
                    examples: `${respelled.slice(0, 4).join(', ')}${respelled.length > 4 ? ', …' : ''}`,
                  },
                ),
                CHANGE.RESPELLED,
                { n: respelled.length },
              ),
            );
          }
        }
      } else {
        // The words the Tokenize tab would make of the utterance, under the
        // rule of the project the import writes into. So too where some
        // tier is the words but none is under this sentence's tier (one
        // speaker's tree has words, another's has none): its sentences are
        // read as in a file with no word tier, never left without words.
        const whole = [{ start: 0, end: cpLength(piece.text) }];
        const u16 = (cp) => piece.beginU16 + cpSlice(piece.text, 0, cp).length;
        wordSpans = tokenizeText(piece.text, ignoredTokens, whole).map((t) => ({
          beginU16: u16(t.begin),
          endU16: u16(t.end),
        }));
      }

      wordSpans.forEach((span, wi) => {
        if (!span || span.beginU16 >= span.endU16) return;
        const ann = wordAnns[wi] ?? null;
        const annTier = ann ? (tierOfAnnotation.get(ann.id) ?? piece.tier) : piece.tier;
        // A word with times of its own: Plaid keeps no times finer than a
        // sentence's segments, so they are counted (RP15 H1, RP16 H4).
        if (ann && ann.beginMs != null && ann.endMs != null && timedTier(annTier)) wordTimes += 1;
        const wordFields = {};
        if (ann) {
          for (const node of wordFieldNodes) {
            const v = fieldValueOn(ann, annTier, node);
            if (v) wordFields[nameOf(node)] = v;
          }
          // Orthography values ride in token metadata under their orthography key,
          // the convention the editor and the other importers share.
          for (const node of orthographyNodes) {
            const v = fieldValueOn(ann, annTier, node);
            if (v) wordFields[orthographyKey(nameOf(node))] = v;
          }
        }
        const morphAnns = ann ? childrenOn(ann, annTier, morphNodes) : [];
        const read = morphAnns.map((mAnn) => {
          const mTier = tierOfAnnotation.get(mAnn.id) ?? annTier;
          if (mAnn.beginMs != null && mAnn.endMs != null && timedTier(mTier)) morphTimes += 1;
          // A morph type tier names the type (FLEx's own words, "suffix"),
          // and the markers that type writes come off the form. Without one,
          // or with a type FLEx does not have, the markers say what they can.
          const named = morphTypeNodes.map((node) => fieldValueOn(mAnn, mTier, node)).find(Boolean);
          // Only on a morph with a form: a blank template morph is not made an
          // analysis by the type written beside it.
          const raw = String(mAnn.value ?? '').trim();
          const typed = named && raw ? readAffixMarkers(named, raw) : null;
          const { form, morphType } = typed?.morphType ? typed : readMorphForm(mAnn.value);
          const mFields = {};
          for (const node of morphFieldNodes) {
            const v = fieldValueOn(mAnn, mTier, node);
            if (v) mFields[nameOf(node)] = v;
          }
          const markedType = morphType ? null : markedTypeOf(raw);
          return { form, morphType, markedType, fields: mFields, raw, named };
        });
        // A template-made corpus (FieldWorks writes one) carries a morph
        // annotation under every word whether or not anyone has segmented it.
        // One that says nothing at all is dropped, so the word reads as
        // unanalyzed and shows its own text where its morpheme goes. A word's
        // only morpheme with a gloss and no form keeps the gloss, and its null
        // form falls back to the word. Among several, a blank form stays
        // blank: the word's text would be wrong there.
        const kept = read.filter((m) => m.form || m.morphType || Object.keys(m.fields).length);
        // One morph that is only the word again, with no type and no values,
        // is no segmentation: our own export writes one for every word nobody
        // segmented, and an unsegmented word has no morpheme of its own. A
        // morph spelled exactly as its word is the word again too, joint and
        // all, so a truncated word such as "go-" stays unanalyzed.
        const [only] = kept;
        const text = body.slice(span.beginU16, span.endU16);
        const bare =
          kept.length === 1 &&
          !Object.keys(only.fields).length &&
          ((!only.morphType && sameName(only.form, text)) ||
            (!only.named && sameName(only.raw, text.trim())));
        let morphemes = kept.map(({ form, morphType, markedType, fields }) => ({
          form,
          morphType,
          fields,
          ...(markedType ? { markedType } : {}),
        }));
        if (bare) morphemes = [];
        else if (kept.length === 1 && !only.form) morphemes = [{ ...morphemes[0], form: null }];
        // Counted as the project's documents list counts words: never one
        // the ignored-tokens rule skips, such as punctuation alone.
        if (!isTokenIgnored(body.slice(span.beginU16, span.endU16).trim(), ignoredTokens)) {
          stats.words += 1;
        }
        if (/\s/u.test(body.slice(span.beginU16, span.endU16))) spaced += 1;
        words.push({
          begin: toCp(span.beginU16),
          end: toCp(span.endU16),
          sentenceIndex: si,
          fields: wordFields,
          morphemes,
        });
        stats.morphemes += morphemes.length;
      });
    });
    if (spaced) {
      docWarnings.push(
        change(
          message(
            '{n, plural, one {# word holds a space: it is one word, as its tier has it.} other {# words hold a space: each is one word, as its tier has it.}}',
            { n: spaced },
          ),
          CHANGE.WORDS_WITH_SPACES,
          { n: spaced },
        ),
      );
    }
    for (const [node, n] of differing) {
      differed.add(node);
      docWarnings.push(
        change(
          message(
            '{n, plural, one {# sentence of “{tier}” takes its text from the words, which are not all found in its text.} other {# sentences of “{tier}” take their text from the words, which are not all found in their text.}} That text is kept as the field “{field}”.',
            { n, tier: shownLabel(node), field: nameOf(node) },
          ),
          CHANGE.TEXT_DIFFERS,
          { n, names: [shownLabel(node)] },
        ),
      );
    }
    // Said where other sentences of the file have times: a file with none
    // (placeholders) says so on its own.
    if (untimed && untimed < sentences.length) {
      docWarnings.push(
        change(
          message(
            '{n, plural, one {# sentence has a time slot that holds no time, and is imported without a time.} other {# sentences have a time slot that holds no time, and are imported without a time.}}',
            { n: untimed },
          ),
          CHANGE.BAD_TIMES,
          { n: untimed },
        ),
      );
    }
    if (wordTimes) {
      docWarnings.push(
        change(
          message(
            '{n, plural, one {# word has times of its own, which are not kept: Plaid keeps no times finer than the segments of a sentence.} other {# words have times of their own, which are not kept: Plaid keeps no times finer than the segments of a sentence.}}',
            { n: wordTimes },
          ),
          CHANGE.WORD_TIMES,
          { n: wordTimes },
        ),
      );
    }
    if (morphTimes) {
      docWarnings.push(
        change(
          message(
            '{n, plural, one {# morpheme has times of its own, which are not kept: Plaid keeps no times finer than the segments of a sentence.} other {# morphemes have times of their own, which are not kept: Plaid keeps no times finer than the segments of a sentence.}}',
            { n: morphTimes },
          ),
          CHANGE.MORPHEME_TIMES,
          { n: morphTimes },
        ),
      );
    }
    for (const [label, n] of unplacedSegments) {
      docWarnings.push(
        change(
          message(
            '{n, plural, one {# time segment of {tier} matches no word of its sentence and is not imported.} other {# time segments of {tier} match no word of their sentences and are not imported.}} The other segments keep their times.',
            { n, tier: `"${label}"` },
          ),
          CHANGE.UNPLACED_SEGMENTS,
          { n, names: [label] },
        ),
      );
    }
    for (const [node, n] of onTwice) {
      docWarnings.push(
        change(
          message(
            '{n, plural, one {# value} other {# values}} of {tier} {n, plural, one {has} other {have}} the times of two sentences. Each is imported on the first of them only.',
            { tier: shownLabel(node), n },
          ),
          CHANGE.ON_TWO_SENTENCES,
          { n, names: [shownLabel(node)] },
        ),
      );
    }
    // A top tier set as a field of the document: every value of its tiers in
    // the file, marks too, in time order, joined by a line break, so none is
    // lost (the owner's rule O of 2026-12-20).
    const docValues = new Map();
    for (const node of documentFieldNodes) {
      const anns = tiersOfNodes(eaf, [node])
        .flatMap((tier) => tier.annotations)
        .filter((a) => String(a.value ?? '').trim())
        .map((a, i) => [a, i])
        .sort(([x, i], [y, j]) => (x.beginMs ?? Infinity) - (y.beginMs ?? Infinity) || i - j)
        .map(([a]) => a);
      for (const a of anns) fieldRead.add(a);
      const value = anns.map((a) => String(a.value).trim()).join('\n');
      if (value) docValues.set(node, value);
      if (anns.length > 1) {
        docWarnings.push(
          change(
            message(
              '{n, plural, one {# value of {tier} is} other {# values of {tier} are}} one field of the document, each on a line of its own.',
              { tier: shownLabel(node), n: anns.length },
            ),
            CHANGE.DOCUMENT_JOINED,
            { n: anns.length, names: [shownLabel(node)] },
          ),
        );
      }
    }
    // The values of a field tier no field took, as under an annotation not
    // imported or none at all, by tier. A top tier's taken twice are
    // counted as such (onTwice).
    for (const node of [
      ...documentFieldNodes,
      ...sentFieldNodes,
      ...wordFieldNodes,
      ...morphFieldNodes,
      ...morphTypeNodes,
      ...orthographyNodes,
    ]) {
      const n = tiersOfNodes(eaf, [node])
        .flatMap((tier) => tier.annotations)
        .filter(
          (a) =>
            String(a.value ?? '').trim() &&
            !fieldRead.has(a) &&
            !claimedBy.has(a) &&
            !countedAnns.has(a),
        ).length;
      if (!n) continue;
      docWarnings.push(
        change(
          message(
            '{n, plural, one {# value} other {# values}} of {tier} {n, plural, one {is} other {are}} under no annotation imported, and not imported.',
            { tier: shownLabel(node), n },
          ),
          CHANGE.LEFT_OUT,
          { n, names: [shownLabel(node)] },
        ),
      );
    }
    for (const [node, n] of marksDropped) {
      docWarnings.push(
        change(
          message(
            '{n, plural, one {# mark of {tier}, such as a pause, beside a value in one sentence is not imported.} other {# marks of {tier}, such as a pause, beside a value in one sentence are not imported.}}',
            { tier: shownLabel(node), n },
          ),
          CHANGE.LEFT_OUT,
          { n, names: [shownLabel(node)] },
        ),
      );
    }
    for (const [node, n] of severalJoined) {
      docWarnings.push(
        change(
          message(
            '{tier} has several values under one annotation in {n, plural, one {# place} other {# places}}. They are joined with a space.',
            { tier: shownLabel(node), n },
          ),
          CHANGE.SEVERAL_JOINED,
          { n, names: [shownLabel(node)] },
        ),
      );
    }
    if (keptOverwritten.sentences) {
      docWarnings.push(
        change(
          message(
            '{n, plural, one {# sentence has a value} other {# sentences have values}} both in the sentence tier and in the field tier “{fields}”, which name one field. The field tier’s value is imported, not the sentence tier’s.',
            { n: keptOverwritten.sentences, fields: [...keptOverwritten.fields].join('”, “') },
          ),
          CHANGE.FIELD_WINS,
          { n: keptOverwritten.sentences, names: [...keptOverwritten.fields] },
        ),
      );
    }

    // A file our own export gave placeholder times to, none of them changed
    // since: readEaf read its slots as having no values.
    if (eaf.placeholderTimes) {
      docWarnings.push(
        change(
          message(
            "The file's times are all still the placeholders a Plaid export gave it, so no time alignment is imported.",
          ),
          CHANGE.PLACEHOLDER_TIMES,
          { n: 1 },
        ),
      );
    }

    for (const d of eaf.duplicateTiers ?? []) {
      docWarnings.push(
        change(
          message(
            'Two tiers are named “{tier}”: the {n, plural, one {# value} other {# values}} of the second {n, plural, one {is} other {are}} not imported.',
            { tier: d.id, n: d.values },
          ),
          CHANGE.LEFT_OUT,
          { n: d.values, names: [d.id] },
        ),
      );
    }
    if (eaf.missingSlots) {
      docWarnings.push(
        change(
          message(
            '{n, plural, one {# annotation names a time slot the file does not have. Its time is not imported.} other {# annotations name a time slot the file does not have. Their times are not imported.}}',
            { n: eaf.missingSlots },
          ),
          CHANGE.BAD_TIMES,
          { n: eaf.missingSlots },
        ),
      );
    }

    stats.sentences += sentences.length;

    // Document metadata: the HEADER properties, minus the one that is the name
    // and minus ELAN's own bookkeeping, which means nothing outside ELAN.
    // Left out where the person chose so (keepProperties).
    const metadata = {};
    for (const [key, value] of Object.entries(eaf.properties || {})) {
      if (!keepProperties || key === 'documentName' || INTERNAL_PROPERTIES.has(key) || !value) {
        continue;
      }
      metadata[key] = value;
    }
    // A top tier set as a field of the document (a text's title): its one
    // value, under its name.
    for (const [node, value] of docValues) metadata[nameOf(node)] = value;
    if (recordMediaName && eaf.media.length) {
      const name = eaf.media[0].relativeUrl || eaf.media[0].url;
      if (name) metadata[MEDIA_FILE_FIELD] = String(name).split('/').pop();
    }

    // Composed as the server stores it with these tokens on it: an utterance
    // read decomposed keeps only the character a word edge falls inside so.
    // The times not kept are counted under Changes on import, by kind: a
    // time that is no stretch of the recording, or one overlapping another.
    const timeWarnings = [];
    const kept = keepTimeRule(alignments, alignmentUtterances, timeWarnings);
    for (const w of timeWarnings) {
      docWarnings.push(
        change(w, w.values?.problem ? CHANGE.BAD_TIMES : CHANGE.UNPLACED_SEGMENTS, { n: 1 }),
      );
    }
    stats.alignments += kept.length;
    stats.wordTimes += wordTimes;
    stats.morphTimes += morphTimes;
    const composed = composeOnEdges(
      body,
      [...sentences, ...words, ...kept].flatMap((t) => [t.begin, t.end]),
    );
    const moved = (t) => ({ ...t, begin: composed.at(t.begin), end: composed.at(t.end) });
    const media = documentMedia(eaf, mediaByFile, mediaTracks, docWarnings);
    // The Media file field names the recording the document got, which is
    // not the file's first when that one was not chosen.
    if (metadata[MEDIA_FILE_FIELD] && media.name) metadata[MEDIA_FILE_FIELD] = media.name;
    documents.push({
      id: eaf.fileName,
      name: eaf.documentName,
      metadata,
      body: composed.body,
      tokenEdges: composed.tokenEdges,
      sentences: sentences.map(moved),
      words: words.map(moved),
      alignments: kept.map(moved).map((a) =>
        media.origin
          ? {
              ...a,
              timeBegin: toSeconds(a.timeBegin * 1000 + media.origin),
              timeEnd: toSeconds(a.timeEnd * 1000 + media.origin),
            }
          : a,
      ),
      // The File the user picked for this .eaf, when they picked one (see
      // matchMediaFiles). The CLDF importer carries media as bytes because its
      // zip already holds them in memory; here the file is on disk and a
      // recording can be hundreds of megabytes, so the File itself rides along
      // and the upload streams it. Several chosen for one file are
      // `mediaTracks`, mixed into one recording by the engine.
      mediaFile: media.mediaFile,
      mediaTracks: media.mediaTracks,
      warnings: docWarnings,
    });
  }

  // Two files naming the same document both keep that name, as Plaid allows.

  const fieldsOf = (list, scope, name = nameOf) =>
    list.map((node) => ({ name: name(node), scope }));
  // Two nodes may deliberately carry the same field name (one tier per speaker),
  // and the project needs that span layer once, not twice.
  const dedupeFields = (list) => {
    const seen = new Set();
    return list.filter((f) => {
      const key = `${f.scope}:${f.name}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };
  return {
    documents,
    schema: {
      fields: dedupeFields([
        ...fieldsOf(keptNodes, 'Sentence'),
        ...fieldsOf(
          utteranceNodes.filter((n) => differed.has(n) && !keptNodes.includes(n)),
          'Sentence',
        ),
        ...fieldsOf(sentFieldNodes, 'Sentence'),
        ...fieldsOf(wordFieldNodes, 'Word'),
        ...fieldsOf(morphFieldNodes, 'Morpheme'),
      ]),
      orthographies: [...new Set(orthographyNodes.map(nameOf))],
      documentMetadata: [...new Set(documents.flatMap((d) => Object.keys(d.metadata)))].map(
        (name) => ({ name }),
      ),
    },
    stats: {
      ...stats,
      keptReplaced: {
        values: stats.keptReplaced.values,
        fields: [...stats.keptReplaced.fields].sort(byCodePoint),
      },
      speakers: [...stats.speakers].sort(byCodePoint),
      skipped: [...skipped.values()]
        .map((x) => ({
          label: x.label,
          values: x.values,
          tiers: [...x.tiers].sort(byCodePoint),
          files: [...x.files],
        }))
        .sort((a, b) => b.values - a.values),
    },
  };
}
