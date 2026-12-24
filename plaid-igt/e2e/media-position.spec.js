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

const playPastASecond = async (page) => {
  await openMedia(page, ctx.projectId, ctx.documentId);
  await page.waitForFunction(() => document.querySelector('video')?.src.startsWith('blob:'));
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(() => position(page), { timeout: 15000 }).toBeGreaterThan(1);
  return position(page);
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
  const left = await playPastASecond(page);
  await page.getByRole('tab', { name: 'Analyze' }).click();
  // Left once the player is gone. Asked before that, the checks below read the
  // Media tab not yet left, and passed or failed by how fast Analyze drew.
  await expect(page.locator('video')).toHaveCount(0, { timeout: 20000 });
  await page.getByRole('tab', { name: 'Media' }).click();
  const back = await backAt(page);
  expect(back).toBeGreaterThanOrEqual(left - 0.1);
  expect(back).toBeLessThan(left + 2);
});

// The second press was dropped while the first tab was not drawn yet, and the
// page went to Analyze. Both in one task, so Analyze cannot have drawn.
test('Analyze and Media clicked one right after the other end on Media', async ({ page }) => {
  const left = await playPastASecond(page);
  await page.evaluate(() => {
    const tabs = [...document.querySelectorAll('[role="tab"]')];
    for (const name of ['Analyze', 'Media']) {
      const tab = tabs.find((el) => el.textContent === name);
      for (const type of ['mousedown', 'mouseup', 'click'])
        tab.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
    }
  });
  // Long enough for a dropped press to show: Analyze draws well inside it.
  await page.waitForTimeout(1500);
  await expect(page.getByRole('tab', { name: 'Media' })).toHaveAttribute('aria-selected', 'true');
  expect(page.url()).toContain('tab=media');
  expect(await backAt(page)).toBeGreaterThanOrEqual(left - 0.1);
});

test('a page reloaded while playing goes on from where it was', async ({ page }) => {
  const left = await playPastASecond(page);
  await page.reload();
  const back = await backAt(page);
  expect(back).toBeGreaterThanOrEqual(left - 0.1);
  expect(back).toBeLessThan(left + 2);
});
