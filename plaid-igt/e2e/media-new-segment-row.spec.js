import { test, expect, seedAuth } from './fixtures.js';
import { mediaProject, openMedia, storedSegments } from './mediaFixture.js';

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
