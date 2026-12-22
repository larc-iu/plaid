import { test, expect } from './fixtures.js';
import { initLayers, makeClient, resolveLayers } from './fixtureProject.js';
import { seeded } from './searchCorpus.js';
import { compileSearch, countByKeys, countResults, searchTarget } from '../src/search/index.js';

// A search for exactly a common value takes no longer than one for the same
// value as a regular expression, which reads every value there is. Joined in
// a sequence or inside braces it took up to five times as long on this
// document of 3,600 words, and 3 to 10 s on 22,000. The count of sentences of
// a value alone showed only on the larger project: compile.test.js holds how
// that one is written. One entry named by its id takes no longer than all
// those of its spelling.

const SENTENCES = 600;
let client;
let projectId;
let target;
let limits;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  client = makeClient();
  ({ id: projectId } = await client.projects.create(`search speed ${Date.now()}`));
  await initLayers(client, projectId);
  const project = await client.projects.get(projectId);
  const layers = resolveLayers(project);
  const lexicon = await client.vocabLayers.create(projectId, 'Lexicon');
  const { ids: entryIds } = await client.vocabItems.bulkCreate(
    ['ka', 'ka', ...Array.from({ length: 200 }, (_, i) => `x${i}`)].map((form) => ({
      vocabLayerId: lexicon.id,
      form,
    })),
  );
  target = {
    ...searchTarget(await client.projects.get(projectId)),
    entries: entryIds.slice(0, 2).map((id) => ({ id, form: 'ka' })),
  };
  limits = await client.server.limits();

  const rnd = seeded(3);
  const doc = await client.documents.create(projectId, 'Long');
  let body = '';
  const words = [];
  const sentences = Array.from({ length: SENTENCES }, () => {
    const begin = body.length;
    for (let w = 0; w < 6; w += 1) {
      const surface = `ka${rnd.int(1, 300)}`;
      words.push({ begin: body.length, end: body.length + surface.length });
      body += `${surface} `;
    }
    return { begin, end: body.length };
  });
  const morphemes = words.flatMap((w) => [1, 2].map((precedence) => ({ ...w, precedence })));
  const text = await client.texts.create(layers.textLayerId, doc.id, body);
  const inParts = async (list, send) => {
    const ids = [];
    for (let i = 0; i < list.length; i += 1000)
      ids.push(...((await send(list.slice(i, i + 1000))).ids ?? []));
    return ids;
  };
  const add = (tokenLayerId, list, metadata) =>
    inParts(list, (part) =>
      client.tokens.bulkCreate(
        part.map((x) => ({ tokenLayerId, text: text.id, ...x, metadata: metadata?.() ?? {} })),
      ),
    );
  const tag = (field, ids) =>
    inParts(ids, (part) =>
      client.spans.bulkCreate(
        part.map((id) => ({
          spanLayerId: field.id,
          tokens: [id],
          value: rnd.pick(['n', 'n', 'v', 'adj', `x${rnd.int(1, 200)}`]),
        })),
      ),
    );
  await add(layers.sentenceLayerId, sentences);
  const wordIds = await add(layers.wordLayerId, words);
  const morphemeIds = await add(layers.morphemeLayerId, morphemes, () => ({
    form: `ka${rnd.int(1, 100)}`,
  }));
  await tag(
    target.fields.w.find((f) => f.name === 'Part of Speech'),
    wordIds,
  );
  await tag(
    target.fields.m.find((f) => f.name === 'Gloss'),
    morphemeIds,
  );
  await inParts(morphemeIds, (part) =>
    client.vocabLinks.bulkCreate(
      part.map((id) => ({
        vocabItem: entryIds[rnd.chance(0.6) ? rnd.int(0, 1) : rnd.int(2, 201)],
        tokens: [id],
      })),
    ),
  );
});
test.afterAll(async () => {
  if (projectId) await client.projects.delete(projectId);
});

/** The least time of three runs in ms, and the answer. */
const timed = async (pattern) => {
  const plan = compileSearch(pattern, target, { limits });
  let ms = Infinity;
  let answer;
  for (let i = 0; i < 3; i += 1) {
    const from = performance.now();
    answer = await (plan.kind === 'values' ? countByKeys : countResults)(client, plan);
    ms = Math.min(ms, performance.now() - from);
  }
  return { ms, answer };
};

for (const write of [
  (v) => `w[\`Part of Speech\`${v}]`,
  (v) => `m[gloss${v}]`,
  (v) => `w[\`Part of Speech\`${v}]@a count by a.\`Part of Speech\``,
  (v) => `m[gloss${v}]@a count by a.gloss`,
  (v) => `m[gloss${v}] m[gloss${v}]`,
  (v) => `w{ m[gloss${v}]@a } count by a.form`,
])
  test(`an exact value is as fast as a regex: ${write('="n"')}`, async () => {
    const exact = await timed(write('="n"'));
    const regex = await timed(write('=/^n$/'));
    expect(exact.answer).toEqual(regex.answer);
    expect(exact.ms).toBeLessThan(2 * regex.ms + 150);
  });

for (const write of [
  (v) => `m[${v}]`,
  (v) => `( w[${v}]@a | m[${v}]@a ) count by a.entry`,
  (v) => `m[${v}] m[${v}]`,
  (v) => `w{ m[${v}]@a } count by a.form`,
  (v) => `s{ !m[${v}] }`,
])
  test(`one entry is as fast as its spelling: ${write('entry="ka"')}`, async () => {
    const spelled = await timed(write('entry="ka"'));
    const [{ id }] = target.entries;
    const one = await timed(write(`entry="ka" & entry.id="${id}"`));
    console.log(`${Math.round(spelled.ms)} ms, one entry ${Math.round(one.ms)} ms`);
    expect(one.answer).not.toEqual(spelled.answer);
    expect(one.ms).toBeLessThan(1.5 * spelled.ms + 150);
  });
