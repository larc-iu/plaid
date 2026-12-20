// The ELAN import as one table: a row for each tier of the batch (the rows of
// compareSchemas, one for a tier across files and speakers), each with what
// it becomes. Only what ELAN states fills a row (structuralOf): the rest is
// not chosen until a person or an assistant sets it through `setRow`, the
// one way in. Plaid IGT's import screen holds one of
// these, and an assistant's answer goes through the same function, so the
// two cannot disagree about what a setting does.
//
//   let t = startTable({ fields })
//   t = addFiles(t, parsed)
//   t = setRow(t, key, { becomes: BECOMES.GLOSSES })
//   const s = tableSession(t)             // what sessionBuild builds
//
// What a row may become depends only on where its tier sits: a top tier is
// the sentences or left out, a tier dividing the sentences the words, one
// dividing the words the morphemes, and a tier under the sentences, words or
// morphemes a value on each of them (under the morphemes also the glosses, or
// a value kept once per vocabulary entry). A tier under nothing imported can
// only be left out. So a row's choices follow from the rows above it, and a
// setting that no longer fits is kept and counts again once it fits.
//
// A setting is filed under the row's key, so it holds for that tier in every
// file of the batch. Nothing is guessed: no count, value or name of a tier
// sets it.

import { adoptBatch, emptySession, removeFile, TEXT_FROM } from './session.js';
import {
  belongingOf,
  OVER,
  placeAmong,
  unitsOf,
  insideTimesOf,
  onTimesOf,
  refOf,
  ROLES,
  shownLabels,
  tierIdsIn,
  timesFit,
  holderTierOf,
  holderTiersOf,
  isMark,
  oneEachOf,
  sameIntervalsOf,
} from './schema.js';
import { defaultFieldName, placeChildren } from './buildDocuments.js';
import { message } from '../../../messages.js';
import { byCodePoint } from '../../view/order.js';
import { nameKey } from '../../../ui/lib/nameKey.js';

/** What a row can become. Plain ids, never text for a person. */
export const BECOMES = Object.freeze({
  SENTENCES: 'sentences',
  WORDS: 'words',
  MORPHEMES: 'morphemes',
  GLOSSES: 'glosses',
  ENTRY: 'entry',
  ON_MORPHEME: 'onMorpheme',
  ON_WORD: 'onWord',
  ON_SENTENCE: 'onSentence',
  SPELLING: 'spelling',
  MORPH_TYPE: 'morphType',
  ON_DOCUMENT: 'onDocument',
  OUT: 'out',
});

const B = BECOMES;

/** The settings that take a name: a field's, or a spelling's. */
export const NAMED = new Set([
  B.ENTRY,
  B.ON_MORPHEME,
  B.ON_WORD,
  B.ON_SENTENCE,
  B.SPELLING,
  B.ON_DOCUMENT,
]);

/** The level of the field a setting fills, null for none. */
export const SCOPE_OF = Object.freeze({
  [B.GLOSSES]: 'Morpheme',
  [B.ENTRY]: 'Morpheme',
  [B.ON_MORPHEME]: 'Morpheme',
  [B.ON_WORD]: 'Word',
  [B.ON_SENTENCE]: 'Sentence',
});

const ROLE_OF = {
  [B.SENTENCES]: ROLES.UTTERANCE,
  [B.WORDS]: ROLES.WORD,
  [B.MORPHEMES]: ROLES.MORPHEME,
  [B.GLOSSES]: ROLES.MORPH_FIELD,
  [B.ENTRY]: ROLES.MORPH_FIELD,
  [B.ON_MORPHEME]: ROLES.MORPH_FIELD,
  [B.ON_WORD]: ROLES.WORD_FIELD,
  [B.ON_SENTENCE]: ROLES.SENTENCE_FIELD,
  [B.SPELLING]: ROLES.ORTHOGRAPHY,
  [B.MORPH_TYPE]: ROLES.MORPH_TYPE,
  [B.ON_DOCUMENT]: ROLES.DOCUMENT_FIELD,
  [B.OUT]: ROLES.OFF,
};

/** Why a row is left out, where a fixed rule says so. */
export const LEFT_OUT = Object.freeze({
  EMPTY: 'empty',
  NOT_UNDER: 'notUnder',
  UNDER_FIELD: 'underField',
  SEVERAL: 'several',
  ABOVE: 'above',
  NO_PARENT: 'noParent',
  POINTS: 'points',
  POINTS_ALONE: 'pointsAlone',
});

/** Who set a row: an assistant, or a person (whose rows an assistant changes only when answering their reply). */
export const BY = Object.freeze({ PERSON: 'person', ASSISTANT: 'assistant' });

/**
 * A table with no files.
 *
 * @param options.fields  the project's fields by level, `{Sentence: [name],
 *   Word: [name], Morpheme: [name]}`, the names a field's box suggests.
 * @param options.entryFields  the names of the entry fields of the
 *   vocabulary the import fills (entryFieldNames), which a row kept once per
 *   vocabulary entry may take.
 * @param options.glossField  the project's morpheme field tied to the
 *   entries' gloss, the field a tier set to Glosses fills, or null.
 */
export const startTable = (options = {}) => ({
  session: emptySession(),
  set: {},
  by: {},
  textFrom: {},
  options,
});

/**
 * Say where the text of a row set to Sentences comes from (TEXT_FROM): its
 * own values, or its words. Unsaid, a tier's text is its own, and from the
 * words only where its annotations are all blank (session.js sessionBuild).
 * Said by a person (`by`), the row is theirs from then on, though the
 * assistant set it first (the owner's ruling of 2026-12-19): a reply
 * changes nothing on it.
 */
export function setTextFrom(t, key, from, by = BY.PERSON) {
  const next = { ...t, textFrom: { ...t.textFrom, [key]: from } };
  if (by !== BY.PERSON) return next;
  // A row set by its preset is set as it is, now by the person.
  const becomes = t.set[key]?.becomes ?? rowsOf(t).find((r) => r.key === key)?.becomes;
  if (!becomes) return next;
  return {
    ...next,
    set: t.set[key] ? t.set : { ...t.set, [key]: { becomes } },
    by: { ...t.by, [key]: BY.PERSON },
  };
}

/**
 * Add parsed files to the batch. A file of a name the batch has is read
 * again from the new copy. The settings stand for the rows still there.
 */
export function addFiles(t, chosen) {
  const parsed = apartByName(chosen);
  const names = new Set(parsed.map((f) => f.fileName));
  const kept = (t.session.files ?? []).filter((f) => !names.has(f.fileName));
  const files = [...kept, ...withNameSpeakers(parsed, new Set(t.nameOff ?? []))];
  return { ...t, session: adoptBatch(t.session, files) };
}

// Files of one choice with the same name (from two folders) told apart:
// the second is "name (2).eaf", the third "name (3).eaf". A file chosen
// again later takes the place of the one of its name (addFiles).
function apartByName(files) {
  const taken = new Set(files.map((f) => f.fileName));
  const seen = new Set();
  return files.map((f) => {
    if (!seen.has(f.fileName)) {
      seen.add(f.fileName);
      return f;
    }
    const dot = f.fileName.lastIndexOf('.');
    const [stem, ext] =
      dot > 0 ? [f.fileName.slice(0, dot), f.fileName.slice(dot)] : [f.fileName, ''];
    let k = 2;
    while (taken.has(`${stem} (${k})${ext}`)) k += 1;
    const fileName = `${stem} (${k})${ext}`;
    taken.add(fileName);
    seen.add(fileName);
    return { ...f, fileName };
  });
}

/** Drop one file from the batch. */
export const dropFile = (t, fileName) => ({ ...t, session: removeFile(t.session, fileName) });

const TIMED = new Set(['Included_In', 'Time_Subdivision']);
const POINT_CHOICES = new Set([B.ON_SENTENCE, B.ON_WORD, B.ON_MORPHEME, B.OUT]);
const isSubdivisionLike = (row) => !!row.stereotype && row.stereotype !== 'Symbolic_Association';

// The row a row hangs from for its level: its parent, or up a chain of
// one-to-one tiers the first that is not one, never past a top tier nor past
// a row that is the sentences, words or morphemes (schema.js's anchorOf, on
// the rows as they are set).
function anchorOf(byKey, row, becomes) {
  let cur = row.parentKey ? byKey.get(row.parentKey) : null;
  let guard = 0;
  while (
    cur &&
    cur.parentKey &&
    cur.stereotype === 'Symbolic_Association' &&
    ![B.SENTENCES, B.WORDS, B.MORPHEMES].includes(becomes[cur.key]) &&
    guard++ < 50
  ) {
    cur = byKey.get(cur.parentKey) ?? null;
  }
  return cur ?? null;
}

// What a row may become where it sits, and why it may only be left out.
// `onSentences` says a top row is on the very times of the sentences.
// `above` says the row is above a row that is the sentences, and `aboveOn`
// that it is a top row on that row's very times: a value on each sentence.
// A tier with times of its own or dividing its parent's time may be the
// sentences, whatever its parent is set to.
function placeOf(
  byKey,
  row,
  becomes,
  { onSentences, above, aboveOn, underAboveOn, inTimes, oneEach = false },
) {
  // A tier with no annotations in any file is left out. A top one may still
  // be set to Sentences: a file with no annotations at all then imports as
  // a document without sentences.
  if (!row.annotationCount && !row.parentKey) {
    return { choices: [B.SENTENCES, B.OUT], why: LEFT_OUT.EMPTY };
  }
  // One under a level starts left out, and may still be chosen as a field
  // of that level: a field that holds no values yet (as an export writes).
  if (!row.annotationCount) {
    const fields = row.orphan
      ? []
      : placeUnder(byKey, row, becomes, onSentences).choices.filter((c) => NAMED.has(c));
    return { choices: [...fields, B.OUT], why: LEFT_OUT.EMPTY };
  }
  if (row.orphan) return { choices: [B.OUT], why: LEFT_OUT.NO_PARENT };
  if (above) {
    return aboveOn
      ? { choices: [B.ON_SENTENCE, B.OUT], why: null }
      : { choices: [B.OUT], why: LEFT_OUT.ABOVE };
  }
  // A tier under a top tier above the sentences on their times (a comment
  // on an id) is a value on each sentence too, read through it: several of
  // its values under one annotation are joined, and counted.
  if (inTimes && !row.parentKey) return { choices: inTimes, why: null };
  let place = underAboveOn
    ? { choices: [B.ON_SENTENCE, B.OUT], why: null }
    : placeUnder(byKey, row, becomes, onSentences);
  // One value for each value of a tier kept on each sentence (Myaamia's
  // gloss line under its morph line) is a value on each sentence too, read
  // through it (RP21 H2).
  if (
    place.why === LEFT_OUT.UNDER_FIELD &&
    byKey.get(row.parentKey)?.parentKey &&
    becomes[row.parentKey] === B.ON_SENTENCE &&
    (row.stereotype === 'Symbolic_Association' || oneEach)
  ) {
    place = { choices: [B.ON_SENTENCE, B.OUT], why: null };
  }
  // A tier under another offered by its times keeps what its place offers.
  if (inTimes) {
    const more = place.choices.filter((c) => !inTimes.includes(c));
    return {
      choices: [...inTimes.filter((c) => c !== B.OUT), ...more.filter((c) => c !== B.OUT), B.OUT],
      why: null,
      byTimes: inTimes.filter((c) => !place.choices.includes(c)),
    };
  }
  if (underAboveOn) return place;
  // A one-to-one tier of a top tier is on that tier's times: a
  // transcription under a tier of ids may be the sentences, the ids then a
  // value on each (`above`). So may it with the ids left out, and with the
  // ids set to Sentences: choosing it swaps the two (setRow, the owner's
  // rule E).
  const parentRow = row.parentKey ? byKey.get(row.parentKey) : null;
  const ofTop =
    (row.stereotype === 'Symbolic_Association' || oneEach) && parentRow && !parentRow.parentKey;
  if (
    !row.parentKey ||
    !((row.alignable && row.stereotype) || ofTop) ||
    place.choices.includes(B.SENTENCES)
  ) {
    return place;
  }
  return { choices: [...place.choices.filter((c) => c !== B.OUT), B.SENTENCES, B.OUT], why: null };
}

