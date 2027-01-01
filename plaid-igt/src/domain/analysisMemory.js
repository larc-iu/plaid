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
//   its spellings in other letter case, counted together, only when the exact
//   form has no entry at all;
//   only truly UNANALYZED words get one (single bare default morpheme, no
//   links, no values), so existing work is never touched;
//   pure-machine sources do not count (an unverified copy must not bootstrap
//   more copies; FLEx-imported approved analyses are stamped verified by the
//   importer and do count, and so does a contributor's unreviewed analysis: a
//   person's decision, not a machine's).
//
// Pure functions only. Reading the other documents is analysisSuggest.js's,
// writing an accepted analysis mutations/analysisCopy.js's.

import { cpLength, provState, PROV, PROV_STATES } from '@larc-iu/plaid-client';
import { isTokenIgnored } from './igtConfig.js';
import { pickMajority } from './precedent.js';
import {
  encliticAfter,
  equalsRecords,
  EQUALS_BEFORE_KEY,
  EQUALS_TYPE_KEY,
} from './mutations/equalsRule.js';
import { entryMorphTypesOf, itemsById } from './vocabLookup.js';
import { morphemeMorphType } from '@ui/domain/morphemes.js';
import { PIECE_GAPS_KEY, pieceGapsOf } from '@ui/domain/pieces.js';
import { liftShownLink } from './wordLink.js';
import { caseSpellings, sameButForCase, smallForms, smallLetterings } from './lowerForm.js';
import { morphFormOf } from '../../../plaid-convert/src/igt/domain/morphForm.js';

const recordsOf = (metadata) => {
  const r = equalsRecords(metadata);
  return Object.keys(r).length ? r : undefined;
};

// The morphemes read without the enclitic type a "=" gave them: each right after
// one linked to a proclitic entry (encliticAfter). A link made in the app
// takes that type off, and an import leaves it, so without this the two would
// count as two analyses and tie. A linked morpheme that stores a type goes by
// its own, its entry having none (R2).
const freedMorphemes = (ms) => {
  const pieces = ms.map((m) => ({
    metadata: m.metadata,
    entryType: m.vocabItem && m.metadata?.morphType == null ? m.morphType : null,
  }));
  return new Set(
    pieces.flatMap((p, k) => {
      const j = p.entryType === 'proclitic' ? encliticAfter(pieces, k) : -1;
      return j < 0 ? [] : [ms[j]];
    }),
  );
};

export const ANALYSIS_COPY_SOURCE = 'rule:analysis-precedent';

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

// The form a person gave a morpheme, or null: one it stores whose provenance
// is no unverified machine's (Luke's ruling, 2026-12-23). No suggestion splits
// or respells it. An untouched word's morpheme stores none.
export const personsForm = (metadata) =>
  metadata?.form && provState(metadata) !== PROV_STATES.MACHINE ? metadata.form : null;

// `analysis` as an unanalyzed word can take it, or null. A word whose whole
// form a person typed takes only an analysis in one piece spelled the same,
// letter case aside, and its form stays as typed.
export function analysisFor(token, analysis, ignoredCfg = null) {
  if (!isUnanalyzedWord(token, ignoredCfg)) return null;
  const own = personsForm(token.morphemes[0].metadata);
  const slots = analysis?.morphemes || [];
  if (!own || !slots.length) return analysis;
  if (slots.length > 1) return null;
  if (slots[0].form == null || slots[0].form === own) return analysis;
  if (!sameButForCase(slots[0].form, own)) return null;
  return { ...analysis, morphemes: [{ ...slots[0], form: own }] };
}

export const takesAnalysis = (token, analysis, ignoredCfg = null) =>
  analysisFor(token, analysis, ignoredCfg) != null;

