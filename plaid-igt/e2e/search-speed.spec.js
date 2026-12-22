import { test, expect } from './fixtures.js';
import { initLayers, makeClient, resolveLayers } from './fixtureProject.js';
import { seeded } from './searchCorpus.js';
import { compileSearch, countByKeys, countResults, searchTarget } from '../src/search/index.js';

// A search for exactly a common value takes no longer than one for the same
// value as a regular expression, which reads every value there is. Joined in
// a sequence or inside braces it took up to five times as long on this
// document of 3,600 words, and 3 to 10 s on 22,000. The count of sentences of
// a value alone showed only on the larger project: compile.test.js holds how
// that one is written.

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
  target = searchTarget(project);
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
