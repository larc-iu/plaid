// Runs a search pattern (src/search) for the Search tab: its counts, the
// sentences its hits are in, its rows as a spreadsheet, or its `count by`
// table.
//
// The query language answers ids and values, not text, so a hit's sentence
// comes from its document. MAX_DOCS documents are read, the ones with most
// hits, and the rest are counted.

import { IgtDocument, loadProjectVocabularies, rebaseVocabLinks } from '@/domain/IgtDocument';
import { readLayerIds } from '@/domain/documentReads';
import { readVocabulary } from '@/domain/vocabCache';
import { buildItemNumbers, itemLabel } from '@/domain/vocabDictionary';
import {
  compileSearch,
  countByKeys,
  countResults,
  findMarks,
  findResults,
  searchTarget,
} from '@/search/index.js';
import { readAll } from '@ui/lib/documentReads.js';
import { CSV_ROW_CAP, hasTranslation, hitsHeader, hitsRows, levelLayers } from './hitsCsv.js';
import { askedOf, matchedIn } from './matchedTokens.js';

const MAX_DOCS = 12;
const MAX_ROWS = 200;
/** The most hits of one document that are shown. */
const MAX_DOC_HITS = 500;
/** How long found hits wait for the marks on them, in ms. */
const MARKS_WAIT = 1500;

const LEVEL = { s: 'sentence', w: 'word', m: 'morpheme' };

/** The level a plan's hits are at, or null when they are of two units, whose
 * rows no one table holds. */
const planLevel = (plan) => (plan.units.length === 1 ? LEVEL[plan.units[0]] : null);

/** The plan for a pattern in this project. Throws a SearchPatternError. */
const planFor = async (client, project, layerInfo, pattern) =>
  compileSearch(pattern, searchTarget(project, layerInfo), {
    limits: await client.server.limits(),
  });

// ---- the hits in their sentences -------------------------------------------

/**
 * A row for each sentence of a document that holds a hit: the sentence as it
 * is derived, and matchedIn()'s of it. `asked` is askedOf()'s. Sentences are
 * taken until they hold MAX_DOC_HITS tokens the results name.
 */
function hitRows(doc, plan, asked) {
  let taken = 0;
  return (doc.sentences || []).flatMap((sentence, sentenceIndex) => {
    if (taken >= MAX_DOC_HITS) return [];
    const matched = matchedIn(sentence, asked, plan);
    if (!matched.size) return [];
    taken += [...matched.values()].filter((m) => m.hit).length;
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
        // Where the first hit is, for the editor to put the caret.
        hitBegin: first?.begin ?? null,
      },
    ];
  });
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
 * plan's. Where the marks on the hits take longer than the hits, the answer
 * has `marked` too, a promise of `groups` with them. */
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
  // Hits with no marks on them are still hits.
  const marking = findMarks(client, plan, ids).catch((err) => {
    console.error('Reading the matched words failed:', err);
    return null;
  });
  const [found, docs] = await Promise.all([
    ids.length ? findResults(client, plan, ids) : { byDoc: new Map() },
    Promise.all(ids.map(open)),
  ]);
  const groupsWith = (marks) =>
    docs.map((doc, i) => {
      const [docId, docHits] = toLoad[i];
      const results = found.byDoc.get(docId);
      return {
        docId,
        docName: doc.document?.name || '(untitled)',
        docHits,
        capped: new Set(results.flat()).size > MAX_DOC_HITS || results.length < docHits,
        rows: hitRows(doc, plan, askedOf(plan, results, marks)),
      };
    });
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(resolve, MARKS_WAIT, 'late');
  });
  const marks = await Promise.race([marking, late]);
  clearTimeout(timer);
  return {
    ...counted(counts),
    mode: 'hits',
    elements: plan.elements,
    groups: groupsWith(marks === 'late' ? null : marks),
    ...(marks === 'late' && { marked: marking.then(groupsWith) }),
    remainingHits: counts.total - toLoad.reduce((n, [, k]) => n + k, 0),
    remainingDocs: counts.byDoc.length - toLoad.length,
  };
}

const counted = ({ total, sentences, byDoc }) => ({
  totalHits: total,
  totalSentences: sentences,
  totalDocs: byDoc.length,
});

// ---- count by --------------------------------------------------------------

// An entry goes by its form and dotted number, since a headword and each
// sense under it share a form. Two vocabularies with an entry of one name are
// told apart by theirs. A map from an entry's id to { name, form }.
async function entryNames(client, project) {
  const named = [];
  const vocabsOf = new Map();
  await Promise.all(
    (project.vocabs || []).map(async ({ id }) => {
      const layer = await readVocabulary(client, id);
      const numbers = buildItemNumbers(layer.items || []);
      for (const item of layer.items || []) {
        const name = itemLabel(item, numbers);
        named.push([String(item.id), name, layer.name ?? '', item.form]);
        vocabsOf.set(name, (vocabsOf.get(name) ?? new Set()).add(id));
      }
    }),
  );
  return new Map(
    named.map(([id, name, vocab, form]) => [
      id,
      { name: vocabsOf.get(name).size > 1 ? `${name} (${vocab})` : name, form },
    ]),
  );
}

/** The `count by` table of a plan, most first: { mode: 'values', keys,
 * rows: [{ id, values, wanted, count }], allRows, totalValues, totalHits }.
 * `wanted` is each value as a pattern asks for it, an entry by its form.
 * `rows` is what is shown and `allRows` every row, for the download. */
async function runValues(client, project, plan) {
  const { keys, rows } = await countByKeys(client, plan);
  const names = keys.some((k) => k.kind === 'entry') ? await entryNames(client, project) : null;
  const shown = rows.map(({ values, count }) => ({
    id: JSON.stringify(values),
    values: values.map((v, i) =>
      keys[i].kind === 'doc' ? v.name : keys[i].kind === 'entry' ? (names.get(v)?.name ?? v) : v,
    ),
    wanted: values.map((v, i) =>
      keys[i].kind === 'doc' ? v.name : keys[i].kind === 'entry' ? (names.get(v)?.form ?? '') : v,
    ),
    count,
  }));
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
  const plan = await planFor(client, project, layerInfo, pattern);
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
  const plan = await planFor(client, project, layerInfo, pattern);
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
