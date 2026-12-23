// Runs a search pattern (src/search) for the Search tab: its counts, the
// sentences its hits are in, its rows as a spreadsheet, or its `count by`
// table.
//
// The query language answers ids and values, not text, so a hit's sentence
// comes from its document. MAX_DOCS documents are read, the ones with most
// hits, and the rest are counted.

import { IgtDocument, loadProjectVocabularies, rebaseVocabLinks } from '@/domain/IgtDocument';
import { readLayerIds } from '@/domain/documentReads';
import { countByKeys, countResults, findResults } from '@/search/index.js';
import { readAll } from '@ui/lib/documentReads.js';
import { t } from '@ui/lib/i18n.js';
import { compilePattern } from './compilePattern.js';
import { readEntryNames } from './entryNames.js';
import { CSV_ROW_CAP, hasTranslation, hitsHeader, hitsRows, levelLayers } from './hitsCsv.js';
import { matchesOf } from './matchedTokens.js';

const MAX_DOCS = 12;
const MAX_ROWS = 200;
/** The most hits of one document that are shown. */
const MAX_DOC_HITS = 500;

const LEVEL = { s: 'sentence', w: 'word', m: 'morpheme' };

/** The level a plan's hits are at, or null when they are of two units, whose
 * rows no one table holds. */
const planLevel = (plan) => (plan.units.length === 1 ? LEVEL[plan.units[0]] : null);

// ---- the hits in their sentences -------------------------------------------

/**
 * A row for each sentence of a document that holds one of the `results` found
 * in it: the sentence as it is derived, and what the pattern matched there
 * (matchesOf). Sentences are taken until they hold MAX_DOC_HITS tokens the
 * results name, and `taken` is how many they do. A search that asked about
 * entries shows them (`lexicons`).
 */
function hitRows(doc, plan, results) {
  const matchesIn = matchesOf(plan, doc, results);
  let taken = 0;
  const rows = (doc.sentences || []).flatMap((sentence, sentenceIndex) => {
    const found = taken < MAX_DOC_HITS && matchesIn(sentence);
    if (!found) return [];
    taken += found.hits;
    const { matched } = found;
    const first = sentence.tokens.find(
      (w) => matched.has(w.id) || w.morphemes.some((m) => matched.has(m.id)),
    );
    return [
      {
        sentenceId: sentence.id,
        sentenceIndex,
        sentence,
        matched,
        dir: doc.textDirection,
        lexicons: plan.entries ? doc.vocabularies : null,
        // Where the first marked word is, for the editor to put the caret.
        hitBegin: first?.begin ?? null,
      },
    ];
  });
  return { rows, taken };
}

// The layers a spreadsheet's rows read: the text, its sentences and words, the
// morphemes when a hit is one, and the span layers given.
const layersFor = (project, layerInfo, plan, spans) => {
  const ids = readLayerIds(project, { spans });
  const morphemes = layerInfo?.morphemeTokenLayer?.id;
  return ids && !plan.units.includes('m') && morphemes ? ids.filter((id) => id !== morphemes) : ids;
};
const openDocument = async (client, project, docId, layers, vocabularies = {}) =>
  new IgtDocument({
    raw: await client.documents.get(docId, true, undefined, layers ?? undefined),
    project,
    vocabularies,
    client,
    projectId: project.id,
  });

/** The hits of a plan, for the list:
 *
 *   { mode: 'hits', totalHits, totalSentences, totalDocs,
 *     groups: [{ docId, docName, docHits, capped, rows }],
 *     remainingHits, remainingDocs, elements }
 *
 * `capped` is a document with more hits than its rows show, and `elements` the
 * plan's. */
async function runHits(client, project, plan, counts) {
  const toLoad = counts.byDoc.slice(0, MAX_DOCS);
  const ids = toLoad.map(([id]) => id);
  const layers = readLayerIds(project);
  // A linked morpheme's type, which its joint is drawn by, is its entry's.
  const lexicons = ids.length ? loadProjectVocabularies(client, project) : null;
  const open = async (id) => {
    const { vocabularies } = await lexicons;
    return openDocument(client, project, id, layers, rebaseVocabLinks(vocabularies));
  };
  const [found, docs] = await Promise.all([
    ids.length ? findResults(client, plan, ids) : { byDoc: new Map() },
    Promise.all(ids.map(open)),
  ]);
  const groups = docs.map((doc, i) => {
    const [docId, docHits] = toLoad[i];
    const results = found.byDoc.get(docId);
    const { rows, taken } = hitRows(doc, plan, results);
    const tokens = new Set(results.flat()).size;
    return {
      docId,
      docName: doc.document?.name || '(untitled)',
      docHits,
      capped: (taken >= MAX_DOC_HITS && taken < tokens) || results.length < docHits,
      rows,
    };
  });
  return {
    ...counted(counts),
    mode: 'hits',
    elements: plan.elements,
    groups,
    remainingHits: counts.total - toLoad.reduce((n, [, k]) => n + k, 0),
    remainingDocs: counts.byDoc.length - toLoad.length,
  };
}

