// A project of one short document, written out in the spec: for Bulk Edit's
// specs, where each value matters. Reading helpers beside it.

import { initLayers, resolveLayers } from './fixtureProject.js';

// One sentence a list of words, each [form, pos, [[form, gloss, pos], ...]],
// with '' for no value. Fields: pos on words, pos and gloss on morphemes.
export async function createSmallProject(client, name, sentences) {
  const { id: projectId } = await client.projects.create(`${name} ${Date.now()}`);
  await initLayers(client, projectId);
  const layers = resolveLayers(await client.projects.get(projectId));
  const fields = {};
  for (const [key, parent, label, scope] of [
    ['wpos', layers.wordLayerId, 'pos', 'Word'],
    ['mpos', layers.morphemeLayerId, 'pos', 'Morpheme'],
  ]) {
    fields[key] = (await client.spanLayers.create(parent, label)).id;
    await client.spanLayers.setConfig(fields[key], 'igt', 'scope', scope);
  }
  const { id: documentId } = await client.documents.create(projectId, 'Doc');
  const body = sentences.map((s) => s.map(([form]) => form).join(' ')).join(' ');
  const text = await client.texts.create(layers.textLayerId, documentId, body);
  const project = await client.projects.get(projectId);
  const layersOf = (held) =>
    held.textLayers.flatMap((tl) => tl.tokenLayers).flatMap((kl) => kl.spanLayers);
  fields.gloss = layersOf(project).find((l) => l.name === 'Gloss').id;
  const at = [];
  const words = [];
  const morphemes = [];
  let begin = 0;
  for (const s of sentences) {
    const from = begin;
    for (const [form, pos, ms] of s) {
      const word = { begin, end: begin + [...form].length, pos };
      words.push(word);
      ms.forEach(([mform, gloss, mpos], i) =>
        morphemes.push({ ...word, precedence: i + 1, form: mform, gloss, pos: mpos }),
      );
      begin = word.end + 1;
    }
    at.push({ begin: from, end: Math.min(begin, [...body].length) });
  }
  const add = async (tokenLayerId, list) => {
    const { ids } = await client.tokens.bulkCreate(
      list.map((x) => ({
        tokenLayerId,
        text: text.id,
        begin: x.begin,
        end: x.end,
        ...(x.precedence ? { precedence: x.precedence, metadata: { form: x.form } } : {}),
      })),
    );
    list.forEach((x, i) => (x.id = ids[i]));
  };
  await add(layers.sentenceLayerId, at);
  await add(layers.wordLayerId, words);
  await add(layers.morphemeLayerId, morphemes);
  const values = [
    ...words.map((x) => [fields.wpos, x, x.pos]),
    ...morphemes.map((x) => [fields.gloss, x, x.gloss]),
    ...morphemes.map((x) => [fields.mpos, x, x.pos]),
  ].filter(([, , value]) => value);
  for (const layer of new Set(values.map(([l]) => l)))
    await client.spans.bulkCreate(
      values
        .filter(([l]) => l === layer)
        .map(([spanLayerId, x, value]) => ({ spanLayerId, tokens: [x.id], value })),
    );
  const spansOf = async (field) =>
    layersOf(await client.documents.get(documentId, true)).find((sl) => sl.id === fields[field])
      .spans;
  return {
    projectId,
    project,
    documentId,
    words,
    morphemes,
    fields,
    // Each value of a field in reading order, '' for none.
    read: async (field) => {
      const held = new Map((await spansOf(field)).map((x) => [x.tokens[0], x.value]));
      return (field === 'wpos' ? words : morphemes).map((x) => held.get(x.id) ?? '');
    },
    spanOn: async (field, token) => (await spansOf(field)).find((x) => x.tokens[0] === token.id).id,
  };
}

// Words and morphemes for the examples of a change by pattern.
export const EXAMPLE = [
  [
    [
      'walked',
      'v',
      [
        ['wal', 'walk.PERF', 'v'],
        ['ked', 'PERF', ''],
      ],
    ],
    [
      'nebə',
      'n',
      [
        ['ne', 'dog', 'n'],
        ['bə', '-ADV', ''],
      ],
    ],
  ],
  [
    [
      'kabə',
      'v',
      [
        ['ka', 'go', 'v'],
        ['bə', '-ADV', ''],
      ],
    ],
    [
      'nenə',
      'n',
      [
        ['ne', 'dog', 'n'],
        ['nə', '', ''],
      ],
    ],
    ['perf', 'n', [['perf', 'PERF', 'n']]],
  ],
  [
    ['ne', 'v', [['ne', 'dog', '']]],
    ['ko', 'n', [['ko', 'and', '']]],
    [
      'kanə',
      'v',
      [
        ['ka', 'go', 'v'],
        ['nə', '', ''],
      ],
    ],
  ],
];