function placeUnder(byKey, row, becomes, onSentences) {
  if (!row.parentKey && onSentences) {
    return { choices: [B.ON_SENTENCE, B.SENTENCES, B.OUT], why: null };
  }
  if (!row.parentKey) return { choices: [B.SENTENCES, B.OUT], why: null };
  const parent = becomes[row.parentKey];
  const above = byKey.get(row.parentKey);
  const anchor = anchorOf(byKey, row, becomes);
  const level = anchor ? becomes[anchor.key] : null;
  // The rarer settings, wherever the place allows them: a morpheme's type,
  // a word's other spelling.
  const rare = [
    ...(parent === B.MORPHEMES ? [B.MORPH_TYPE] : []),
    ...(level === B.WORDS ? [B.SPELLING] : []),
  ];
  // The words may also divide a one-to-one tier of the sentences (a text
  // under a tier of ids), read through it (buildDocuments.js wordsOn).
  const viaOne =
    above?.stereotype === 'Symbolic_Association' &&
    above.parentKey &&
    becomes[above.parentKey] === B.SENTENCES;
  if (isSubdivisionLike(row) && (parent === B.SENTENCES || viaOne)) {
    return { choices: [B.WORDS, B.ON_SENTENCE, ...rare, B.OUT], why: null };
  }
  if (isSubdivisionLike(row) && parent === B.WORDS) {
    return { choices: [B.MORPHEMES, B.ON_WORD, ...rare, B.OUT], why: null };
  }
  if (level === B.SENTENCES) return { choices: [B.ON_SENTENCE, ...rare, B.OUT], why: null };
  if (level === B.WORDS) return { choices: [B.ON_WORD, ...rare, B.OUT], why: null };
  if (level === B.MORPHEMES) {
    return { choices: [B.GLOSSES, B.ENTRY, B.ON_MORPHEME, ...rare, B.OUT], why: null };
  }
  // Under a tier kept as a field (an orth tier On every sentence) is
  // something imported, but no level to hang a value on.
  const underField = NAMED.has(parent) || parent === B.GLOSSES;
  return { choices: [B.OUT], why: underField ? LEFT_OUT.UNDER_FIELD : LEFT_OUT.NOT_UNDER };
}

// What a row starts as from what the files state alone, or null where that
// says nothing (not chosen): a tier with no annotations, or under a tier
// left out, is left out. A subtitle file's cues are its sentences. A
// one-to-one tier is a value at its level. Every other tier with
// annotations, the words and the morphemes among them, is for a person or
// an assistant to set.
function structuralOf(row, choices, becomes, subtitles) {
  if (choices.length === 1) return choices[0];
  if (!row.annotationCount) return B.OUT;
  if (!row.parentKey) {
    return row.files.length && row.files.every((f) => subtitles.has(f)) ? B.SENTENCES : null;
  }
  const parent = becomes[row.parentKey];
  // Under a tier left out, a tier that may still be the sentences waits (a
  // file never loses its sentences unseen), and says why (RP21 M5), and so
  // does a one-to-one tier under a top tier not chosen: a tier a pick can
  // still turn into something is never folded away as left out (the
  // owner's rule E).
  if (parent === B.OUT) return choices.includes(B.SENTENCES) ? null : B.OUT;
  if (row.stereotype === 'Symbolic_Association') {
    return choices.find((c) => SCOPE_OF[c] && c !== B.GLOSSES && c !== B.ENTRY) ?? null;
  }
  // Nothing under the sentences is preset as the words or the morphemes
  // (the owner's ruling of 2026-12-19): a person or the assistant chooses.
  return null;
}

// A field's name from its tier: the tier's base name, and for tiers named
// after their speakers one name for all.
const tierFieldName = (row) => defaultFieldName(row);

const rowsCache = new WeakMap();

/**
 * Every row of the table in tree order, parents first: `{key, row, label,
 * depth, parentKey, choices, becomes, name, scope, by, why, preset}`.
 * `becomes` is the row's setting where its place offers it, else what ELAN
 * states (`preset`, structuralOf), null for a row not chosen yet. `name` is
 * the field's or spelling's name for a setting that takes one, and for the
 * glosses the field they fill. `by` says who set the row (BY), null for
 * none. `why` says why a left-out row is left out (LEFT_OUT), null where
 * nothing fixed says.
 */