const counted = ({ total, sentences, byDoc }) => ({
  totalHits: total,
  totalSentences: sentences,
  totalDocs: byDoc.length,
});

/** A count refused since the server answers with a part of it alone. */
export class TooManyToCountError extends Error {
  constructor() {
    super(t('Too many matches to count. Narrow the search.'));
    this.name = 'TooManyToCountError';
  }
}

// ---- count by --------------------------------------------------------------

/** The `count by` table of a plan, most first: { mode: 'values', keys,
 * rows: [{ id, values, entries, wanted, count }], allRows, totalValues,
 * totalHits }. `values` are texts, `entries` the entry each is or null
 * (readEntryNames), and `wanted` each value as refinePattern takes it.
 * `rows` is what is shown and `allRows` every row, for the download. Counts of
 * only a part of the matches are too low, so they throw TooManyToCountError. */
async function runValues(client, project, plan) {
  const { keys, rows, truncated } = await countByKeys(client, plan);
  if (truncated) throw new TooManyToCountError();
  const names = keys.some((k) => k.kind === 'entry') ? await readEntryNames(client, project) : null;
  const shown = rows.map(({ values, count }) => {
    const entries = values.map((v, i) =>
      keys[i].kind === 'entry' ? (names.get(v) ?? null) : null,
    );
    return {
      id: JSON.stringify(values),
      values: values.map((v, i) =>
        keys[i].kind === 'doc'
          ? v.name
          : keys[i].kind === 'entry'
            ? (entries[i]?.name ?? t('Unknown entry'))
            : v,
      ),
      entries,
      wanted: values.map((v, i) =>
        keys[i].kind === 'doc'
          ? v.name
          : keys[i].kind === 'entry'
            ? entries[i]?.form && entries[i]
            : v,
      ),
      count,
    };
  });
  const text = (r) => r.values.join('\u0000');
  shown.sort((a, b) => b.count - a.count || (text(a) < text(b) ? -1 : 1));
  return {
    mode: 'values',
    keys,
    rows: shown.slice(0, MAX_ROWS),
    allRows: shown,
    totalValues: shown.length,
    totalHits: shown.reduce((n, r) => n + r.count, 0),
  };
}

// ---- the search ------------------------------------------------------------

/** Run a pattern. Answers { pattern, level, mode, ... }, by its output: 'hits'
 * (runHits), 'count' (the totals alone) or 'values' (runValues). */
export async function runPattern(client, project, layerInfo, pattern) {
  const plan = await compilePattern(client, project, layerInfo, pattern);
  const about = { pattern, level: planLevel(plan) };
  if (plan.kind === 'values') return { ...about, ...(await runValues(client, project, plan)) };
  const counts = await countResults(client, plan);
  if (plan.kind === 'count') return { ...about, ...counted(counts), mode: 'count' };
  return { ...about, ...(await runHits(client, project, plan, counts)) };
}

// ---- hits as a spreadsheet -------------------------------------------------

/** A download refused for having more hits than a file takes. */
export class TooManyHitsError extends Error {
  constructor(n) {
    super(`${n} hits`);
    this.name = 'TooManyHitsError';
  }
}

/**
 * Every token a pattern matches as a spreadsheet's rows: { header, rows }, in
 * hitsHeader's order (hitsCsv.js), each once. Unlike the list, every document
 * with a hit is read (four at a time, `onProgress(done, total)`). More than
 * CSV_ROW_CAP throws TooManyHitsError before any document is read.
 * `linkOf(docId, sentenceId)` is a sentence's absolute address in Analyze.
 */
export async function downloadPattern(client, project, layerInfo, pattern, { onProgress, linkOf }) {
  const plan = await compilePattern(client, project, layerInfo, pattern);
  const level = planLevel(plan);
  if (!level) throw new Error('No download for hits of two units');
  const { total, byDoc } = await countResults(client, plan);
  if (total > CSV_ROW_CAP) throw new TooManyHitsError(total);
  const docIds = byDoc.map(([id]) => id);
  const found = docIds.length ? await findResults(client, plan, docIds) : null;
  const spans = [...levelLayers(layerInfo, level), ...levelLayers(layerInfo, 'sentence')];
  const layers = layersFor(project, layerInfo, plan, [...new Set(spans.map((l) => l.id))]);
  const translation = level !== 'sentence' && hasTranslation(layerInfo);
  const perDoc = await readAll(
    docIds,
    async (docId) => {
      const doc = await openDocument(client, project, docId, layers);
      const hitIds = new Set(found.byDoc.get(docId).flat());
      const units = { kind: 'units', scope: level };
      return hitsRows(doc, units, hitIds, { layerInfo, translation, linkOf });
    },
    { onProgress },
  );
  return { header: hitsHeader(layerInfo, level, translation), rows: perDoc.flat() };
}
