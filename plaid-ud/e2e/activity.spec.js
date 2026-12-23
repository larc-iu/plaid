// Item 10: the project's Activity tab. The panel itself is plaid-igt's, moved
// into plaid-ui, so what is worth asserting here is the adapter: that this app
// mounts it, that it is maintainers-only, and that the one thing it had to
// change for UD actually changed, the document links going to UD's routes.
//
// It used to assert that the panel brought no avatars with it. That ruling was
// about the GENERATED ones this app once drew, not about people's own
// pictures, which are welcome (Luke, 2026-09-12), so the panel shows them here
// as it does in plaid-igt and the test is gone.
import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, signInAdmin, CORE } from './fixtures.js';
import { seedUdDoc } from './seedUdDoc.js';
import { moreTabNames, openTab } from '../../plaid-ui/e2e/tabs.js';

const WRITER = { id: 'ud-activity-writer@x.com', password: 'writer-pass-1' };

const S = {};

test.beforeAll(async () => {
  S.projectName = `Activity ${Date.now()}`;
  Object.assign(
    S,
    await seedUdDoc(S.projectName, 'the dog runs', [
      [0, 3],
      [4, 7],
      [8, 12],
    ]),
  );
  // Something for the tally and the feed to report.
  for (const [i, lemma] of ['the', 'dog', 'run'].entries()) {
    await S.client.spans.create(S.layers.lemma, [S.morphIds[i]], lemma);
  }

  // A writer, to check the maintainer gate from the other side. Reused across
  // runs, so an "already exists" is the normal case and the only one swallowed:
  // any other failure here would leave the gate untested and look like a pass.
  await (await signInAdmin(CORE)).users
    .create(WRITER.id, WRITER.password, false, 'UD Activity Writer')
    .catch((err) => {
      if (!/exist/i.test(err.message || '')) throw err;
    });
  await S.client.projects.addWriter(S.projectId, WRITER.id);
  S.writerAuth = {
    ...(await PlaidClient.login(CORE, WRITER.id, WRITER.password)),
    userId: WRITER.id,
    displayName: WRITER.id,
    isAdmin: false,
  };
});

test.afterAll(async () => {
  if (S.client && S.projectId) {
    await S.client.projects
      .delete(S.projectId)
      .catch((e) => console.error('cleanup failed:', e.message));
  }
});

test('the Activity tab shows who has been working, and what they changed', async ({ page }) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${S.projectId}/activity`);

  await expect(page.getByText('Recent work')).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('Recent changes')).toBeVisible();
  // The seeding above is this project's whole history, so the feed has rows.
  await expect(page.getByText('Create UD project', { exact: false })).toBeVisible({
    timeout: 8000,
  });
});

test("a document in the feed links to this app's annotation view", async ({ page }) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${S.projectId}/activity`);
  await expect(page.getByText('Recent changes')).toBeVisible({ timeout: 15000 });

  // plaid-igt opens a document at /projects/:p/documents/:d. Sending a UD
  // reader there is a dead end, which is why the feed takes a href builder.
  const link = page.locator(`a[href*="/documents/${S.documentId}"]`).first();
  await expect(link).toHaveAttribute('href', new RegExp(`/documents/${S.documentId}/annotate$`));
});

// The project's name as the page's heading: drawn once the project is read.
const projectHeading = (page) =>
  page.getByRole('heading', { level: 1, name: S.projectName, exact: true });

test('a maintainer is offered the tab', async ({ page }) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${S.projectId}/documents`);
  // Under More, with Validation. The tabs are drawn before the project is
  // read, and More only after, so the project's name in the heading comes
  // first.
  await expect(projectHeading(page)).toBeVisible({ timeout: 15000 });
  expect(await moreTabNames(page)).toContain('Activity');
  await openTab(page, 'Activity');
  await expect(page).toHaveURL(/\/activity$/);
  await expect(page.getByText('Recent changes')).toBeVisible({ timeout: 15000 });
  // The tab the reader is on is drawn in the row.
  await expect(page.getByRole('tab', { name: 'Activity' })).toHaveAttribute('data-state', 'active');
});

// Its own test, not a second half: seedAuth works through addInitScript, and a
// `/#/...` navigation is a hash change that never reloads the document, so a
// second identity seeded into the same page is simply never read.
test('a writer is not, and the route gives them nothing', async ({ page }) => {
  // A writer is not a maintainer. This is a per-person tally of everyone's
  // work, so it is the same gate Project Settings uses.
  await seedAuth(page, S.writerAuth);
  await page.goto(`/#/projects/${S.projectId}/documents`);
  // They are in the project and can see its documents, so the tab's absence
  // below is the gate and not a failed load.
  await expect(page.getByRole('heading', { name: 'Documents', exact: true })).toBeVisible({
    timeout: 15000,
  });
  // The project has been read, so what the strip draws is its last word.
  await expect(projectHeading(page)).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('tab', { name: 'Activity' })).toHaveCount(0);
  // Nothing under More is theirs either, so there is no More.
  expect(await moreTabNames(page)).toEqual([]);

  await page.goto(`/#/projects/${S.projectId}/activity`);
  // The page has read the project and sent them away, so the absences below
  // are its answer and not its loading state.
  await expect(page.getByText("Only a project's maintainers can open this page.")).toBeVisible({
    timeout: 15000,
  });
  await expect(page).toHaveURL(/\/projects$/);
  await expect(page.getByText('Recent work')).toHaveCount(0);
  await expect(page.getByText('Recent changes')).toHaveCount(0);
});
