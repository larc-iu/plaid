import { test, expect, seedAuth } from './fixtures.js';
import { getFixture } from './fixtureProject.js';

// A tab left open over a deploy still runs the old build.
//
// 1. A part of the page loaded on demand (the Media tab) whose file the server
//    no longer has shows a line with Reload in its place, and Reload brings
//    the part, at the same address. The chunk's request is answered 404 here,
//    as the new server answers the old build's file.
// 2. Before anything breaks, a tab shown again hears that the server serves
//    another build: a line with Reload in the header band. An e2e page has no
//    build, as a dev page has none, so the check is off in every other spec.
//    This one gives its page a build by rewriting the one line of
//    plaid-ui/src/lib/build.js that reads it, and answers /health as a server
//    built from another commit answers it.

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

const PAGE_BUILD = 'e2e-page-build';

// The page's build, as `bb build` bakes it in. Vite serves each module on its
// own, so only build.js changes.
async function giveThePageABuild(page) {
  const seen = { rewritten: false };
  await page.route(/\/plaid-ui\/src\/lib\/build\.js(\?|$)/, async (route) => {
    const response = await route.fetch();
    const text = await response.text();
    const body = text.replace(
      /export const PAGE_BUILD = [^;]+;/,
      `export const PAGE_BUILD = ${JSON.stringify(PAGE_BUILD)};`,
    );
    seen.rewritten ||= body !== text;
    await route.fulfill({ response, body });
  });
  return seen;
}

test('a tab shown again hears of a new build and offers Reload in the header', async ({ page }) => {
  await seedAuth(page);
  const seen = await giveThePageABuild(page);
  let asked = 0;
  await page.route(/\/health$/, (route) => {
    asked += 1;
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, version: '0.0.0-alpha.0', commit: 'another-build' }),
    });
  });

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/#/projects');
  await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible({ timeout: 15000 });
  expect(seen.rewritten).toBe(true);
  // Nothing is asked while the tab stays in view.
  expect(asked).toBe(0);
  await expect(page.getByText(NEW_VERSION)).toHaveCount(0);

  const header = page.locator('header');
  const band = await header.boundingBox();
  const shown = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

  // The tab is shown again: the sentence and Reload, in the band, left of
  // the bell, and the band is as tall as before.
  await shown();
  await expect(header.getByText(NEW_VERSION)).toBeVisible();
  expect(asked).toBe(1);
  const reload = header.getByRole('button', { name: 'Reload', exact: true });
  await expect(reload).toBeVisible();
  const bell = header.getByRole('button', { name: /announcement/i }).first();
  expect((await reload.boundingBox()).x).toBeLessThan((await bell.boundingBox()).x);
  expect((await header.boundingBox()).height).toBe(band.height);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/new-version-1280.png` });

  // Narrower than `lg`: Reload alone, named and titled by the sentence, and
  // the band's own links still there, on one row.
  await page.setViewportSize({ width: 800, height: 720 });
  await expect(header.getByText(NEW_VERSION)).toBeHidden();
  const alone = header.getByRole('button', { name: NEW_VERSION });
  await expect(alone).toBeVisible();
  await expect(alone).toHaveAttribute('title', NEW_VERSION);
  await expect(header.getByRole('link', { name: 'Vocabularies' })).toBeVisible();
  expect((await header.boundingBox()).height).toBe(band.height);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/new-version-800.png` });

  // On a document too, where the band runs the window's width.
  await page.goto(`/#/projects/${ctx.projectId}/documents/${ctx.documentId}?tab=analyze`);
  await shown();
  await expect(header.getByRole('button', { name: NEW_VERSION })).toBeVisible();
  expect((await header.boundingBox()).height).toBe(band.height);
  await expect(page.getByText('Loading…')).toHaveCount(0, { timeout: 15000 });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/new-version-800-document.png` });

  // Reload is the page's own: the same address, a fresh page, no line yet.
  const url = page.url();
  await page.evaluate(() => {
    window.__beforeReload = true;
  });
  await alone.click();
  await expect.poll(() => page.evaluate(() => window.__beforeReload ?? false)).toBe(false);
  await expect(page.getByRole('tab', { name: 'Analyze' })).toBeVisible({ timeout: 15000 });
  expect(page.url()).toBe(url);
  await expect(header.getByRole('button', { name: NEW_VERSION })).toHaveCount(0);
});
