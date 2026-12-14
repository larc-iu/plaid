import { test, expect, seedAuth } from './fixtures.js';
import { getFixture } from './fixtureProject.js';

// A tab left open over a deploy still runs the old build.
//
// 1. A part of the page loaded on demand (the Media tab) whose file the server
//    no longer has shows a line with Reload in its place, and Reload brings
//    the part, at the same address. The chunk's request is answered 404 here,
//    as the new server answers the old build's file.
// 2. Before anything breaks, every five minutes and when a tab is shown again,
//    the page asks which build the server serves, and on another one covers
//    itself with a dialog that only Reload ends. An e2e page has no build, as
//    a dev page has none, so the check is off in every other spec.
//    This one gives its page a build by rewriting the one line of
//    plaid-ui/src/lib/build.js that reads it, and answers /health as a server
//    built from another commit answers it.

const NOT_LOADED = 'This part of the page could not be loaded.';
const NEW_VERSION = 'Plaid was updated';
const RELOAD_TO_KEEP_WORKING = 'Reload to keep working.';
const NOT_SAVED_SENTENCE = 'Something typed is not saved yet. Save it, then reload.';
const STILL_OLD = 'This page still runs the old version after reloading.';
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

test('a new build covers the page with a dialog that only Reload ends', async ({ page }) => {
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
  // The page's clock, so five minutes can pass at once.
  await page.clock.install();

  await page.setViewportSize({ width: 1280, height: 720 });
  const address = '/#/projects';
  await page.goto(address);
  await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible({ timeout: 15000 });
  expect(seen.rewritten).toBe(true);
  // Nothing is asked at load: a page just loaded is the server's build.
  expect(asked).toBe(0);
  const dialog = page.getByRole('dialog', { name: NEW_VERSION });
  await expect(dialog).toHaveCount(0);
  // No line in the header any more.
  await expect(page.locator('header').getByRole('button', { name: 'Reload' })).toHaveCount(0);

  // Five minutes with the tab in view: asked once, and the dialog.
  await page.clock.fastForward('05:00');
  await expect(dialog).toBeVisible();
  expect(asked).toBe(1);
  await expect(dialog).toContainText(RELOAD_TO_KEEP_WORKING);
  await expect(dialog.getByRole('button')).toHaveCount(1);
  const reload = dialog.getByRole('button', { name: 'Reload', exact: true });
  await expect(reload).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/new-version-dialog.png` });

  // Nothing dismisses it: not Esc, not a click outside, not a click on the
  // page behind (a link in the header), and Tab stays inside it.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await page.mouse.click(10, 700);
  await expect(dialog).toBeVisible();
  // Hidden from the accessibility tree while the dialog is open, so found by
  // its text.
  await expect(page.locator('header').getByRole('link', { name: 'Vocabularies' })).toHaveCount(0);
  const link = page.locator('header a', { hasText: 'Vocabularies' });
  const box = await link.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(dialog).toBeVisible();
  expect(new URL(page.url()).hash).toBe('#/projects');
  for (let i = 0; i < 4; i += 1) {
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  }
  // Time does not take it away either, and nothing more is asked.
  await page.clock.fastForward('10:00');
  await expect(dialog).toBeVisible();
  expect(asked).toBe(1);

  // Reload is the page's own: the same address, a fresh page, no dialog yet.
  const url = page.url();
  await page.evaluate(() => {
    window.__beforeReload = true;
  });
  await reload.click();
  await expect.poll(() => page.evaluate(() => window.__beforeReload ?? false)).toBe(false);
  await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible({ timeout: 15000 });
  expect(page.url()).toBe(url);
  await expect(dialog).toHaveCount(0);

  // This reload brought back the same build (here the route still gives it,
  // as a cached page would). The next check says so once, and Close ends it,
  // rather than asking for one reload after another.
  await page.clock.fastForward('05:00');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(STILL_OLD);
  await expect(dialog.getByRole('button')).toHaveText(['Close', 'Reload']);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
  await page.clock.fastForward('10:00');
  await expect(dialog).toHaveCount(0);
});

test('a tab shown again asks at once, and a page with text typed may save it first', async ({
  page,
}) => {
  await seedAuth(page);
  await giveThePageABuild(page);
  await page.route(/\/health$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, version: '0.0.0-alpha.0', commit: 'another-build' }),
    }),
  );
  await page.clock.install();
  await page.goto(`/#/projects/${ctx.projectId}/documents/${ctx.documentId}?tab=analyze`);
  await expect(page.getByRole('tab', { name: 'Analyze' })).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('Loading…')).toHaveCount(0, { timeout: 15000 });

  // Text typed and not saved: a comment on the document, not sent.
  await page.getByRole('tab', { name: 'Comments' }).click();
  const composer = page.getByRole('textbox', { name: 'Add a comment', exact: true }).first();
  await composer.fill('Not sent yet');

  const dialog = page.getByRole('dialog', { name: NEW_VERSION });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(NOT_SAVED_SENTENCE);
  await expect(dialog.getByRole('button')).toHaveText(['Not yet', 'Reload']);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/new-version-dialog-draft.png` });

  // Not yet hides it, and the text is still there to save.
  await dialog.getByRole('button', { name: 'Not yet' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(composer).toHaveValue('Not sent yet');
  // Two minutes later it is back.
  await page.clock.fastForward('01:50');
  await expect(dialog).toHaveCount(0);
  await page.clock.fastForward('00:15');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(NOT_SAVED_SENTENCE);
});
