// Whole-word analysis memory: copy the project's previous full analysis of a
// word form — morpheme segmentation (forms + morphTypes), vocab links, and
// annotation values — onto unanalyzed occurrences of the same form. This is
// the FLEx-style "guess from previous analyses" effort reducer; in running
// text most tokens are repeats, so it converges toward "analyze each word
// type once."
//
// Policy (extends autoLink.js's, user decisions 2026-06-12):
//   apply immediately, every created/changed piece stamped { prov: 'inferred',
//   provSource } so it renders as unverified until a human confirms;
//   STRICT MAJORITY over identical whole-word analyses project-wide
//   (ties/contested = skip); exact form first, casefolded fallback;
//   only truly UNANALYZED words are ever touched (single bare default
//   morpheme, no links, no values) — existing work is never clobbered;
//   pure-machine sources don't count as precedent (an unverified copy must
//   not bootstrap more copies; FLEx-imported approved analyses are stamped
//   verified by the importer and do count, and so does a contributor's
//   unreviewed analysis: a person's decision, not a machine's).
//
// Pure functions only — the query/fetch/apply orchestration lives in
// autoPass.js and mutations/analysisCopy.js.

import { provState, PROV_STATES } from '@larc-iu/plaid-client';
import { isTokenIgnored } from './igtConfig.js';
import { pickMajority } from './precedent.js';
import { equalsRecords, EQUALS_BEFORE_KEY } from './mutations/equalsRule.js';
import { liftShownLink } from './wordLink.js';

const recordsOf = (metadata) => {
  const r = equalsRecords(metadata);
  return Object.keys(r).length ? r : undefined;
};

export const ANALYSIS_COPY_SOURCE = 'rule:analysis-precedent';

const morphFormOf = (m) => {
  const meta = m?.metadata;
  if (meta && Object.prototype.hasOwnProperty.call(meta, 'form')) return meta.form ?? '';
  return m?.content ?? '';
};

// Non-empty annotation values of a derived token/morpheme: name -> span.
const filledAnnotations = (annotations) => {
  const out = [];
  for (const [name, span] of Object.entries(annotations || {})) {
    if ((span?.value ?? '') !== '') out.push([name, span]);
  }
  return out;
};

// Is this derived word token truly unanalyzed — eligible to receive a copy?
// Exactly one morpheme in the healed default state (form never set away from
// the word's surface, no morphType), and no links or annotation values
// anywhere on the word or its morpheme. Ignored tokens (punctuation) are
// never targets.
export function isUnanalyzedWord(token, ignoredCfg = null) {
  if (!token) return false;
  if (isTokenIgnored(token.content, ignoredCfg)) return false;
  if (token.vocabItem) return false;
  if (filledAnnotations(token.annotations).length) return false;
  const ms = token.morphemes || [];
  if (ms.length !== 1) return false;
  const m = ms[0];
  if (m.vocabItem) return false;
  if (filledAnnotations(m.annotations).length) return false;
  const meta = m.metadata || {};
  if (meta.morphType != null) return false;
  if (
    Object.prototype.hasOwnProperty.call(meta, 'form') &&
    (meta.form ?? '') !== '' &&
    meta.form !== token.content
  )
    return false;
  return true;
}

// Extract a copyable analysis from a derived word token, or null when the
// word has nothing to copy or only pure-machine-unverified content.
//
// Precedent voting: links and annotation spans vote with their provenance
// state; a word whose links/spans are ALL machine-unverified is excluded
// (rule above). Words with no links/spans at all (segmentation-only) fall
// back to the morpheme tokens' own metadata state, so a hand-segmented word
// still counts while an unverified copied segmentation doesn't.
export function extractAnalysis(token) {
  const ms = token.morphemes || [];
  if (!ms.length) return null;

  const votes = [];
  const segVotes = [];

  const word = { vocabItemId: null, fields: {} };
  if (token.vocabItem) {
    word.vocabItemId = token.vocabItem.id;
    votes.push(token.vocabItem.prov);
  }
  for (const [name, span] of filledAnnotations(token.annotations)) {
    word.fields[name] = span.value;
    votes.push(provState(span.metadata));
  }

  const morphemes = ms.map((m) => {
    const entry = {
      form: morphFormOf(m),
      // The type the morpheme holds of its own, which a copy writes and the
      // signature hashes, and the one it goes by (derive's, its entry's
      // else its own), which the cards and the tagset check read.
      morphType: m.metadata?.morphType ?? null,
      goesBy: m.morphType,
      // The "=" rule's records (R47): a copy carries them with the type, so
      // it changes under a later split as its source does. Absent when there
      // are none.
      equals: recordsOf(m.metadata),
      vocabItemId: null,
      fields: {},
    };
    if (m.vocabItem) {
      entry.vocabItemId = m.vocabItem.id;
      votes.push(m.vocabItem.prov);
    }
    for (const [name, span] of filledAnnotations(m.annotations)) {
      entry.fields[name] = span.value;
      votes.push(provState(span.metadata));
    }
    segVotes.push(provState(m.metadata));
    return entry;
  });

  // Anything to copy at all? (More than the bare default-morpheme state.)
  const contentful =
    word.vocabItemId ||
    Object.keys(word.fields).length > 0 ||
    morphemes.length > 1 ||
    morphemes.some(
      (m) =>
        m.vocabItemId ||
        Object.keys(m.fields).length > 0 ||
        m.morphType != null ||
        m.form !== token.content,
    );
  if (!contentful) return null;

  const voters = votes.length ? votes : segVotes;
  if (!voters.some((s) => s !== PROV_STATES.MACHINE)) return null;

  return { word, morphemes };
}

