// The built-in analysis pass, run ON DEMAND from the Auto-analyze dialog — NOT
// automatically. Two built-in helpers over the open document:
//   1. analysis copies (optional, opt-in per run): unanalyzed words whose form
//      has an uncontested prior full analysis project-wide get that analysis
//      copied onto them (analysisMemory.js + bulkApplyAnalyses);
//   2. auto-linking: words/morphemes get the precedent-or-unique vocab link
//      rule (autoLink.js), replacing only machine-unverified links; then runs
//      of words that match a phrase entry, or an expression this document
//      already has, are linked as multi-word expressions.
// Everything applied is provenance-stamped and renders as unverified; humans
// confirm by editing, the popover, or the confirm-word gesture.
//
// Built-in algorithms ONLY — service-backed linking is a separate path in the
// dialog. Source documents for copy precedent are fetched lazily (the QL can't
// project the full analysis structure, so — like the concordance — we ask which
// documents contain the needed forms, fetch the busiest few, and harvest
// locally) and only for the duration of this one run.
//
// A built-in phase stops on request the same way a service does: `shouldStop`
// is read at checkpoints between units of work, and the writes sit between
// checkpoints so a phase that has begun writing always finishes. Without this a
// built-in step was the one part of Auto-analyze that could not be interrupted,
// and it is the slowest: precedent means fetching up to MAX_SOURCE_DOCS other
// documents.

import { IgtDocument, rebaseVocabLinks } from './IgtDocument.js';
import { readIgnoredTokens } from './igtConfig.js';
import {
  ANALYSIS_COPY_SOURCE,
  isUnanalyzedWord,
  tallyAnalyses,
  mergeTallies,
  buildAnalysisTable,
  computeAnalysisCopyProposals,
  wordFormDocIndexQuery,
  rankSourceDocs,
} from './analysisMemory.js';
import {
  AUTO_LINK_SOURCE,
  MWE_LINK_SOURCE,
  computeAutoLinkProposals,
  computeMweProposals,
} from './autoLink.js';
import { linkPrecedentQueries, createTally, foldLinkRows } from './precedent.js';
import { t } from '@ui/lib/i18n.js';
import { builtinDetail, builtinRun } from './builtinVersion.js';
import { BUILTIN_ANALYSIS_COPY, BUILTIN_LINK_PRECEDENT } from './serviceDefaults.js';

const MAX_SOURCE_DOCS = 25;
const SOURCE_FETCHES_IN_FLIGHT = 4;

// The stop, thrown at a checkpoint and caught once, in runBuiltinAnalysis. This
// is the services' contract in miniature: every long loop already reports
// progress, so the place it reports is the place it can be stopped.
class Stopped extends Error {}
const checkpoint = (shouldStop) => {
  if (shouldStop()) throw new Stopped();
};

// Run the built-in analysis helpers once over `doc`. Options:
//   link         — run the auto-linker (default true)
//   copy         — run the analysis-copy phase (default false)
//   copyContents — { segmentation, links, fields } for the copy phase
//   onProgress   — ({percent, message}) as the phases advance
//   shouldStop   — read at each checkpoint, true ends the run there
//   leave        — words whose links (and their morphemes') the link phase
//                  keeps, filling only what has none: the ones a copy phase
//                  run before analyzed (H17-IGT-EDIT-2, H5-5)
//   morphemes    — false where the project hides morphemes in Analyze
//                  (morphemesEnabled): both phases write to words only
// Returns { copied, copiedWordIds, linked, linkCut, unranked, ok, stopped }.
// `linkCut` says the project's link count was cut at the server's cap, so the
// link phase linked only forms with one entry, and `unranked` counts the words
// and morphemes it left unlinked for having several (see linkPhase).
// `copiedWordIds` names
// the words the copy phase wrote, so the dialog can tell the model step to
// leave them. Copy runs first so the linker doesn't
// re-handle words a copy just analyzed; a phase that fails (the mutation
// returns false, having already surfaced the error) short-circuits the rest
// and sets ok=false.
//
// A stop is not a failure: ok stays true and whatever a completed phase wrote
// stays written. The counts are what the completed phases reported, so a phase
// stopped after one of its two writes reports nothing rather than a partial
// figure. No caller shows a count for a run that was stopped.
//
// Reporting matters here rather than being a nicety: gathering precedent means
// fetching other documents, which on a big project is the longest silence in
// the whole Auto-analyze run.
export async function runBuiltinAnalysis(
  doc,
  {
    link = true,
    copy = false,
    copyContents = {},
    onProgress = () => {},
    shouldStop = () => false,
    leave = [],
    morphemes = true,
  } = {},
) {
  let copied = 0;
  let copiedWordIds = [];
  let linked = 0;
  let linkCut = false;
  let unranked = 0;
  try {
    if (copy) {
      const res = await runCopyPhase(doc, { ...copyContents, morphemes }, onProgress, shouldStop);
      if (res === false) return { copied, copiedWordIds, linked, ok: false, stopped: false };
      ({ copied, copiedWordIds } = res);
    }
    checkpoint(shouldStop);
    if (link) {
      const res = await runLinkPhase(
        doc,
        onProgress,
        shouldStop,
        [...leave, ...copiedWordIds],
        morphemes,
      );
      if (res === false) return { copied, copiedWordIds, linked, ok: false, stopped: false };
      ({ linked, cut: linkCut, unranked } = res);
    }
  } catch (err) {
    if (!(err instanceof Stopped)) throw err;
    return { copied, copiedWordIds, linked, linkCut, unranked, ok: true, stopped: true };
  }
  return { copied, copiedWordIds, linked, linkCut, unranked, ok: true, stopped: false };
}

