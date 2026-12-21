// One stretch of an ELAN file as ELAN draws it: the annotations of every
// tier inside one sentence's time, each with where it starts and ends along
// that time. The import screen draws a file this way beside the same stretch
// as Plaid will show it.
//
// An annotation with times is placed by them. One on time slots with no
// time (unaligned, as FLEx writes the words between a phrase's ends) takes
// the times ELAN gives it: each such slot between the nearest slots with
// times before and after it in TIME_ORDER, shared out evenly by place
// (slotTimes). One that refers to another
// takes the span of the one it refers to, shared out in order among the
// annotations of its tier that refer to that same one, as ELAN shows a
// subdivision. A sentence with no times shows what refers to it, in turn,
// shared out the same way over the whole width.
//
// Pure, on readEaf's files.

import { DEFAULT_IGNORED_TOKENS } from '../../domain/igtConfig.js';
import { speakersOf as assignedSpeakers } from './settings.js';
import { isTokenIgnored } from '../../../ui/domain/igtWordBreaks.js';

// What is worked out once for each file read.
const fileCache = new WeakMap();

/**
 * The time of every slot of a file by its place in TIME_ORDER, as ELAN
 * gives an unaligned slot one: between the nearest slots with times before
 * and after it, evenly by place. Read off the annotations' `slotIndex` and
 * `endSlotIndex` (readEaf). A slot before the first time or after the last
 * has none. `(place) => ms | null`.
 */
function slotTimes(file) {
  const known = new Map();
  for (const tier of file.tiers) {
    for (const a of tier.annotations) {
      if (a.slotIndex != null && a.beginMs != null) known.set(a.slotIndex, a.beginMs);
      if (a.endSlotIndex != null && a.endMs != null) known.set(a.endSlotIndex, a.endMs);
    }
  }
  const places = [...known.keys()].sort((x, y) => x - y);
  return (place) => {
    if (place == null) return null;
    if (known.has(place)) return known.get(place);
    let lo = 0;
    let hi = places.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (places[mid] < place) lo = mid + 1;
      else hi = mid;
    }
    if (lo === 0 || lo === places.length) return null;
    const [a, b] = [places[lo - 1], places[lo]];
    return known.get(a) + ((known.get(b) - known.get(a)) * (place - a)) / (b - a);
  };
}

// An annotation's times, its own or those ELAN gives its unaligned slots.
const timesOf = (a, timeAt) => [
  a.beginMs ?? timeAt(a.slotIndex),
  a.endMs ?? timeAt(a.endSlotIndex),
];

function indexOf(file) {
  let index = fileCache.get(file);
  if (index) return index;
  const timeAt = slotTimes(file);
  const byId = new Map();
  const tierOf = new Map();
  for (const tier of file.tiers) {
    for (const a of tier.annotations) {
      byId.set(a.id, a);
      tierOf.set(a.id, tier);
    }
  }
  // The annotations of each tier that refer to one annotation, in order.
  const children = new Map();
  for (const tier of file.tiers) {
    for (const a of tier.annotations) {
      if (a.kind !== 'ref' || !a.ref) continue;
      const k = `${a.ref}\u0000${tier.id}`;
      if (!children.has(k)) children.set(k, []);
      children.get(k).push(a);
    }
  }
  // Annotations of a tier chained by unaligned slots (each ends where the
  // next starts), between a slot with a time and the next: ELAN divides
  // that stretch evenly among them, whatever TIME_ORDER lists between.
  const even = new Map();
  for (const tier of file.tiers) {
    const startingAt = new Map();
    for (const a of tier.annotations) {
      if (a.kind !== 'ref' && a.slotIndex != null) startingAt.set(a.slotIndex, a);
    }
    for (const a of tier.annotations) {
      if (a.kind === 'ref' || a.beginMs == null || a.endMs != null) continue;
      const chain = [a];
      let last = a;
      while (last.endMs == null && chain.length < 1000) {
        const next = startingAt.get(last.endSlotIndex);
        if (!next || next.beginMs != null) break;
        chain.push(next);
        last = next;
      }
      if (last.endMs == null || last.endMs < a.beginMs) continue;
      const w = (last.endMs - a.beginMs) / chain.length;
      chain.forEach((x, i) => even.set(x.id, [a.beginMs + w * i, a.beginMs + w * (i + 1)]));
    }
  }
  const spans = new Map();
  const spanOf = (a, depth = 0) => {
    if (spans.has(a.id)) return spans.get(a.id);
    let span = null;
    if (even.has(a.id)) span = even.get(a.id);
    else if (a.kind !== 'ref') {
      const [begin, end] = timesOf(a, timeAt);
      span = begin != null && end != null && end >= begin ? [begin, end] : null;
    } else if (depth < 50 && byId.has(a.ref)) {
      const parent = spanOf(byId.get(a.ref), depth + 1);
      if (parent) {
        const sibs = children.get(`${a.ref}\u0000${tierOf.get(a.id).id}`) ?? [a];
        const i = sibs.indexOf(a);
        const w = (parent[1] - parent[0]) / sibs.length;
        span = [parent[0] + w * i, parent[0] + w * (i + 1)];
      }
    }
    spans.set(a.id, span);
    return span;
  };
  // Every placed annotation by the middle of its span, earliest first.
  const placed = [];
  for (const tier of file.tiers) {
    for (const a of tier.annotations) {
      const span = spanOf(a);
      if (span) placed.push({ mid: (span[0] + span[1]) / 2, span, tier: tier.id, a });
    }
  }
  placed.sort((x, y) => x.mid - y.mid);
  index = { byId, tierOf, children, placed, timeAt, spanOf };
  fileCache.set(file, index);
  return index;
}