// Canonical signature so identical analyses tally together regardless of
// object key order.
export function analysisSignature(analysis) {
  const fieldPairs = (fields) =>
    Object.keys(fields)
      .sort()
      .map((k) => [k, fields[k]]);
  return JSON.stringify([
    analysis.word.vocabItemId,
    fieldPairs(analysis.word.fields),
    // A "=" typed before a morpheme is part of the analysis even where it
    // types nothing (REV-CLITIC CL-11). Added only where there is one.
    analysis.morphemes.map((m) => [
      m.form,
      m.morphType,
      m.vocabItemId,
      fieldPairs(m.fields),
      ...(m.equals?.[EQUALS_BEFORE_KEY] ? [true] : []),
    ]),
  ]);
}

// Accumulate one document's analyzed words into a tally:
// Map<form, Map<signature, { count, analysis }>>. Mutates and returns `tally`
// so per-document tallies can be cached and merged.
export function tallyAnalyses(tally, sentences, ignoredCfg = null) {
  for (const s of sentences || []) {
    for (const t of s.tokens || []) {
      if (!t.content) continue;
      if (isTokenIgnored(t.content, ignoredCfg)) continue;
      const analysis = extractAnalysis(t);
      if (!analysis) continue;
      let bySig = tally.get(t.content);
      if (!bySig) tally.set(t.content, (bySig = new Map()));
      const sig = analysisSignature(analysis);
      const entry = bySig.get(sig);
      if (entry) entry.count += 1;
      else bySig.set(sig, { count: 1, analysis });
    }
  }
  return tally;
}

export function mergeTallies(...tallies) {
  const out = new Map();
  for (const tally of tallies) {
    for (const [form, bySig] of tally) {
      let target = out.get(form);
      if (!target) out.set(form, (target = new Map()));
      for (const [sig, { count, analysis }] of bySig) {
        const entry = target.get(sig);
        if (entry) entry.count += count;
        else target.set(sig, { count, analysis });
      }
    }
  }
  return out;
}

// form -> { analysis, contested }. The winning signature's count must be a
// STRICT majority over every other signature's (matching autoLink's precedent
// rule): a tie marks the form contested, which always skips.
export function buildAnalysisTable(tally) {
  const table = new Map();
  for (const [form, bySig] of tally) {
    const counts = new Map();
    for (const [sig, entry] of bySig) counts.set(sig, entry.count);
    const sig = pickMajority(counts);
    table.set(
      form,
      sig
        ? { analysis: bySig.get(sig).analysis, contested: false }
        : { analysis: null, contested: true },
    );
  }
  return table;
}

// Exact form first, casefolded fallback. A contested entry at the consulted
// tier SKIPS rather than falling through (same shape as autoLink.resolveForm).
export function resolveAnalysisForForm(form, table) {
  const exact = table.get(form);
  if (exact) return exact.contested ? null : exact.analysis;
  const folded = table.get(form.toLowerCase());
  if (folded) return folded.contested ? null : folded.analysis;
  return null;
}