// { copied, copiedWordIds } (the count and the words it was proposed for), or
// false on mutation failure. Throws Stopped if the run is stopped at a
// checkpoint, which is always before a write.
async function runCopyPhase(doc, copyContents, onProgress, shouldStop = () => false) {
  const info = doc.layerInfo;
  const wordLayerId = info.primaryTokenLayer?.id;
  const none = { copied: 0, copiedWordIds: [] };
  if (!wordLayerId || !info.morphemeTokenLayer) return none;
  const ignoredCfg = readIgnoredTokens(info.primaryTokenLayer.config);

  const forms = new Set();
  for (const s of doc.sentences) {
    for (const token of s.tokens) {
      if (isUnanalyzedWord(token, ignoredCfg) && token.content) forms.add(token.content);
    }
  }
  if (!forms.size) return none;

  const localTally = tallyAnalyses(new Map(), doc.sentences, ignoredCfg);
  const remoteTallies = await remoteTalliesFor(doc, wordLayerId, forms, onProgress, shouldStop);

  const table = buildAnalysisTable(mergeTallies(localTally, ...remoteTallies));
  const proposals = computeAnalysisCopyProposals({
    sentences: doc.sentences,
    ignoredCfg,
    table,
    copy: copyContents,
  });
  if (!proposals.length) return none;
  // Last chance: the write below is one operation and is not interrupted.
  checkpoint(shouldStop);
  onProgress({
    percent: null,
    message: t('Copying onto {n, plural, one {# word} other {# words}}…', { n: proposals.length }),
  });
  // A service run naming the rule, whose pieces name the rule and its version.
  const detail = await builtinDetail(BUILTIN_ANALYSIS_COPY);
  const n = await doc.bulkApplyAnalyses(proposals, ANALYSIS_COPY_SOURCE, {
    detail,
    ...builtinRun(BUILTIN_ANALYSIS_COPY),
  });
  if (n === false) return false;
  // Every proposal is for a word that was unanalyzed a moment ago. One the
  // write passed over (analyzed since) is analyzed now, so leaving it out of
  // the model step costs nothing.
  return { copied: n, copiedWordIds: n ? proposals.map((p) => p.wordTokenId) : [] };
}

// Tallies of identical whole-word analyses from the project's other documents:
// ask which documents hold the target forms, fetch the busiest few, harvest
// locally. Read-failures of a single source are skipped, not fatal.
async function remoteTalliesFor(
  doc,
  wordLayerId,
  forms,
  onProgress = () => {},
  shouldStop = () => false,
) {
  onProgress({ percent: null, message: t('Looking for previous analyses…') });
  const index = await doc.client.query(wordFormDocIndexQuery(wordLayerId));
  checkpoint(shouldStop);
  const { docIds, truncated } = rankSourceDocs(index, forms, {
    excludeDocId: doc.id,
    maxDocs: MAX_SOURCE_DOCS,
  });
  if (truncated) {
    console.warn(
      `Auto-analysis: only the ${MAX_SOURCE_DOCS} documents with the most matching words were consulted for precedent.`,
    );
  }
  // A few at a time: each fetch is cheap for the server and mostly the wait
  // for the answer, which one at a time added up to the longest silence in
  // the run. Each worker stops at a checkpoint before its next document.
  const tallies = new Array(docIds.length).fill(null);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < docIds.length) {
      checkpoint(shouldStop);
      const i = next++;
      const docId = docIds[i];
      try {
        const raw = await doc.client.documents.get(docId, true);
        // Read with this project's vocabularies, so a linked morpheme goes by
        // its entry's type (a copy without links writes that type). A copy
        // of them: the constructor adds the source's links to what it is given.
        const source = new IgtDocument({
          raw,
          vocabularies: rebaseVocabLinks(doc.vocabularies),
          client: doc.client,
        });
        const srcIgnored = readIgnoredTokens(source.layerInfo.primaryTokenLayer?.config);
        tallies[i] = tallyAnalyses(new Map(), source.sentences, srcIgnored);
      } catch (err) {
        console.warn(`Auto-analysis: could not read document ${docId} for precedent:`, err);
      }
      // A read that lands after the stop reports nothing: the run has ended,
      // and the progress bar may already be the next run's.
      checkpoint(shouldStop);
      done++;
      onProgress({
        percent: (done / docIds.length) * 100,
        message: t('Read {done} of {n, plural, one {# document} other {# documents}}…', {
          done,
          n: docIds.length,
        }),
      });
    }
  };
  onProgress({
    percent: null,
    message: t('Reading {n, plural, one {# document} other {# documents}}…', { n: docIds.length }),
  });
  await Promise.all(
    Array.from({ length: Math.min(SOURCE_FETCHES_IN_FLIGHT, docIds.length) }, worker),
  );
  return tallies.filter(Boolean);
}

