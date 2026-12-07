// Orchestration for the project Search tab. Runs the query-language queries
// from searchQueries.js, loads the hit documents, and locates each hit inside
// the derived sentences (reusing the IgtDocument derive machinery) so the UI
// can render sentence-context results with highlights.
//
// The QL cannot project scalar fields in `find`, so sentence context comes
// from fetching the hit documents — capped at MAX_DOCS, with honest "N more
// hits in M more documents" accounting from the grouped-by-doc counts.

import { cpSlice } from '@larc-iu/plaid-client';
import { morphemeGlossReading } from '@/domain/tagsets';
import { translationFieldOf, translationFieldsOf } from '@/domain/sentenceRole';
import { IgtDocument, loadProjectVocabularies, rebaseVocabLinks } from '@/domain/IgtDocument';
import { buildMatchSpec, hitsQueries, hitsByDocQueries, freqQueries } from './searchQueries.js';
import { buildItemNumbers, itemLabel } from '@/domain/vocabDictionary';
import { readVocabulary } from '@/domain/vocabCache';
import { readLayerIds } from '@/domain/documentReads';
import { readAll } from '@ui/lib/documentReads.js';
import { t } from '@ui/lib/i18n.js';
import {
  CSV_ROW_CAP,
  hasTranslation,
  hitLevel,
  hitsHeader,
  hitsRows,
  levelLayers,
} from './hitsCsv.js';

const MAX_DOCS = 12;
const MAX_FREQ_ROWS = 200;

const morphFormOf = (m) => {
  const meta = m?.metadata;
  if (meta && Object.prototype.hasOwnProperty.call(meta, 'form')) return meta.form ?? '';
  return m?.content ?? '';
};

/**
 * How the Analyze grid reads `morph`'s `field` cell under a tagset
 * (morphemeGlossReading): its morph type and form, with the glosses of the
 * word `token`'s other morphemes beside it. For readingTagset.
 */
export const morphemeCellReading = (token, morph, field) => {
  const siblings = token?.morphemes || [];
  return morphemeGlossReading(
    siblings.map((m) => ({
      morphType: m.morphType,
      form: morphFormOf(m),
      gloss: m.annotations?.[field]?.value ?? '',
    })),
    siblings.indexOf(morph),
  );
};

async function runAll(client, queries) {
  return Promise.all(queries.map((q) => client.query(q)));
}

// ---- hits mode -------------------------------------------------------------

// Locate hit entity ids inside one derived document. Returns sentence-grouped
// rows: { sentenceId, sentenceIndex, marks: [{begin,end}], notes: [parts] }.
// A note is parts as plaid-ui's labelParts gives them (a string drawn as it
// is, { isolate } in a <bdi>), so a value reads in its own direction and its
// copied text is the value itself (H2-8-1, REV-G4-R2-1). NoteLine.jsx draws
// them.
export function locateHits(doc, domain, hitIds) {
  const bySentence = new Map();
  const sentences = doc.sentences || [];
  const row = (s, idx) => {
    let r = bySentence.get(s.id);
    if (!r) {
      r = { sentenceId: s.id, sentenceIndex: idx, sentence: s, marks: [], notes: [], tokenIds: [] };
      bySentence.set(s.id, r);
    }
    return r;
  };
  // `hit` is the token (word or morpheme) that matched, recorded so a row can
  // name what it found; the mark always covers the word.
  const mark = (r, token, hit = token) => {
    if (!r.marks.some((m) => m.begin === token.begin && m.end === token.end)) {
      r.marks.push({ begin: token.begin, end: token.end });
    }
    if (hit?.id && !r.tokenIds.includes(hit.id)) r.tokenIds.push(hit.id);
  };

  const sentenceScope = domain.kind === 'span' && domain.scope === 'sentence';
  sentences.forEach((s, idx) => {
    if (sentenceScope) {
      const span = s.annotations?.[domain.field];
      if (span?.id && hitIds.has(span.id)) {
        const r = row(s, idx);
        r.notes.push([`${domain.field}: `, { isolate: [String(span.value ?? '')] }]);
      }
      return;
    }
    for (const tok of s.tokens || []) {
      if ((domain.kind === 'token' || domain.kind === 'lexicon') && hitIds.has(tok.id)) {
        mark(row(s, idx), tok);
      }
      if (domain.kind === 'span' && domain.scope === 'word') {
        const span = tok.annotations?.[domain.field];
        if (span?.id && hitIds.has(span.id)) {
          const r = row(s, idx);
          mark(r, tok);
          r.notes.push([`${domain.field}: `, { isolate: [String(span.value ?? '')] }]);
        }
      }
      for (const m of tok.morphemes || []) {
        if ((domain.kind === 'morpheme' || domain.kind === 'lexicon') && hitIds.has(m.id)) {
          const r = row(s, idx);
          mark(r, tok, m);
          if (domain.kind === 'morpheme')
            r.notes.push([`${t('morpheme:')} `, { isolate: [morphFormOf(m)] }]);
        }
        if (domain.kind === 'span' && domain.scope === 'morpheme') {
          const span = m.annotations?.[domain.field];
          if (span?.id && hitIds.has(span.id)) {
            const r = row(s, idx);
            mark(r, tok);
            r.notes.push([
              { isolate: [morphFormOf(m)] },
              ` · ${domain.field}: `,
              { isolate: [String(span.value ?? '')] },
            ]);
          }
        }
      }
    }
  });
  return [...bySentence.values()];
}

