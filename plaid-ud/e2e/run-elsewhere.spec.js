import PlaidClient, { TASKS } from '@larc-iu/plaid-client';
import { runElsewhereTests } from '../../plaid-ui/e2e/runElsewhere.js';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createUdProject } from '../src/domain/udProjectSetup.js';
import { getUdLayerInfo } from '../src/utils/udLayerUtils.js';

// Parse, left while it runs. The document is this spec's own.
const connect = () => new PlaidClient(CORE, readToken().token);
let projectId;

test.afterAll(async () => {
  if (projectId)
    await connect()
      .projects.delete(projectId)
      .catch(() => {});
});

runElsewhereTests({
  test,
  expect,
  seedAuth,
  client: connect,
  target: async (client) => {
    ({ id: projectId } = await createUdProject(client, `Run elsewhere ${Date.now()}`));
    const info = getUdLayerInfo(await client.projects.get(projectId));
    const { id: documentId } = await client.documents.create(projectId, 'Story 1');
    await client.texts.create(info.textLayer.id, documentId, 'The dog runs.');
    return { projectId, documentId };
  },
  extras: { tasks: [TASKS.PARSE] },
  opener: 'Parse',
  documentPath: (project, doc) => `/projects/${project}/documents/${doc}/edit`,
  elsewherePath: (project) => `/projects/${project}/documents`,
  result: { parsedSentences: 2 },
  said: 'Parsed 2 sentences',
});
