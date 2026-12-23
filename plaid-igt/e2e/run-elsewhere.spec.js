import PlaidClient, { PRODUCTS, ROLES, TASKS, cpLength } from '@larc-iu/plaid-client';
import { runElsewhereTests } from '../../plaid-ui/e2e/runElsewhere.js';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { getFixture, roleOf } from './fixtureProject.js';

// Auto-analyze with one step, left while it runs. A run of several steps is
// run-banner.spec.js's. The document is this spec's own.
const connect = () => new PlaidClient(CORE, readToken().token);
let documentId;
const BODY = 'alpha beta';

test.afterAll(async () => {
  if (documentId)
    await connect()
      .documents.delete(documentId)
      .catch(() => {});
});

runElsewhereTests({
  test,
  expect,
  seedAuth,
  client: connect,
  target: async (client) => {
    const { projectId } = await getFixture();
    const { textLayers } = await client.projects.get(projectId);
    const textLayer = textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
    const layer = (role) => textLayer.tokenLayers.find((l) => roleOf(l) === role).id;
    ({ id: documentId } = await client.documents.create(projectId, `elsewhere ${Date.now()}`));
    const { id: text } = await client.texts.create(textLayer.id, documentId, BODY);
    await client.tokens.bulkCreate([
      { tokenLayerId: layer(ROLES.SENTENCE), text, begin: 0, end: cpLength(BODY) },
    ]);
    await client.tokens.bulkCreate(
      [...BODY.matchAll(/\S+/g)].map((m) => ({
        tokenLayerId: layer(ROLES.WORD),
        text,
        begin: m.index,
        end: m.index + m[0].length,
      })),
    );
    return { projectId, documentId };
  },
  extras: { tasks: [TASKS.TRANSLATE], writes: [PRODUCTS.TRANSLATION] },
  opener: 'Auto-analyze',
  startName: 'Run 1 step',
  prepare: (page) =>
    page.addInitScript(() =>
      localStorage.setItem(
        'plaid_igt_auto_analyze_steps',
        JSON.stringify({ translate: true, analyze: false, link: false }),
      ),
    ),
  documentPath: (project, doc) => `/projects/${project}/documents/${doc}?tab=analyze`,
  elsewherePath: (project) => `/projects/${project}`,
  result: { sentencesWritten: 1 },
  said: /translations for 1 sentence/i,
  failedName: 'Translate',
});
