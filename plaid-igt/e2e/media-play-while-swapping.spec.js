import { test, expect, seedAuth } from './fixtures.js';
import { mediaProject, openMedia } from './mediaFixture.js';

// The whole recording, once it is read, is handed to the player at its next
// pause (PLAY_FROM_FILE_LIMIT in useMediaOperations). A play asked for while
// the player takes it, as by a quick second Shift+Space or a click on Play,
// was lost, and the recording stayed paused. The file is held back here until
// the recording plays, so the first pause is always that moment. A throwaway
// project.

let ctx;
test.beforeAll(async () => {
  ctx = await mediaProject({
    name: 'media play while swapping',
    body: 'uno',
    segments: [{ text: 'uno', b: 1, e: 9 }],
    seconds: 10,
  });
});

test.afterAll(async () => {
  await ctx?.client.projects.delete(ctx.projectId).catch(() => {});
});

const state = (page) =>
  page.evaluate(() => {
    const el = document.querySelector('video');
    return { t: el.currentTime, paused: el.paused, file: el.currentSrc.startsWith('blob:') };
  });

// Opens the tab with the whole-file read held. `letGo` sends it on its way
// and waits until the page has it.
const openHeld = async (page) => {
  let letGo;
  const gate = new Promise((resolve) => {
    letGo = resolve;
  });
  await page.route(/\/media\?/, async (route) => {
    const request = route.request();
    if (request.resourceType() === 'fetch' && !request.headers().range) await gate;
    await route.continue();
  });
  await seedAuth(page);
  await page.addInitScript(() => {
    localStorage.setItem('plaid_igt_play_on_focus', 'false');
    // The page makes the file's URL once it has read it.
    const make = URL.createObjectURL.bind(URL);
    window.__files = 0;
    URL.createObjectURL = (blob) => {
      window.__files += 1;
      return make(blob);
    };
  });
  await openMedia(page, ctx.projectId, ctx.documentId);
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeEnabled({
    timeout: 15_000,
  });
  return async () => {
    const before = await page.evaluate(() => window.__files);
    letGo();
    await expect.poll(() => page.evaluate(() => window.__files)).toBeGreaterThan(before);
  };
};

test('Shift+Space pressed again as the player takes the whole file plays on from the pause', async ({
  page,
}) => {
  const letGo = await openHeld(page);
  const row = page.getByLabel('Segment 1 text');
  await row.click();
  await row.press('Shift+Space');
  await expect.poll(async () => (await state(page)).t).toBeGreaterThan(1.5);
  await letGo();
  expect((await state(page)).file).toBe(false);
  // The second press comes as the player drops the link for the file.
  await page.evaluate(() => {
    const el = document.querySelector('video');
    el.addEventListener('pause', () => (window.__pausedAt = el.currentTime), {
      once: true,
      capture: true,
    });
    el.addEventListener(
      'emptied',
      () =>
        document.activeElement.dispatchEvent(
          new KeyboardEvent('keydown', {
            code: 'Space',
            key: ' ',
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          }),
        ),
      { once: true },
    );
  });
  await row.press('Shift+Space');
  await expect.poll(async () => (await state(page)).file).toBe(true);
  await expect.poll(async () => (await state(page)).paused).toBe(false);
  const pausedAt = await page.evaluate(() => window.__pausedAt);
  await expect.poll(async () => (await state(page)).t).toBeGreaterThan(pausedAt);
  await row.press('Shift+Space');
  await expect.poll(async () => (await state(page)).paused).toBe(true);
});

test('Play clicked as the player takes the whole file plays on from the pause', async ({
  page,
}) => {
  const letGo = await openHeld(page);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(async () => (await state(page)).t).toBeGreaterThan(0.5);
  await letGo();
  await page.evaluate(() => {
    const el = document.querySelector('video');
    el.addEventListener(
      'emptied',
      () => document.querySelector('[data-player] [aria-label="Play"]').click(),
      { once: true },
    );
  });
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect.poll(async () => (await state(page)).file).toBe(true);
  await expect.poll(async () => (await state(page)).paused).toBe(false);
  await expect.poll(async () => (await state(page)).t).toBeGreaterThan(0.5);
});
