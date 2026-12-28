import PlaidClient from '@larc-iu/plaid-client';
import { test, seedAuth, readToken, expect, CORE } from './fixtures.js';
import { filesTests } from '../../plaid-ui/e2e/files.js';

// The Files tab in plaid-umr: the same screen as the other apps', on a project
// of its own.

let projectId;
const client = () => new PlaidClient(CORE, readToken().token);

test.beforeAll(async () => {
  ({ id: projectId } = await client().projects.create(`Files ${Date.now()}`));
});
test.afterAll(async () => {
  if (projectId) await client().projects.delete(projectId);
});

test.describe('Files (UMR)', () => {
  filesTests({
    test,
    expect,
    seedAuth,
    client,
    projectId: () => projectId,
    projectPath: (id) => `/#/projects/${id}/documents`,
  });
});