export function rowsOf(t) {
  const cached = rowsCache.get(t);
  if (cached) return cached;
  const s = t.session;
  const nodes = s.comparison?.nodes ?? [];
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const becomes = {};
  // The top rows that are the sentences, decided first, so that a top row
  // on their very times may be a value on each sentence whatever the order
  // of the tiers. So are the rows above a row that is the sentences, which
  // can only be a value on each sentence (a top row on its very times) or
  // left out.
  const tops = nodes.filter((n) => !n.parentKey && n.annotationCount > 0);
  // What an earlier import set the row's tiers to, `[becomes, name]`, where
  // every tier of it recorded agrees (startTable's priorTiers).
  const priorOf = (row) => {
    const get = t.options.priorTiers;
    if (!get) return null;
    // The row's tiers an earlier import recorded: a file new to the
    // project shares the row, and the setting, with them.
    // A tier's record counts only where each tier above it in that file is
    // recorded too: a file of the same name with other tiers, such as
    // Plaid's own export of the document, keeps the records of its tiers in
    // the same place and starts the others as the structure sets them.
    const recordOf = (r, file) => {
      const ref = (r.refs ?? []).find((x) => x.startsWith(`${file}\u0000`));
      return ref ? (get(file)?.[ref.slice(file.length + 1)] ?? null) : null;
    };
    const seen = (row.refs ?? [])
      .map((ref) => {
        const file = ref.slice(0, ref.indexOf('\u0000'));
        const own = recordOf(row, file);
        let up = row.parentKey ? byKey.get(row.parentKey) : null;
        for (let guard = 0; own && up && guard < 50; guard += 1) {
          if (!recordOf(up, file)) return null;
          up = up.parentKey ? byKey.get(up.parentKey) : null;
        }
        return own;
      })
      .filter(Boolean);
    if (!seen.length || !seen.every((x) => Array.isArray(x) && typeof x[0] === 'string')) {
      return null;
    }
    const first = JSON.stringify(seen[0]);
    if (!seen.every((x) => JSON.stringify(x) === first)) return null;
    // A field the project no longer has (renamed since) is not filled by
    // that name: the row starts as if never imported. Glosses take the
    // vocabulary's field, never the recorded name.
    const [as, field] = seen[0];
    const known =
      as === B.GLOSSES || !NAMED.has(as) || !field
        ? null
        : as === B.ENTRY
          ? t.options.entryFields
          : t.options.fields?.[SCOPE_OF[as]];
    if (known && !known.includes(field)) return null;
    return seen[0];
  };
  const isSentences = (n) =>
    t.set[n.key] ? t.set[n.key].becomes === B.SENTENCES : priorOf(n)?.[0] === B.SENTENCES;
  const files = s.files ?? [];
  const subtitles = new Set(files.filter((f) => f.subtitles).map((f) => f.fileName));
  // The rows of one annotation for each annotation of their parent, in
  // every file: a Symbolic_Association, or a subdivision that divides none
  // (Myaamia's orth under ref).
  const oneEach = (n) => n.stereotype === 'Symbolic_Association' || oneEachOf(files, n);
  // Whether a row has at most one value in each file, its marks not counted
  // (DoReCo's "<p:>" after a title, RP36 H5).
  const tierOfRef = new Map(files.flatMap((f) => f.tiers.map((x) => [refOf(f.fileName, x.id), x])));
  const onePerFile = (n) => {
    const per = new Map();
    for (const ref of n.refs ?? []) {
      const file = ref.slice(0, ref.indexOf('\u0000'));
      const k = (tierOfRef.get(ref)?.annotations ?? []).filter((a) => !isMark(a.value)).length;
      per.set(file, (per.get(file) ?? 0) + k);
    }
    return (
      per.size > 0 && [...per.values()].every((k) => k <= 1) && [...per.values()].some((k) => k)
    );
  };
  // A row of one value per file under a top row of one per file, each row
  // between them of one per file too (or none), and each not chosen yet or
  // a field of the document: what is under a tier left out is not read.
  const onePerBranch = (n) => {
    for (let x = n, g = 0; x && g < 50; x = byKey.get(x.parentKey), g += 1) {
      if (x.annotationCount > 0 && !onePerFile(x)) return false;
      if (x !== n && becomes[x.key] != null && becomes[x.key] !== B.ON_DOCUMENT) return false;
    }
    return true;
  };
  const above = new Map();
  // A row set as the sentences, one-to-one with its top row (the owner's
  // ruling of 2026-12-19): the other rows under that top row are offered as
  // under the sentences, and read so (turnedOver), the top row a value on
  // each sentence. By the sentences' row, its top row.
  const turnOver = new Map();
  const turnedTop = new Map();
  for (const n of nodes.filter((x) => x.parentKey && x.annotationCount > 0 && isSentences(x))) {
    const parent = byKey.get(n.parentKey);
    if (parent && !parent.parentKey && n.stereotype && oneEach(n) && !turnedTop.has(parent.key)) {
      turnOver.set(n.key, parent.key);
      turnedTop.set(parent.key, n.key);
    }
    let up = byKey.get(n.parentKey);
    for (let guard = 0; up && guard < 50; guard += 1) {
      // A one-to-one tier is on its parent's very times.
      const on =
        !up.parentKey && ((oneEach(n) && up.key === n.parentKey) || holdsSentences(files, up, n));
      above.set(up.key, (above.get(up.key) ?? true) && on);
      up = up.parentKey ? byKey.get(up.parentKey) : null;
    }
  }
  const sentenceTops = tops.filter((n) => isSentences(n) && !above.has(n.key));
  // A choice by times is offered where it fits at least one tier of the row:
  // the row's tiers it does not fit are left out, and named (timesLeftOut).
  // `level`, every row of the holder's level: rule N counts their units
  // together.
  // A row with the text from the words has its empty annotations as units
  // too, as timesPlan reads them (R12-M1).
  const fromWords = (key) => t.textFrom?.[key] === TEXT_FROM.WORDS;
  const someFit = (n, holder, how = 'inside', level = null) =>
    timesFit(files, n, holder, how, true, level, fromWords).fit.length > 0;
  // The sentences' times: a top tier turned over (Myaamia's ref over orth)
  // has them, so a top tier on its times is a value on each sentence
  // whichever of the two is the sentences (RP21 H3).
  const sentenceTimes = [...sentenceTops, ...tops.filter((n) => turnedTop.has(n.key))];
  const onSentences = new Set(
    tops
      .filter((n) => sentenceTimes.some((x) => x !== n && holdsSentences(files, n, x)))
      .map((n) => n.key),
  );
  // Times, in every format: a TextGrid states no tree, and an .eaf's top
  // tiers none between them. Once a tier of a speaker is set to the
  // sentences, another top tier of that speaker whose every annotation lies
  // inside a sentence may be the words (a sign gloss inside its
  // translation), and once one is the words, one inside them the
  // morphemes, one on their very times a value on each word, and so for the
  // morphemes (inTimes, the offer). Nothing is set by this: a person, the
  // assistant or an answer sets it.
  // So for a tier under another with times of its own (Included_In,
  // Time_Subdivision) whose parent is not the words or morphemes, such as a
  // tier under an id, or under the sentences beside the words (LSE's
  // MI_Glosa beside MD_Glosa, RP36 H4): its times say where it lies.
  const isTg = (n) => !n.parentKey && n.files.length > 0;
  const setTo = (n, b) => t.set[n.key]?.becomes === b || (!t.set[n.key] && priorOf(n)?.[0] === b);
  const spine = (n) => !!n && (isSentences(n) || setTo(n, B.WORDS) || setTo(n, B.MORPHEMES));
  const timedUnder = (n) =>
    !!n.parentKey &&
    n.annotationCount > 0 &&
    n.files.length > 0 &&
    n.alignable &&
    TIMED.has(n.stereotype) &&
    (!spine(byKey.get(n.parentKey)) || (isSentences(byKey.get(n.parentKey)) && !spine(n)));
  const tgTops = [...tops.filter(isTg), ...nodes.filter(timedUnder)];
  const sentenceRows = nodes.filter(
    (n) => n.annotationCount > 0 && isSentences(n) && !above.has(n.key),
  );
  // Their times: a row set as the sentences one-to-one with its top row
  // has that row's times (turnedOver), so a swap offers what the top row
  // as the sentences offered (rule E).
  const sentenceTimeRows = sentenceRows.map((n) =>
    turnOver.has(n.key) ? (byKey.get(turnOver.get(n.key)) ?? n) : n,
  );
  const inSentences = (n) =>
    sentenceTimeRows.some((x) => x !== n && someFit(n, x, 'inside', sentenceTimeRows));
  // The rows set to Words with times of their own: a top tier inside the
  // sentences, or an .eaf's time-aligned tier under them (LSE's MD_Glosa, a
  // Time_Subdivision of Ref), so a tier on their times is offered On every
  // word (RP24 H2).
  const timedSpine = (n) =>
    !!n.parentKey && n.alignable && TIMED.has(n.stereotype) && n.annotationCount > 0;
  const wordTops = nodes.filter(
    (n) => setTo(n, B.WORDS) && ((tgTops.includes(n) && inSentences(n)) || timedSpine(n)),
  );
  const inWords = (n) => wordTops.some((x) => x !== n && someFit(n, x, 'inside', wordTops));
  const morphTops = nodes.filter(
    (n) => setTo(n, B.MORPHEMES) && ((tgTops.includes(n) && inWords(n)) || timedSpine(n)),
  );
  const inMorphemes = (n) => morphTops.some((x) => x !== n && someFit(n, x, 'inside', morphTops));
  // Whether some value of a top row is over two or more sentences of its
  // file (placeAmong, rule A): the recording's date, a note over a stretch.
  // It may then be On the document (rule C). Every sentence annotation
  // counts here, an empty one too: it asks how the tier lies, not where a
  // value goes.
  const overSentences = (n) =>
    !sentenceRows.includes(n) &&
    !above.has(n.key) &&
    files.some((f) => {
      const tiersOf = (x) =>
        tierIdsIn(x, f.fileName)
          .map((id) => tierOfRef.get(refOf(f.fileName, id)))
          .filter(Boolean);
      const own = tiersOf(n);
      if (!own.length) return false;
      const place = placeAmong(sentenceTimeRows.flatMap(tiersOf));
      return own.some((tier) =>
        tier.annotations.some(
          (a) => String(a.value ?? '').trim() && place(a, tier.participant ?? '') === OVER,
        ),
      );
    });
  const inTimesOf = new Map();
  for (const n of tgTops) {
    if (sentenceRows.includes(n) || !inSentences(n)) continue;
    const inW = inWords(n);
    const inM = inMorphemes(n);
    // Inside a unit, a tier is what divides it or a value on it: several
    // values in one unit are joined, and counted, as under an .eaf's tier.
    // On the very times of the words, it is a value on each word, not
    // words a second time (RP20 H5: an English gloss on the signs' times).
    // Where two speakers' sentences could hold it, it may be the other's
    // words.
    const onWords =
      inW &&
      sentenceTimeRows.filter((x) => x !== n && someFit(n, x, 'inside', sentenceTimeRows))
        .length === 1 &&
      wordTops.some((x) => {
        if (x === n) return false;
        // On their very times, whatever speaker either names (rule H).
        const { fit, unfit } = timesFit(files, n, x, 'on');
        return fit.length > 0 && !unfit.length;
      });
    inTimesOf.set(n.key, [
      ...(onWords ? [] : [B.WORDS]),
      ...(inW && !onWords ? [B.MORPHEMES] : []),
      ...(inM ? [B.GLOSSES, B.ENTRY, B.ON_MORPHEME] : []),
      ...(inW ? [B.ON_WORD] : []),
      B.ON_SENTENCE,
      ...(inW ? [B.SPELLING] : []),
      ...(inM ? [B.MORPH_TYPE] : []),
      B.SENTENCES,
      B.OUT,
    ]);
  }
  // Each TextGrid tier's tiers that hold its every interval, and those on its
  // very times, for the assistant (tableTurn.js).
  // Read only when asked: every pair of a batch's top tiers is many (RP20
  // M1: seconds a choice at 229 files).
  const tgTopKeys = new Set(tgTops.map((n) => n.key));
  const factsCache = new Map();
  const timesFacts = {
    get: (key) => {
      if (!tgTopKeys.has(key)) return undefined;
      if (!factsCache.has(key)) {
        const n = byKey.get(key);
        factsCache.set(key, {
          inside: tgTops.filter((x) => x !== n && insideTimesOf(files, n, x)).map((x) => x.key),
          same: tgTops.filter((x) => x !== n && onTimesOf(files, n, x)).map((x) => x.key),
        });
      }
      return factsCache.get(key);
    },
  };
  // A top row on the very times of the sentences, every tier of it, set as
  // a value on each sentence, holds what is under it as the sentences do:
  // the tiers under a second transcription (eaftox's text1, with morph and
  // gloss under it, beside text0) are offered as if under the sentences,
  // and read so (withTimesTree).
  const beside = new Map(
    tops.flatMap((n) => {
      const x = sentenceTops.find((y) => y !== n && onTimesOf(files, n, y));
      return x ? [[n.key, x.key]] : [];
    }),
  );
  const placing = new Proxy(becomes, {
    get: (o, k) =>
      (beside.has(k) && o[k] === B.ON_SENTENCE) || turnedTop.has(k) ? B.SENTENCES : o[k],
  });
  // The rows of Praat point tiers only (readTextGrid.js `points`).
  const pointTier = new Set(
    files.flatMap((f) => f.tiers.filter((x) => x.points).map((x) => refOf(f.fileName, x.id))),
  );
  const pointRows = new Set(
    pointTier.size
      ? nodes
          .filter((n) => (n.refs ?? []).length && n.refs.every((ref) => pointTier.has(ref)))
          .map((n) => n.key)
      : [],
  );
  const labels = shownLabels(nodes);
  const out = nodes.map((row) => {
    const underAboveOn =
      !!row.parentKey &&
      !isSentences(row) &&
      !turnedTop.has(row.parentKey) &&
      above.get(row.parentKey) === true &&
      becomes[row.parentKey] === B.ON_SENTENCE;
    // The sentences' row itself is placed under its top row as it is.
    const placed = placeOf(byKey, row, turnOver.has(row.key) ? becomes : placing, {
      onSentences: onSentences.has(row.key),
      above: above.has(row.key),
      aboveOn: above.get(row.key) === true,
      underAboveOn,
      inTimes: inTimesOf.get(row.key) ?? null,
      oneEach: !!row.parentKey && !!row.stereotype && oneEachOf(files, row),
    });
    let { choices } = placed;
    let { why } = placed;
    const { byTimes = [] } = placed;
    // A top tier of at most one value per file (a text's title) may be a
    // field of the document (the owner's ruling of 2026-12-19). So may a
    // tier of one value per file under such a tier, whatever its parent is
    // set to (jeju's title abbreviation under the English title, RP36 H5).
    if (
      row.annotationCount > 0 &&
      (row.parentKey ? onePerBranch(row) : onePerFile(row) || overSentences(row))
    ) {
      choices = [...choices.filter((c) => c !== B.OUT), B.ON_DOCUMENT, B.OUT];
      if (why) why = null;
    }
    // A Praat point tier (RP15 H2) is a value on the sentence, word or
    // morpheme its points fall in, never a unit of its own nor its times.
    if (pointRows.has(row.key)) {
      choices = choices.filter((c) => POINT_CHOICES.has(c));
      if (!choices.includes(B.OUT)) choices = [...choices, B.OUT];
      // With no Sentences tier yet, or with none holding a point.
      if (choices.length === 1) why = sentenceRows.length ? LEFT_OUT.POINTS_ALONE : LEFT_OUT.POINTS;
    }
    // No sentences inside a tier kept as a value on each sentence: they are
    // inside the sentences already (REV R5-M3). An id above the sentences is
    // no such tier.
    let up = row.parentKey ? byKey.get(row.parentKey) : null;
    for (let g = 0; up && g < 50; g += 1) {
      if (!above.has(up.key) && becomes[up.key] === B.ON_SENTENCE) {
        choices = choices.filter((c) => c !== B.SENTENCES);
        break;
      }
      up = up.parentKey ? byKey.get(up.parentKey) : null;
    }
    // A file an earlier import brought into the project starts as that
    // import set it, where every file of the row agrees and the place
    // offers it: a second import lands on the same fields.
    const prior = priorOf(row);
    const fromPrior = prior && choices.includes(prior[0]) ? prior : null;
    const preset = fromPrior ? fromPrior[0] : structuralOf(row, choices, becomes, subtitles);
    const named = fromPrior?.[1] || tierFieldName(row);
    const given = t.set[row.key];
    // A row set by hand keeps what it was in its menu: choosing it again
    // undoes the setting in one step.
    if (
      given?.was &&
      choices.includes(given.becomes) &&
      !choices.includes(given.was) &&
      Object.values(B).includes(given.was)
    ) {
      choices = [...choices.filter((c) => c !== B.OUT), given.was, B.OUT];
    }
    const value = given && choices.includes(given.becomes) ? given.becomes : preset;
    becomes[row.key] = value;
    const own = given?.name ?? named;
    const name =
      value === B.GLOSSES ? (t.options.glossField ?? own) : NAMED.has(value) ? own : null;
    return {
      key: row.key,
      row,
      label: labels.get(row.key),
      depth: row.depth ?? 0,
      parentKey: row.parentKey ?? null,
      choices,
      becomes: value,
      preset,
      name,
      // Started as an earlier import of its files set it.
      fromPrior: !given && !!fromPrior && value === fromPrior[0],
      scope: SCOPE_OF[value] ?? null,
      by: given && choices.includes(given.becomes) ? (t.by[row.key] ?? null) : null,
      why: value !== B.OUT ? null : (why ?? (row.manyPerParent ? LEFT_OUT.SEVERAL : null)),
      // Set, and not offered now: the tier it lay inside or under is set
      // otherwise. Not chosen again till it is, or its one choice now.
      lapsed: !!given && !choices.includes(given.becomes),
      get times() {
        return timesFacts.get(row.key) ?? null;
      },
      // The sentences row a top row is on the very times of, where it is
      // set as a value on each sentence: what is under it hangs there.
      beside: value === B.ON_SENTENCE ? (beside.get(row.key) ?? null) : null,
      // Set as its times offer it and its place does not: hung under the tier
      // that holds it (withTimesTree), as a top tier set so is.
      byTimes: byTimes.includes(value),
      // The top row this row, set as the sentences, has one annotation for
      // each annotation of (a transcription under a tier of ids): the tree
      // is turned so it is the top tier and the ids a value on each sentence
      // (turnedOver).
      over: value === B.SENTENCES ? (turnOver.get(row.key) ?? null) : null,
    };
  });
  // A tier dividing the sentences, not chosen, where no tier of its files is
  // the words: it cannot be the morphemes, which need words above them, and
  // its row says so (the owner's rule G, RP21 H4).
  for (const r of out) {
    if (r.becomes != null || !r.choices.includes(B.WORDS) || r.choices.includes(B.MORPHEMES))
      continue;
    // Under the sentences, or under a tier on each sentence (sample4's
    // text1 on text0's times).
    const parent = out.find((x) => x.key === r.parentKey);
    if (parent?.becomes !== B.SENTENCES && parent?.becomes !== B.ON_SENTENCE) continue;
    // Only a tier that divides the one above it, with nothing under it that
    // divides it in turn: what would be the morphemes. Never a translation,
    // one per sentence, nor the words tier with the morphemes under it
    // (RP25 M5).
    if (!r.row.manyPerParent || out.some((x) => x.parentKey === r.key && x.row.manyPerParent))
      continue;
    const files = new Set(r.row.files);
    r.noMorphemes = !out.some(
      (x) => x.becomes === B.WORDS && x.row.files.some((f) => files.has(f)),
    );
  }
  const sentencesOn = (r) =>
    out.some(
      (x) => x.becomes === B.SENTENCES && !x.parentKey && sameIntervalsOf(files, r.row, x.row),
    );
  // A tier set to Words with one annotation under each of the tier above
  // it, or a top tier on the very intervals of the sentences (sample4's
  // text1 beside text0): each sentence is one word, and its row says so
  // (RP25 M9).
  for (const r of out) {
    if (r.becomes !== B.WORDS) continue;
    if (r.parentKey ? !r.byTimes && !r.row.manyPerParent : sentencesOn(r)) r.oneWord = true;
  }
  // The top row a swap turned into a value on each sentence (setRow, rule
  // E), named on the row set to Sentences, while it stays so.
  for (const r of out) {
    const swap = r.becomes === B.SENTENCES ? (t.set[r.key]?.swap ?? []) : [];
    if (!r.over && !swap.length) continue;
    const top = out.find(
      (x) =>
        (x.key === r.over || swap.includes(x.key)) &&
        x.becomes === B.ON_SENTENCE &&
        t.set[x.key]?.was === B.SENTENCES,
    );
    if (top) r.swapped = top.label;
    // The sentences of the top row's tiers no tier of this row is under (a
    // speaker with ids and no transcription, DoReCo's NOBODY): not
    // imported, counted on the row (RP26 M5).
    if (top && r.over === top.key) {
      let lost = 0;
      for (const f of files) {
        const under = new Set(
          tierIdsIn(r.row, f.fileName).map((id) => f.tiers.find((x) => x.id === id)?.parentRef),
        );
        for (const id of tierIdsIn(top.row, f.fileName)) {
          if (under.has(id)) continue;
          const tier = f.tiers.find((x) => x.id === id);
          lost += (tier?.annotations ?? []).filter((a) => String(a.value ?? '').trim()).length;
        }
      }
      if (lost) r.swapLost = lost;
    }
  }
  // Every row set to Glosses fills one gloss field: the project's, else the
  // one named after the first such row, so two corpora's gloss tiers make one
  // gloss line, the same on every import.
  const firstGloss = out.find((r) => r.becomes === B.GLOSSES);
  if (firstGloss && !t.options.glossField) {
    for (const r of out) if (r.becomes === B.GLOSSES) r.name = firstGloss.name;
  }
  rowsCache.set(t, out);
  return out;
}

