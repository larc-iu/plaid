// Every occurrence of a value for the Validation tab, in its sentence: runs the
// queries of searchQueries.js, loads the hit documents, and locates each hit
// inside the derived sentences (reusing the IgtDocument derive machinery).
// The Search tab runs patterns (patternRunner.js).
//
// The QL cannot project scalar fields in `find`, so sentence context comes
// from fetching the hit documents — capped at MAX_DOCS, with honest "N more
// hits in M more documents" accounting from the grouped-by-doc counts.

import { morphemeGlossReading } from '@/domain/tagsets';
import { IgtDocument, loadProjectVocabularies, rebaseVocabLinks } from '@/domain/IgtDocument';
import { buildMatchSpec, hitsQueries, hitsByDocQueries } from './searchQueries.js';
import { readLayerIds } from '@/domain/documentReads';
import { buildContextRows, locateHits } from '@/view/contextRows.js';
import { isMessage, tm } from '@ui/lib/i18n.js';

const MAX_DOCS = 12;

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

// locateHits and buildContextRows live with the view (view/contextRows.js).
// plaid-dict reads locateHits from here.
export { buildContextRows, locateHits };

// A row's notes with each part the view made a message (contextRows.js)
// in the app's language.
const shownRows = (rows) =>
  rows.map((r) => ({
    ...r,
    notes: r.notes.map((parts) => parts.map((p) => (isMessage(p) ? tm(p) : p))),
  }));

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
      if (domain.kind === 'token') ask(token.id, { sentence, token });
      if (spanScope === 'word') {
        const span = token.annotations?.[domain.field];
        ask(span?.id, { sentence, token, span });
      }
      for (const morpheme of token.morphemes || []) {
        if (domain.kind === 'morpheme') ask(morpheme.id, { sentence, token, morpheme });
        if (spanScope === 'morpheme') {
          const span = morpheme.annotations?.[domain.field];
          ask(span?.id, { sentence, token, morpheme, span });
        }
      }
    }
  }
  return kept;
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
    domain.kind === 'morpheme' || (domain.kind === 'span' && domain.scope === 'morpheme');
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
      rows: shownRows(buildContextRows(doc, domain, hitIds)),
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