/**
 * The hit ids in one derived document that `keep` accepts. `keep` is asked
 * about each hit where it sits: { sentence, token, morpheme, span }, a span
 * hit with its span, a word's or a morpheme's with the token it is on.
 */
function keptHits(doc, domain, hitIds, keep) {
  const kept = new Set();
  const ask = (id, site) => {
    if (id && hitIds.has(id) && keep(site)) kept.add(id);
  };
  const spanScope = domain.kind === 'span' ? domain.scope : null;
  for (const sentence of doc.sentences || []) {
    if (spanScope === 'sentence') {
      const span = sentence.annotations?.[domain.field];
      ask(span?.id, { sentence, span });
      continue;
    }
    for (const token of sentence.tokens || []) {
      if (domain.kind === 'token' || domain.kind === 'lexicon') ask(token.id, { sentence, token });
      if (spanScope === 'word') {
        const span = token.annotations?.[domain.field];
        ask(span?.id, { sentence, token, span });
      }
      for (const morpheme of token.morphemes || []) {
        if (domain.kind === 'morpheme' || domain.kind === 'lexicon')
          ask(morpheme.id, { sentence, token, morpheme });
        if (spanScope === 'morpheme') {
          const span = morpheme.annotations?.[domain.field];
          ask(span?.id, { sentence, token, morpheme, span });
        }
      }
    }
  }
  return kept;
}

// Build sentence-context rows for one derived document: slice the sentence text
// (code points), rebase the hit marks to be sentence-relative, and pull the
// translation from the field whose role is translation (none without one).
// Shared by project search + the vocab concordance.
// Sentence fields come from the doc's OWN layerInfo, so this works for documents
// from any project (the vocab concordance spans projects).
export function buildContextRows(doc, domain, hitIds) {
  const translationFields = translationFieldsOf(doc.layerInfo.spanLayers?.sentence);
  return locateHits(doc, domain, hitIds)
    .map((r) => {
      const s = r.sentence;
      const base = s.begin;
      const text = cpSlice(doc.body || '', s.begin, s.end);
      const field = translationFieldOf(translationFields, s.annotations);
      const translation = (field && s.annotations[field].value) || '';
      return {
        sentenceId: r.sentenceId,
        sentenceIndex: r.sentenceIndex,
        text,
        marks: r.marks
          .map((m) => ({ begin: m.begin - base, end: m.end - base }))
          .sort((a, b) => a.begin - b.begin),
        // Absolute offset of the first hit, for the editor to focus that word.
        hitBegin: r.marks.length ? Math.min(...r.marks.map((m) => m.begin)) : null,
        notes: r.notes,
        translation,
        // The matched tokens (word or morpheme ids), for a row to act on.
        tokenIds: r.tokenIds,
      };
    })
    .sort((a, b) => a.sentenceIndex - b.sentenceIndex);
}