/**
 * Each speaker read from the text after "@" in a tier name, of every file
 * of the batch, `[{speaker, on}]` in code-point order: `on` while it is
 * read as a speaker, off where the person unticked it (setSpeakerFromName)
 * and its tiers are read by their whole names.
 */
export function speakersFromNames(t) {
  const off = new Set(t.nameOff ?? []);
  const all = new Set();
  for (const f of t.session.files ?? []) {
    for (const x of f.tiers) if (x.nameSpeaker) all.add(x.nameSpeaker.speaker);
  }
  return [...all].sort(byCodePoint).map((speaker) => ({ speaker, on: !off.has(speaker) }));
}

// The tiers of `files` whose names gave a speaker in `off` read by their
// whole names, of no speaker, and the others with the speaker.
const withNameSpeakers = (files, off) =>
  files.map((f) =>
    f.tiers.some((x) => x.nameSpeaker)
      ? {
          ...f,
          tiers: f.tiers.map((x) => {
            if (!x.nameSpeaker) return x;
            return off.has(x.nameSpeaker.speaker)
              ? { ...x, participant: '', baseName: x.id }
              : { ...x, participant: x.nameSpeaker.speaker, baseName: x.nameSpeaker.base };
          }),
        }
      : f,
  );

/**
 * Read the text after "@" in tier names as the speaker `speaker`, or not
 * (`on` false: "text@en" and "free@en" are then tiers of their whole names,
 * of no speaker), in every file and every pattern (the owner's ruling of
 * 2026-12-19). The rows' keys change with their tiers: each new row keeps
 * the setting of the row its tiers were in, where its place still offers
 * it, and who set it.
 */
export function setSpeakerFromName(t, speaker, on) {
  const off = new Set(t.nameOff ?? []);
  if (on) off.delete(speaker);
  else off.add(speaker);
  const before = rowsOf(t);
  const rowOfRef = new Map();
  for (const r of before) for (const ref of r.row.refs ?? []) rowOfRef.set(ref, r.key);
  const next = {
    ...t,
    nameOff: [...off].sort(byCodePoint),
    session: adoptBatch(t.session, withNameSpeakers(t.session.files, off)),
  };
  const set = {};
  const by = {};
  const textFrom = {};
  for (const n of next.session.comparison?.nodes ?? []) {
    const was = (n.refs ?? []).map((ref) => rowOfRef.get(ref)).find((k) => t.set[k]);
    if (!was) continue;
    set[n.key] = t.set[was];
    if (t.by[was]) by[n.key] = t.by[was];
    if (t.textFrom?.[was]) textFrom[n.key] = t.textFrom[was];
  }
  // A setting the new place does not offer stays, and the row reads as
  // lapsed, shown and counted as any row whose setting is no longer offered
  // (REV R7-L2).
  const out = { ...next, set, by, textFrom };
  return out;
}

/**
 * The rows not chosen yet, which Import waits for, by structure in
 * groupsOf's order: `[{index, id, rows}]`, `index` the structure's number
 * from 1 and `rows` its row keys not chosen, in table order. Only the
 * structures with any.
 */
export function unchosenOf(t) {
  const rows = rowsOf(t);
  const byKey = new Map(rows.map((r) => [r.key, r]));
  // A one-to-one tier under a top tier not chosen waits for it (rule E):
  // counted once that tier is chosen, if it is still to choose then.
  const waits = (r) =>
    r.becomes == null &&
    !!r.parentKey &&
    byKey.get(r.parentKey)?.becomes == null &&
    r.choices.every((c) => c === B.SENTENCES || c === B.ON_DOCUMENT || c === B.OUT);
  const open = new Set(rows.filter((r) => r.becomes == null && !waits(r)).map((r) => r.key));
  if (!open.size) return [];
  return groupsOf(t)
    .map((g, i) => ({ index: i + 1, id: g.id, rows: g.rows.filter((k) => open.has(k)) }))
    .filter((g) => g.rows.length);
}

/**
 * The problems that name rows (their values' \`rows\`), one for each pattern
 * holding any of those rows: \`{index, id, rows, problem}\`, \`index\` from 1
 * as unchosenOf counts, \`rows\` the problem's rows in that pattern.
 */
export function rowProblemsOf(t, problems) {
  const named = problems.filter((p) => p.values?.rows?.length);
  if (!named.length) return [];
  const groups = groupsOf(t);
  return named.flatMap((problem) =>
    groups.flatMap((g, i) => {
      // Only a pattern of the files the problem is in (RP31 M3).
      const files = problem.values.inFiles;
      if (files && !g.files.some((f) => files.includes(f))) return [];
      const rows = g.rows.filter((k) => problem.values.rows.includes(k));
      return rows.length ? [{ index: i + 1, id: g.id, rows, problem }] : [];
    }),
  );
}

/**
 * Whether Leave out the rest of pattern `index` (0 the whole batch, as
 * leaveOutRest) would leave out a tier now: false where every tier not
 * chosen may still be the sentences of a pattern with none (RP29 M3).
 */
export function restLeavesOut(t, index) {
  const groups = groupsOf(t);
  const g = index === 0 ? null : groups[index - 1];
  const rows = rowsOf(t);
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const withSentences = groups.filter((x) =>
    x.rows.some((k) => byKey.get(k)?.becomes === B.SENTENCES),
  );
  return rows.some(
    (r) =>
      (!g || g.rows.includes(r.key)) &&
      r.becomes == null &&
      r.choices.includes(B.OUT) &&
      (!r.choices.includes(B.SENTENCES) || withSentences.some((x) => x.rows.includes(r.key))),
  );
}

/** One row by key, or null. */
export const rowOf = (t, key) => rowsOf(t).find((r) => r.key === key) ?? null;

/**
 * Set a row: `{becomes, name}`, `name` for a setting that takes one (kept
 * from before when not given). By a person unless said: a row a person set
 * is changed by an assistant only on a turn answering the person's reply
 * (`overPerson`), else `by: BY.ASSISTANT` throws for it.
 * Throws for a row the table does not have or a setting its place does not
 * offer.
 */