/**
 * The sentences of a file: the annotations of its tiers `tierIds`, earliest
 * first (those with no times after, in file order), each `{id, tier, value,
 * begin, end}`, times in milliseconds or null. A blank annotation with
 * nothing under it is none, as the import skips it.
 */
export function sentencesOf(file, tierIds) {
  const ids = new Set(tierIds);
  const { timeAt, children, placed, spanOf } = indexOf(file);
  const childTiers = new Map();
  for (const t of file.tiers) {
    if (t.parentRef) childTiers.set(t.parentRef, [...(childTiers.get(t.parentRef) ?? []), t.id]);
  }
  // Whether anything sits under `a` of `tier`: an annotation referring to it,
  // or one of a child tier within its times.
  const holds = (a, tier, begin, end) =>
    (childTiers.get(tier.id) ?? []).some(
      (c) =>
        children.has(`${a.id}\u0000${c}`) ||
        (begin != null &&
          placed.some((p) => p.tier === c && p.span[0] >= begin && p.span[1] <= end)),
    );
  const out = [];
  file.tiers.forEach((tier) => {
    if (!ids.has(tier.id)) return;
    for (const a of tier.annotations) {
      // A sentence with no times of its own, such as one associated with an
      // id, is drawn on the times it has from its parent (RP38 M6).
      const own = timesOf(a, timeAt);
      const [begin, end] = own[0] != null && own[1] != null ? own : (spanOf(a) ?? []);
      if (!String(a.value ?? '').trim() && !holds(a, tier, begin, end)) continue;
      out.push({
        id: a.id,
        tier: tier.id,
        value: String(a.value ?? ''),
        begin: begin ?? null,
        end: end ?? null,
      });
    }
  });
  const timed = out.filter((x) => x.begin != null && x.end != null);
  const untimed = out.filter((x) => !(x.begin != null && x.end != null));
  timed.sort((a, b) => a.begin - b.begin || a.end - b.end);
  return [...timed, ...untimed];
}

/**
 * The stretch of `sentence` (one of sentencesOf's): `{begin, end, tiers}`,
 * `tiers` by tier id, each a list of `{id, value, from, to}`, `from` and `to`
 * where it starts and ends along the stretch, 0 to 1, cut to it. An
 * annotation is in the stretch when any of its span is, a point when it
 * falls in it, ends included.
 */
export function stretchOf(file, sentence) {
  const index = indexOf(file);
  // By tier id, which may be any word, `constructor` too.
  const tiers = Object.create(null);
  const put = (tier, a, from, to) => {
    (tiers[tier] ??= []).push({
      id: a.id,
      value: String(a.value ?? ''),
      from: Math.max(0, Math.min(1, from)),
      to: Math.max(0, Math.min(1, to)),
    });
  };
  const { begin, end } = sentence;
  if (begin != null && end != null && end > begin) {
    const w = end - begin;
    for (const p of index.placed) {
      const [from, to] = p.span;
      // A point is inside where placement puts it, in (begin, end] (M2).
      const inside = from === to ? from > begin && from <= end : from < end && to > begin;
      if (inside) put(p.tier, p.a, (from - begin) / w, (to - begin) / w);
    }
    return { begin, end, tiers };
  }
  // No times: what the sentence refers to and what refers to it, in turn,
  // over the whole width (RP37 M2: a sentence under an id drew the id empty).
  const root = index.byId.get(sentence.id);
  if (!root) return { begin: null, end: null, tiers };
  put(sentence.tier, root, 0, 1);
  for (let a = root, depth = 0; a.kind === 'ref' && depth < 50; depth += 1) {
    a = index.byId.get(a.ref);
    if (!a) break;
    put(index.tierOf.get(a.id).id, a, 0, 1);
  }
  const walk = (a, from, to, depth) => {
    if (depth > 50) return;
    for (const tier of file.tiers) {
      const kids = index.children.get(`${a.id}\u0000${tier.id}`);
      if (!kids) continue;
      const w = (to - from) / kids.length;
      kids.forEach((k, i) => {
        put(tier.id, k, from + w * i, from + w * (i + 1));
        walk(k, from + w * i, from + w * (i + 1), depth + 1);
      });
    }
  };
  walk(root, 0, 1, 0);
  return { begin: null, end: null, tiers };
}

