// A small made-up project for the grammar notes specs, written out by hand so
// that every count in them can be read off this file.

import { initLayers, resolveLayers } from './fixtureProject.js';

// A sentence is its translation and its words. A word is its morphemes, their
// glosses and its part of speech, '' for one that has none.
const DOCUMENTS = [
  {
    name: 'The heron and the snail',
    sentences: [
      ['The heron did not come.', 'karu', 'heron', 'n', 'me-tol-a', 'NEG-come-PST', 'v'],
      ['The snail is slow.', 'sipi', 'snail', 'n', 'lem-e', 'slow-PRS', 'v'],
      ['It does not eat fish.', 'nasu', 'fish', 'n', 'me-kan-e', 'NEG-eat-PRS', 'v'],
      [
        'The heron came with the snail.',
        'karu',
        'heron',
        'n',
        'tol-a',
        'come-PST',
        'v',
        'sipi-ma',
        'snail-COM',
        'n',
      ],
      ['They sat down by the river.', 'oru-pe', 'river-LOC', 'n', 'nite', 'sit', ''],
    ],
  },
  {
    name: 'Fishing on the river',
    sentences: [
      [
        'We do not fish at night.',
        'yami-pe',
        'night-LOC',
        'n',
        'me-nasu-ta-e',
        'NEG-fish-VBZ-PRS',
        'v',
      ],
      ['The river is deep.', 'oru', 'river', 'n', 'fuka-e', 'deep-PRS', 'v'],
      ['He caught a fish.', 'nasu', 'fish', 'n', 'tapi-a', 'catch-PST', 'v'],
    ],
  },
];

export async function createNotesCorpus(client, name, documents = DOCUMENTS) {
  const { id: projectId } = await client.projects.create(name);
  await initLayers(client, projectId);
  const bare = await client.projects.get(projectId);
  const layers = resolveLayers(bare);
  const spanLayers = bare.textLayers.flatMap((t) => t.tokenLayers).flatMap((t) => t.spanLayers);
  const layerNamed = (n) => spanLayers.find((l) => l.name === n).id;
  // The free translation, as setup marks the field that holds it.
  await client.spanLayers.setConfig(
    layerNamed('Translation'),
    'igt',
    'sentenceRole',
    'translation',
  );
  const out = [];
  for (const { name: docName, sentences } of documents) {
    let body = '';
    const made = { sentences: [], words: [], morphemes: [] };
    const spans = [];
    for (const [translation, ...flat] of sentences) {
      const sentence = { begin: body.length };
      for (let i = 0; i < flat.length; i += 3) {
        const forms = flat[i].split('-');
        const glosses = flat[i + 1].split('-');
        const word = { begin: body.length };
        body += forms.join('');
        word.end = body.length;
        body += i + 3 < flat.length ? ' ' : '\n';
        made.words.push(word);
        if (flat[i + 2]) spans.push(['Part of Speech', word, flat[i + 2]]);
        forms.forEach((form, k) => {
          const morpheme = { ...word, precedence: k + 1, metadata: { form } };
          made.morphemes.push(morpheme);
          spans.push(['Gloss', morpheme, glosses[k]]);
        });
      }
      sentence.end = body.length;
      made.sentences.push(sentence);
      spans.push(['Translation', sentence, translation]);
    }
    const { id } = await client.documents.create(projectId, docName);
    const text = await client.texts.create(layers.textLayerId, id, body);
    const add = async (tokenLayerId, list) => {
      const { ids } = await client.tokens.bulkCreate(
        list.map(({ begin, end, precedence, metadata }) => ({
          tokenLayerId,
          text: text.id,
          begin,
          end,
          ...(precedence ? { precedence } : {}),
          ...(metadata ? { metadata } : {}),
        })),
      );
      list.forEach((x, i) => {
        x.id = ids[i];
      });
    };
    await add(layers.sentenceLayerId, made.sentences);
    await add(layers.wordLayerId, made.words);
    await add(layers.morphemeLayerId, made.morphemes);
    for (const field of ['Part of Speech', 'Gloss', 'Translation']) {
      await client.spans.bulkCreate(
        spans
          .filter(([f]) => f === field)
          .map(([, token, value]) => ({
            spanLayerId: layerNamed(field),
            tokens: [token.id],
            value,
          })),
      );
    }
    out.push({ id, name: docName, ...made });
  }
  return { projectId, layers, layerNamed, documents: out };
}
