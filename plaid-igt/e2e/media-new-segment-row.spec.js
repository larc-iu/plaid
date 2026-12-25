import { test, expect, seedAuth } from './fixtures.js';
import { mediaProject, openMedia, storedSegments, timelineAt } from './mediaFixture.js';

// The New segment row, for a first-time user who made segments by dragging
// and never played (T2 M1): playback is at 0:00, before the row's start.

let made;

test.beforeAll(async () => {
  made = await mediaProject({
    name: 'new segment row',
    body: 'uno dos',
    segments: [
      { text: 'uno', b: 1, e: 2 },
      { text: 'dos', b: 3, e: 4 },
    ],
    seconds: 20,
  });
});

test.afterAll(async () => {
  if (made) await made.client.projects.delete(made.projectId).catch(() => {});
});

test('says why Enter saves nothing, and Shift+Space plays from its start', async ({ page }) => {
  await seedAuth(page);
  await openMedia(page, made.projectId, made.documentId);
  const at = () => page.evaluate(() => document.querySelector('audio, video')?.currentTime ?? null);
  await expect
    .poll(() => page.evaluate(() => document.querySelector('audio, video')?.readyState ?? 0))
    .toBeGreaterThan(0);
  await page.getByLabel('Segment 2 text').press('Enter');
  const fresh = page.getByLabel('New segment text');
  await expect(fresh).toBeFocused();

  // Typed without listening: kept, and said why.
  await fresh.fill('tres');
  await fresh.press('Enter');
  await expect(page.getByText('Playback must be past 0:04.000.')).toBeVisible();
  await expect(fresh).toHaveValue('tres');
  expect(await storedSegments(made.client, made.documentId)).toHaveLength(2);

  // Listened to from the row's start, then saved.
  expect(await at()).toBe(0);
  await fresh.press('Shift+Space');
  await expect.poll(at, { timeout: 10000 }).toBeGreaterThan(4.5);
  await fresh.press('Shift+Space');
  const end = await at();
  expect(end).toBeLessThan(10);
  await fresh.press('Enter');
  await expect
    .poll(() => storedSegments(made.client, made.documentId))
    .toEqual([
      ['uno', 1, 2, null],
      ['dos', 3, 4, null],
      ['tres', 4, expect.closeTo(end, 1), null],
    ]);
  await expect(fresh).toHaveValue('');
});

// T2 M3: five segments typed in a row, and one made by a drag in the middle:
// each is the one selected once saved, and its row is in view.
test('what is typed as soon as Existing text is pressed goes in its box', async ({ page }) => {
  await seedAuth(page);
  const own = await mediaProject({
    name: 'existing text at once',
    body: 'uno dos tres',
    segments: [{ text: 'uno', b: 1, e: 2 }],
    seconds: 20,
  });
  try {
    await openMedia(page, own.projectId, own.documentId);
    await page.getByLabel('Segment 1 text').press('Enter');
    const fresh = page.getByLabel('New segment text');
    await fresh.fill('cuatro');
    // A slow machine, where a frame comes long after the keys.
    await page.evaluate(() => {
      window.requestAnimationFrame = (fn) => setTimeout(() => fn(performance.now()), 1000);
    });
    const existing = page.getByRole('button', { name: 'Existing text' });
    await existing.click();
    await page.keyboard.press('Shift+End');
    const picked = page.getByLabel('Baseline text');
    await expect(picked).toBeFocused();
    expect(await picked.evaluate((el) => [el.selectionStart, el.selectionEnd])).toEqual([0, 9]);
    await existing.click();
    await page.keyboard.type(' cinco');
    await expect(fresh).toHaveValue('cuatro cinco');
  } finally {
    await own.client.projects.delete(own.projectId).catch(() => {});
  }
});

test('shows and selects the segment just saved', async ({ page }) => {
  const texts = Array.from({ length: 24 }, (_, i) => `w${i}x`);
  const long = await mediaProject({
    name: 'segment just saved',
    body: texts.join(' '),
    // A gap from 12 to 13 s, between the twelfth and the thirteenth.
    segments: texts.map((text, i) => ({
      text,
      b: i < 12 ? i : i + 1,
      e: i < 12 ? i + 1 : i + 2,
    })),
    seconds: 40,
  });
  try {
    await seedAuth(page);
    await openMedia(page, long.projectId, long.documentId);
    await expect
      .poll(() => page.evaluate(() => document.querySelector('audio, video')?.readyState ?? 0))
      .toBeGreaterThan(0);
    const selected = page.locator('[data-segment-id][data-selected]');
    // Wholly inside the rows' scroll box.
    const inView = () =>
      selected.evaluate((el) => {
        const row = el.getBoundingClientRect();
        const box = el.parentElement.getBoundingClientRect();
        return row.top >= box.top - 1 && row.bottom <= box.bottom + 1;
      });
    await page.getByLabel('Segment 24 text').press('Enter');
    const fresh = page.getByLabel('New segment text');
    for (const [i, text] of ['one', 'two', 'three', 'four', 'five'].entries()) {
      await page.evaluate((to) => {
        document.querySelector('audio, video').currentTime = to;
      }, 26.5 + i);
      await expect(page.locator('[data-new-segment-hint]')).toContainText(`0:${26 + i}.500`);
      await fresh.fill(text);
      await fresh.press('Enter');
      await expect(selected).toHaveCount(1);
      await expect(selected.locator('textarea')).toHaveValue(text);
      await expect.poll(inView).toBe(true);
      await expect(fresh).toBeFocused();
    }

    // The gap in the middle, by a drag.
    await page.getByLabel('Segment 12 text').click();
    // The timeline comes to the row entered. The track's own box moves with it.
    const { pps } = await timelineAt(page);
    const xAt = async (s) => (await timelineAt(page)).box.x + s * pps;
    await expect.poll(() => xAt(12.8)).toBeLessThan(1200);
    const y = (await timelineAt(page)).yIn();
    await page.mouse.move(await xAt(12.2), y);
    await page.mouse.down();
    await page.mouse.move(await xAt(12.8), y, { steps: 5 });
    await page.mouse.up();
    await page.locator('[data-new-segment="stretch"]').waitFor();
    await page
      .locator('[data-segment-id]')
      .first()
      .evaluate((el) => {
        el.parentElement.scrollTop = 0;
      });
    await fresh.fill('mid');
    await fresh.press('Enter');
    await expect(selected.locator('textarea')).toHaveValue('mid');
    await expect.poll(inView).toBe(true);
  } finally {
    await long.client.projects.delete(long.projectId).catch(() => {});
  }
});
