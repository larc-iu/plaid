// What the ELAN import reads from its files beside the annotations: the
// header properties kept as document fields, a morpheme's form and type
// from its marks, and which recording goes with which file. Pure. The
// documents themselves are written from the outcomes (writeDocuments.js).

import { entryForm } from '../../../client/entryForms.js';
import {
  ELAN_FIELD_NAMES_PROPERTY,
  ELAN_PLACEHOLDER_TIMES_PROPERTY,
  ELAN_NO_WORDS_PROPERTY,
  ELAN_WORD_TIMES_PROPERTY,
} from '../../domain/elanFieldNames.js';
import { nameKey } from '../../../ui/lib/nameKey.js';

// HEADER properties ELAN maintains for itself. They are not annotation and a
// user would only ever see them as noise in the document metadata panel.
// So are the exporter's own: which field a tier is, placeholder times, no
// words, and which annotation is the time of which word.
export const INTERNAL_PROPERTIES = new Set([
  // ELAN's own counter, by both names its versions write (RP16 L7).
  'lastUsedAnnotationId',
  'lastUsedAnnotation',
  'URN',
  ELAN_FIELD_NAMES_PROPERTY,
  ELAN_PLACEHOLDER_TIMES_PROPERTY,
  ELAN_NO_WORDS_PROPERTY,
  ELAN_WORD_TIMES_PROPERTY,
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

/** A media descriptor's recording by its file name, its escapes read out, or '' for none. */
export const recordingName = (d) => decodedName(descriptorName(d)) ?? descriptorName(d);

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
 * A file naming several recordings (one per speaker, say) has each matched,
 * never one File to two of them:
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
  // `mine` holds the files one .eaf has already, never given to it twice.
  const claim = (predicate, mine = []) =>
    pool.find((f, i) => (shared || !taken.has(i)) && !mine.includes(f) && predicate(f));
  // A name is matched as written (in one Unicode normalization) before it is
  // matched in any case, so of two recordings whose names differ only in
  // case, such as Story.wav and story.wav, each goes to the file that names
  // it in that case.
  const claimName = (n, mine) =>
    claim((f) => nameKey(f.name) === nameKey(n), mine) ||
    claim((f) => matchKey(f.name) === matchKey(n), mine);
  const claimStem = (n, mine) =>
    claim((f) => nameKey(rawStem(f.name)) === nameKey(rawStem(n)), mine) ||
    claim((f) => stem(f.name) === stem(n), mine);
  const miss = (name) => {
    if (name && !missing.some((m) => matchKey(m) === matchKey(name))) missing.push(name);
  };
  // Every name the files give first, then a file's own name, so a file
  // named after a recording never takes one another file names (M30).
  const named = (eafs || []).map((eaf) => {
    const matched = mediaDescriptors(eaf).map((d) => ({ ...d, file: null }));
    // Each recording by its whole name before any without its extension, so
    // of s.mp4 and s.wav the file s.wav is never taken for s.mp4.
    for (const by of [claimName, claimStem]) {
      for (const d of matched) {
        if (d.file) continue;
        const mine = matched.map((m) => m.file).filter(Boolean);
        const names = d.decoded ? [d.name, d.decoded] : [d.name];
        d.file = names.reduce((p, n) => p || by(n, mine), null) ?? null;
        if (d.file) taken.add(pool.indexOf(d.file));
      }
    }
    return { eaf, matched };
  });
  for (const { eaf, matched } of named) {
    // A file naming one recording, or none, may be named after it instead.
    if (matched.length <= 1 && !matched[0]?.file) {
      const pick = claimStem(eaf.fileName);
      if (pick) {
        byOwnName.add(eaf.fileName);
        taken.add(pool.indexOf(pick));
        if (matched.length) matched[0] = { ...matched[0], file: pick };
        else matched.push({ name: pick.name, mimeType: '', timeOrigin: null, file: pick });
      }
    }
    for (const t of matched) if (!t.file) miss(t.name);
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
