// The built-in analysis pass, run ON DEMAND from the Auto-analyze dialog — NOT
// automatically: analysis copies, where unanalyzed words whose form has an
// uncontested prior full analysis project-wide get that analysis copied onto
// them (analysisMemory.js + bulkApplyAnalyses). What it writes is
// provenance-stamped and renders as unverified; humans confirm by editing, the
// popover, or the confirm-word gesture. Linking to the lexicon is no step
// here: the Analyze grid suggests links (autoLink.js) and writes them when a
// person accepts.
//
// Source documents for copy precedent are fetched lazily (the QL can't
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
import { t } from '@ui/lib/i18n.js';
import { builtinDetail, builtinRun } from './builtinVersion.js';
import { BUILTIN_ANALYSIS_COPY } from './serviceDefaults.js';

const MAX_SOURCE_DOCS = 25;
const SOURCE_FETCHES_IN_FLIGHT = 4;

// The stop, thrown at a checkpoint and caught once, in runBuiltinAnalysis. This
// is the services' contract in miniature: every long loop already reports
// progress, so the place it reports is the place it can be stopped.
class Stopped extends Error {}
const checkpoint = (shouldStop) => {
  if (shouldStop()) throw new Stopped();
};

// Run the built-in analysis copy once over `doc`. Options:
//   copyContents — { segmentation, links, fields } for the copy
//   onProgress   — ({percent, message}) as it advances
//   shouldStop   — read at each checkpoint, true ends the run there
//   morphemes    — false where the project hides morphemes in Analyze
//                  (morphemesEnabled): it writes to words only
// Returns { copied, copiedWordIds, ok, stopped }. `copiedWordIds` names the
// words it wrote, so the dialog can tell the model step to leave them. A
// failed write (the mutation returns false, having already surfaced the
// error) sets ok=false.
//
// A stop is not a failure: ok stays true and whatever was written stays
// written. No caller shows a count for a run that was stopped.
//
// Reporting matters here rather than being a nicety: gathering precedent means
// fetching other documents, which on a big project is the longest silence in
// the whole Auto-analyze run.
export async function runBuiltinAnalysis(
  doc,
  { copyContents = {}, onProgress = () => {}, shouldStop = () => false, morphemes = true } = {},
) {
  try {
    const res = await runCopyPhase(doc, { ...copyContents, morphemes }, onProgress, shouldStop);
    if (res === false) return { copied: 0, copiedWordIds: [], ok: false, stopped: false };
    return { ...res, ok: true, stopped: false };
  } catch (err) {
    if (!(err instanceof Stopped)) throw err;
    return { copied: 0, copiedWordIds: [], ok: true, stopped: true };
  }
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
