// Built-in vocab linking (run ON DEMAND from the Auto-analyze dialog — not
// automatically; see [[plaid-igt-provenance]] and the roadmap's P6). Policy:
//   PRECEDENT FIRST — follow the most-linked same-form item across the project,
//   counting only the links a person made or confirmed, and preferring
//   precedent set by the SAME KIND of token (a word follows what words
//   linked, a morpheme what morphemes linked) over precedent of any kind;
//   a tie on count breaks to the lexicographically smallest item id. With no
//   precedent, link to a matching vocab item; if several share the form, again
//   the lexicographically smallest id wins. A headword that has a sense of
//   the same form is not a candidate: the rule takes the
//   more specific one (see dropCoveredHeadwords). Ties are rare, and the result is
//   stamped unverified for review, so an arbitrary-but-deterministic pick beats
//   refusing to link. An entry may be linked from words AND morphemes (a stem
//   is a morpheme in `dog-s` and the whole word in `dog`); the kind only ranks,
//   with one exception: a WORD never auto-links to a bound form (an entry
//   whose metadata.morphType is an affix or clitic), since a whole word is
//   not an affix. Such entries are skipped at every tier for word tokens.
//   Case: exact form first, then a casefolded fallback (sentence-initial
//   capitals are everywhere in word tokens).
// The precedent itself is the shared tally in precedent.js (the same numbers
// the popover ranks by and the gloss guess reads); this file is only the
// resolution policy over it.
// Links are created with { prov: 'inferred', provSource } and NO provConfirmed
// — a human confirms by touching the link (popover), which patches
// provConfirmed: true.
//
// Provenance write contract (rule behaves like a re-runnable service): a
// word/morpheme with no link gets one, and ANY unverified machine link may be
// REPLACED when the rule now resolves to a different item (Luke, R29,
// 2026-10-24): its own, and another producer's that names no picked entry
// (a link copied by form) or whose entry no longer has the token's form
// (re-segmented since). Links a human made or confirmed are protected and
// never touched, and so is a producer's deliberate pick: an analysis service
// may link a morpheme by its form AND gloss, picking a sense (`provPick`),
// which this rule, going by the form alone, must not overwrite with the
// form's most common entry. A form the rule can't resolve leaves any
// existing link alone (re-running never strips a machine link the rule has
// lost its opinion on). See linkTarget.
//
// Pluggability: computeAutoLinkProposals is the built-in provider; anything
// that produces [{ tokenId, vocabItemId }] proposals (including a service-
// backed provider) can feed IgtDocument.bulkLinkVocab the same way.

import { PROV_STATES } from '@larc-iu/plaid-client';
import { nfc, collationKey } from '@ui/domain/collation';

import { lexiconView } from './vocabDictionary.js';

import { trimIgnoredEdges, isTokenIgnored } from './igtConfig.js';
import { isBoundType } from './affixMarkers.js';
import { isZeroMorph } from './zeroMorph.js';
import { shownWordLink } from './wordLink.js';
import { KINDS, SLOT_LINK, precedentCounts, pickMajority } from './precedent.js';
import { isMweType, isContiguous, joinMweForm } from './mwe.js';

export const AUTO_LINK_SOURCE = 'rule:precedent-or-unique';

const morphFormOf = (m) => {
  const meta = m?.metadata;
  if (meta && Object.prototype.hasOwnProperty.call(meta, 'form')) return meta.form ?? '';
  return m?.content ?? '';
};

// The precedent for `form` as seen by a token of `kind`: the most-linked item
// among what tokens of that kind linked before, else among what any token
// did; a count tie breaks to the smallest id. Only links a person made or
// confirmed count: this writer links on its own, so following unverified
// machine links would let one machine pass bootstrap the next.
const precedentFor = (tally, form, kind) =>
  pickMajority(precedentCounts(tally, kind, form, SLOT_LINK, { excludeMachine: true }), {
    tieBreak: 'smallest',
  });

