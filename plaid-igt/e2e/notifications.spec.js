import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject } from './fixtureProject.js';

// A notice sent through the client to a project's maintainers shows in the
// bell with a dot. Following its link opens the page it names and marks it
// read on the server, and the bell then has no dot.

const TITLE = `Training failed ${Date.now()}`;

let client;
let projectId;

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId } = await createScratchProject({
    name: `Notices ${Date.now()}`,
    docName: 'Doc',
    body: 'one two',
  }));
});

// Deleting the project deletes its notices, so no later spec sees a dot.
test.afterAll(async () => {
  if (projectId) await client.projects.delete(projectId);
});

test('a notice shows in the bell, and following its link opens the page and marks it read', async ({
  page,
}) => {
  const { count } = await client.projects.notify(projectId, {
    kind: 'e2e.test',
    title: TITLE,
    body: 'Out of memory.',
    link: `/igt/projects/${projectId}?tab=activity`,
    to: 'maintainers',
  });
  expect(count).toBe(1);

  await seedAuth(page);
  await page.goto('/#/projects');
  const bell = page.getByRole('banner').getByRole('button', { name: 'Notifications, unread' });
  await expect(bell).toBeVisible({ timeout: 15000 });
  await expect(bell.getByTestId('bell-unread')).toBeVisible();

  await bell.click();
  const feed = page.getByRole('list', { name: 'Notifications' });
  const row = feed
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: new RegExp(TITLE) }) });
  const link = row.getByRole('link');
  await expect(row).toBeVisible();
  await expect(row).toContainText('Out of memory.');
  await expect(link).toHaveAttribute('href', `#/projects/${projectId}?tab=activity`);

  const read = page.waitForResponse(
    (r) =>
      r.request().method() === 'POST' && /\/api\/v1\/notifications\/[^/]+\/read$/.test(r.url()),
  );
  await row.click();
  expect((await read).status()).toBe(200);
  await expect(page).toHaveURL(new RegExp(`#/projects/${projectId}\\?tab=activity$`));

  // Read on the server, and the bell says so after a reload too.
  const mine = await client.notifications.list();
  expect(mine.find((n) => n.title === TITLE)?.read).toBe(true);
  await page.reload();
  const quiet = page
    .getByRole('banner')
    .getByRole('button', { name: 'Notifications', exact: true });
  await expect(quiet).toBeVisible({ timeout: 15000 });
  await expect(quiet.getByTestId('bell-unread')).toHaveCount(0);
});