// The layers a hit's context row reads (SCL2-2): the text, its sentences and
// words, the morphemes when a hit can be one, every sentence field (a row
// shows the translation) and the field searched. The other fields are most
// of a document, and a common term's hits are in the biggest ones. With
// `keep`, all that igt reads: `keep` may look at any field where a hit sits.
// Null when the project has no baseline text: the whole document.
export function contextLayers(project, layerInfo, domain, keep = null) {
  if (keep) return readLayerIds(project);
  const spanField = domain.kind === 'span' ? [domain.layerId] : [];
  const sentenceFields = (layerInfo?.spanLayers?.sentence || []).map((sl) => sl.id);
  const ids = readLayerIds(project, { spans: [...sentenceFields, ...spanField] });
  const onMorphemes =
    domain.kind === 'morpheme' ||
    domain.kind === 'lexicon' ||
    (domain.kind === 'span' && domain.scope === 'morpheme');
  const morphemes = layerInfo?.morphemeTokenLayer?.id;
  return ids && !onMorphemes && morphemes ? ids.filter((id) => id !== morphemes) : ids;
}

/**
 * `keep`, when given, narrows the hits to the ones it accepts where they sit
 * (keptHits). A group's `docHits` is then the hits it lists, a document left
 * with none is dropped, and `remainingHits` is null: the documents not loaded
 * hold the value, but how many of their hits `keep` accepts is not known.
 */
export async function runHitsSearch(
  client,
  project,
  layerInfo,
  domain,
  queryText,
  matchType,
  { keep = null } = {},
) {
  const spec = buildMatchSpec(queryText, matchType);
  // The counts first: they say which documents are worth loading, and they are
  // grouped aggregates, so they are exact where the id list is capped.
  const docResults = await runAll(client, hitsByDocQueries(domain, spec));

  const docCounts = new Map();
  for (const r of docResults) {
    for (const [docId, n] of r?.results || [])
      docCounts.set(String(docId), (docCounts.get(String(docId)) || 0) + n);
  }
  const truncated = docResults.some((r) => r?.truncated);
  const totalHits = [...docCounts.values()].reduce((a, b) => a + b, 0);
  const docsByCount = [...docCounts.entries()].sort((a, b) => b[1] - a[1]);
  const toLoad = docsByCount.slice(0, MAX_DOCS);

  // The lexicon once, shared by every document: a link's entry (its type,
  // for one) is resolved through the vocabulary's items.
  const { vocabularies } = await loadProjectVocabularies(client, project);
  // A document and its own hit ids together: the ids are asked for per
  // document so one document's hits cannot be crowded out of the answer by
  // another's (see hitsQueries).
  const layers = contextLayers(project, layerInfo, domain, keep);
  const loaded = await Promise.all(
    toLoad.map(async ([docId]) => {
      const [raw, idResults] = await Promise.all([
        client.documents.get(docId, true, undefined, layers ?? undefined),
        runAll(client, hitsQueries(domain, spec, docId)),
      ]);
      const found = new Set();
      for (const r of idResults) for (const rowv of r?.results || []) found.add(String(rowv[0]));
      const doc = new IgtDocument({
        raw,
        project,
        vocabularies: rebaseVocabLinks(vocabularies),
        client,
        projectId: project.id,
      });
      const hitIds = keep ? keptHits(doc, domain, found, keep) : found;
      return { doc, hitIds, capped: idResults.some((r) => r?.truncated) };
    }),
  );

  const groups = loaded
    .map(({ doc, hitIds, capped }, i) => ({
      docId: toLoad[i][0],
      docName: doc.document?.name || '(untitled)',
      docHits: keep ? hitIds.size : toLoad[i][1],
      // More hits in this one document than a single query returns, so its rows
      // stop short of its count. The group says so rather than the count lying.
      capped,
      rows: buildContextRows(doc, domain, hitIds),
    }))
    // A document with nothing left to list goes, unless its hits were capped:
    // the ones past the cap may be the ones that fail.
    .filter((g) => !keep || g.docHits > 0 || g.capped);

  const loadedHits = toLoad.reduce((a, [, n]) => a + n, 0);
  return {
    mode: 'hits',
    totalHits,
    totalDocs: docCounts.size,
    groups,
    remainingHits: keep ? null : totalHits - loadedHits,
    remainingDocs: docCounts.size - toLoad.length,
    truncated,
  };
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
 * Every hit of a search as a spreadsheet's rows: { header, rows }, rows in
 * hitsHeader's order (hitsCsv.js). Unlike the Hits view, every document with
 * a hit is read (four at a time, `onProgress(done, total)`), with all its hit
 * ids. More than CSV_ROW_CAP hits by the exact grouped counts throws
 * TooManyHitsError before any document is read. `linkOf(docId, sentenceId)`
 * is the absolute address of a sentence in Analyze.
 */
export async function runHitsDownload(
  client,
  project,
  layerInfo,
  domain,
  queryText,
  matchType,
  { onProgress, linkOf },
) {
  const level = hitLevel(domain);
  if (!level) throw new Error(`No download for ${domain?.kind}`);
  const spec = buildMatchSpec(queryText, matchType);
  const counts = new Map();
  for (const r of await runAll(client, hitsByDocQueries(domain, spec))) {
    for (const [docId, n] of r?.results || [])
      counts.set(String(docId), (counts.get(String(docId)) || 0) + n);
  }
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  if (total > CSV_ROW_CAP) throw new TooManyHitsError(total);
  const docIds = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);

  // The text, sentences, words, the morphemes for a morpheme's hits, the
  // fields at the hit's level and the sentence fields (the translation).
  const spans = [
    ...levelLayers(layerInfo, level).map((l) => l.id),
    ...levelLayers(layerInfo, 'sentence').map((l) => l.id),
  ];
  const all = readLayerIds(project, { spans });
  const morphemes = layerInfo?.morphemeTokenLayer?.id;
  const layers = all && level !== 'morpheme' ? all.filter((id) => id !== morphemes) : all;
  const translation = level !== 'sentence' && hasTranslation(layerInfo);
  const perDoc = await readAll(
    docIds,
    async (docId) => {
      const [raw, idResults] = await Promise.all([
        client.documents.get(docId, true, undefined, layers ?? undefined),
        runAll(client, hitsQueries(domain, spec, docId, { limit: CSV_ROW_CAP })),
      ]);
      const hitIds = new Set();
      for (const r of idResults) for (const row of r?.results || []) hitIds.add(String(row[0]));
      const doc = new IgtDocument({
        raw,
        project,
        vocabularies: {},
        client,
        projectId: project.id,
      });
      return hitsRows(doc, domain, hitIds, { layerInfo, translation, linkOf });
    },
    { onProgress },
  );
  return { header: hitsHeader(layerInfo, level, translation), rows: perDoc.flat() };
}

