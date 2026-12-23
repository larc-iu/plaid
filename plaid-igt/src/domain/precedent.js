// Precedent: what a form has been given before, project-wide. ONE tally feeds
// every mechanism that proposes from past decisions — the placeholder gloss
// guess (glossGuess.js), the lexicon popover's ranking (vocabRank.js) and the
// auto-linker (autoLink.js) — so they agree on what counts as precedent and
// each of them is only a policy over the same numbers. (Whole-word analysis
// copies keep their own signature tally in analysisMemory.js: their unit is
// the entire analysis, not one slot of it.)
//
// A tally is keyed by (kind, form, slot):
//   kind  — which kind of token carries the decision: a word or a morpheme
//           (the token layer's `config.plaid.role`);
//   form  — the token's form: a word's value with edge punctuation trimmed by
//           the project's ignore rule (so `derechos.` and `derechos` pool),
//           a morpheme's `metadata.form` verbatim;
//   slot  — an annotation field name (the value is the annotation) or
//           SLOT_LINK (the value is the linked vocab item's id).
// Under each key: value -> { n, machine }, where `machine` is how many of the
// n are machine-made and still unverified. ONE policy decides who counts it:
// a consumer that WRITES on its own (the analysis copy, the auto-linker)
// must not follow unverified machine decisions, or one machine pass would
// bootstrap the next; a consumer that only SUGGESTS and needs a human act to
// write (the placeholder guess, the popover ranking) counts everything,
// since the person adopting it is the check. Read with { excludeMachine }
// accordingly. A CONTRIBUTOR's unreviewed decisions count as a person's
// (they are one, and following them bootstraps no machine loop): what gets
// copied from them is stamped machine-made and reviewed like any copy.
//
// Sources: grouped queries over the whole project (linkPrecedentQueries,
// valuePrecedentQueries), with the open document's own rows subtracted (the
// same queries scoped to it) and the open document folded live from its
// derived sentences instead, so a decision made a moment ago already counts
// and nothing is counted twice. precedentCache.js holds the project rows for
// every document opened in the project. Only this project counts: a
// vocabulary shared with other projects is counted from the links made here.
//
// Link rows and value rows both carry their provenance (a link's prov and
// provConfirmed are on the link itself), so an unverified machine link is
// machine-made in the project counts as it is in the open document's.

import { PROV, PROV_STATES, ROLES, isMachine } from '@larc-iu/plaid-client';
import { nfc } from '@ui/domain/collation';

import { trimIgnoredEdges } from './igtConfig.js';
import { caseSpellings } from './lowerForm.js';
import { isMweType } from './mwe.js';
import { isZeroMorph } from './zeroMorph.js';

/** The two kinds of token a decision can hang off (token-layer roles). */
export const KINDS = Object.freeze({ WORD: ROLES.WORD, MORPHEME: ROLES.MORPHEME });

/** The slot for vocab links; every other slot is an annotation field name. */
export const SLOT_LINK = 'link';

// Links also pool under this pseudo-kind: an entry may be linked from words
// and morphemes alike, and a kind with no precedent of its own follows what
// any kind did (autoLink's byKind fallback).
const ANY = 'any';

// The form goes in NFC, which is the one place it has to: a compose code binds
// a bare combining mark, so a dot below typed in the grid is a code point of
// its own, while the same word imported from FLEx arrives precomposed. Both
// writes and reads come through here, so one call covers every consumer.
const keyOf = (kind, form, slot) => `${kind}\u0000${nfc(form)}\u0000${slot}`;

const morphFormOf = (m) => {
  const meta = m?.metadata;
  if (meta && Object.prototype.hasOwnProperty.call(meta, 'form')) return meta.form ?? '';
  return m?.content ?? '';
};

/** The tally key form for a token of `kind` (see the header). */
export const precedentForm = (text, kind, ignoredCfg = null) =>
  kind === KINDS.WORD ? trimIgnoredEdges(text || '', ignoredCfg) : text || '';

export const createTally = () => new Map();

/** Count `n` decisions of `value` for (kind, form, slot). */
export function addPrecedent(tally, kind, form, slot, value, n = 1, { machine = false } = {}) {
  // A zero morph is skipped here, and that one guard is the whole story for
  // four consumers: the gloss guess, the Alt+↓ alternatives list, vocabRank's
  // precedent boost and autoLink's precedent tier all read this tally. Every
  // zero in the project shares the one form ∅ while realizing unrelated
  // categories, so a tally over it would confidently propose the project's
  // most common zero gloss for every zero cell in it.
  if (!form || isZeroMorph(form) || value == null || value === '' || !(n > 0)) return;
  const k = keyOf(kind, form, slot);
  let byValue = tally.get(k);
  if (!byValue) tally.set(k, (byValue = new Map()));
  const v = String(value);
  const c = byValue.get(v) || { n: 0, machine: 0 };
  c.n += n;
  if (machine) c.machine += n;
  byValue.set(v, c);
}