// Keys go in NFC on both sides, so a dot below typed as a compose code matches
// the same word imported precomposed from FLEx.
//
// form -> [itemIds] over the loaded vocab tables (exact), plus a casefolded
// variant for the fallback tier, plus the set of bound-form item ids (affix
// or clitic morphType) that word tokens must not take, and the set of
// phrase-typed ids (multi-word expressions) that no single token takes.
export function buildItemIndex(vocabularies) {
  const exact = new Map();
  const folded = new Map();
  const bound = new Set();
  const phrase = new Set();
  const known = new Set();
  const parentOf = new Map();
  const formOf = new Map();
  const add = (map, key, id) => {
    const list = map.get(key);
    if (list) {
      if (!list.includes(id)) list.push(id);
    } else map.set(key, [id]);
  };
  for (const vocab of Object.values(vocabularies || {})) {
    // The morph type an entry goes by is its own, else its headword's: a
    // sense made by hand under an affix is an affix too.
    const view = lexiconView(vocab.items || []);
    for (const it of vocab.items || []) {
      known.add(it.id);
      const parent = view.tree.parentOf.get(it.id);
      if (parent) parentOf.set(it.id, parent);
      if (!it.form) continue;
      formOf.set(it.id, it.form);
      add(exact, nfc(it.form), it.id);
      add(folded, collationKey(it.form), it.id);
      const type = view.morphTypeOf(it.id);
      if (isBoundType(type)) bound.add(it.id);
      if (isMweType(type)) phrase.add(it.id);
    }
  }
  dropCoveredHeadwords([exact, folded], parentOf);
  return { exact, folded, bound, phrase, known, parentOf, formOf };
}

/**
 * A headword and its senses share a form, so both land in the same list of
 * candidates. The rule takes the MORE SPECIFIC one: a headword
 * drops out of a list that also holds one of its own senses, whatever it says
 * itself, which leaves the choice between senses to be made as it always was
 * between same-form entries. A headword whose senses are spelled differently
 * stays a candidate, and so does one whose senses are not in this vocabulary's
 * list at all.
 *
 * The gloss is not consulted, deliberately: a glossed headword is no more the
 * thing a word means than an unglossed one, and reading a particular field
 * here would tie the rule to a schema. (The analyze service does look, because
 * it is deciding what to SHOW a model, not what to link: see
 * services/igt_analyze_llm.py.) A person's own link still wins through
 * precedent, headword or not.
 */
function dropCoveredHeadwords(maps, parentOf) {
  if (!parentOf.size) return;
  for (const map of maps) {
    for (const [key, ids] of map) {
      if (ids.length < 2) continue;
      const parents = new Set(ids.map((id) => parentOf.get(id)).filter(Boolean));
      if (!parents.size) continue;
      const kept = ids.filter((id) => !parents.has(id));
      if (kept.length) map.set(key, kept);
    }
  }
}

// Resolution tiers, first hit wins: exact precedent (same kind, then any) >
// exact item > casefolded precedent > casefolded item. Among multiple items
// sharing a form, the lexicographically smallest id is taken, or with
// `soleOnly` none: SEVERAL says the form has more than one. A word token
// sees no bound-form entry at any tier, and no single token sees a
// phrase-typed one (those are for multi-word expressions, see
// computeMweProposals). Returns null only when nothing matches at any tier.
const smallestId = (ids) => (ids && ids.length ? ids.reduce((a, b) => (b < a ? b : a)) : null);
const SEVERAL = Symbol('several entries');
function resolveForm(form, kind, precedent, items, soleOnly = false) {
  // `known`: a precedent read before an entry was deleted or merged away
  // still names it, and a link to it would be a link to nothing.
  const ok = (id) =>
    id &&
    items.known.has(id) &&
    !(kind === KINDS.WORD && items.bound.has(id)) &&
    !items.phrase.has(id)
      ? id
      : null;
  const pick = (ids) => {
    const fit = (ids || []).filter((id) => ok(id));
    return soleOnly && fit.length > 1 ? SEVERAL : smallestId(fit);
  };
  const p = ok(precedentFor(precedent, form, kind));
  if (p) return p;
  const exact = pick(items.exact.get(nfc(form)));
  if (exact) return exact;
  const lower = collationKey(form);
  const pf = ok(precedentFor(precedent, lower, kind));
  if (pf) return pf;
  return pick(items.folded.get(lower));
}

// Is a word/morpheme open to (re)linking, and what does it currently point at?
// Open when it has no link or an UNVERIFIED one that is this rule's, that
// names no chosen entry (a link copied by form), or whose entry no longer
// has the token's form (re-segmented since). A person's, a confirmed one,
// and a producer's deliberate pick of an entry are left alone.
// `vocabItem.prov`, `provSource` and `provPick` are the link's provenance (see
// derive.js).
function linkTarget(entity, form, items) {
  const v = entity?.vocabItem;
  if (!v) return { open: true, currentItemId: null };
  const open =
    v.prov === PROV_STATES.MACHINE &&
    (v.provSource === AUTO_LINK_SOURCE || !v.provPick || !hasForm(items, v.id, form));
  return open ? { open: true, currentItemId: v.id } : { open: false, currentItemId: null };
}

// Whether the item has this form, or has none of its own and its headword
// does (casefolded, as the rule matches).
function hasForm(items, id, form) {
  const key = collationKey(form);
  for (let at = id, n = 0; at && n < 32; at = items.parentOf.get(at), n++) {
    const f = items.formOf.get(at);
    if (f != null) return collationKey(f) === key;
  }
  return false;
}

