// How much of a field is filled in, per document: the numbers behind the
// columns a maintainer switches on with "In document list" beside a field
// (Settings > Annotation). One rule for every field, by its scope alone.
//
// The total is the cells Analyze draws for the field: one a sentence, one a
// word the ignored-tokens rule keeps, or one a morpheme of such a word. A word
// nobody has segmented is drawn as one morpheme and stores none
// (virtualMorpheme.js), so it counts one. A morpheme in several pieces is one
// token, and counts one.
//
// A cell is filled when it holds a value that is not blank and no machine's
// unconfirmed one (`isMachine`, the mark Analyze draws).
import { PROV_STATE_KEYS, isMachine } from '@larc-iu/plaid-client';
import { readIgnoredTokens, readInList, readScope, wordValueSpec } from './igtConfig.js';
import { getIgtLayerInfo } from './layerInfo.js';

// Matches every surface: a layer no token of which is ignored.
const ANY = { regex: '' };

/**
 * The fields the project shows in its document list, `[{id, name, scope}]`:
 * the word fields, then the morpheme and the sentence ones, as Settings and
 * the grid order them. `scope` is as the field's layer records it.
 */
export const listedFields = (project) => {
  const { word, morpheme, sentence } = getIgtLayerInfo(project).spanLayers;
  return [...word, ...morpheme, ...sentence]
    .filter((layer) => readInList(layer.config))
    .map((layer) => ({ id: layer.id, name: layer.name, scope: readScope(layer.config) }));
};

// The rows `[layer, document, n]` of a token count, as document -> n.
const byDocument = (res) => new Map((res?.results || []).map(([, doc, n]) => [doc, n]));

/**
 * `{documentId: [{filled, total}, ...]}` for `fields` (`listedFields`), in
 * their order. A document without text is absent. Reads whole layers, so the
 * number of requests does not grow with the fields or the documents.
 */
export const fieldProgress = async (client, project, fields) => {
  const info = getIgtLayerInfo(project);
  const words = info.primaryTokenLayer;
  const ignores = wordValueSpec(readIgnoredTokens(words?.config));
  const spec = ignores ?? ANY;
  const count = async (layer, value, options) =>
    byDocument(await client.tokenLayers.countMatching([layer.id], value, options));
  const on = (scope) => fields.filter((f) => f.scope === scope).map((f) => f.id);
  const inWords = [...on('Word'), ...on('Morpheme')];
  const inSentences = on('Sentence');
  const none = new Map();
  const filledIn = (ids, value) =>
    client.spanLayers.countFilled(ids, {
      metadataKeys: PROV_STATE_KEYS,
      ...(value ? { value } : {}),
    });

  const morphemes = on('Morpheme').length ? info.morphemeTokenLayer : null;
  const [sentenceCount, wordCount, morphemeCount, segmentedWords, ...answers] = await Promise.all([
    inSentences.length ? count(info.sentenceTokenLayer, ANY) : none,
    inWords.length ? count(words, spec) : none,
    // A morpheme has its word's extent, so its surface is the word's and the
    // rule that ignores the word leaves it out too.
    morphemes ? count(morphemes, spec) : none,
    morphemes ? count(morphemes, spec, { distinctExtents: true }) : none,
    ...(inWords.length ? [filledIn(inWords, ignores)] : []),
    ...(inSentences.length ? [filledIn(inSentences)] : []),
  ]);

  const totals = {
    Sentence: (doc) => sentenceCount.get(doc) ?? 0,
    Word: (doc) => wordCount.get(doc) ?? 0,
    Morpheme: (doc) =>
      (morphemeCount.get(doc) ?? 0) + (wordCount.get(doc) ?? 0) - (segmentedWords.get(doc) ?? 0),
  };
  const filled = new Map(fields.map((f) => [f.id, new Map()]));
  for (const row of answers.flatMap((a) => a?.results || [])) {
    const [layer, doc] = row;
    const n = row.at(-1);
    const metadata = Object.fromEntries(PROV_STATE_KEYS.map((key, i) => [key, row[2 + i]]));
    if (isMachine(metadata)) continue;
    const of = filled.get(layer);
    of.set(doc, (of.get(doc) ?? 0) + n);
  }
  const out = {};
  for (const doc of new Set([...sentenceCount.keys(), ...wordCount.keys()])) {
    out[doc] = fields.map((f) => ({
      filled: filled.get(f.id).get(doc) ?? 0,
      total: totals[f.scope](doc),
    }));
  }
  return out;
};
