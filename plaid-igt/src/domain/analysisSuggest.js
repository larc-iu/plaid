// Where an analysis suggestion's counts come from (analysisMemory.js holds
// the rule): the project's other documents, read once when a document opens,
// and the open document itself, counted live.
//
// The other documents: one project-wide query lists every document's word
// forms with counts, and the documents with the most of the open document's
// unanalyzed forms are read, at most MAX_SOURCE_DOCS of them, a few at a
// time. This is what Auto-analyze's copy step read on Run, now read on open,
// once per document model. It is never read again on a timer or after
// someone else's save: their work shows the next time the document is
// opened. If the index is cut at the server's cap, or any read fails, no
// analysis is suggested at all, never a partial answer.
//
// The open document: each derived sentence's analyses are tallied once per
// sentence object (derive makes a new one only for a sentence that changed),
// so a person's own write counts at once and costs one sentence.
//
// Nothing here is stored, and nothing reaches derive.js, the document view or
// an export: the grid asks for what it draws.

import { IgtDocument, rebaseVocabLinks } from './IgtDocument.js';
import { readIgnoredTokens } from './igtConfig.js';
import { resolveTagset, tagsetEnforces, validateValue } from './tagsets.js';
import {
  isUnanalyzedWord,
  computeAnalysisCopyProposals,
  tallyAnalyses,
  mergeTallies,
  buildAnalysisTable,
  wordFormDocIndexQuery,
  rankSourceDocs,
} from './analysisMemory.js';

export const MAX_SOURCE_DOCS = 25;
const SOURCE_FETCHES_IN_FLIGHT = 4;

// doc -> { status: 'loading' | 'ready' | 'failed', promise, remote }
const reads = new WeakMap();

// The open document's unanalyzed word forms, which the other documents are
// chosen by.
function targetForms(doc, ignoredCfg) {
  const forms = new Set();
  for (const s of doc.sentences || []) {
    for (const token of s.tokens || []) {
      if (token.content && isUnanalyzedWord(token, ignoredCfg)) forms.add(token.content);
    }
  }
  return forms;
}

// The other documents' tallies, merged. Throws when the index was cut or a
// document could not be read.
async function readRemote(doc) {
  const info = doc.layerInfo;
  const wordLayerId = info.primaryTokenLayer?.id;
  const ignoredCfg = readIgnoredTokens(info.primaryTokenLayer?.config);
  const forms = targetForms(doc, ignoredCfg);
  if (!forms.size) return new Map();
  const index = await doc.client.query(wordFormDocIndexQuery(wordLayerId));
  if (index?.truncated) throw new Error('the word form index was cut at the server cap');
  const { docIds } = rankSourceDocs(index, forms, {
    excludeDocId: doc.id,
    maxDocs: MAX_SOURCE_DOCS,
  });
  const tallies = new Array(docIds.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < docIds.length) {
      const i = next++;
      const raw = await doc.client.documents.get(docIds[i], true);
      // Read with this project's vocabularies, so a linked morpheme goes by
      // its entry's type. A copy of them: the constructor adds the source's
      // links to what it is given.
      const source = new IgtDocument({
        raw,
        vocabularies: rebaseVocabLinks(doc.vocabularies),
        client: doc.client,
      });
      const srcIgnored = readIgnoredTokens(source.layerInfo.primaryTokenLayer?.config);
      tallies[i] = tallyAnalyses(new Map(), source.sentences, srcIgnored);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(SOURCE_FETCHES_IN_FLIGHT, docIds.length) }, worker),
  );
  return mergeTallies(...tallies);
}

/**
 * Start reading the other documents for `doc`, once per document model.
 * Returns the read's promise, which never rejects, or null for a document
 * that gets no analysis suggestions (no morpheme layer, a past state).
 */
export function openAnalysisSources(doc) {
  if (!doc || doc.asOf || !doc.client) return null;
  const info = doc.layerInfo;
  if (!info?.primaryTokenLayer?.id || !info?.morphemeTokenLayer?.id) return null;
  let rec = reads.get(doc);
  if (!rec) {
    rec = { status: 'loading', remote: null, promise: null };
    reads.set(doc, rec);
    rec.promise = readRemote(doc).then(
      (remote) => {
        rec.status = 'ready';
        rec.remote = remote;
      },
      (err) => {
        console.warn('No analysis suggestions: the other documents could not be read.', err);
        rec.status = 'failed';
      },
    );
  }
  return rec.promise;
}

/** 'loading', 'ready' or 'failed' for a document whose read started, else null. */
export const analysisSourcesStatus = (doc) => reads.get(doc)?.status ?? null;

// sentence -> its own tally, by the ignore rule's digest.
const sentenceTallies = new WeakMap();
const tallyOf = (sentence, ignoredCfg, cfgKey) => {
  const kept = sentenceTallies.get(sentence);
  if (kept?.cfgKey === cfgKey) return kept.tally;
  const tally = tallyAnalyses(new Map(), [sentence], ignoredCfg);
  sentenceTallies.set(sentence, { cfgKey, tally });
  return tally;
};

// doc -> { sentences, cfgKey, table }
const tables = new WeakMap();