export function setRow(t, key, { becomes, name }, { by = BY.PERSON, overPerson = false } = {}) {
  const r = rowOf(t, key);
  if (!r) throw new Error(`No tier ${key}`);
  if (!r.choices.includes(becomes)) throw new Error(`Not a choice for ${r.label}: ${becomes}`);
  if (by === BY.ASSISTANT && t.by[key] === BY.PERSON && !overPerson) {
    throw new Error(`${r.label} was set by a person`);
  }
  if (name != null && typeof name !== 'string') throw new Error(`Not a name: ${name}`);
  const before = t.set[key]?.name;
  const kept = name ?? before;
  // What the row was, kept in its menu while this setting stands, so one
  // step undoes one step (rowsOf).
  const was = r.becomes !== becomes ? r.becomes : (t.set[key]?.was ?? null);
  const entry = kept != null ? { becomes, name: kept } : { becomes };
  if (was) entry.was = was;
  let next = {
    ...t,
    set: { ...t.set, [key]: entry },
    by: { ...t.by, [key]: by },
    followed: null,
    rest: null,
    // The row of the last setting, whose tier other patterns' files may have
    // too (pickReach), and how it stood before (keepToRow).
    picked: by === BY.PERSON ? key : null,
    pickedWas: by === BY.PERSON ? { set: t.set[key], by: t.by[key] } : null,
  };
  // A tier one-to-one with a top tier, set to Sentences where the other is
  // (the owner's rule E): the other becomes a value on each sentence under
  // its own name, its row's menu keeping Sentences to swap back, and the
  // row says so (rowsOf's `swapped`). The top tier, another one-to-one tier
  // of it (tx then ft under DoReCo's ref), or the one under a top tier set
  // to Sentences again.
  if (becomes === B.SENTENCES) {
    const files = t.session.files ?? [];
    const one = (x) => x.row.stereotype === 'Symbolic_Association' || oneEachOf(files, x.row);
    const rows = rowsOf(t);
    const topKey = r.parentKey && one(r) ? r.parentKey : r.parentKey ? null : key;
    const partners = topKey
      ? rows.filter(
          (x) =>
            x.key !== key &&
            x.becomes === B.SENTENCES &&
            (x.key === topKey || (x.parentKey === topKey && one(x))),
        )
      : [];
    // So for two top tiers with times of their own, a TextGrid's or an
    // .eaf's, whose intervals are one-to-one, speaker by speaker (rule E on
    // timed tiers, RP27 H3): never two Sentences tiers on the same times.
    const timed = !r.parentKey
      ? rows.filter(
          (x) =>
            x.key !== key &&
            !x.parentKey &&
            x.becomes === B.SENTENCES &&
            !partners.includes(x) &&
            sameIntervalsOf(files, r.row, x.row),
        )
      : [];
    for (const x of [...partners, ...timed]) {
      if (by === BY.ASSISTANT && t.by[x.key] === BY.PERSON && !overPerson) {
        // The row a person set that the swap would change (tableTurn.js).
        throw Object.assign(new Error(`${x.label} was set by a person`), { rows: [x.key] });
      }
      next = {
        ...next,
        set: {
          ...next.set,
          // The field name it had, else its tier's own name (RP26 H2):
          // never the row's list of tier names.
          [x.key]: {
            becomes: B.ON_SENTENCE,
            name: t.set[x.key]?.name ?? swapName(x.row),
            was: B.SENTENCES,
          },
        },
        by: { ...next.by, [x.key]: by },
      };
    }
    if (timed.length) {
      next.set[key] = { ...next.set[key], swap: timed.map((x) => x.key) };
    }
  }
  // A person's setting follows the tier's name into the other rows of that
  // name that were set as this one was and offer it, one row at a time.
  // `followed` keeps the rows it moved and how they stood, so the page can
  // say so and undo it (keepToRow), until the next setting.
  if (by !== BY.PERSON) return next;
  const alike = rowsOf(t)
    .filter((x) => x.key !== key && x.label === r.label && x.becomes === r.becomes)
    .map((x) => x.key);
  const moved = [];
  // The rows as this setting leaves them, read once: rows of one name are
  // in different places, so setting one does not change another's choices.
  const after = alike.length ? new Map(rowsOf(next).map((x) => [x.key, x])) : null;
  for (const k of alike) {
    const x = after.get(k);
    if (!x || !x.choices.includes(becomes) || x.becomes === becomes) continue;
    const e = kept != null && NAMED.has(becomes) ? { becomes, name: kept } : { becomes };
    e.was = x.becomes;
    moved.push({ key: k, set: t.set[k], by: t.by[k] });
    next = { ...next, set: { ...next.set, [k]: e }, by: { ...next.by, [k]: by } };
  }
  if (moved.length) next.followed = { key, moved };
  return next;
}

/**
 * A converter's role (schema.js ROLES) as the table's setting, and back. The
 * glosses, and a value kept once per vocabulary entry, fill a vocabulary,
 * which only the screen plans: no role names them.
 */
export const BECOMES_OF_ROLE = Object.freeze({
  [ROLES.UTTERANCE]: B.SENTENCES,
  [ROLES.WORD]: B.WORDS,
  [ROLES.MORPHEME]: B.MORPHEMES,
  [ROLES.SENTENCE_FIELD]: B.ON_SENTENCE,
  [ROLES.WORD_FIELD]: B.ON_WORD,
  [ROLES.MORPH_FIELD]: B.ON_MORPHEME,
  [ROLES.ORTHOGRAPHY]: B.SPELLING,
  [ROLES.MORPH_TYPE]: B.MORPH_TYPE,
  [ROLES.DOCUMENT_FIELD]: B.ON_DOCUMENT,
  [ROLES.OFF]: B.OUT,
});
const ROLE_OF_BECOMES = Object.fromEntries(
  Object.entries(BECOMES_OF_ROLE).map(([role, becomes]) => [becomes, role]),
);

/**
 * Rows set by role, `{key: role}`, and named, `{key: name}`: the rows given
 * the sentences first, then the words, then the morphemes, then every other
 * row in tree order, parents first, since what a row may become follows
 * from the rows above it and the times of the sentences, words and
 * morphemes. Each row is set alone, never following its name into
 * other rows as a person's setting does. Throws for a role the row's place
 * does not offer.
 */
export function setRoles(t, roles, names = {}) {
  const first = rowsOf(t);
  // The sentences first, then the words, then the morphemes, each set before
  // what its times or tree offer under it, then the rest in tree order.
  const rank = (r) => {
    const at = [ROLES.UTTERANCE, ROLES.WORD, ROLES.MORPHEME].indexOf(roles[r.key]);
    return at < 0 ? 3 : at;
  };
  const ordered = first
    .map((r, i) => [r, i])
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]);
  const sentences = [];
  for (const { key, label } of ordered.map(([r]) => r)) {
    const r = rowOf(t, key);
    const role = roles[key] ?? null;
    const becomes = role != null ? BECOMES_OF_ROLE[role] : r.becomes;
    if (role != null && !r.choices.includes(becomes)) {
      const can = r.choices.filter((c) => ROLE_OF_BECOMES[c]).map((c) => ROLE_OF_BECOMES[c]);
      throw new Error(
        `"${key}" (${label}) cannot be ${role} where it sits. It can be ${can.join(', ')}.`,
      );
    }
    // Null is no answer: a row not chosen, or under one not chosen, stays
    // so through describe's loop. A name alone renames a field the files'
    // structure set.
    if (role == null && (names[key] == null || !NAMED.has(becomes))) continue;
    t = setRow(t, key, { becomes, name: names[key] ?? undefined }, { by: BY.ASSISTANT });
    // Two tiers one-to-one with each other both answered the sentences
    // (RP31 H3): the screen swaps them in the order a person clicks, an
    // answer has no order, so it is refused, never settled by file order.
    if (role === ROLES.UTTERANCE) {
      const swapped = sentences.filter((x) => rowOf(t, x.key).becomes !== B.SENTENCES);
      if (swapped.length) {
        throw new Error(
          `${[...swapped, { key, label }].map((x) => `"${x.key}" (${x.label})`).join(' and ')} are one to one, so only one can be ${ROLES.UTTERANCE}. Answer the other ${ROLES.SENTENCE_FIELD}.`,
        );
      }
      sentences.push({ key, label });
    }
  }
  return t;
}

/**
 * Each row's role (schema.js ROLES), null for a row not chosen and for one
 * under a row not chosen, which the table leaves out until then.
 */
export function rolesOf(t) {
  const rows = rowsOf(t);
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const waits = (r) => {
    for (let up = byKey.get(r.parentKey); up; up = byKey.get(up.parentKey)) {
      if (up.becomes == null) return true;
    }
    return false;
  };
  return Object.fromEntries(
    rows.map((r) => [
      r.key,
      !r.becomes || (!t.set[r.key] && waits(r)) ? null : ROLE_OF_BECOMES[r.becomes],
    ]),
  );
}

/**
 * The rows the last setting moved by the tier's name (setRow's `followed`),
 * `{key, rows}`, or null.
 */
export const followedRows = (t) =>
  t.followed ? { key: t.followed.key, rows: t.followed.moved.map((m) => m.key) } : null;

/**
 * The files outside `files` (a pattern's) that the row of the last setting
 * also holds, the setting reaching them too, and its values there:
 * `{key, files, values}`, or null where it reaches none (RP20 H2: a story
 * file's ID set on its own pattern sets the ID of 221 other files).
 */
export function pickReach(t, files) {
  if (!t.picked) return null;
  const r = rowsOf(t).find((x) => x.key === t.picked);
  if (!r) return null;
  const mine = new Set(files);
  const byName = new Map((t.session.files ?? []).map((f) => [f.fileName, f]));
  const out = new Set();
  let values = 0;
  for (const ref of r.row.refs ?? []) {
    const at = ref.indexOf('\u0000');
    const file = ref.slice(0, at);
    if (mine.has(file)) continue;
    const tier = byName.get(file)?.tiers.find((x) => x.id === ref.slice(at + 1));
    if (!tier) continue;
    out.add(file);
    values += tier.annotations.filter((a) => String(a.value ?? '').trim()).length;
  }
  return out.size ? { key: r.key, files: [...out], values } : null;
}

/**
 * The patterns, by number from 1 (groupsOf), other than the one of `files`
 * that the last setting reached: through the tier's name (followedRows) and
 * through its own row's tiers in their files (pickReach).
 */
export function pickPatterns(t, files) {
  const mine = new Set(files);
  const followed = new Set(followedRows(t)?.rows ?? []);
  const reach = new Set(pickReach(t, files)?.files ?? []);
  return groupsOf(t)
    .map((g, i) =>
      !g.files.some((f) => mine.has(f)) &&
      (g.rows.some((k) => followed.has(k)) || g.files.some((f) => reach.has(f)))
        ? i + 1
        : 0,
    )
    .filter(Boolean);
}

/**
 * The last setting kept to the pattern of `files`: the rows it moved by the
 * tier's name put back, and where its own row holds the tier in other
 * patterns' files too, the tier of this pattern's files made a row of its
 * own (kept apart, schema.js identityOf) with the setting, the row of the
 * other files back as it stood. Every other row keeps its setting, by its
 * tiers (as setSpeakerFromName).
 */
export function keepToRow(t, files = []) {
  if (!t.followed && !t.picked) return t;
  const set = { ...t.set };
  const by = { ...t.by };
  for (const m of t.followed?.moved ?? []) {
    if (m.set) set[m.key] = m.set;
    else delete set[m.key];
    if (m.by) by[m.key] = m.by;
    else delete by[m.key];
  }
  const back = { ...t, set, by, followed: null, picked: null, pickedWas: null };
  const reach = t.picked ? pickReach(t, files) : null;
  const r = reach ? rowOf(t, t.picked) : null;
  if (!r) return back;
  const mine = new Set(files);
  const ours = new Set(
    (r.row.refs ?? []).filter((ref) => mine.has(ref.slice(0, ref.indexOf('\u0000')))),
  );
  if (!ours.size) return back;
  const tag = `apart${(t.apartCount ?? 0) + 1}`;
  const tagged = t.session.files.map((f) =>
    mine.has(f.fileName)
      ? {
          ...f,
          tiers: f.tiers.map((x) => (ours.has(refOf(f.fileName, x.id)) ? { ...x, apart: tag } : x)),
        }
      : f,
  );
  const rowOfRef = new Map();
  for (const x of rowsOf(back)) for (const ref of x.row.refs ?? []) rowOfRef.set(ref, x.key);
  const session = adoptBatch(back.session, tagged);
  const next = { set: {}, by: {}, textFrom: {} };
  for (const n of session.comparison?.nodes ?? []) {
    const refs = n.refs ?? [];
    // The picked row's tiers outside the pattern: back as they stood.
    if (refs.some((ref) => rowOfRef.get(ref) === r.key && !ours.has(ref))) {
      if (t.pickedWas?.set) next.set[n.key] = t.pickedWas.set;
      if (t.pickedWas?.by) next.by[n.key] = t.pickedWas.by;
      if (back.textFrom?.[r.key]) next.textFrom[n.key] = back.textFrom[r.key];
      continue;
    }
    const was = refs.map((ref) => rowOfRef.get(ref)).find((k) => back.set[k]);
    if (!was) continue;
    next.set[n.key] = back.set[was];
    if (back.by[was]) next.by[n.key] = back.by[was];
    if (back.textFrom?.[was]) next.textFrom[n.key] = back.textFrom[was];
  }
  return { ...back, session, apartCount: (t.apartCount ?? 0) + 1, ...next };
}

