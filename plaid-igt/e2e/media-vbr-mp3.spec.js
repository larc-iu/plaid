import { readFileSync } from 'node:fs';
import { test, expect, seedAuth } from './fixtures.js';
import { mediaProject, openMedia } from './mediaFixture.js';
import { heard, keepSound } from './heardSound.js';

// A segment of an MP3 of variable bitrate plays the sound at its times, on the
// Media tab and on Analyze. The browser's own seek in such a file is off, by
// up to 0.7 s in this one and by seconds in a longer one, while its clock says
// it is where it was sent (a user's report, 2026-12-26). The sound itself is
// checked: the recording is a tone that rises 16 Hz a second from 300 Hz, with
// bursts of noise above it to make the bitrate vary. A throwaway project.

const PITCH = { base: 300, slope: 16 };
const SEGMENTS = [
  { text: 'uno', b: 51, e: 52.5 },
  { text: 'dos', b: 130, e: 131.2 },
  { text: 'tres', b: 168.4, e: 169.6 },
];
const WITHIN = 0.08;

let ctx;
test.beforeAll(async () => {
  const bytes = readFileSync(new URL('./media-fixtures/pitch-vbr-200s.mp3', import.meta.url));
  ctx = await mediaProject({
    name: 'media vbr mp3',
    body: 'uno dos tres',
    segments: SEGMENTS,
    recording: new File([bytes], 'pitch.mp3', { type: 'audio/mpeg' }),
  });
});
test.afterAll(async () => {
  await ctx?.client.projects.delete(ctx.projectId).catch(() => {});
});

const expectHeard = async (page, { b, e }) => {
  // What the sound card has yet to take is still on its way.
  await page.waitForTimeout(300);
  const times = await heard(page, PITCH);
  console.log(`${b} to ${e} s: heard ${times?.start.toFixed(2)} to ${times?.end.toFixed(2)}`);
  expect(times).not.toBeNull();
  expect(Math.abs(times.start - b)).toBeLessThan(WITHIN);
  expect(Math.abs(times.end - e)).toBeLessThan(WITHIN);
};

test('a segment played on the Media tab is the sound at its times', async ({ page }) => {
  test.setTimeout(90_000);
  await seedAuth(page);
  await keepSound(page);
  await openMedia(page, ctx.projectId, ctx.documentId);
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeEnabled({
    timeout: 20_000,
  });
  for (const [i, segment] of SEGMENTS.entries()) {
    const row = page.getByLabel(`Segment ${i + 1} text`);
    await row.click();
    await row.press('Shift+Space');
    await expect(page.getByLabel('Pause segment')).toHaveCount(1);
    await expect(page.getByLabel('Pause segment')).toHaveCount(0, { timeout: 10_000 });
    await expectHeard(page, segment);
    // The needle is where the sound stopped.
    expect(await page.evaluate(() => document.querySelector('video').currentTime)).toBeCloseTo(
      segment.e,
      2,
    );
  }
});

test('nothing plays until the whole of such a recording is read, and the player says so', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await seedAuth(page);
  let letThrough;
  const held = new Promise((resolve) => (letThrough = resolve));
  // The whole-file read is the one that is not the element's and asks for no
  // range.
  await page.context().route(/\/media\?.*media-token=/, async (route) => {
    const request = route.request();
    if (request.resourceType() !== 'media' && !request.headers().range) await held;
    await route.continue();
  });
  await openMedia(page, ctx.projectId, ctx.documentId);
  const play = page.getByRole('button', { name: 'Play', exact: true });
  await page.waitForFunction(() => document.querySelector('video')?.readyState >= 1);
  await expect(page.getByText('Loading media…')).toBeVisible();
  await expect(play).toBeDisabled();
  letThrough();
  await expect(play).toBeEnabled({ timeout: 20_000 });
  await expect(page.getByText('Loading media…')).toHaveCount(0);
});

test('a sentence played on Analyze is the sound at its segments’ times', async ({ page }) => {
  test.setTimeout(180_000);
  await seedAuth(page);
  await keepSound(page);
  await page.goto(`/#/projects/${ctx.projectId}/documents/${ctx.documentId}?tab=analyze`);
  const button = page.locator('.igt-sentence .igt-play').first();
  await expect(button).toHaveAttribute('aria-label', 'Play sentence', { timeout: 20_000 });
  // The one sentence runs from the first segment to the last, too long to wait
  // for: its start is what is checked.
  await button.click();
  await expect(button).toHaveAttribute('aria-label', 'Stop');
  await expect(button).not.toHaveAttribute('aria-busy', 'true', { timeout: 20_000 });
  await page.waitForTimeout(1500);
  await button.click();
  await expect(button).toHaveAttribute('aria-label', 'Play sentence');
  await page.waitForTimeout(300);
  const times = await heard(page, PITCH);
  console.log(`sentence at ${SEGMENTS[0].b} s: heard from ${times?.start.toFixed(2)}`);
  expect(Math.abs(times.start - SEGMENTS[0].b)).toBeLessThan(WITHIN);
});
