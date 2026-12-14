import { test, expect, seedAuth } from './fixtures.js';
import { mediaProject, openMedia } from './mediaFixture.js';

// Playback goes on from where it was when the tab, the document or the page
// was left while it played (MEDIAHUNT MH-3). The place was kept only at a
// pause or a seek, so it came back to the start. A throwaway project.

let ctx;

test.beforeAll(async () => {
  ctx = await mediaProject({ name: 'media position', seconds: 30 });
});

test.afterAll(async () => {
  if (ctx) await ctx.client.projects.delete(ctx.projectId).catch(() => {});
});

const position = (page) => page.evaluate(() => document.querySelector('video')?.currentTime ?? 0);

const playFor = async (page, ms) => {
  await openMedia(page, ctx.projectId, ctx.documentId);
  await page.waitForFunction(() => document.querySelector('video')?.src.startsWith('blob:'));
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.waitForTimeout(ms);
  const left = await position(page);
  test.skip(left < 1, 'headless playback did not move');
  return left;
};

const backAt = async (page) => {
  await expect(page.locator('[data-timeline="track"]')).toBeVisible({ timeout: 20000 });
  await page.waitForFunction(() => document.querySelector('video')?.readyState >= 1);
  await expect.poll(() => position(page)).toBeGreaterThan(0);
  return position(page);
};

// Each test's browser is fresh, so no place is kept from another.
test.beforeEach(async ({ page }) => {
  await seedAuth(page);
});

test('a tab left while playing goes on from where it was', async ({ page }) => {
  const left = await playFor(page, 3000);
  await page.getByRole('tab', { name: 'Analyze' }).click();
  await page.getByRole('tab', { name: 'Media' }).click();
  const back = await backAt(page);
  expect(back).toBeGreaterThanOrEqual(left - 0.1);
  expect(back).toBeLessThan(left + 2);
});

test('a page reloaded while playing goes on from where it was', async ({ page }) => {
  const left = await playFor(page, 3000);
  await page.reload();
  const back = await backAt(page);
  expect(back).toBeGreaterThanOrEqual(left - 0.1);
  expect(back).toBeLessThan(left + 2);
});