// Restrict an analysis to the configured copy contents. `copy` flags:
//   segmentation — morpheme breakdown, forms, morphTypes
//   links        — vocab links (word + morpheme)
//   fields       — annotation values (word + morpheme)
//   morphemes    — anything on a morpheme at all. Off where morphemes are
//                  hidden (morphemesEnabled), so a copy writes nothing that
//                  cannot be seen. The link a word's chip then shows from
//                  its only morpheme is copied as the word's link.
// Returns the filtered analysis, or null when nothing copyable remains.
// With segmentation off, a multi-morpheme analysis can't carry its
// morpheme-level material onto a single default morpheme — only the
// word-level parts survive.
export function filterAnalysis(analysis, copy = {}) {
  const {
    segmentation = true,
    links = true,
    fields = true,
    morphemes: withMorphemes = true,
  } = copy;
  const strip = (entry) => ({
    ...entry,
    vocabItemId: links ? entry.vocabItemId : null,
    fields: fields ? entry.fields : {},
  });
  // Without its link a morpheme holds the type it went by, its entry's
  // else its own, so the unlinked copy writes that type as its own.
  const stripMorpheme = (entry) => {
    if (links) return strip(entry);
    const type = entry.goesBy ?? entry.morphType ?? null;
    return { ...strip(entry), morphType: type, goesBy: type };
  };
  // Hidden, the link the word's chip shows from its only morpheme travels as
  // the word's link (liftShownLink), since the morphemes stay behind.
  const word = strip({ ...(withMorphemes ? analysis : liftShownLink(analysis)).word });
  let morphemes;
  if (!withMorphemes) {
    morphemes = [];
  } else if (segmentation) {
    morphemes = analysis.morphemes.map(stripMorpheme);
  } else if (analysis.morphemes.length === 1) {
    // Keep the single morpheme as a carrier for its link/values, but drop the
    // form/morphType changes — those are segmentation-tier edits.
    const m = stripMorpheme(analysis.morphemes[0]);
    morphemes = [{ ...m, form: null, morphType: null, goesBy: null, equals: undefined }];
  } else {
    morphemes = [];
  }
  const contentful =
    word.vocabItemId ||
    Object.keys(word.fields).length > 0 ||
    morphemes.length > 1 ||
    morphemes.some(
      (m) =>
        m.vocabItemId || Object.keys(m.fields).length > 0 || m.morphType != null || m.form != null,
    );
  return contentful ? { word, morphemes } : null;
}

// Every unanalyzed word in the derived sentences whose form resolves to an
// uncontested majority analysis, filtered to the configured copy contents.
export function computeAnalysisCopyProposals({ sentences, ignoredCfg = null, table, copy = {} }) {
  const proposals = [];
  for (const s of sentences || []) {
    for (const t of s.tokens || []) {
      if (!isUnanalyzedWord(t, ignoredCfg)) continue;
      const analysis = resolveAnalysisForForm(t.content ?? '', table);
      if (!analysis) continue;
      const filtered = filterAnalysis(analysis, copy);
      if (filtered) proposals.push({ wordTokenId: t.id, form: t.content, analysis: filtered });
    }
  }
  return proposals;
}

// ---- project-wide source discovery -----------------------------------------
// The QL can't project scalar fields outside group-by, so (matching the
// concordance pattern) we ask one cheap question — which documents contain
// which word forms — then fetch the interesting documents and harvest their
// analyses locally with the same derivation the editor uses.

// One project-wide query: every (document, word form) pair with counts.
export const wordFormDocIndexQuery = (wordTokenLayerId) => ({
  where: [['token', '?t', { layer: wordTokenLayerId, doc: { var: '?d' } }]],
  return: { group: ['?d', '?t.value'], aggregates: [['count']] },
});

// A source document longer than this many words is read only when there are
// not enough shorter ones (SCL3-3): by the count of matches alone, the
// longest document in the project led for any common form and was read whole
// on every run.
const LONG_SOURCE_WORDS = 10_000;

// Pick the documents worth fetching for a set of target forms: those
// containing an exact or casefolded match, ranked by matching-token count,
// with documents over LONG_SOURCE_WORDS words after all others (the index
// lists every form of a document, so its rows add up to its length), capped.
// Returns { docIds, truncated }.
export function rankSourceDocs(result, targetForms, { excludeDocId = null, maxDocs = 25 } = {}) {
  const exact = new Set(targetForms);
  const folded = new Set([...targetForms].map((f) => f.toLowerCase()));
  const counts = new Map();
  const lengths = new Map();
  for (const [docId, form, n] of result?.results || []) {
    const d = String(docId);
    lengths.set(d, (lengths.get(d) || 0) + n);
    const f = (form ?? '').toString();
    if (!f) continue;
    if (excludeDocId != null && d === String(excludeDocId)) continue;
    if (!exact.has(f) && !folded.has(f.toLowerCase())) continue;
    counts.set(d, (counts.get(d) || 0) + n);
  }
  const long = ([d]) => (lengths.get(d) > LONG_SOURCE_WORDS ? 1 : 0);
  const ranked = [...counts.entries()].sort((a, b) => long(a) - long(b) || b[1] - a[1]);
  return {
    docIds: ranked.slice(0, maxDocs).map(([d]) => d),
    truncated: ranked.length > maxDocs,
  };
}