/**
 * Every row of pattern `index` (groupsOf's, from 1) not chosen yet set to
 * Leave out by the person, in one step, or with `index` 0 every such row of
 * every pattern (the Overview's). `rest` keeps the rows and how they stood,
 * so the page can say so and undo it (keepRest), until the next setting.
 */
export function leaveOutRest(t, index) {
  const g = index === 0 ? { rows: rowsOf(t).map((r) => r.key) } : groupsOf(t)[index - 1];
  if (!g) return t;
  let next = t;
  const moved = [];
  const wanted = new Set(g.rows);
  // In passes: a tier under one left out may then wait for a choice (it
  // could still be the sentences), and is left out in the same press (RP24
  // M2). The rows read once a pass (a whole batch's rows take a while).
  for (let pass = 0; pass < 6; pass += 1) {
    const rows = rowsOf(next);
    const byKey = new Map(rows.map((r) => [r.key, r]));
    const gone = new Set();
    // Before a pattern has its sentences, a tier that could be them stays
    // (RP17 M6): only its other tiers are left out.
    const withSentences = groupsOf(next).filter((x) =>
      x.rows.some((k) => byKey.get(k)?.becomes === B.SENTENCES),
    );
    const hasSentences = (key) => withSentences.some((x) => x.rows.includes(key));
    let changed = false;
    for (const r of rows) {
      const { key } = r;
      if (!wanted.has(key)) continue;
      // A row under one just left out is left out with it.
      if (r.parentKey && gone.has(r.parentKey) && !r.choices.includes(B.SENTENCES)) {
        gone.add(key);
        continue;
      }
      if (r.becomes != null || !r.choices.includes(B.OUT)) continue;
      if (r.choices.includes(B.SENTENCES) && !hasSentences(key)) continue;
      gone.add(key);
      moved.push({ key, set: t.set[key], by: t.by[key] });
      changed = true;
      next = {
        ...next,
        set: { ...next.set, [key]: { becomes: B.OUT } },
        by: { ...next.by, [key]: BY.PERSON },
      };
    }
    if (!changed) break;
  }
  return moved.length ? { ...next, followed: null, rest: { index, moved } } : t;
}

/**
 * The rows leaveOutRest set, `{index, rows, items, under}`, or null. `items`
 * names each with its values, `[{key, label, values}]`. `under` names the
 * ones under a row a person or the assistant set (RP16 H2), by that row,
 * `[{key, label, becomes, by, rows}]`, `rows` as `items` are; `key` null for
 * the top rows inside the times of the rows set to Sentences.
 */
export const restLeftOut = (t) => {
  if (!t.rest) return null;
  const rows = rowsOf(t);
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const moved = new Set(t.rest.moved.map((m) => m.key));
  const setRow = (k) => !moved.has(k) && t.set[k] && t.set[k].becomes !== B.OUT;
  const sentences = rows.filter((r) => r.becomes === B.SENTENCES && setRow(r.key));
  const holderOf = (r) => {
    for (let k = r.parentKey; k; k = byKey.get(k)?.parentKey) if (setRow(k)) return k;
    // A top row on or inside the times of a row set to Sentences.
    const inTimes = [B.WORDS, B.ON_SENTENCE].some((c) => r.choices.includes(c));
    return !r.parentKey && inTimes && sentences.length ? '' : null;
  };
  const items = t.rest.moved.map((m) => {
    const r = byKey.get(m.key);
    return { key: m.key, label: r?.label ?? m.key, values: r?.row.filledCount ?? 0, r };
  });
  const under = new Map();
  for (const it of items) {
    const h = it.r ? holderOf(it.r) : null;
    if (h == null) continue;
    if (!under.has(h)) {
      const hr = h ? byKey.get(h) : null;
      under.set(h, {
        key: h || null,
        label: hr ? hr.label : [...new Set(sentences.map((x) => x.label))].join(', '),
        becomes: hr ? hr.becomes : B.SENTENCES,
        by: hr ? (t.by[h] ?? null) : null,
        rows: [],
      });
    }
    under.get(h).rows.push({ key: it.key, label: it.label, values: it.values });
  }
  return {
    index: t.rest.index,
    rows: items.map((it) => it.key),
    items: items.map(({ key, label, values }) => ({ key, label, values })),
    under: [...under.values()],
  };
};

/** The last leaveOutRest undone: its rows not chosen again. */
export function keepRest(t) {
  if (!t.rest) return t;
  const set = { ...t.set };
  const by = { ...t.by };
  for (const m of t.rest.moved) {
    if (m.set) set[m.key] = m.set;
    else delete set[m.key];
    if (m.by) by[m.key] = m.by;
    else delete by[m.key];
  }
  return { ...t, set, by, rest: null };
}

