// Link suggestions: the lexicon entry an unlinked word or morpheme would be
// linked to, drawn in the Analyze grid as a gray chip and written only when a
// person accepts it (one chip, a word's Ctrl/Cmd+Enter, or the toolbar's
// "Accept suggestions"). Nothing here is stored or read by an export: the
// grid works it out for what it draws.
//
// The rule (owner, 2026-12-13), first answer wins:
//   1. the entry people linked this form to most often, when no other entry
//      was linked to it as often;
//   2. else the only entry with this form;
//   3. else nothing.
// A tie at step 1, or several entries at step 2, is an answer too: nothing is
// suggested, and the casefolded form is not tried. The exact form is tried
// first and the casefolded form (sentence-initial capitals) second, both
// through the same two steps.
//
// Precedent counts only links a person made or confirmed (a contributor's
// included). Counting a model's unreviewed links would let that model's
// output reach the confirmed state by one keystroke. A token's own kind is
// counted first, links of any kind only when this kind never linked the form
// (precedent.js precedentCounts). The shared tally is the one the gloss
// guesses and the popover's ranking read.
//
// Which entries a token may take: a word never takes an affix or clitic
// entry, no single token takes a phrase entry, an entry the lexicon no longer
// holds is never named, and a headword drops out where one of its own senses
// has the same form (dropCoveredHeadwords).

import { nfc } from '@ui/domain/collation';
import { smallForms } from './lowerForm.js';

import { lexiconView } from './vocabDictionary.js';

import { trimIgnoredEdges } from './igtConfig.js';
import { isBoundType } from './affixMarkers.js';
import { isZeroMorph } from './zeroMorph.js';
import { shownWordLink } from './wordLink.js';
import { KINDS, SLOT_LINK, precedentCounts, pickMajority } from './precedent.js';
import { isMweType } from './mwe.js';

// The source an accepted suggestion names (provSource).
export const AUTO_LINK_SOURCE = 'rule:precedent-or-unique';

const morphFormOf = (m) => {
  const meta = m?.metadata;
  if (meta && Object.prototype.hasOwnProperty.call(meta, 'form')) return meta.form ?? '';
  return m?.content ?? '';
};

// Keys go in NFC on both sides, so a dot below typed as a compose code matches
// the same word imported precomposed from FLEx.
//
// form -> [itemIds] over the loaded vocab tables (exact), plus a casefolded
// variant for the second try, plus the set of bound-form item ids (affix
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
      for (const small of smallForms(it.form)) add(folded, small, it.id);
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

// Whether a token of `kind` may take entry `id`.
const fits = (items, kind, id) =>
  items.known.has(id) && !(kind === KINDS.WORD && items.bound.has(id)) && !items.phrase.has(id);

// One form through the two steps: `{ vocabItemId, count }` (count null when
// the entry is the only one with the form), NONE for a tie or several
// entries, or null when neither step has anything to say.
const NONE = Symbol('no suggestion');
function step(form, kind, tally, entries, items) {
  const counts = precedentCounts(tally, kind, form, SLOT_LINK, { excludeMachine: true });
  if (counts) {
    // An entry deleted since the counts were read, or one this kind of token
    // never takes, is no candidate and makes no tie.
    const fit = new Map([...counts].filter(([id]) => fits(items, kind, id)));
    if (fit.size) {
      const id = pickMajority(fit);
      return id ? { vocabItemId: id, count: fit.get(id) } : NONE;
    }
  }
  const ids = (entries || []).filter((id) => fits(items, kind, id));
  if (ids.length > 1) return NONE;
  return ids.length ? { vocabItemId: ids[0], count: null } : null;
}

/**
 * The entry `form` is suggested for a token of `kind`, or null.
 * `tally` is a precedent.js tally, `items` buildItemIndex's answer.
 * @returns {{vocabItemId: string, count: number|null}|null}
 */
export function suggestEntry(form, kind, tally, items) {
  if (!form || isZeroMorph(form)) return null;
  const exact = step(form, kind, tally, items.exact.get(nfc(form)), items);
  if (exact) return exact === NONE ? null : exact;
  // Then in small letters. A form that can stand for two such spellings takes
  // an entry they agree on.
  const found = smallForms(form)
    .map((small) => step(small, kind, tally, items.folded.get(small), items))
    .filter(Boolean);
  const [folded] = found;
  if (!folded || found.some((f) => f === NONE || f.vocabItemId !== folded.vocabItemId)) return null;
  return folded;
}

/**
 * The suggestions one word shows: tokenId -> `{ vocabItemId, count, form,
 * kind }`, for the word and its morphemes, only where there is no link.
 *
 * MORPHEMES FIRST: a single-morpheme word IS its morpheme, so when that
 * morpheme is linked or is suggested a link, the word is suggested none (one
 * chip, not two). A linked word's only morpheme is suggested none when it is
 * virtual or spelled as the word. A word with several morphemes may be
 * suggested a link of its own beside theirs. A word's form loses edge
 * punctuation by the project's ignore rule (`derechos.` is `derechos`), a
 * morpheme's form is used as stored.
 *
 * `morphemes` false (a project that hides them in Analyze): words only, and a
 * word whose chip shows its only morpheme's link (wordLink.js) is linked.
 */
export function linkSuggestionsForWord(
  word,
  { tally, items, ignoredCfg = null, morphemes = true },
) {
  const out = new Map();
  const add = (token, form, kind) => {
    if (token.vocabItem) return;
    const s = suggestEntry(form, kind, tally, items);
    if (s) out.set(token.id, { ...s, form, kind });
  };
  const ms = word.morphemes || [];
  if (morphemes) {
    const same = ms.length === 1 && (ms[0].virtual || morphFormOf(ms[0]) === word.content);
    if (!(same && word.vocabItem)) for (const m of ms) add(m, morphFormOf(m), KINDS.MORPHEME);
    if (ms.length === 1 && (ms[0].vocabItem || out.has(ms[0].id))) return out;
  } else if (shownWordLink(word, false).vocabItem) return out;
  add(word, trimIgnoredEdges(word.content ?? '', ignoredCfg), KINDS.WORD);
  return out;
}

/**
 * Every suggestion in `sentences`, in reading order, as `{ tokenId,
 * vocabItemId, form, kind, count }`: what "Accept suggestions" writes.
 */
export function linkSuggestions(sentences, ctx) {
  const out = [];
  for (const s of sentences || []) {
    for (const w of s.tokens || []) {
      for (const [tokenId, sg] of linkSuggestionsForWord(w, ctx)) out.push({ tokenId, ...sg });
    }
  }
  return out;
}