// What each form has been linked to across the project, this document
// included as it stands now: asked of the project when the run starts, which
// after the copy phase already holds what that phase wrote. Not the editor's
// shared read (precedentCache.js), which can be minutes old and would write
// by links since changed or entries since deleted. A failed query fails the
// run: linking without the project's precedent would link by smallest id.
// Null when the server cut an answer at its cap (`truncated`): its rows are
// in entry-id order, so the cut leaves out every entry past it, and linking
// by what is left links a form to a rarer entry (SCL3-2).
async function linkPrecedentFor(doc, vocabIds, ignoredCfg) {
  const queries = linkPrecedentQueries(vocabIds, { projectId: doc.projectId });
  const results = await Promise.all(queries.map((q) => doc.client.query(q)));
  if (results.some((r) => r?.truncated)) return null;
  return foldLinkRows(createTally(), results, ignoredCfg);
}

// The link phase's writes are one service run naming the rule, and each link
// names the rule and its version. The run's operation is opened once the edits
// made before it have landed: the client holds one open operation, and an
// edit still saving holds one, which this run's would otherwise join.
// `leave` is the words the copy phase just analyzed, whose links it keeps.
async function runLinkPhase(doc, onProgress, shouldStop, leave = [], morphemes = true) {
  await doc.whenSaved();
  const run = builtinRun(BUILTIN_LINK_PRECEDENT);
  return doc.client.withOperation(
    'Link to the lexicon',
    () => linkPhase(doc, onProgress, shouldStop, run, leave, morphemes),
    run,
  );
}

// { linked, cut, unranked }: the number of links written, whether the
// project's link count was cut, and then how many words and morphemes were
// left unlinked. On a cut count a form with one entry is linked and a form
// with several is not, since nothing ranks them (computeAutoLinkProposals'
// `soleOnly`), and the multi-word expressions, which need no project count,
// are linked as always. False on mutation failure. Throws Stopped as the copy
// phase does. The two writes below are each preceded by a checkpoint, so a
// stop lands between them rather than inside one.
async function linkPhase(
  doc,
  onProgress = () => {},
  shouldStop = () => false,
  run = {},
  leave = [],
  morphemes = true,
) {
  const vocabIds = Object.keys(doc.vocabularies || {});
  if (!vocabIds.length) return { linked: 0, cut: false, unranked: 0 };
  onProgress({ percent: null, message: t('Reading the lexicon…') });
  const ignoredCfg = readIgnoredTokens(doc.layerInfo.primaryTokenLayer?.config);
  const precedent = await linkPrecedentFor(doc, vocabIds, ignoredCfg);
  const unranked = new Set();
  const proposals = computeAutoLinkProposals({
    sentences: doc.sentences,
    vocabularies: doc.vocabularies,
    precedent,
    ignoredCfg,
    leave,
    soleOnly: !precedent,
    unranked,
    morphemes,
  });
  const stamp = { detail: await builtinDetail(BUILTIN_LINK_PRECEDENT), ...run };
  let linked = 0;
  if (proposals.length) {
    checkpoint(shouldStop);
    onProgress({
      percent: null,
      message: t('Linking {n, plural, one {# word} other {# words}}…', { n: proposals.length }),
    });
    const n = await doc.bulkLinkVocab(proposals, AUTO_LINK_SOURCE, stamp);
    if (n === false) return false;
    linked += n;
  }
  // Multi-word expressions second, over the reloaded document: runs of words
  // matching a phrase entry, or an expression this document already has.
  const mweProposals = computeMweProposals({
    sentences: doc.sentences,
    vocabularies: doc.vocabularies,
    ignoredCfg,
  });
  if (mweProposals.length) {
    checkpoint(shouldStop);
    onProgress({ percent: null, message: t('Linking multi-word expressions…') });
    const n = await doc.bulkLinkMwes(mweProposals, MWE_LINK_SOURCE, stamp);
    if (n === false) return false;
    linked += n;
  }
  return { linked, cut: !precedent, unranked: unranked.size };
}