// The built-in proposal provider: every word/morpheme open to linking whose
// form resolves to an item the rule would set. A form that resolves to the
// current (machine) link is a no-op and skipped; a protected or unresolvable
// link yields no proposal. `precedent` is a precedent.js tally.
//
// MORPHEMES ARE RESOLVED FIRST: a single-morpheme word IS its morpheme, so
// when the morpheme carries or just received a link the word gets none (one
// chip, not two identical ones). A word with several morphemes may link on
// its own alongside them.
//
// `leave` names words whose links stay as they are, with their morphemes'
// links: the ones the same Auto-analyze run's copy phase just analyzed, whose
// links came with their glosses as one analysis (H17-IGT-EDIT-2). What such a
// word or morpheme has no link for is filled like any other, so one run links
// what a second run would (H5-5).
//
// `soleOnly`: the project's link count was cut at the server's cap, so no
// precedent ranks the entries of a form. A form with exactly one entry is
// linked, and a form with several is not (REV-CP-3, the owner's option b).
// Each word or morpheme so left without a link goes into `unranked` (a Set),
// a word whose only morpheme went in already not again.
//
// `morphemes` false (a project that hides them in Analyze, morphemesEnabled)
// proposes words only, so no link lands where it cannot be seen. A word whose
// only stored morpheme is linked shows that link on its chip (wordLink.js):
// it is reconsidered where it sits, as it would be with morphemes shown, so
// a stale machine link there is replaced and no word link is added beside it.
//
// Either way, a linked word's only morpheme is not proposed a link when it is
// virtual or spelled as the word, where a second chip would repeat the first.
// A stored one of another form (a root under a word-list entry, suppletion)
// is proposed one as any morpheme is.
export function computeAutoLinkProposals({
  sentences,
  vocabularies,
  precedent,
  ignoredCfg = null,
  leave = [],
  soleOnly = false,
  unranked = new Set(),
  morphemes = true,
}) {
  const left = new Set(leave);
  const tally = soleOnly ? null : precedent;
  const items = buildItemIndex(vocabularies);
  const proposals = [];
  const consider = (entity, form, kind, keepLinks = false, counted = false) => {
    if (keepLinks && entity.vocabItem) return;
    // A zero morph is never auto-linked. Its form carries no information to
    // match on, so with one ∅ entry in the lexicon every zero in the project
    // would link to it, and with several `resolveForm` would pick by smallest
    // id. Linking a zero to the right entry is a human judgement, and it stays
    // available by hand: the lexicon popover still ranks ∅ entries for it.
    if (isZeroMorph(form)) return;
    const { open, currentItemId } = linkTarget(entity, form ?? '', items);
    if (!open) return;
    const itemId = resolveForm(form ?? '', kind, tally, items, soleOnly);
    if (itemId === SEVERAL) {
      if (!currentItemId && !counted) unranked.add(entity.id);
      return;
    }
    if (!itemId || itemId === currentItemId) return;
    proposals.push({ tokenId: entity.id, vocabItemId: itemId, form, kind });
  };
  const words = [];
  for (const s of sentences || []) {
    for (const t of s.tokens || []) words.push(t);
  }
  for (const t of morphemes ? words : []) {
    const ms = t.morphemes || [];
    // The mirror of the word rule below: a word that carries a link takes the
    // place of its only morpheme when that morpheme is the word over again,
    // so the morpheme gets none. A word linked while morphemes were hidden
    // keeps one chip when they come back.
    const same = ms.length === 1 && (ms[0].virtual || morphFormOf(ms[0]) === t.content);
    if (same && t.vocabItem) continue;
    for (const m of ms) {
      const form = morphFormOf(m);
      if (form) consider(m, form, KINDS.MORPHEME, left.has(t.id));
    }
  }
  // Hidden: the link a word's chip shows from its only stored morpheme.
  for (const t of morphemes ? [] : words) {
    const shown = shownWordLink(t, false);
    if (shown.tokenId === t.id) continue;
    const m = t.morphemes[0];
    const form = morphFormOf(m);
    if (form) consider(m, form, KINDS.MORPHEME, left.has(t.id));
  }
  const proposedMorphs = new Set(proposals.map((p) => p.tokenId));
  for (const t of words) {
    const ms = t.morphemes || [];
    if (ms.length === 1 && (ms[0].vocabItem || proposedMorphs.has(ms[0].id))) continue;
    // Word forms lose edge punctuation by the project's ignore rule (the
    // same trim the popover's "+ Create" applies): `derechos.` links to
    // `derechos`. Morpheme forms are used verbatim.
    consider(
      t,
      trimIgnoredEdges(t.content ?? '', ignoredCfg),
      KINDS.WORD,
      left.has(t.id),
      ms.length === 1 && unranked.has(ms[0].id),
    );
  }
  return proposals;
}