const addLink = (tally, kind, form, itemId, n, machine) => {
  addPrecedent(tally, kind, form, SLOT_LINK, itemId, n, { machine });
  addPrecedent(tally, ANY, form, SLOT_LINK, itemId, n, { machine });
};

// ---- project queries ----

/**
 * A fetch of both query families (`{ links, values }`, as foldProject takes
 * it) with every part the server cut at its cap (`truncated`) left out whole.
 * Grouped rows come back in key order, entry id first, so a cut part leaves
 * out every group past the cut, and folded as if whole it makes a rarer entry
 * of a form look like the only one (SCL3-2). The link counts are one part,
 * cut together, and each value field is one. `cut` names the slots left out
 * (`cutSlot`), so `dropCut` can leave the same slots out of every tally put
 * beside these rows (REV-CP-2).
 */
export function wholeParts({ links = [], values = [] }) {
  const cut = [];
  let whole = links;
  if (links.some((r) => r?.truncated)) {
    whole = [];
    cut.push(cutSlot(ANY, SLOT_LINK));
  }
  const kept = values.map((v) => {
    if (!v.results?.truncated) return v;
    cut.push(cutSlot(v.kind, v.field));
    return { ...v, results: { results: [] } };
  });
  return { links: whole, values: kept, cut };
}

// Links pool under ANY too, so a cut link count names them all.
const cutSlot = (kind, slot) =>
  slot === SLOT_LINK ? `${ANY}\u0000${SLOT_LINK}` : `${kind}\u0000${slot}`;

/** Whether any of `cuts` (wholeParts' `cut` lists) names the link counts. */
export const cutsLinks = (...cuts) => cuts.some((c) => (c || []).includes(cutSlot(ANY, SLOT_LINK)));

/** `tally` without the slots any of `cuts` (wholeParts' `cut` lists) names. */
export function dropCut(tally, ...cuts) {
  const gone = new Set(cuts.flatMap((c) => c || []));
  if (!gone.size) return tally;
  for (const k of [...tally.keys()]) {
    const [kind, , slot] = k.split('\u0000');
    if (gone.has(cutSlot(kind, slot))) tally.delete(k);
  }
  return tally;
}

// One grouped query per vocab: how often each (form, item) pairing has been
// linked, split by the kind of token that carries the link and by the link's
// provenance. Row shape: [itemId, tokenValue, morphForm, role, morphType,
// prov, provConfirmed, count]. A token with a morpheme form (a morpheme) is
// grouped by that form and its tokenValue is null: its value would be only
// the word it sits in, and grouping by it too split one form into a group
// per word (about 140,000 on a large project, past core's 100,000-group cap,
// SCL3-2). A token with no form key (a word, or the morpheme of a word nobody
// segmented) is grouped by its value and its morphForm is null. A morpheme
// whose form was emptied is in neither: it has no form to count under.
// morphType is the entry's, so a phrase entry's links can be left out of a
// single word's precedent; prov and provConfirmed are the link's (null when
// absent).
// A link over several tokens (a multi-word expression, whatever its entry's
// type) is left out by the query itself: it would join once per member word
// and give each word the expression's entry (H2-14-2). The two anti-joins
// keep a link only when no other token of it comes before or after this one.
// With `docId`, the same counts for that one document alone.
//
// A vocabulary can be linked to several projects, and without a `scope` the
// query counts the links of every project the login can read. The counts are
// this project's (ruling, 2026-09-27), so `projectId` is required.
const HAS_FORM = { metadata: { form: { regex: '[\\s\\S]' } } };
// No form stored at all: a word, or the morpheme of a word nobody segmented,
// which reads as its word's text. An emptied form is a form, of nothing.
const noForm = (t) => [
  ['not', ['token', t, HAS_FORM]],
  ['not', ['token', t, { metadata: { form: '' } }]],
];