/**
 * The analysis table (analysisMemory.js buildAnalysisTable) for `doc` as it
 * stands: the other documents' counts plus the open document's, or null
 * while the other documents are being read, or when they could not be.
 * Kept while the derived sentences are the same list.
 */
export function analysisTable(doc, ignoredCfg = null) {
  const rec = reads.get(doc);
  if (rec?.status !== 'ready') return null;
  const sentences = doc.sentences;
  const cfgKey = JSON.stringify(ignoredCfg ?? null);
  const kept = tables.get(doc);
  if (kept && kept.sentences === sentences && kept.cfgKey === cfgKey && kept.remote === rec.remote)
    return kept.table;
  const local = (sentences || []).map((s) => tallyOf(s, ignoredCfg, cfgKey));
  const table = buildAnalysisTable(mergeTallies(rec.remote, ...local));
  tables.set(doc, { sentences, cfgKey, remote: rec.remote, table });
  return table;
}

/**
 * The forms whose suggested analysis differs between two tables (either may
 * be null): what a redraw has to draw again outside the sentences that
 * changed.
 */
export function changedAnalysisForms(before, after) {
  const out = new Set();
  if (before === after) return out;
  for (const [form, e] of after || []) {
    if (before?.get(form)?.sig !== e.sig) out.add(form);
  }
  for (const form of before?.keys() || []) if (!after?.has(form)) out.add(form);
  return out;
}

// layerInfo -> { projectConfig, fields }: each word and morpheme field by
// name, with the tagset that holds it, null for none.
const fieldMemo = new WeakMap();
const fieldsOf = (layerInfo, projectConfig) => {
  const kept = fieldMemo.get(layerInfo);
  if (kept && kept.projectConfig === projectConfig) return kept.fields;
  const fields = {};
  for (const scope of ['word', 'morpheme']) {
    fields[scope] = new Map(
      (layerInfo?.spanLayers?.[scope] || []).map((sl) => [
        sl.name,
        resolveTagset(sl.config, projectConfig),
      ]),
    );
  }
  fieldMemo.set(layerInfo, { projectConfig, fields });
  return fields;
};

// vocabularies -> the ids of their entries.
const entryMemo = new WeakMap();
const entryIdsOf = (vocabularies) => {
  let ids = entryMemo.get(vocabularies);
  if (!ids) {
    ids = new Set();
    for (const v of Object.values(vocabularies || {}))
      for (const item of v.items || []) ids.add(item.id);
    entryMemo.set(vocabularies, ids);
  }
  return ids;
};

/**
 * `analysis`, suggested for a word spelled `form`, as `doc` can write it, or
 * null when nothing of it is left to write. A value its field's closed list
 * refuses, a field the document no longer has and a link to an entry no
 * loaded vocabulary holds are left out, so an accept is never refused whole.
 * What is left suggests nothing when it is no more than the bare word, which
 * an accept would leave as it is: such a word shows its gloss guesses and
 * link suggestions, and a model analyzes it.
 */
export function writableAnalysis(analysis, form, doc) {
  if (!analysis) return null;
  const fields = fieldsOf(doc.layerInfo, doc.project?.config);
  const entries = entryIdsOf(doc.vocabularies);
  const keep = (scope, values) =>
    Object.fromEntries(
      Object.entries(values || {}).filter(([name, value]) => {
        if (!fields[scope].has(name)) return false;
        const tagset = fields[scope].get(name);
        return !(tagsetEnforces(tagset) && validateValue(value, tagset).length);
      }),
    );
  const link = (id) => (id && entries.has(id) ? id : null);
  const word = {
    ...analysis.word,
    vocabItemId: link(analysis.word.vocabItemId),
    fields: keep('word', analysis.word.fields),
  };
  const morphemes = (analysis.morphemes || []).map((m) => {
    const vocabItemId = link(m.vocabItemId);
    return {
      ...m,
      vocabItemId,
      // Unlinked, a morpheme goes by the type it holds.
      goesBy: vocabItemId ? m.goesBy : m.morphType,
      fields: keep('morpheme', m.fields),
    };
  });
  const holds = (x) => !!x.vocabItemId || Object.keys(x.fields).length > 0;
  const contentful =
    holds(word) ||
    morphemes.length > 1 ||
    morphemes.some((m) => holds(m) || m.morphType != null || (m.form != null && m.form !== form));
  return contentful ? { word, morphemes } : null;
}

/**
 * The words of `doc` that show an analysis suggestion now, for Auto-analyze's
 * model step to leave alone (`skipWordIds`). Waits for the other documents
 * when they are still being read. None when they could not be, as the grid
 * then shows none.
 */
export async function suggestedWordIds(doc, { morphemes = true } = {}) {
  const pending = openAnalysisSources(doc);
  if (!pending) return [];
  await pending;
  const ignoredCfg = readIgnoredTokens(doc.layerInfo.primaryTokenLayer?.config);
  const table = analysisTable(doc, ignoredCfg);
  if (!table) return [];
  return computeAnalysisCopyProposals({
    sentences: doc.sentences,
    ignoredCfg,
    table,
    morphemes,
  })
    .filter((p) => writableAnalysis(p.analysis, p.form ?? '', doc))
    .map((p) => p.wordTokenId);
}
