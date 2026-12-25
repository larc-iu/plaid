// Where an analysis suggestion's counts come from (analysisMemory.js holds
// the rule): the project's other documents, read once when a document opens,
// and the open document itself, counted live.
//
// The other documents: one read (core's token profiles) answers how every
// other document's words spelled as one of the open document's unanalyzed
// forms in any letter case (analysisMemory.js matchSpellings) are analyzed, one
// row per distinct spelling and analysis with how many words have it, so
// every document counts whatever the project's size. Each spelling is asked
// about once per document model: those there on open, then any a later edit
// brings, by a new word, a respelling or a word whose analysis was cleared.
// None is read again on a timer or after someone else's save: their work
// shows the next time the document is opened. If the first answer is cut at
// the server's cap, or that read fails, no analysis is suggested at all, never
// a partial answer. When a later read fails or is cut, what was read before
// stands and only its own spellings suggest nothing: after a failure the next
// edit asks about them again, and a cut answer, which would be cut again, is
// not asked for twice.
//
// The open document: each derived sentence's analyses are tallied once per
// sentence object (derive makes a new one only for a sentence that changed),
// so a person's own write counts at once and costs one sentence.
//
// Nothing here is stored, and nothing reaches derive.js, the document view or
// an export: the grid asks for what it draws.

import { readIgnoredTokens } from './igtConfig.js';
import {
  morphemeGlossReading,
  readingTagset,
  resolveTagset,
  tagsetEnforces,
  validateValue,
} from './tagsets.js';
import {
  isUnanalyzedWord,
  tallyAnalyses,
  tallyProfiles,
  mergeTallies,
  buildAnalysisTable,
  anyCaseKeys,
  matchSpellings,
  profilesRequest,
} from './analysisMemory.js';

// doc -> { status: 'loading' | 'ready' | 'failed', promise, remote, reading, asked, unread, seen }
// `asked` holds the spellings asked about, `unread` those a later read did not
// bring (a new set at each change), `seen` the derived sentences last looked
// through for new ones.
const reads = new WeakMap();

// The open document's unanalyzed word forms, which the other documents are
// asked about.
function targetForms(doc, ignoredCfg) {
  const forms = new Set();
  for (const s of doc.sentences || []) {
    for (const token of s.tokens || []) {
      if (token.content && isUnanalyzedWord(token, ignoredCfg)) forms.add(token.content);
    }
  }
  return forms;
}

// The spellings the open document needs that `rec` has not asked about.
function newSpellings(doc, rec) {
  rec.seen = doc.sentences;
  const forms = targetForms(doc, readIgnoredTokens(doc.layerInfo.primaryTokenLayer?.config));
  return matchSpellings(forms).filter((s) => !rec.asked.has(s));
}

// The other documents' tally of `spellings`. Throws when the answer was cut
// or could not be read.
async function readRemote(doc, spellings) {
  const info = doc.layerInfo;
  const ignoredCfg = readIgnoredTokens(info.primaryTokenLayer?.config);
  if (!spellings.length) return new Map();
  const { tokenLayerId, values, options } = profilesRequest(info, spellings, doc.id);
  const answer = await doc.client.tokenLayers.profiles(tokenLayerId, values, options);
  if (!answer || answer.truncated)
    throw Object.assign(new Error('the analyses were cut at the server cap'), { cut: true });
  // Read with this project's vocabularies, so a linked morpheme goes by its
  // entry's type.
  return tallyProfiles(new Map(), answer.profiles, {
    layerInfo: info,
    vocabularies: doc.vocabularies,
    ignoredCfg,
  });
}

function read(doc, rec, spellings) {
  for (const s of spellings) rec.asked.add(s);
  rec.reading = true;
  rec.promise = readRemote(doc, spellings).then(
    (remote) => {
      rec.reading = false;
      rec.status = 'ready';
      rec.unread = new Set([...rec.unread].filter((s) => !spellings.includes(s)));
      rec.remote = rec.remote ? mergeTallies(rec.remote, remote) : remote;
    },
    (err) => {
      console.warn('No analysis suggestions: the other documents could not be read.', err);
      rec.reading = false;
      if (!rec.remote) {
        rec.status = 'failed';
        return;
      }
      rec.unread = new Set([...rec.unread, ...spellings]);
      if (!err?.cut) for (const s of spellings) rec.asked.delete(s);
    },
  );
}