// A short name of a set of files that stays while their tiers do (FNV-1a
// over compareSchemas' signature).
function groupId(group) {
  let h = 0x811c9dc5;
  for (const ch of group.signature) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/**
 * The files of the batch by their tiers: one entry for each set of files
 * with the same tiers (compareSchemas' groups, largest first), `{id, files,
 * rows, speakers}`, `id` a short name that stays while their tiers do,
 * `files` their names, `rows` the keys of their rows in tree order,
 * `speakers` how many speakers each row has in the file of them with the
 * most (one tier for each speaker).
 */
// How many speakers each row has in the most of any one file of `g`: its
// tiers in that file, one per speaker.
function speakersIn(nodes, g) {
  const out = {};
  const mine = new Set(g.rowOf.values());
  for (const n of nodes) {
    if (!mine.has(n.key)) continue;
    const most = Math.max(0, ...g.files.map((f) => tierIdsIn(n, f.fileName).length));
    out[n.key] = Math.max(1, most);
  }
  return out;
}

export function groupsOf(t) {
  const c = t.session.comparison;
  if (!c) return [];
  return c.groups.map((g) => {
    const mine = new Set(g.rowOf.values());
    return {
      id: groupId(g),
      files: g.files.map((f) => f.fileName),
      rows: c.nodes.filter((n) => mine.has(n.key)).map((n) => n.key),
      speakers: speakersIn(c.nodes, g),
    };
  });
}

/**
 * Up to `n` different values a row's tiers hold, in file order: what the
 * tier is, for someone who cannot see the files. With `fileNames`, of those
 * files alone.
 */
export function examplesOf(t, key, n = 4, fileNames = null) {
  const r = rowOf(t, key);
  const out = [];
  if (!r) return out;
  const refs = new Set(r.row.refs ?? []);
  const only = fileNames ? new Set(fileNames) : null;
  for (const file of t.session.files ?? []) {
    if (only && !only.has(file.fileName)) continue;
    for (const tier of file.tiers) {
      if (!refs.has(`${file.fileName}\u0000${tier.id}`)) continue;
      for (const a of tier.annotations) {
        const v = String(a.value ?? '').trim();
        if (v && !out.includes(v)) out.push(v);
        if (out.length >= n) return out;
      }
    }
  }
  return out;
}

/**
 * The names given to more than one tier at one level: `[{name, scope,
 * tiers}]`, `tiers` the tiers' names. Tiers given one field name are one
 * field: in different files their values meet in it. With `keys`, only the
 * names one of those rows has (a structure's).
 */
export function sharedNames(t, keys = null) {
  const at = new Map();
  const touched = new Set();
  for (const r of rowsOf(t)) {
    if (!r.scope || !r.name?.trim()) continue;
    const k = `${r.scope}\u0000${nameKey(r.name).trim()}`;
    if (!at.has(k)) at.set(k, { name: r.name.trim(), scope: r.scope, tiers: [] });
    const entry = at.get(k);
    if (!entry.tiers.includes(r.label)) entry.tiers.push(r.label);
    if (keys?.includes(r.key)) touched.add(entry);
  }
  return [...at.values()].filter((x) => x.tiers.length > 1 && (!keys || touched.has(x)));
}

/**
 * The names a row's field box offers: the names other rows at its level go
 * by, then the project's own fields of that level, each once, and for a row
 * kept once per vocabulary entry the vocabulary's entry fields first (such
 * as `pos`, the part of speech). A row fills the entry field it is named
 * after, never one its tier's name looks like.
 */
export function namesFor(t, key) {
  const r = rowOf(t, key);
  const scope = r?.scope;
  if (!scope) return [];
  const used = rowsOf(t)
    .filter((x) => x.key !== key && x.scope === scope && x.name?.trim())
    .map((x) => x.name.trim());
  const entry = r.becomes === B.ENTRY ? (t.options.entryFields ?? []) : [];
  return [...new Set([...entry, ...used, ...(t.options.fields?.[scope] ?? [])])];
}

/**
 * The session the rows make, as sessionBuild builds it, with `gloss` the row
 * keys set to Glosses, `entry` those kept once per vocabulary entry, and
 * `problems` the rows the table itself refuses (a field with no name), each
 * with the row keys it is about as `rows`.
 */
/**
 * The field name of a row a swap makes a value on each sentence that had
 * none (RP26 H2): its tiers' own name, the speaker after "@" taken off,
 * never the row's list of tier names.
 */
function swapName(row) {
  const named = defaultFieldName(row);
  if (row.baseName || (row.tierIds ?? []).length === 1) return named;
  const id = String((row.tierIds ?? [])[0] ?? named);
  const at = id.lastIndexOf('@');
  return nameKey(at > 0 ? id.slice(0, at) : id);
}

// What a TextGrid tier set by its times hangs under: the tier of the
// level above that holds it, keeping its own times (Included_In), as an .eaf
// states a tier in time inside another.

const HOLDER_OF = Object.freeze({
  [B.WORDS]: B.SENTENCES,
  [B.ON_SENTENCE]: B.SENTENCES,
  [B.MORPHEMES]: B.WORDS,
  [B.ON_WORD]: B.WORDS,
  [B.SPELLING]: B.WORDS,
  [B.GLOSSES]: B.MORPHEMES,
  [B.ENTRY]: B.MORPHEMES,
  [B.ON_MORPHEME]: B.MORPHEMES,
  [B.MORPH_TYPE]: B.MORPHEMES,
});
const TYPE_INSIDE = 'TextGrid (inside)';
const TREE_TYPES = Object.freeze({
  [TYPE_INSIDE]: { constraint: 'Included_In', timeAlignable: true },
});

/**
 * Whether a top row is on the very times of the sentences of `sentences` in
 * at least one tier of it, its speaker's (schema.js topFieldOnSentences).
 * Its tiers on none are read where a sentence lies inside one of their
 * annotations (an id over a story), and their other values counted.
 */
const holdsSentences = (files, top, sentences) =>
  timesFit(files, top, sentences, 'on').fit.length > 0;

// The earliest of values not imported, by its times, for the page to show
// where it lies (RP25 M1): `{beginMs, endMs}`, or null.
const firstOf = (anns) => {
  const timed = anns.filter((a) => a.beginMs != null);
  if (!timed.length) return null;
  const a = timed.reduce((x, y) => (y.beginMs < x.beginMs ? y : x));
  return { beginMs: a.beginMs, endMs: a.endMs ?? a.beginMs, id: a.id };
};

/**
 * Where each top tier set by its times (rowsOf's inTimes) goes, of a
 * TextGrid or an .eaf: `hang`, by file then tier id, the tier of the holder
 * it hangs under (none for a value on each sentence on their very times,
 * read as a top tier is, topFieldOnSentences), and `out`, the tiers no tier
 * of the holder holds, left out with every tier under them: `[{key, label,
 * file, id, values}]`, `key` and `label` the row's. Holders first, so a tier
 * inside a word tier left out is left out too.
 */
function timesPlan(files, rows, textFrom = {}) {
  const hang = new Map(files.map((f) => [f.fileName, new Map()]));
  // A tier of no speaker across two speakers' turns: its annotations by the
  // tier each hangs in, by file then tier id, the first part the tier's own.
  const parts = new Map(files.map((f) => [f.fileName, new Map()]));
  const out = [];
  const stray = [];
  const gone = new Set();
  // A row above the sentences is placed by them (rowsOf's above), not by
  // times: ids over a transcription under them.
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const aboveSentences = new Set();
  for (const r of rows.filter((x) => x.becomes === B.SENTENCES)) {
    for (let up = byKey.get(r.parentKey), g = 0; up && g < 50; up = byKey.get(up.parentKey), g += 1)
      aboveSentences.add(up.key);
  }
  const hangs = rows.filter(
    (r) =>
      (!r.parentKey || r.byTimes) &&
      HOLDER_OF[r.becomes] &&
      r.row.files.length > 0 &&
      !aboveSentences.has(r.key),
  );
  if (!hangs.length) return { hang, parts, out, stray };
  const rowOfTier = new Map();
  for (const r of rows) for (const ref of r.row.refs ?? []) rowOfTier.set(ref, r);
  const values = (tier) => tier.annotations.filter((a) => String(a.value ?? '').trim()).length;
  for (const level of [B.SENTENCES, B.WORDS, B.MORPHEMES]) {
    const holders = rows.filter((h) => h.becomes === level);
    for (const r of hangs.filter((x) => HOLDER_OF[x.becomes] === level)) {
      for (const f of files) {
        const tiers = new Map(f.tiers.map((x) => [x.id, x]));
        const holding = holders
          .filter((h) => h !== r)
          .flatMap((h) => tierIdsIn(h.row, f.fileName).map((id) => [h, id]))
          .filter(([, id]) => !gone.has(refOf(f.fileName, id)))
          .flatMap(([h, id]) => {
            const whole = tiers.get(id);
            if (!whole) return [];
            // Its units (unitsOf): all of a sentence tier whose text is
            // taken from the words.
            const fromWords = textFrom[h.key] === TEXT_FROM.WORDS;
            const tier = unitsOf(whole, fromWords);
            // A holder itself across two speakers' turns: each of its parts.
            const split = parts.get(f.fileName).get(id);
            return split
              ? split.map((p) => ({
                  tier: unitsOf({ ...whole, id: p.id, annotations: p.annotations }, fromWords),
                  h,
                }))
              : [{ tier, h }];
          });
        for (const id of tierIdsIn(r.row, f.fileName)) {
          const tier = tiers.get(id);
          if (!tier?.annotations.length) continue;
          // A top tier kept as a value on each sentence is read as a top tier
          // is, each value where placeAmong puts it, tier by tier (R9-H1):
          // never hung under a sentence tier. The values no sentence takes
          // are not imported, and named on the row.
          if (r.becomes === B.ON_SENTENCE && !r.parentKey) {
            const place = placeAmong(holding.map((x) => x.tier));
            const lost = tier.annotations.filter(
              (a) => String(a.value ?? '').trim() && !place(a, tier.participant ?? '').span,
            );
            if (lost.length)
              stray.push({
                key: r.key,
                label: r.label,
                file: f.fileName,
                id,
                values: lost.length,
                level,
                first: firstOf(lost),
              });
            continue;
          }
          // Each annotation in the unit that takes it (placeAmong, rules A,
          // M and N).
          const ids = holderTiersOf(
            tier,
            holding.map((x) => x.tier),
            'inside',
          );
          // A value of a unit (a field, a spelling, a gloss) in a file where
          // no unit holds the tier: the row's setting is for the batch, so
          // each of its values is in no unit, not imported and counted as
          // any other is (R13-H1). Not a tier of a level: one left out.
          const valueOf = r.becomes !== B.WORDS && r.becomes !== B.MORPHEMES;
          if (ids.length || (valueOf && holding.length)) {
            const belong = belongingOf(
              tier,
              holding.map((x) => x.tier),
              ids,
            );
            const byTier = new Map(ids.map((hid) => [hid, []]));
            const none = [];
            for (const a of tier.annotations) {
              const to = belong(a)[0] ?? null;
              // One with times that no unit takes is in none, whatever one
              // tier's units alone would say (rule N): the build counts it.
              if (to) byTier.get(to).push(a);
              else none.push(a.beginMs != null && a.endMs != null ? { ...a, noHolder: true } : a);
            }
            const used = ids.filter((hid) => byTier.get(hid).length);
            const first = used[0] ?? ids[0] ?? holding[0].tier.id;
            hang.get(f.fileName).set(id, first);
            if (used.length > 1 || none.some((a) => a.noHolder)) {
              parts.get(f.fileName).set(
                id,
                (used.length ? used : [first]).map((hid, i) => ({
                  id: i === 0 ? id : `${id}\u0002${hid}`,
                  hid,
                  annotations: i === 0 ? [...(byTier.get(hid) ?? []), ...none] : byTier.get(hid),
                })),
              );
            }
            // Its values in no annotation of the holders are not imported:
            // named on the row, and counted by the build.
            // As the build places them: one with no times of its own (ELAN's
            // inner slots) is placed through its slots (RP24 M1).
            const placed = new Set(
              holding
                .filter((x) => (ids.length ? ids : [first]).includes(x.tier.id))
                .flatMap((x) => [...placeChildren({ annotations: none }, x.tier).placed]),
            );
            const lost = none.filter((a) => String(a.value ?? '').trim() && !placed.has(a));
            if (lost.length)
              stray.push({
                key: r.key,
                label: r.label,
                file: f.fileName,
                id,
                values: lost.length,
                level,
                first: firstOf(lost),
              });
            continue;
          }
          // Left out, with every tier under it.
          const under = [tier];
          for (let i = 0; i < under.length; i += 1) {
            for (const x of f.tiers) if (x.parentRef === under[i].id) under.push(x);
          }
          for (const x of under) {
            const ref = refOf(f.fileName, x.id);
            if (gone.has(ref)) continue;
            gone.add(ref);
            const owner = rowOfTier.get(ref) ?? r;
            out.push({
              key: owner.key,
              label: owner.label,
              file: f.fileName,
              id: x.id,
              values: values(x),
            });
          }
        }
      }
    }
  }
  return { hang, parts, out, stray };
}

/**
 * The tiers of each row a setting by times leaves out (timesPlan), by row
 * key: `[{file, id, values}]`. A row set by its times keeps the tiers its
 * setting fits and names the rest.
 */
export function timesLeftOut(t) {
  const s = t.session;
  if (!s.comparison) return {};
  const byRow = {};
  for (const x of timesPlan(s.files ?? [], rowsOf(t), t.textFrom).out) {
    (byRow[x.key] ??= []).push({ file: x.file, id: x.id, values: x.values });
  }
  return byRow;
}

/**
 * The session with each top tier set by its times hung under the tier that
 * holds it in each file, so the build reads the words of a sentence, the
 * morphemes in them and so on as it does an .eaf's, and the tiers no tier of
 * the holder holds taken out of the files and counted as left out
 * (`timesOut`, timesPlan's `out`). Row keys stay: only the rows' and the
 * files' tree changes. The session itself where no tier is set so.
 */
function withTimesTree(s0, rows, textFrom) {
  const s = besideMoved(turnedOver(s0, rows), rows);
  const { hang, parts, out, stray } = timesPlan(s.files, rows, textFrom);
  const hung = [...hang.values()].some((m) => m.size);
  // The tiers made of a tier's annotations in a second speaker's turns, by
  // the ref of the tier they come from.
  const copies = new Map();
  if (!hung && !out.length) return stray.length ? { ...s, timesStray: stray } : s;
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const gone = new Set(out.map((x) => refOf(x.file, x.id)));
  // Each hung row's holder row, where it hangs in some file.
  const rowOfTier = new Map();
  for (const r of rows) for (const ref of r.row.refs ?? []) rowOfTier.set(ref, r.key);
  // The holder row each hung row hangs under, the first file's, and by file:
  // one row may hang under two rows of one level, each in its own files
  // (LSE's MD_Glosa of two linguistic types, RP36 H4).
  const patch = new Map();
  const patchIn = new Map();
  const files = s.files.map((f) => {
    const at = hang.get(f.fileName);
    const kept = f.tiers.filter((x) => !gone.has(refOf(f.fileName, x.id)));
    if (!at?.size && kept.length === f.tiers.length) return f;
    const split = parts.get(f.fileName);
    const tiers = kept.flatMap((tier) => {
      const hid = at?.get(tier.id);
      if (!hid) return [tier];
      // A part of a holder is of the holder's row.
      const rowOf = (x) => rowOfTier.get(refOf(f.fileName, x.split('\u0002')[0]));
      const rk = rowOfTier.get(refOf(f.fileName, tier.id));
      if (!patch.has(rk)) patch.set(rk, rowOf(hid));
      if (!patchIn.has(f.fileName)) patchIn.set(f.fileName, new Map());
      patchIn.get(f.fileName).set(rk, rowOf(hid));
      const own = split?.get(tier.id);
      if (!own) return [{ ...tier, typeRef: TYPE_INSIDE, parentRef: hid, hungByTimes: true }];
      // Each part in the tier that holds it, one tier each, of the same row.
      return own.map((p, i) => {
        const { id } = p;
        if (i > 0) {
          const ref = refOf(f.fileName, tier.id);
          if (!copies.has(ref)) copies.set(ref, []);
          copies.get(ref).push({ file: f.fileName, id });
        }
        return {
          ...tier,
          id,
          annotations: p.annotations,
          typeRef: TYPE_INSIDE,
          parentRef: p.hid,
          hungByTimes: true,
          // The tier the file has: the tiers under it refer to it.
          ...(i > 0 ? { splitFrom: tier.id } : {}),
        };
      });
    });
    return at?.size
      ? { ...f, tiers, linguisticTypes: { ...f.linguisticTypes, ...TREE_TYPES } }
      : { ...f, tiers };
  });
  const byName = new Map(files.map((f) => [f.fileName, f]));
  const depthOf = (key, guard = 0) => {
    const up = patch.get(key) ?? byKey.get(key)?.parentKey ?? null;
    return up && guard < 10 ? depthOf(up, guard + 1) + 1 : 0;
  };
  const hangNode = (n, rowKey, parentKey) => ({
    ...n,
    parentKey,
    typeRef: TYPE_INSIDE,
    stereotype: 'Included_In',
    alignable: true,
    depth: depthOf(rowKey),
  });
  // A node keeps the tiers still in its files, and takes the parts of its
  // tiers made for a second speaker's turns.
  const withCopies = (n) => {
    if (!copies.size) return n;
    const extra = (n.refs ?? []).flatMap((ref) =>
      (copies.get(ref) ?? []).map((c) => refOf(c.file, c.id)),
    );
    return extra.length ? { ...n, refs: [...n.refs, ...extra] } : n;
  };
  const keep = (n) =>
    gone.size
      ? {
          ...n,
          refs: (n.refs ?? []).filter((ref) => !gone.has(ref)),
          files: n.files.filter((name) =>
            (n.refs ?? []).some((ref) => !gone.has(ref) && ref.startsWith(`${name}\u0000`)),
          ),
        }
      : n;
  const nodes = s.comparison.nodes.map((n) =>
    withCopies(keep(patch.has(n.key) ? hangNode(n, n.key, patch.get(n.key)) : n)),
  );
  const groups = s.comparison.groups.map((g) => {
    const nodeOfRow = new Map([...g.rowOf].map(([nk, rk]) => [rk, nk]));
    // A tier left out is out of its file: the group's nodes, which name the
    // same tiers in each of its files, read the tiers the file has.
    return {
      ...g,
      files: g.files.map((f) => byName.get(f.fileName) ?? f),
      nodes: g.nodes.map((n0) => {
        const rowKey = g.rowOf.get(n0.key);
        // Its holder in the group's own files, else the first file's where
        // the group has that row (a file whose tier no unit holds).
        const up =
          g.files
            .map((f) => patchIn.get(f.fileName)?.get(rowKey))
            .find((k) => k && nodeOfRow.has(k)) ??
          (nodeOfRow.has(patch.get(rowKey)) ? patch.get(rowKey) : null);
        const parentKey = up ? nodeOfRow.get(up) : null;
        const more = copies.size
          ? g.files.flatMap((f) =>
              n0.tierIds.flatMap((tid) =>
                (copies.get(refOf(f.fileName, tid)) ?? []).map((c) => c.id),
              ),
            )
          : [];
        const n = more.length ? { ...n0, tierIds: [...n0.tierIds, ...more] } : n0;
        return parentKey ? hangNode(n, rowKey, parentKey) : n;
      }),
    };
  });
  return {
    ...s,
    files,
    timesOut: out,
    timesStray: stray,
    comparison: { ...s.comparison, files, nodes, groups },
  };
}

/**
 * The session with each row under a top row set as a value on each sentence
 * on their very times (rowsOf's `beside`) hung under the sentences' tier,
 * each annotation that referred to one of that row's now referring to the
 * sentence on the same times, so the build reads it as under the sentences.
 * The session itself where no row is so.
 */
function besideMoved(s, rows) {
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const moving = rows.filter(
    (r) => r.parentKey && byKey.get(r.parentKey)?.beside && r.becomes && r.becomes !== B.OUT,
  );
  if (!moving.length) return s;
  const to = new Map(moving.map((r) => [r.key, byKey.get(r.parentKey).beside]));
  const files = s.files.map((f) => {
    const tiers = new Map(f.tiers.map((x) => [x.id, x]));
    const moved = new Map();
    for (const r of moving) {
      const sentences = tierIdsIn(byKey.get(to.get(r.key)).row, f.fileName)
        .map((id) => tiers.get(id))
        .filter(Boolean);
      for (const id of tierIdsIn(r.row, f.fileName)) {
        const tier = tiers.get(id);
        const up = tier?.parentRef ? tiers.get(tier.parentRef) : null;
        const sid = up && holderTierOf(up, sentences, 'on');
        if (!sid) continue;
        // Each annotation of it onto the sentence placeAmong puts it in.
        const place = placeAmong([tiers.get(sid)]);
        const onto = new Map(
          up.annotations.map((a) => [a.id, place(a, up.participant ?? '').span?.id]),
        );
        moved.set(id, {
          ...tier,
          parentRef: sid,
          annotations: tier.annotations.map((a) =>
            a.ref && onto.get(a.ref) ? { ...a, ref: onto.get(a.ref) } : a,
          ),
        });
      }
    }
    return moved.size ? { ...f, tiers: f.tiers.map((x) => moved.get(x.id) ?? x) } : f;
  });
  const byName = new Map(files.map((f) => [f.fileName, f]));
  const nodes = s.comparison.nodes.map((n) =>
    to.has(n.key) ? { ...n, parentKey: to.get(n.key) } : n,
  );
  const groups = s.comparison.groups.map((g) => {
    const nodeOfRow = new Map([...g.rowOf].map(([nk, rk]) => [rk, nk]));
    return {
      ...g,
      files: g.files.map((f) => byName.get(f.fileName) ?? f),
      nodes: g.nodes.map((n) => {
        const rowKey = g.rowOf.get(n.key);
        const parentKey = to.has(rowKey) ? nodeOfRow.get(to.get(rowKey)) : null;
        return parentKey ? { ...n, parentKey } : n;
      }),
    };
  });
  return { ...s, files, comparison: { ...s.comparison, files, nodes, groups } };
}

// The tier type of a top tier turned into a value on each sentence.
const TYPE_ONE = 'ELAN (one each)';
const ONE_TYPES = Object.freeze({
  [TYPE_ONE]: { constraint: 'Symbolic_Association', timeAlignable: false },
});

/**
 * The session with each row set as the sentences that is one-to-one with
 * its top row (rowsOf's `over`) turned to the top: its annotations take
 * their top annotations' times, the top tier hangs under it as one value
 * on each sentence, and the other tiers under the top tier hang under it,
 * each annotation that referred to a top annotation now referring to its
 * sentence. A transcription under a tier of ids is then the sentences
 * with the words, translations and the ids under it (Myaamia's orth under
 * ref, DoReCo's tx under ref with wd beside it). The session itself where
 * no row is so.
 */
function turnedOver(s, rows) {
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const turns = rows.filter((r) => r.over && r.becomes === B.SENTENCES);
  if (!turns.length) return s;
  const topOf = new Map(turns.map((r) => [r.over, r.key]));
  const files = s.files.map((f) => {
    const tiers = new Map(f.tiers.map((x) => [x.id, x]));
    const changed = new Map();
    for (const r of turns) {
      for (const id of tierIdsIn(r.row, f.fileName)) {
        const xt = tiers.get(id);
        const pt = xt?.parentRef ? tiers.get(xt.parentRef) : null;
        if (!pt || pt.parentRef) continue;
        const pById = new Map(pt.annotations.map((a) => [a.id, a]));
        const xOfP = new Map();
        for (const a of xt.annotations) if (a.ref && pById.has(a.ref)) xOfP.set(a.ref, a.id);
        changed.set(xt.id, {
          ...xt,
          parentRef: null,
          typeRef: pt.typeRef,
          annotations: xt.annotations.map((a) => {
            const p = pById.get(a.ref);
            return p
              ? {
                  ...a,
                  kind: 'alignable',
                  ref: null,
                  previous: null,
                  slotIndex: p.slotIndex,
                  endSlotIndex: p.endSlotIndex,
                  beginMs: p.beginMs,
                  endMs: p.endMs,
                }
              : a;
          }),
        });
        changed.set(pt.id, {
          ...pt,
          parentRef: xt.id,
          typeRef: TYPE_ONE,
          annotations: pt.annotations
            .filter((a) => xOfP.has(a.id))
            .map((a) => ({
              ...a,
              kind: 'ref',
              ref: xOfP.get(a.id),
              previous: null,
              slotIndex: null,
              endSlotIndex: null,
              beginMs: null,
              endMs: null,
            })),
        });
        for (const c of f.tiers) {
          if (c.parentRef !== pt.id || c.id === xt.id) continue;
          changed.set(c.id, {
            ...c,
            parentRef: xt.id,
            annotations: c.annotations.map((a) =>
              a.ref && xOfP.has(a.ref) ? { ...a, ref: xOfP.get(a.ref) } : a,
            ),
          });
        }
      }
    }
    return changed.size
      ? {
          ...f,
          tiers: f.tiers.map((x) => changed.get(x.id) ?? x),
          linguisticTypes: { ...f.linguisticTypes, ...ONE_TYPES },
        }
      : f;
  });
  const patch = (n, rowKey, nodeOf) => {
    const r = byKey.get(rowKey);
    if (!r) return n;
    if (r.over && r.becomes === B.SENTENCES) {
      return { ...n, parentKey: null, stereotype: null, alignable: true, depth: 0 };
    }
    if (topOf.has(rowKey)) {
      return {
        ...n,
        parentKey: nodeOf(topOf.get(rowKey)),
        stereotype: 'Symbolic_Association',
        alignable: false,
        typeRef: TYPE_ONE,
        depth: 1,
      };
    }
    if (r.parentKey && topOf.has(r.parentKey) && topOf.get(r.parentKey) !== rowKey) {
      return { ...n, parentKey: nodeOf(topOf.get(r.parentKey)) };
    }
    return n;
  };
  const byName = new Map(files.map((f) => [f.fileName, f]));
  const nodes = s.comparison.nodes.map((n) => patch(n, n.key, (k) => k));
  const groups = s.comparison.groups.map((g) => {
    const nodeOfRow = new Map([...g.rowOf].map(([nk, rk]) => [rk, nk]));
    return {
      ...g,
      files: g.files.map((f) => byName.get(f.fileName) ?? f),
      nodes: g.nodes.map((n) => patch(n, g.rowOf.get(n.key), (k) => nodeOfRow.get(k) ?? k)),
    };
  });
  return { ...s, files, comparison: { ...s.comparison, files, nodes, groups } };
}

export function tableSession(t) {
  const s0 = t.session;
  if (!s0.comparison) return s0;
  const rows = rowsOf(t);
  const s = withTimesTree(s0, rows, t.textFrom);
  const roles = {};
  const fieldNames = { ...s.fieldNames };
  const problems = [];
  // A row whose every tier its setting by times left out builds nothing:
  // what it holds is counted as left out (timesPlan).
  const gone = new Set((s.timesOut ?? []).map((x) => refOf(x.file, x.id)));
  const filled = new Set(
    gone.size
      ? (s0.files ?? []).flatMap((f) =>
          f.tiers.filter((x) => x.annotations.length).map((x) => refOf(f.fileName, x.id)),
        )
      : [],
  );
  const allGone = (r) =>
    gone.size > 0 && (r.row.refs ?? []).every((ref) => gone.has(ref) || !filled.has(ref));
  for (const r of rows) {
    // A row not chosen yet is left out of what the rows build, for the
    // preview: Import waits for it (unchosenOf).
    roles[r.key] = allGone(r) ? ROLES.OFF : (ROLE_OF[r.becomes] ?? ROLES.OFF);
    if (r.name != null) fieldNames[r.key] = r.name.trim();
    if (r.name != null && !r.name.trim()) {
      problems.push(message('“{tier}” needs a name.', { tier: r.label, rows: [r.key] }));
    }
  }
  const keys = rows.map((r) => r.key);
  return {
    ...s,
    roles,
    rolesChosen: new Set(keys),
    fieldNames,
    namesChosen: new Set(keys),
    textFrom: Object.fromEntries(
      Object.entries(t.textFrom ?? {}).filter(
        ([k]) => rows.find((r) => r.key === k)?.becomes === B.SENTENCES,
      ),
    ),
    // Rows not chosen yet: no problem of their files is said for want of
    // sentences, and none is counted as left out (validateBatch,
    // buildElanBatch), as Import waits for them.
    notChosen: new Set(rows.filter((r) => r.becomes == null).map((r) => r.key)),
    gloss: rows.filter((r) => r.becomes === B.GLOSSES).map((r) => r.key),
    entry: rows.filter((r) => r.becomes === B.ENTRY).map((r) => r.key),
    problems,
  };
}

// The field names of some row keys of a session, each once.
const namesOf = (s, keys) => [
  ...new Set((keys ?? []).map((key) => s.fieldNames?.[key]).filter(Boolean)),
];

/** The fields of a session (tableSession's) set to Glosses, by name. */
export const glossFields = (s) => namesOf(s, s.gloss);

/** The fields kept once per vocabulary entry, by name. */
export const entryFields = (s) => namesOf(s, s.entry);