export function linkPrecedentQueries(vocabIds, { projectId, docId = null } = {}) {
  if (!projectId) throw new Error('Link precedent is counted per project: projectId is required');
  const token = (t, formClauses) => [
    ['link-token', '?l', t],
    ['token', t, { layer: '?tl', ...(docId ? { doc: docId } : {}) }],
    ...formClauses,
    ['not', ['link-token', '?l', '?t2'], ['precedes*', t, '?t2']],
    ['not', ['link-token', '?l', '?t2'], ['precedes*', '?t2', t]],
  ];
  return vocabIds.map((vid) => ({
    scope: { projectIds: [projectId] },
    where: [
      ['vocab', '?v', { layer: vid }],
      ['link-item', '?l', '?v'],
      ['token-layer', '?tl', {}],
      ['or', token('?w', noForm('?w')), token('?m', [['token', '?m', HAS_FORM]])],
    ],
    return: {
      group: [
        '?v',
        '?w.value',
        '?m.metadata.form',
        '?tl.config.plaid.role',
        '?v.metadata.morphType',
        '?l.metadata.prov',
        '?l.metadata.provConfirmed',
      ],
      aggregates: [['count']],
    },
  }));
}

// One grouped query per word- and morpheme-scope annotation layer: how often
// each (form, value) pairing was written, split by provenance state. Row
// shape: [form, value, prov, provConfirmed, count] (prov keys null when
// absent). A morpheme that stores no form (its word was never segmented) reads
// as its word's text, so a morpheme row ends [..., provConfirmed, wordText,
// count], with wordText null and form set for one that stores a form, and the
// other way round for one that does not. Returns [{ kind, field, query }]. With `docId`, the same counts
// for that one document alone. The layers are this project's, so the counts
// are too.
export function valuePrecedentQueries(layerInfo, { docId = null } = {}) {
  const inDoc = docId ? { doc: docId } : {};
  const out = [];
  const prov = ['?s.metadata.prov', '?s.metadata.provConfirmed'];
  const add = (kind, tokenLayerId, layers, tokens, group) => {
    if (!tokenLayerId) return;
    for (const l of layers || []) {
      out.push({
        kind,
        field: l.name,
        query: {
          where: [['span', '?s', { layer: l.id, ...inDoc }], ...tokens(tokenLayerId)],
          return: { group, aggregates: [['count']] },
        },
      });
    }
  };
  const covered = (t, layer) => [
    ['token', t, { layer, ...inDoc }],
    ['covers', '?s', t],
  ];
  add(
    KINDS.WORD,
    layerInfo?.primaryTokenLayer?.id,
    layerInfo?.spanLayers?.word,
    (layer) => covered('?t', layer),
    ['?t.value', '?s.value', ...prov],
  );
  add(
    KINDS.MORPHEME,
    layerInfo?.morphemeTokenLayer?.id,
    layerInfo?.spanLayers?.morpheme,
    (layer) => [
      [
        'or',
        [...covered('?m', layer), ['token', '?m', HAS_FORM]],
        [...covered('?w', layer), ...noForm('?w')],
      ],
    ],
    ['?m.metadata.form', '?s.value', ...prov, '?w.value'],
  );
  return out;
}

/**
 * Add every count in `src` to `dst`, times `sign` (1 or -1). Subtracting
 * takes a document's rows back out of the project's, so a count may go to
 * zero or, when the two were read at different moments, below it:
 * precedentCounts reads anything under one as none.
 */
export function mergeTally(dst, src, sign = 1) {
  for (const [k, byValue] of src || []) {
    let into = dst.get(k);
    if (!into) dst.set(k, (into = new Map()));
    for (const [v, c] of byValue) {
      const d = into.get(v) || { n: 0, machine: 0 };
      into.set(v, { n: d.n + sign * c.n, machine: d.machine + sign * c.machine });
    }
  }
  return dst;
}

// ---- folding rows and documents into a tally ----

// A row's provenance keys as the query groups them: machine-made and still
// unverified unless a person made it (no prov), a contributor did, or it was
// confirmed (a group key reads JSON true as 1).
const isUnverifiedMachine = (prov, confirmed) =>
  prov != null && prov !== PROV.CONTRIBUTED && !confirmed;

/** Fold linkPrecedentQueries results (one per vocab) into `tally`. */
export function foldLinkRows(tally, resultsPerVocab, ignoredCfg = null) {
  for (const res of resultsPerVocab || []) {
    for (const [itemId, value, morphForm, role, morphType, prov, confirmed, n] of res?.results ||
      []) {
      // A phrase entry's links are multi-word expressions: not what this
      // single form has been given.
      if (isMweType(morphType)) continue;
      const form =
        morphForm != null && morphForm !== ''
          ? String(morphForm)
          : trimIgnoredEdges((value ?? '').toString(), ignoredCfg);
      addLink(tally, role, form, itemId, n, isUnverifiedMachine(prov, confirmed));
    }
  }
  return tally;
}

