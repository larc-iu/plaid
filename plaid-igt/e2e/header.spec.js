import { test, expect, seedAuth } from './fixtures.js';
import { headerBandTests } from '../../plaid-ui/e2e/headerBand.js';
import { getFixture } from './fixtureProject.js';
import { openTab } from '../../plaid-ui/e2e/tabs.js';

// The header band, which is the same band as plaid-ud's and plaid-umr's: the
// shared AppShell draws it, so the tests that are about it are in plaid-ui too
// (`headerBandTests`). What stays here is what this app supplies: a nav of its
// own on the left beside the guide, and the fact that it cannot watch a
// sign-out through.

headerBandTests({
  test,
  expect,
  seedAuth,
  // This app's logout reloads the page, and `seedAuth` primes the session again
  // on every load, so the app comes straight back signed in. That signing out
  // really signs out is asserted in plaid-ud's half.
  signOut: async () => {},
  guide: 'igt-guide.html',
});

test('the nav names this app’s own destinations, and marks the one the reader is on', async ({
  page,
}) => {
  await seedAuth(page);
  await page.goto('/#/vocabularies');
  const nav = page.locator('header nav');
  await expect(nav.getByRole('link')).toHaveText(['Projects', 'Vocabularies', 'Guide']);
  await expect(nav.getByRole('link', { name: 'Vocabularies' })).toHaveClass(/bg-accent /);
  await expect(nav.getByRole('link', { name: 'Projects' })).not.toHaveClass(/bg-accent /);
});

// A document's own band, under the app header: unlike the project's screens,
// so the two are not taken for each other. The way back, the name and the
// tabs on one line on a laptop's window, with Export and Details under More.
test('a document has one band: the way back, its name, and its tabs as a track', async ({
  page,
}) => {
  const { projectId, documentId, project } = await getFixture();
  const docName = 'Sample IGT Document';
  await page.setViewportSize({ width: 1366, height: 768 });
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);

  const band = page.getByTestId('document-tab-row');
  const back = band.getByTestId('tab-row-project');
  await expect(back).toHaveText(project.name, { timeout: 15000 });
  await expect(back).toHaveAttribute('href', new RegExp(`#/projects/${projectId}$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(docName);
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toHaveCount(0);
  await expect(band.getByRole('tablist')).toHaveAttribute('data-variant', 'segmented');
  await expect(band.getByRole('tab').first()).toHaveText('Baseline');
  await expect(band.getByRole('tab', { name: 'Export' })).toHaveCount(0);

  // One line: the name and the tabs share a row.
  const [h1, tabs] = await Promise.all([
    page.getByRole('heading', { level: 1 }).boundingBox(),
    band.getByRole('tablist').boundingBox(),
  ]);
  expect(Math.abs(h1.y + h1.height / 2 - (tabs.y + tabs.height / 2))).toBeLessThan(6);

  await band.getByRole('button', { name: 'More' }).click();
  const items = page.getByRole('menuitem');
  await expect(items).toHaveText(['Export', 'Details']);
  await expect(items.first()).toHaveAttribute('href', /tab=export$/);
  await page.keyboard.press('Escape');

  await openTab(page, 'Details');
  await expect(page).toHaveURL(/tab=details$/);
  await expect(band.getByRole('tab', { name: 'Details' })).toHaveAttribute('data-state', 'active');
  await expect(page.getByLabel('Name', { exact: true })).toBeVisible();
});