// ---- frequencies mode ------------------------------------------------------

export async function runFreqSearch(client, domain, queryText, matchType) {
  const spec = buildMatchSpec(queryText, matchType);
  const results = await runAll(client, freqQueries(domain, spec, { formless: true }));

  const counts = new Map();
  for (const r of results) {
    for (const [value, n] of r?.results || []) {
      const k = value == null ? '' : String(value);
      counts.set(k, (counts.get(k) || 0) + n);
    }
  }

  // Lexicon rows are item ids. They read as the name the entry goes by
  // everywhere else, form and dotted number, because a headword and every
  // sense under it share a form: summing by the bare form would pile a
  // headword and its senses into one row with nothing to tell them apart.
  let display = counts;
  if (domain.kind === 'lexicon') {
    const nameById = new Map();
    const vocabOfName = new Map(); // name -> the vocabularies that have an entry so named
    await Promise.all(
      domain.vocabIds.map(async (vid) => {
        const layer = await readVocabulary(client, vid);
        const numbers = buildItemNumbers(layer.items || []);
        for (const it of layer.items || []) {
          const name = itemLabel(it, numbers);
          nameById.set(String(it.id), { name, vocab: layer.name ?? '' });
          if (!vocabOfName.has(name)) vocabOfName.set(name, new Set());
          vocabOfName.get(name).add(vid);
        }
      }),
    );
    display = new Map();
    for (const [id, n] of counts) {
      const named = nameById.get(id);
      // Two vocabularies holding an entry of one name are two rows, each
      // saying which lexicon it counts.
      const name = !named
        ? id
        : vocabOfName.get(named.name)?.size > 1
          ? `${named.name} (${named.vocab})`
          : named.name;
      display.set(name, (display.get(name) || 0) + n);
    }
  }

  const rows = [...display.entries()]
    .filter(([v]) => v !== '')
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return {
    mode: 'freq',
    totalValues: rows.length,
    totalHits: rows.reduce((a, [, n]) => a + n, 0),
    rows: rows.slice(0, MAX_FREQ_ROWS),
    // Every row, for the download.
    allRows: rows,
  };
}