/** Fold one valuePrecedentQueries result (rows for one kind + field). */
export function foldValueRows(tally, kind, field, rows, ignoredCfg = null) {
  for (const [stored, value, prov, confirmed, ...rest] of rows || []) {
    const n = rest.at(-1);
    const form = stored ?? (rest.length > 1 ? rest[0] : null);
    addPrecedent(
      tally,
      kind,
      precedentForm(form == null ? '' : String(form), kind, ignoredCfg),
      field,
      value,
      n,
      {
        machine: isUnverifiedMachine(prov, confirmed),
      },
    );
  }
  return tally;
}

/**
 * Fold a whole project fetch: { links: [per-vocab results],
 * values: [{ kind, field, results }] }.
 */
export function foldProject(tally, { links, values } = {}, ignoredCfg = null) {
  foldLinkRows(tally, links, ignoredCfg);
  for (const { kind, field, results } of values || []) {
    foldValueRows(tally, kind, field, results?.results || results, ignoredCfg);
  }
  return tally;
}

// What a derived sentence decided, as the tally keys, values and machine
// flags a fold of it adds, in the order it adds them: one list for its links,
// one for its annotation values. Kept per sentence object and per what the
// fold is asked to count (`optsKey`): the derivation hands out a sentence it
// did not work out again as the very object it was (derive.js), so a fold
// after an edit reads again only the sentences the edit changed. A decision
// `addPrecedent` would leave out is not listed.
const decided = new WeakMap();
const keptFor = (s, key, list) => {
  let kept = decided.get(s);
  if (!kept) decided.set(s, (kept = new Map()));
  if (!kept.has(key)) kept.set(key, list());
  return kept.get(key);
};
const decision = (out, kind, form, slot, value, machine) => {
  if (!form || isZeroMorph(form) || value == null || value === '') return;
  out.push(keyOf(kind, form, slot), String(value), machine);
};

const linkDecisions = (s, optsKey, { ignoredCfg }) =>
  keptFor(s, `links\u0000${optsKey}`, () => {
    const out = [];
    const link = (kind, form, item) => {
      const machine = item.prov === PROV_STATES.MACHINE;
      decision(out, kind, form, SLOT_LINK, item.id, machine);
      decision(out, ANY, form, SLOT_LINK, item.id, machine);
    };
    for (const t of s.tokens || []) {
      if (t.vocabItem)
        link(KINDS.WORD, precedentForm(t.content, KINDS.WORD, ignoredCfg), t.vocabItem);
      for (const m of t.morphemes || []) {
        if (m.vocabItem) link(KINDS.MORPHEME, morphFormOf(m), m.vocabItem);
      }
    }
    return out;
  });

const valueDecisions = (s, optsKey, { wordFields, morphFields, ignoredCfg }) =>
  keptFor(s, `values\u0000${optsKey}`, () => {
    const out = [];
    const spans = (kind, form, annotations, fields) => {
      for (const f of fields) {
        const span = annotations?.[f];
        if (!span || (span.value ?? '') === '') continue;
        decision(out, kind, form, f, span.value, isMachine(span.metadata));
      }
    };
    for (const t of s.tokens || []) {
      spans(
        KINDS.WORD,
        precedentForm(t.content, KINDS.WORD, ignoredCfg),
        t.annotations,
        wordFields,
      );
      for (const m of t.morphemes || []) {
        spans(KINDS.MORPHEME, morphFormOf(m), m.annotations, morphFields);
      }
    }
    return out;
  });

// Count the decisions listed in `list` (key, value, machine, ...) into
// `tally`, one each, as `addPrecedent` counts them.
function countDecisions(tally, list) {
  for (let i = 0; i < list.length; i += 3) {
    const k = list[i];
    let byValue = tally.get(k);
    if (!byValue) tally.set(k, (byValue = new Map()));
    const v = list[i + 1];
    const c = byValue.get(v) || { n: 0, machine: 0 };
    c.n += 1;
    if (list[i + 2]) c.machine += 1;
    byValue.set(v, c);
  }
}

const foldOptions = (opts = {}) => ({
  wordFields: opts.wordFields || [],
  morphFields: opts.morphFields || [],
  ignoredCfg: opts.ignoredCfg ?? null,
});
const optionsKey = ({ wordFields, morphFields, ignoredCfg }) =>
  JSON.stringify([wordFields, morphFields, ignoredCfg]);

/** Fold a derived document's own single-token links (derive.js sentences). */
export function foldDocumentLinks(tally, sentences, ignoredCfg = null) {
  const opts = foldOptions({ ignoredCfg });
  const key = optionsKey(opts);
  for (const s of sentences || []) countDecisions(tally, linkDecisions(s, key, opts));
  return tally;
}