/**
 * Start reading the other documents for `doc`, or for the spellings an edit
 * has brought since. What was read stands meanwhile. Returns the last read's
 * promise, which never rejects, or null for a document
 * that gets no analysis suggestions (no morpheme layer, a past state).
 */
export function openAnalysisSources(doc) {
  if (!doc || doc.asOf || !doc.client) return null;
  const info = doc.layerInfo;
  if (!info?.primaryTokenLayer?.id || !info?.morphemeTokenLayer?.id) return null;
  let rec = reads.get(doc);
  if (!rec) {
    rec = {
      status: 'loading',
      remote: null,
      promise: null,
      asked: new Set(),
      unread: new Set(),
      seen: null,
    };
    reads.set(doc, rec);
    read(doc, rec, newSpellings(doc, rec));
  } else if (!rec.reading && rec.status === 'ready' && rec.seen !== doc.sentences) {
    const spellings = newSpellings(doc, rec);
    if (spellings.length) read(doc, rec, spellings);
  }
  return rec.promise;
}

/** 'loading', 'ready' or 'failed' for a document whose first read started, else null. */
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
  if (
    kept &&
    kept.sentences === sentences &&
    kept.cfgKey === cfgKey &&
    kept.remote === rec.remote &&
    kept.unread === rec.unread
  )
    return kept.table;
  const local = (sentences || []).map((s) => tallyOf(s, ignoredCfg, cfgKey));
  const table = buildAnalysisTable(mergeTallies(rec.remote, ...local));
  // Undecided, as a tie is: the open document's count alone is no answer.
  for (const form of rec.unread) {
    const undecided = { analysis: null, sig: null, contested: true };
    for (const key of [form, ...anyCaseKeys(form)]) table.set(key, undecided);
  }
  tables.set(doc, { sentences, cfgKey, remote: rec.remote, unread: rec.unread, table });
  return table;
}

/**
 * The forms whose suggested analysis differs between two tables (either may
 * be null): what a redraw has to draw again outside the sentences that
 * changed. A change to the count over every letter case is under
 * `anyCaseKeys`.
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
  const keep = (scope, values, readingOf = () => undefined) =>
    Object.fromEntries(
      Object.entries(values || {}).filter(([name, value]) => {
        if (!fields[scope].has(name)) return false;
        const tagset = readingTagset(fields[scope].get(name), readingOf(name));
        return !(tagsetEnforces(tagset) && validateValue(value, tagset).length);
      }),
    );
  const link = (id) => (id && entries.has(id) ? id : null);
  const word = {
    ...analysis.word,
    vocabItemId: link(analysis.word.vocabItemId),
    fields: keep('word', analysis.word.fields),
  };
  const linked = (analysis.morphemes || []).map((m) => {
    const vocabItemId = link(m.vocabItemId);
    // Unlinked, a morpheme goes by the type it holds.
    return { ...m, vocabItemId, goesBy: vocabItemId ? m.goesBy : m.morphType };
  });
  // Each gloss is judged as its own cell reads it: an affix's gloss is no
  // stem's (morphemeGlossReading).
  const morphemes = linked.map((m, i) => ({
    ...m,
    fields: keep('morpheme', m.fields, (name) =>
      morphemeGlossReading(
        linked.map((x) => ({
          morphType: x.goesBy ?? x.morphType,
          form: x.form,
          gloss: x.fields?.[name],
        })),
        i,
      ),
    ),
  }));
  const holds = (x) => !!x.vocabItemId || Object.keys(x.fields).length > 0;
  const contentful =
    holds(word) ||
    morphemes.length > 1 ||
    morphemes.some((m) => holds(m) || m.morphType != null || (m.form != null && m.form !== form));
  return contentful ? { word, morphemes } : null;
}
