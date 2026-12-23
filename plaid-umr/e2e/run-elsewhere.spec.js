import PlaidClient, { TASKS } from '@larc-iu/plaid-client';
import { runElsewhereTests } from '../../plaid-ui/e2e/runElsewhere.js';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { getFixture } from './fixtureProject.js';

// Draft, left while it runs. The stub drafts nothing, so the fixture document
// stays as it is.
runElsewhereTests({
  test,
  expect,
  seedAuth,
  client: () => new PlaidClient(CORE, readToken().token),
  target: () => getFixture(),
  extras: { tasks: [TASKS.DRAFT_GRAPH] },
  opener: 'Draft',
  documentPath: (project, doc) => `/projects/${project}/documents/${doc}/annotate`,
  elsewherePath: (project) => `/projects/${project}/documents`,
  result: { sentences: 3, drafted: 3 },
  said: 'Drafted 3 sentences',
});