// Extract a copyable analysis from a derived word token, or null when the
// word has nothing to copy or only pure-machine-unverified content.
//
// Precedent voting: links and annotation spans vote with their provenance
// state; a word whose links/spans are ALL machine-unverified is excluded
// (rule above). Words with no links/spans at all (segmentation-only) fall
// back to the morpheme tokens' own metadata state, so a hand-segmented word
// still counts while an unverified copied segmentation doesn't.
//
// `machine: true` takes pure-machine content too, for a screen that shows what
// a word carries rather than what may be copied from it.
export function extractAnalysis(token, { machine = false } = {}) {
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

  const freed = freedMorphemes(ms);
  const morphemes = ms.map((m) => {
    const metadata = freed.has(m) ? { ...m.metadata, morphType: null } : m.metadata;
    const entry = {
      // A word's only morpheme with its form emptied stands for the word, as
      // isUnanalyzedWord reads it: a copy never blanks a form.
      form: morphFormOf(m) || (ms.length === 1 ? (token.content ?? '') : ''),
      // The type the morpheme holds of its own, which a copy writes and the
      // signature hashes, and the one it goes by (derive's, its entry's
      // else its own), which the cards and the tagset check read.
      morphType: metadata?.morphType ?? null,
      goesBy: freed.has(m) ? null : m.morphType,
      // The "=" rule's records (R47): a copy carries them with the type, so
      // it changes under a later split as its source does. Absent when there
      // are none.
      equals: recordsOf(metadata),
      // The gap list of a morpheme in several pieces, which its form is
      // nothing without. Absent for one in one piece.
      gaps: pieceGapsOf(m.metadata) ?? undefined,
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
  if (!machine && !voters.some((s) => s !== PROV_STATES.MACHINE)) return null;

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
      ...(m.gaps ? [{ gaps: m.gaps }] : []),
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
// tells whether a form's winner changed between two tables. The spellings that
// differ in letter case alone are also counted together, under each spelling
// in small letters they can stand for (`anyCaseKeys`), with their counts kept
// for a form that can stand for several.
export const anyCaseKeys = (form) => smallForms(form).map((small) => `\u0000${small}`);

const piecesWritten = (analysis, write) => ({
  ...analysis,
  morphemes: analysis.morphemes.map((m) => ({ ...m, form: write(m.form) })),
});

function foldTally(tally) {
  const out = new Map();
  for (const [form, bySig] of tally) {
    for (const [small, write] of smallLetterings(form)) {
      const key = `\u0000${small}`;
      let target = out.get(key);
      if (!target) out.set(key, (target = { bySig: new Map(), forms: new Set() }));
      target.forms.add(form);
      for (const { count, analysis } of bySig.values()) {
        const lowered = piecesWritten(analysis, write);
        const sig = analysisSignature(lowered);
        const entry = target.bySig.get(sig);
        if (entry) entry.count += count;
        else target.bySig.set(sig, { count, analysis: lowered });
      }
    }
  }
  return out;
}

const winnerOf = (bySig) => {
  const counts = new Map();
  for (const [sig, entry] of bySig) counts.set(sig, entry.count);
  const sig = pickMajority(counts);
  return sig
    ? { analysis: bySig.get(sig).analysis, sig, contested: false }
    : { analysis: null, sig: null, contested: true };
};

export function buildAnalysisTable(tally) {
  const table = new Map();
  for (const [form, bySig] of tally) table.set(form, winnerOf(bySig));
  for (const [key, { bySig, forms }] of foldTally(tally))
    table.set(key, { ...winnerOf(bySig), bySig, forms });
  return table;
}

// Of the spellings a form can stand for, those that some word tells apart. One
// whose words are all counted under another too is left out: "Ivan" alone is
// under "ivan" and "ıvan", and is one word, not a tie of two.
const toldApart = (entries) =>
  entries.filter(
    (e, i) =>
      !entries.some(
        (other, j) =>
          (other.forms.size > e.forms.size || (other.forms.size === e.forms.size && j < i)) &&
          [...e.forms].every((form) => other.forms.has(form)),
      ),
  );

const countedTogether = (entries) =>
  mergeTallies(...entries.map((e) => new Map([['', e.bySig]]))).get('');

// Exact form first, then its spellings in any letter case. A contested entry at
// the consulted tier SKIPS rather than falling through (same shape as
// autoLink.resolveForm). An analysis found in another case has its pieces in
// small letters, and one in a single piece keeps the word's own spelling. A form
// that can stand for several spellings in small letters counts them together.
export function resolveAnalysisForForm(form, table) {
  const exact = table.get(form);
  if (exact) return exact.contested ? null : exact.analysis;
  const read = anyCaseKeys(form)
    .map((key) => table.get(key))
    .filter(Boolean);
  // One with no counts could not be read (analysisSuggest.js), so none is known.
  if (!read.length || read.some((e) => !e.bySig)) return null;
  const apart = toldApart(read);
  const folded = apart.length > 1 ? winnerOf(countedTogether(apart)) : apart[0];
  if (folded.contested) return null;
  const { analysis } = folded;
  const [only, ...rest] = analysis.morphemes;
  return only && !rest.length && smallForms(form).includes(only.form)
    ? { ...analysis, morphemes: [{ ...only, form }] }
    : analysis;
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

// The analysis suggested for one derived word, or null.
export function suggestedAnalysis(token, table, { ignoredCfg = null, morphemes = true } = {}) {
  if (!table || !isUnanalyzedWord(token, ignoredCfg)) return null;
  const found = resolveAnalysisForForm(token.content ?? '', table);
  const analysis = found && analysisFor(token, found, ignoredCfg);
  return analysis ? filterAnalysis(analysis, { morphemes }) : null;
}

// ---- the project's other documents ------------------------------------------
// The server counts how the project's words with one of the open document's
// unanalyzed forms are analyzed (core's token profiles: one row per distinct
// spelling and analysis, with how many words have it), and each row is
// tallied here as the word derive.js would show, so the rule reads the
// project as it reads a document.

// The spellings a source word must have to give a suggestion: each target
// form in each letter case (caseSpellings).
export function matchSpellings(targetForms) {
  return [...new Set([...targetForms].flatMap((f) => [f, ...caseSpellings(f)]))];
}

// What the rule reads of a token's, a span's and a link's metadata:
// provenance (provState), a morpheme's form, gap list and type, and the "="
// records.
const PROFILE_METADATA_KEYS = Object.freeze([
  PROV.key,
  PROV.confirmedKey,
  'form',
  'morphType',
  PIECE_GAPS_KEY,
  EQUALS_BEFORE_KEY,
  EQUALS_TYPE_KEY,
]);

// What the profiles read asks for, for the word layer of `layerInfo`: the
// word and morpheme fields, the morphemes with their own, and the links.
export function profilesRequest(layerInfo, spellings, excludeDocId) {
  const fields = layerInfo.spanLayers || {};
  return {
    tokenLayerId: layerInfo.primaryTokenLayer.id,
    values: spellings,
    options: {
      spanLayers: [...(fields.word || []), ...(fields.morpheme || [])].map((l) => l.id),
      childLayers: [layerInfo.morphemeTokenLayer.id],
      metadataKeys: [...PROFILE_METADATA_KEYS],
      vocabLinks: true,
      excludeDocuments: excludeDocId != null ? [excludeDocId] : [],
    },
  };
}

// Accumulate the profiles read's rows into a tally (tallyAnalyses' shape),
// each row's count at once. A row is read as derive.js reads a document
// with `vocabularies`: a field's first span, the link of the last vocabulary
// and its last link, the morphemes of the word's whole extent in order (a
// word with none gets the virtual one), a linked morpheme going by its
// entry's type.
export function tallyProfiles(tally, rows, { layerInfo, vocabularies, ignoredCfg = null }) {
  const morphLayer = layerInfo.morphemeTokenLayer?.id ?? null;
  const wordFields = layerInfo.spanLayers?.word || [];
  const morphFields = layerInfo.spanLayers?.morpheme || [];
  const vocabs = Object.values(vocabularies || {});
  const rank = new Map(vocabs.map((v, i) => [v.id, i]));
  const lexicons = new Map(
    vocabs.map((v) => [v.id, { byId: itemsById(v), types: entryMorphTypesOf(v.items) }]),
  );
  const annotationsOf = (spans, fields) => {
    const out = {};
    for (const f of fields) out[f.name] = (spans || []).find((sp) => sp.layer === f.id) ?? null;
    return out;
  };
  const linkOf = (links) => {
    let best = null;
    let bestRank = -1;
    for (const l of links || []) {
      const r = rank.get(l.vocab) ?? vocabs.length;
      if (r >= bestRank) [best, bestRank] = [l, r];
    }
    if (!best) return null;
    const lexicon = lexicons.get(best.vocab);
    const type = lexicon?.types.get(best.item) ?? lexicon?.byId.get(best.item)?.metadata?.morphType;
    return {
      id: best.item,
      prov: provState(best.metadata),
      entryType: typeof type === 'string' && type !== '' ? type : null,
    };
  };
  for (const { value, count, profile } of rows || []) {
    if (!value || isTokenIgnored(value, ignoredCfg)) continue;
    const length = cpLength(value);
    const morphemes = (profile.children || [])
      .filter((c) => c.layer === morphLayer && c.begin === 0 && c.end === length)
      .map((c) => {
        const vocabItem = linkOf(c.links);
        return {
          content: value,
          metadata: c.metadata || {},
          annotations: annotationsOf(c.spans, morphFields),
          vocabItem,
          morphType: morphemeMorphType(c.metadata, vocabItem?.entryType ?? null),
        };
      });
    if (!morphemes.length && morphLayer) {
      morphemes.push({
        content: value,
        metadata: {},
        annotations: annotationsOf([], morphFields),
        vocabItem: null,
        morphType: null,
      });
    }
    const analysis = extractAnalysis({
      content: value,
      annotations: annotationsOf(profile.spans, wordFields),
      vocabItem: linkOf(profile.links),
      morphemes,
    });
    if (!analysis) continue;
    let bySig = tally.get(value);
    if (!bySig) tally.set(value, (bySig = new Map()));
    const sig = analysisSignature(analysis);
    const entry = bySig.get(sig);
    if (entry) entry.count += count;
    else bySig.set(sig, { count, analysis });
  }
  return tally;
}
