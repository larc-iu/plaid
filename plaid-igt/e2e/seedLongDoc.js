// A throwaway project with one document of many sentences, for the specs about
// a place in a long text: lines of 3 to 14 words, so no two neighbours stand
// at one height, and a translation on every other one.
import { makeClient, initLayers, resolveLayers } from './fixtureProject.js';

const WORDS = ['kai', 'pele', 'tuna', 'nima', 'sorokulu', 'ba', 'mirata', 'te'];

/**
 * `{client, projectId, documentId, layers, spanLayers, textId, sentences,
 * words, morphemes}`: `sentences` the ids in reading order, `words[i]` and
 * `morphemes[i]` those of sentence `i`, and `spanLayers` the ids by name.
 */
export async function seedLongDoc({ name, docName = 'Long text', count = 120, wordsPer = null }) {
  const client = makeClient();
  const { id: projectId } = await client.projects.create(name);
  await initLayers(client, projectId);
  const project = await client.projects.get(projectId);
  const layers = resolveLayers(project);
  const { id: documentId } = await client.documents.create(projectId, docName);

  let body = '';
  const spots = [];
  for (let i = 0; i < count; i += 1) {
    const begin = body.length;
    const mine = [];
    const n = wordsPer ?? 3 + ((i * 7) % 12);
    for (let k = 0; k < n; k += 1) {
      if (k) body += ' ';
      const at = body.length;
      body += WORDS[(i + k * 3) % WORDS.length];
      mine.push([at, body.length]);
    }
    body += '.\n';
    spots.push({ begin, end: body.length, words: mine });
  }
  const text = await client.texts.create(layers.textLayerId, documentId, body);
  const make = async (rows) => {
    const ids = [];
    for (let at = 0; at < rows.length; at += 1000) {
      ids.push(...(await client.tokens.bulkCreate(rows.slice(at, at + 1000))).ids);
    }
    return ids;
  };
  const on = (tokenLayerId, begin, end, more = {}) => ({
    tokenLayerId,
    text: text.id,
    begin,
    end,
    ...more,
  });
  const sentences = await make(spots.map((s) => on(layers.sentenceLayerId, s.begin, s.end)));
  const flat = spots.flatMap((s) => s.words);
  const wordIds = await make(flat.map(([b, e]) => on(layers.wordLayerId, b, e)));
  const morphIds = await make(
    flat.map(([b, e]) => on(layers.morphemeLayerId, b, e, { precedence: 1 })),
  );
  const cut = (ids) => {
    let at = 0;
    return spots.map((s) => ids.slice(at, (at += s.words.length)));
  };
  const spanLayers = Object.fromEntries(
    project.textLayers
      .flatMap((tl) => tl.tokenLayers)
      .flatMap((tl) => tl.spanLayers || [])
      .map((sl) => [sl.name, sl.id]),
  );
  await client.spans.bulkCreate(
    sentences
      .filter((_, i) => i % 2 === 0)
      .map((id, i) => ({
        spanLayerId: spanLayers.Translation,
        tokens: [id],
        value: `The translation of sentence ${i * 2 + 1}`,
      })),
  );
  return {
    client,
    projectId,
    documentId,
    layers,
    spanLayers,
    textId: text.id,
    sentences,
    spots,
    words: cut(wordIds),
    morphemes: cut(morphIds),
  };
}