// ---- multi-word expressions ----
// Runs of adjacent words are linked as one multi-word expression (MWE) when
// their joined surfaces match a phrase-typed entry's form, or match a run the
// open document already links as an MWE by hand (or has confirmed). Exact
// first, then casefolded, precedent before a form match, as for words. Only
// adjacent runs: a discontiguous expression is a person's call. A run that
// already carries an MWE over exactly those words is left alone, whatever it
// points at. Project-wide MWE precedent is out of reach (the query language
// cannot tell one link's tokens from another's), so precedent here is the
// document's own.
export const MWE_LINK_SOURCE = 'rule:mwe-precedent-or-form';

const wordCount = (form) => form.split(' ').length;

function buildPhraseIndex(vocabularies) {
  const exact = new Map();
  const folded = new Map();
  let longest = 0;
  const add = (map, key, id) => {
    const list = map.get(key);
    if (list) {
      if (!list.includes(id)) list.push(id);
    } else map.set(key, [id]);
  };
  const parentOf = new Map();
  for (const vocab of Object.values(vocabularies || {})) {
    const view = lexiconView(vocab.items || []);
    for (const it of vocab.items || []) {
      if (!it.form || !isMweType(view.morphTypeOf(it.id))) continue;
      const form = joinMweForm(it.form.split(/\s+/));
      if (wordCount(form) < 2) continue;
      add(exact, nfc(form), it.id);
      add(folded, collationKey(form), it.id);
      longest = Math.max(longest, wordCount(form));
      const parent = view.tree.parentOf.get(it.id);
      if (parent) parentOf.set(it.id, parent);
    }
  }
  dropCoveredHeadwords([exact, folded], parentOf);
  return { exact, folded, longest };
}

// joined surfaces -> item -> count, from the document's adjacent MWEs a person
// made or confirmed; plus a casefolded variant.
function buildMwePrecedent(sentences, ignoredCfg) {
  const exact = new Map();
  const folded = new Map();
  const count = (map, key, id) => {
    let byItem = map.get(key);
    if (!byItem) map.set(key, (byItem = new Map()));
    byItem.set(id, (byItem.get(id) || 0) + 1);
  };
  let longest = 0;
  for (const s of sentences || []) {
    for (const m of s.mwes || []) {
      if (m.prov === PROV_STATES.MACHINE || !isContiguous(m.memberIdx)) continue;
      const form = joinMweForm(
        m.memberIdx.map((i) => trimIgnoredEdges(s.tokens[i]?.content ?? '', ignoredCfg)),
      );
      if (wordCount(form) < 2) continue;
      count(exact, nfc(form), m.item.id);
      count(folded, collationKey(form), m.item.id);
      longest = Math.max(longest, wordCount(form));
    }
  }
  return { exact, folded, longest };
}

export function computeMweProposals({ sentences, vocabularies, ignoredCfg = null }) {
  const phrases = buildPhraseIndex(vocabularies);
  const precedent = buildMwePrecedent(sentences, ignoredCfg);
  const longest = Math.max(phrases.longest, precedent.longest);
  if (longest < 2) return [];
  const resolve = (form) => {
    const exact = nfc(form);
    const lower = collationKey(form);
    return (
      pickMajority(precedent.exact.get(exact), { tieBreak: 'smallest' }) ||
      smallestId(phrases.exact.get(exact)) ||
      pickMajority(precedent.folded.get(lower), { tieBreak: 'smallest' }) ||
      smallestId(phrases.folded.get(lower))
    );
  };
  const proposals = [];
  for (const s of sentences || []) {
    const covered = new Set((s.mwes || []).map((m) => m.memberTokenIds.join('\u0000')));
    const words = s.tokens || [];
    for (let i = 0; i < words.length; i++) {
      const run = [];
      for (let j = i; j < words.length && run.length < longest; j++) {
        // Punctuation the project ignores ends a run: "a , b" is no expression.
        if (isTokenIgnored(words[j].content, ignoredCfg)) break;
        run.push(words[j]);
        if (run.length < 2) continue;
        const form = joinMweForm(run.map((t) => trimIgnoredEdges(t.content ?? '', ignoredCfg)));
        if (wordCount(form) !== run.length) continue;
        const itemId = resolve(form);
        if (!itemId) continue;
        const tokenIds = run.map((t) => t.id);
        if (covered.has(tokenIds.join('\u0000'))) continue;
        proposals.push({ tokenIds, vocabItemId: itemId, form });
      }
    }
  }
  return proposals;
}