// Whether a word counts: one the import keeps as a word, not one the
// ignored-tokens rule a new project starts with skips (punctuation alone).
const isWord = (value) => !!value.trim() && !isTokenIgnored(value.trim(), DEFAULT_IGNORED_TOKENS);

// The words of a sentence, from the tiers and their times alone, never a
// row's setting: the most words, split at spaces, of the sentence's own text
// and of each tier of its speaker with a single annotation in its span (a
// text tier under an id, a translation). A pause or an id is one word, so it
// is never a sentence of OPENING_WORDS words.
function wordCount(stretch, sentence) {
  const count = (value) => String(value).split(/\s+/u).filter(isWord).length;
  let most = count(sentence.value);
  for (const list of Object.values(stretch.tiers)) {
    const filledIn = list.filter((a) => a.value.trim());
    if (filledIn.length === 1) most = Math.max(most, count(filledIn[0].value));
  }
  return most;
}

// How many tiers have something in a stretch.
const filled = (stretch) =>
  Object.values(stretch.tiers).filter((list) => list.some((a) => a.value.trim())).length;

// The words a sentence opened on has at least, and at most where one has
// that few: a short sentence, which the drawing shows whole.
const OPENING_WORDS = 3;
const OPENING_MOST = 8;

/**
 * The sentence a file opens on: of those with OPENING_WORDS to OPENING_MOST
 * words (wordCount), the first where the most tiers have an annotation, else
 * the same of those with OPENING_WORDS words or more, else the first where
 * the most do of all. 0 for a file with no sentences. It depends on the
 * tiers, their times and their speakers, never on what a tier is assigned to.
 *
 * Only the sentence's own speaker's tiers count, words included: in a file
 * of several speakers a long sentence of one speaker, such as a pause, holds
 * the others' annotations in its time, and would win on them. Each tier's
 * speaker is as assigned under `settings` (settings.js speakersOf).
 */
export function openingOf(file, sentences, settings = new Map()) {
  const speakerOf = speakersOf(file, settings);
  // The best of each kind: 2 of a short sentence, 1 of a longer one, 0 of
  // any.
  const best = [0, -1, -1];
  const most = [-1, -1, -1];
  sentences.forEach((sentence, i) => {
    const stretch = ownStretch(file, sentence, speakerOf);
    const n = filled(stretch);
    const words = wordCount(stretch, sentence);
    const kinds = [true, words >= OPENING_WORDS, words >= OPENING_WORDS && words <= OPENING_MOST];
    kinds.forEach((is, k) => {
      if (is && n > most[k]) [best[k], most[k]] = [i, n];
    });
  });
  return best[2] >= 0 ? best[2] : best[1] >= 0 ? best[1] : best[0];
}

// Each tier's speaker as assigned (settings.js speakersOf), by tier id.
const speakersOf = (file, settings) => {
  const speakers = assignedSpeakers(file, settings);
  return new Map(file.tiers.map((x) => [x.id, speakers.get(x) ?? '']));
};

// A sentence's stretch with only its own speaker's tiers.
function ownStretch(file, sentence, speakerOf) {
  const whole = stretchOf(file, sentence);
  const own = speakerOf.get(sentence.tier) ?? '';
  return {
    ...whole,
    tiers: Object.fromEntries(
      Object.entries(whole.tiers).filter(([id]) => (speakerOf.get(id) ?? '') === own),
    ),
  };
}

/**
 * Whether each sentence is one a file could open on: OPENING_WORDS to
 * OPENING_MOST words of its own speaker (openingOf's short sentence). A
 * pause or a stretch of ids is not.
 */
export function openings(file, sentences, settings = new Map()) {
  const speakerOf = speakersOf(file, settings);
  return sentences.map((sentence) => {
    const words = wordCount(ownStretch(file, sentence, speakerOf), sentence);
    return words >= OPENING_WORDS && words <= OPENING_MOST;
  });
}

/**
 * The first sentence whose stretch has an annotation with text on one of the
 * tiers `tierIds`, or -1. With `only`, one flag for each sentence, only of
 * the sentences flagged.
 */
export function firstWith(file, sentences, tierIds, only = null) {
  const ids = new Set(tierIds);
  return sentences.findIndex(
    (sentence, i) =>
      (!only || only[i]) &&
      Object.entries(stretchOf(file, sentence).tiers).some(
        ([tier, list]) => ids.has(tier) && list.some((a) => a.value.trim()),
      ),
  );
}
