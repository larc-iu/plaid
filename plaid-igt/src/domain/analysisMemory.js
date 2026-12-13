// Whole-word analysis memory: the project's previous full analysis of a word
// form (morpheme segmentation with forms and types, lexicon links and
// annotation values), suggested on unanalyzed occurrences of the same form.
// This is the FLEx-style "guess from previous analyses": in running text most
// tokens are repeats, so it converges toward "analyze each word type once".
// The Analyze grid draws the suggestion in gray and writes it only when a
// person accepts it (analysisSuggest.js, mutations/analysisCopy.js).
//
// The rule (the design's restatement, 2026-12-13):
//   the analysis seen most often over identical whole-word analyses in the
//   project wins when no other analysis was seen as often (a plurality: 3
//   against 2 and 2 wins, a tie suggests nothing); exact form first,
//   lowercased form only when the exact form has no entry at all;
//   only truly UNANALYZED words get one (single bare default morpheme, no
//   links, no values), so existing work is never touched;
//   pure-machine sources do not count (an unverified copy must not bootstrap
//   more copies; FLEx-imported approved analyses are stamped verified by the
//   importer and do count, and so does a contributor's unreviewed analysis: a
//   person's decision, not a machine's).
//
// Pure functions only. Reading the other documents is analysisSuggest.js's,
// writing an accepted analysis mutations/analysisCopy.js's.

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

// form -> { analysis, sig, contested }. The signature seen most often wins
// when no other was seen as often (pickMajority with no tie break, a
// plurality): a tie marks the form contested, which suggests nothing. `sig`
// tells whether a form's winner changed between two tables.
export function buildAnalysisTable(tally) {
  const table = new Map();
  for (const [form, bySig] of tally) {
    const counts = new Map();
    for (const [sig, entry] of bySig) counts.set(sig, entry.count);
    const sig = pickMajority(counts);
    table.set(
      form,
      sig
        ? { analysis: bySig.get(sig).analysis, sig, contested: false }
        : { analysis: null, sig: null, contested: true },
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

// An analysis as an editor that hides morphemes shows it (morphemesEnabled):
// nothing on a morpheme, and the link the word's chip shows from its only
// morpheme travels as the word's link (liftShownLink). Otherwise the
// analysis itself. Null when nothing is left to suggest.
export function filterAnalysis(analysis, { morphemes = true } = {}) {
  if (morphemes) return analysis;
  const word = { ...liftShownLink(analysis).word };
  const contentful = word.vocabItemId || Object.keys(word.fields).length > 0;
  return contentful ? { word, morphemes: [] } : null;
}

// Every unanalyzed word in the derived sentences whose form has a winning
// analysis, as { wordTokenId, form, analysis }: what "Accept suggestions"
// writes and what the model step leaves alone.
export function computeAnalysisCopyProposals({
  sentences,
  ignoredCfg = null,
  table,
  morphemes = true,
}) {
  const proposals = [];
  for (const s of sentences || []) {
    for (const t of s.tokens || []) {
      const analysis = suggestedAnalysis(t, table, { ignoredCfg, morphemes });
      if (analysis) proposals.push({ wordTokenId: t.id, form: t.content, analysis });
    }
  }
  return proposals;
}

// The analysis suggested for one derived word, or null.
export function suggestedAnalysis(token, table, { ignoredCfg = null, morphemes = true } = {}) {
  if (!table || !isUnanalyzedWord(token, ignoredCfg)) return null;
  const analysis = resolveAnalysisForForm(token.content ?? '', table);
  return analysis ? filterAnalysis(analysis, { morphemes }) : null;
}

// ---- project-wide source discovery -----------------------------------------
// The QL can't project scalar fields outside group-by, so (matching the
// concordance pattern) the server is asked which documents hold the most of
// the open document's forms, one row per document, and the best of those are
// read and their analyses harvested locally with the same derivation the
// editor uses.

// Forms per ranking query: the list rides in one SQL IN, which SQLite caps at
// 32,766 bound values, and canonically equivalent spellings may double it.
const MATCH_CHUNK = 2000;

// The spellings a source token must have to count for a document's rank:
// each target form and its lowercase. resolveAnalysisForForm looks a word up
// by its exact form, then by its lowercase, so these are the only source
// spellings that can give a suggestion. A source token in another casing
// ("PERROS" for "perros") does not count toward the rank, as it never could
// supply the analysis.
export function matchSpellings(targetForms) {
  const out = new Set();
  for (const f of targetForms) {
    out.add(f);
    out.add(f.toLowerCase());
  }
  return [...out];
}

// The ranking queries: per document, how many of its word tokens have one of
// `spellings`. One row per document whatever the project's size, the list cut
// in chunks whose counts add up (the chunks hold different spellings).
export const sourceMatchQueries = (wordTokenLayerId, spellings) => {
  const out = [];
  for (let i = 0; i < spellings.length; i += MATCH_CHUNK) {
    out.push({
      where: [
        ['token', '?t', { layer: wordTokenLayerId, doc: { var: '?d' } }],
        ['in', '?t.value', spellings.slice(i, i + MATCH_CHUNK)],
      ],
      return: { group: ['?d'], aggregates: [['count']] },
    });
  }
  return out;
};

// Every document's length in words, one row per document. It reads no
// surface, so it is quick.
export const sourceLengthQuery = (wordTokenLayerId) => ({
  where: [['token', '?t', { layer: wordTokenLayerId, doc: { var: '?d' } }]],
  return: { group: ['?d'], aggregates: [['count']] },
});

// A source document longer than this many words is read only when there are
// not enough shorter ones (SCL3-3): by the count of matches alone, the
// longest document in the project led for any common form and was read whole
// on every run.
const LONG_SOURCE_WORDS = 10_000;

// Pick the documents worth fetching from the ranking queries' results
// (`matches`, one per chunk) and the lengths query's: ranked by matching-token
// count, with documents over LONG_SOURCE_WORDS words after all others,
// capped. Returns { docIds, truncated }.
export function rankSourceDocs(
  { matches = [], lengths = null },
  { excludeDocId = null, maxDocs = 25 } = {},
) {
  const counts = new Map();
  for (const result of matches) {
    for (const [docId, n] of result?.results || []) {
      const d = String(docId);
      if (excludeDocId != null && d === String(excludeDocId)) continue;
      counts.set(d, (counts.get(d) || 0) + n);
    }
  }
  const len = new Map((lengths?.results || []).map(([d, n]) => [String(d), n]));
  const long = ([d]) => ((len.get(d) || 0) > LONG_SOURCE_WORDS ? 1 : 0);
  const ranked = [...counts.entries()].sort((a, b) => long(a) - long(b) || b[1] - a[1]);
  return {
    docIds: ranked.slice(0, maxDocs).map(([d]) => d),
    truncated: ranked.length > maxDocs,
  };
}
