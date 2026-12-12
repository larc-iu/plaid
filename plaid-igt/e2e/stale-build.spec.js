import { test, expect, seedAuth } from './fixtures.js';
import { getFixture } from './fixtureProject.js';

// A tab left open over a deploy still runs the old build.
//
// 1. A part of the page loaded on demand (the Media tab) whose file the server
//    no longer has shows a line with Reload in its place, and Reload brings
//    the part, at the same address. The chunk's request is answered 404 here,
//    as the new server answers the old build's file.
// 2. Before anything breaks, a tab shown again hears that the server serves
//    another build: a line with Reload. The e2e Vite config gives the page a
//    build (plaid-ui/e2e/vite.e2e.config.js), and /health is answered here as
//    a server built from another commit answers it.

const NOT_LOADED = 'This part of the page could not be loaded.';
const NEW_VERSION = 'A new version of Plaid is available.';
const SHOTS = process.env.PLAID_E2E_SHOTS;

let ctx;

// Read only: nothing here writes to the fixture's document.
test.beforeAll(async () => {
  ctx = await getFixture();
});

test('a lazy tab whose file is gone shows Reload in its place, and Reload brings it', async ({
  page,
}) => {
  await seedAuth(page);
  const gone = (route) => route.fulfill({ status: 404, body: 'Not Found' });
  await page.route(/DocumentMedia[-.]/, gone);

  const address = `/#/projects/${ctx.projectId}/documents/${ctx.documentId}?tab=media`;
  await page.goto(address);
  await expect(page.getByText(NOT_LOADED)).toBeVisible({ timeout: 15000 });
  // In the tab's place: the page around it is still there.
  await expect(page.getByRole('tab', { name: 'Media' })).toHaveAttribute('aria-selected', 'true');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/not-loaded.png` });

  // Another tab is drawn as usual, and coming back shows the line again.
  await page.getByRole('tab', { name: 'Baseline' }).click();
  await expect(page.getByText(NOT_LOADED)).toHaveCount(0);
  await page.getByRole('tab', { name: 'Media' }).click();
  await expect(page.getByText(NOT_LOADED)).toBeVisible();

  // The new server has the file the reloaded page asks for.
  await page.unroute(/DocumentMedia[-.]/, gone);
  const url = page.url();
  await page.getByRole('button', { name: 'Reload' }).click();
  await expect(page.getByText('Upload media file')).toBeVisible({ timeout: 15000 });
  await expect(page.getByText(NOT_LOADED)).toHaveCount(0);
  expect(page.url()).toBe(url);
});

test('a tab shown again hears of a new build and offers Reload', async ({ page }) => {
  await seedAuth(page);
  let asked = 0;
  await page.route(/\/health$/, (route) => {
    asked += 1;
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, version: '0.0.0-alpha.0', commit: 'another-build' }),
    });
  });

  await page.goto('/#/projects');
  await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible({ timeout: 15000 });
  // Nothing is asked while the tab stays in view.
  expect(asked).toBe(0);
  await expect(page.getByText(NEW_VERSION)).toHaveCount(0);

  // The tab is shown again.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByText(NEW_VERSION)).toBeVisible();
  expect(asked).toBe(1);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/new-version.png` });

  // Reload is the page's own: the same address, a fresh page, no line yet.
  const url = page.url();
  await page.evaluate(() => {
    window.__beforeReload = true;
  });
  await page.getByRole('button', { name: 'Reload' }).click();
  await expect.poll(() => page.evaluate(() => window.__beforeReload ?? false)).toBe(false);
  await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible({ timeout: 15000 });
  expect(page.url()).toBe(url);
  await expect(page.getByText(NEW_VERSION)).toHaveCount(0);
});
