// Runs a search pattern (src/search) for the Search tab: its counts, the
// sentences its hits are in, its rows as a spreadsheet, or its `count by`
// table.
//
// The query language answers ids and values, not text, so a hit's sentence
// comes from its document. MAX_DOCS documents are read, the ones with most
// hits, and the rest are counted.

import { cpSlice } from '@larc-iu/plaid-client';
import { IgtDocument } from '@/domain/IgtDocument';
import { readLayerIds } from '@/domain/documentReads';
import { translationFieldOf, translationFieldsOf } from '@/domain/sentenceRole.js';
import { morphFormOf } from '@/domain/igtExport.js';
import { readVocabulary } from '@/domain/vocabCache';
import { buildItemNumbers, itemLabel } from '@/domain/vocabDictionary';
import {
  compileSearch,
  countByKeys,
  countResults,
  findResults,
  searchTarget,
} from '@/search/index.js';
import { readAll } from '@ui/lib/documentReads.js';
import { t } from '@ui/lib/i18n.js';
import { CSV_ROW_CAP, hasTranslation, hitsHeader, hitsRows, levelLayers } from './hitsCsv.js';

const MAX_DOCS = 12;
const MAX_ROWS = 200;
/** The most hits of one document that are shown. */
const MAX_DOC_HITS = 500;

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

/** The matched tokens of some results, each once: a map from token id to its
 * place in the pattern. */
const matched = (results) => {
  const places = new Map();
  for (const ids of results) ids.forEach((id, k) => places.has(id) || places.set(id, k));
  return places;
};

const FORM = { form: true, fields: [] };

/**
 * A row for each sentence of a document that holds a hit: its text with the
 * matched words marked, a note for each matched token of what the pattern
 * asked of it, and the translation. `places` is matched()'s, and the first
 * MAX_DOC_HITS tokens in reading order are taken.
 */
function hitRows(doc, plan, places) {
  const translations = translationFieldsOf(doc.layerInfo.spanLayers?.sentence);
  let left = MAX_DOC_HITS;
  const shownFor = (entity, unit) => {
    const place = places.get(entity.id);
    if (place === undefined || left === 0) return null;
    left -= 1;
    return plan.shows[place][unit] ?? FORM;
  };
  // A field's name and its value, the value reading in its own direction.
  const valuesOf = (entity, fields) =>
    fields.flatMap(({ name }) => {
      const span = entity.annotations?.[name];
      return span ? [[`${name}: `, { isolate: [String(span.value ?? '')] }]] : [];
    });
  const joined = (parts) => parts.flatMap((p, i) => (i ? [' · ', ...p] : p));

  return (doc.sentences || []).flatMap((s, sentenceIndex) => {
    const marks = [];
    const notes = [];
    let hit = false;
    const mark = (word) => {
      hit = true;
      if (marks.at(-1)?.begin !== word.begin) marks.push({ begin: word.begin, end: word.end });
    };
    const note = (parts) => parts.length && notes.push(joined(parts));
    const ofSentence = shownFor(s, 's');
    if (ofSentence) {
      hit = true;
      note(valuesOf(s, ofSentence.fields));
    }
    for (const word of s.tokens || []) {
      const ofWord = shownFor(word, 'w');
      if (ofWord) {
        mark(word);
        note(valuesOf(word, ofWord.fields));
      }
      for (const m of word.morphemes || []) {
        const ofMorpheme = shownFor(m, 'm');
        if (!ofMorpheme) continue;
        mark(word);
        const form = { isolate: [morphFormOf(m)] };
        const values = valuesOf(m, ofMorpheme.fields);
        if (values.length) note([[form], ...values]);
        // A morpheme found by its entry alone is marked and says no more.
        else if (ofMorpheme.form || !ofMorpheme.entry) note([[t('morpheme:'), ' ', form]]);
      }
    }
    if (!hit) return [];
    const field = translationFieldOf(translations, s.annotations);
    return [
      {
        sentenceId: s.id,
        sentenceIndex,
        text: cpSlice(doc.body || '', s.begin, s.end),
        marks: marks.map((m) => ({ begin: m.begin - s.begin, end: m.end - s.begin })),
        // Where the first hit is, for the editor to put the caret.
        hitBegin: marks.length ? marks[0].begin : null,
        notes,
        translation: (field && s.annotations[field].value) || '',
      },
    ];
  });
}

// The layers a row reads: the text, its sentences and words, the morphemes
// when a hit is one, and the span layers given.
const layersFor = (project, layerInfo, plan, spans) => {
  const ids = readLayerIds(project, { spans });
  const morphemes = layerInfo?.morphemeTokenLayer?.id;
  return ids && !plan.units.includes('m') && morphemes ? ids.filter((id) => id !== morphemes) : ids;
};
const openDocument = async (client, project, docId, layers) =>
  new IgtDocument({
    raw: await client.documents.get(docId, true, undefined, layers ?? undefined),
    project,
    vocabularies: {},
    client,
    projectId: project.id,
  });

/** The hits of a plan, for the list:
 *
 *   { mode: 'hits', totalHits, totalSentences, totalDocs,
 *     groups: [{ docId, docName, docHits, capped, rows }],
 *     remainingHits, remainingDocs }
 *
 * `capped` is a document with more hits than its rows show. */
async function runHits(client, project, layerInfo, plan, counts) {
  const toLoad = counts.byDoc.slice(0, MAX_DOCS);
  const ids = toLoad.map(([id]) => id);
  const spans = [
    ...levelLayers(layerInfo, 'sentence').map((l) => l.id),
    ...plan.shows.flatMap((byUnit) =>
      Object.values(byUnit).flatMap((shown) => shown.fields.map((f) => f.id)),
    ),
  ];
  const layers = layersFor(project, layerInfo, plan, [...new Set(spans)]);
  const [found, docs] = await Promise.all([
    ids.length ? findResults(client, plan, ids) : { byDoc: new Map() },
    Promise.all(ids.map((id) => openDocument(client, project, id, layers))),
  ]);
  const groups = docs.map((doc, i) => {
    const [docId, docHits] = toLoad[i];
    const places = matched(found.byDoc.get(docId));
    return {
      docId,
      docName: doc.document?.name || '(untitled)',
      docHits,
      capped: places.size > MAX_DOC_HITS || found.byDoc.get(docId).length < docHits,
      rows: hitRows(doc, plan, places),
    };
  });
  return {
    ...counted(counts),
    mode: 'hits',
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
  return { ...about, ...(await runHits(client, project, layerInfo, plan, counts)) };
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
      const hitIds = new Set(matched(found.byDoc.get(docId)).keys());
      const units = { kind: 'units', scope: level };
      return hitsRows(doc, units, hitIds, { layerInfo, translation, linkOf });
    },
    { onProgress },
  );
  return { header: hitsHeader(layerInfo, level, translation), rows: perDoc.flat() };
}