/** Fold a derived document's own annotation values, per field. */
export function foldDocumentValues(tally, sentences, options = {}) {
  const opts = foldOptions(options);
  const key = optionsKey(opts);
  for (const s of sentences || []) countDecisions(tally, valueDecisions(s, key, opts));
  return tally;
}

/** Fold everything the open document decided: its links and its values. */
export function foldDocument(tally, sentences, opts = {}) {
  foldDocumentLinks(tally, sentences, opts.ignoredCfg);
  foldDocumentValues(tally, sentences, opts);
  return tally;
}

// ---- reading ----

/**
 * The decisions behind (kind, form, slot): value -> count, or null when
 * there are none. Links fall back to what ANY kind linked when this kind
 * never linked the form. `excludeMachine` leaves unverified machine-made
 * decisions out of the counts.
 */
export function precedentCounts(tally, kind, form, slot, { excludeMachine = false } = {}) {
  let byValue = tally?.get(keyOf(kind, form, slot));
  if (!byValue && slot === SLOT_LINK) byValue = tally?.get(keyOf(ANY, form, slot));
  if (!byValue) return null;
  const out = new Map();
  for (const [v, c] of byValue) {
    // Clamped, for a tally with a document subtracted (mergeTally): neither
    // count below zero, and never more machine-made decisions than decisions.
    const all = Math.max(0, c.n);
    const n = excludeMachine ? all - Math.min(all, Math.max(0, c.machine)) : all;
    if (n > 0) out.set(v, n);
  }
  return out.size ? out : null;
}

/**
 * precedentCounts over `form` in every letter case (caseSpellings), added
 * together: value -> count, or null when there are none.
 */
export function precedentCountsAnyCase(tally, kind, form, slot, options) {
  const out = new Map();
  for (const f of caseSpellings(form)) {
    for (const [v, n] of precedentCounts(tally, kind, f, slot, options) || [])
      out.set(v, (out.get(v) || 0) + n);
  }
  return out.size ? out : null;
}

/**
 * The winning value of a value -> count map. With tieBreak 'none' (the
 * default) a tie on the top count yields null — a strict majority is
 * required, ambiguous forms stay undecided rather than guessed wrong half
 * the time. With 'smallest' a tie breaks to the lexicographically smallest
 * value (deterministic, for cases where any answer beats none).
 */
export function pickMajority(counts, { tieBreak = 'none' } = {}) {
  if (!counts) return null;
  let best = null;
  let bestN = 0;
  let tie = false;
  for (const [v, n] of counts) {
    if (n > bestN) {
      best = v;
      bestN = n;
      tie = false;
    } else if (n === bestN) {
      if (tieBreak === 'smallest') {
        if (v < best) best = v;
      } else tie = true;
    }
  }
  return tie ? null : best;
}

// ---- what changed between two tallies ----

// A key's form, as keyOf wrote it (already in NFC).
const formOfKey = (k) => k.split('\u0000')[1];

const sameCounts = (a, b) => {
  if (a.size !== b.size) return false;
  for (const [v, c] of a) {
    const d = b.get(v);
    if (!d || d.n !== c.n || d.machine !== c.machine) return false;
  }
  return true;
};

/**
 * The forms (in NFC) whose counts differ between two tallies, of any kind and
 * in any slot: a form counted in one and not the other, or counted
 * differently. The editor draws again only the sentences holding one
 * (formsOfSentence), since a cell reads the tally for its own form alone.
 */
export function changedForms(before, after) {
  const out = new Set();
  for (const [k, counts] of after || []) {
    const was = before?.get(k);
    if (!was || !sameCounts(was, counts)) out.add(formOfKey(k));
  }
  for (const k of before?.keys() || []) if (!after?.has(k)) out.add(formOfKey(k));
  return out;
}

/**
 * Every form a derived sentence's words and morphemes are counted under (in
 * NFC), which are the only forms its cells look up in the tally: a word's
 * form trimmed by the ignore rule, a morpheme's verbatim, and each of them in
 * every letter case, which a guess and a link suggestion look up second.
 */
export function formsOfSentence(sentence, ignoredCfg = null) {
  const out = new Set();
  const add = (form) => caseSpellings(form).forEach((f) => out.add(f));
  for (const t of sentence?.tokens || []) {
    add(precedentForm(t.content, KINDS.WORD, ignoredCfg));
    for (const m of t.morphemes || []) add(morphFormOf(m));
  }
  return out;
}
