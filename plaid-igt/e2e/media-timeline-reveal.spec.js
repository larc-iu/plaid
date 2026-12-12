import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// A row entered while playback rests brings its block into view on the
// timeline, its start a quarter of the way in, when it is not wholly in view
// already. Playback and the zoom stay. A click on a block partly out of view
// moves nothing, nor does anything move after a scroll by hand until the next
// row is entered. The view is kept as it is left. A 62 s recording with
// thirty proposals, one a second from 1 s, on a throwaway project.

let client;
let projectId;
let documentId;

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `media timeline reveal ${Date.now()}`,
    docName: 'timeline reveal',
    body: '',
  }));
  await client.documents.uploadMedia(
    documentId,
    new File([wavBytes(62)], 'reveal.wav', { type: 'audio/wav' }),
  );
  const media = await fetch(`${CORE}/api/v1/documents/${documentId}/media`, {
    headers: { Authorization: `Bearer ${readToken().token}` },
  });
  expect(media.ok).toBe(true);
  const before = (await client.documents.get(documentId)).metadata || {};
  await client.documents.setMetadata(documentId, {
    ...before,
    speechDetection: {
      media: await mediaFingerprint(await media.blob()),
      method: 'builtin:silero',
      regions: Array.from({ length: 30 }, (_, i) => [i * 2 + 1, i * 2 + 2]).flat(),
      dismissed: [],
    },
  });
});

test.afterAll(async () => {
  if (!projectId) return;
  await client.projects.delete(projectId).catch((e) => console.error('cleanup failed:', e.message));
});

test('a row entered brings its block into view on the timeline, and nothing else moves it', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await seedAuth(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  const row = (time) => page.getByLabel(`Proposed segment at ${time}, text`);
  await expect(row('0:01.000')).toBeVisible({ timeout: 20000 });
  const zoom = page.getByText(/^\d+px\/s$/);
  await expect(zoom).toHaveText('100px/s');
  const track = page.locator('[data-timeline="track"]');
  const scroller = track.locator('xpath=..');
  const scrollLeft = () => scroller.evaluate((el) => Math.round(el.scrollLeft));
  const width = await scroller.evaluate((el) => el.clientWidth);
  const playback = () => page.evaluate(() => document.querySelector('audio, video').currentTime);
  // Where the view rests with a block's start a quarter of the way in.
  const quarter = (sec) => Math.round(sec * 100 - width * 0.25);
  const near = (want) =>
    expect.poll(async () => Math.abs((await scrollLeft()) - want)).toBeLessThan(3);

  expect(await scrollLeft()).toBe(0);
  expect(await playback()).toBe(0);

  // A click in a far row's text (41 s): its block comes in, a quarter of the
  // way in. Playback and the zoom stay where they were.
  await row('0:41.000').click();
  await near(quarter(41));
  expect(await playback()).toBe(0);
  await expect(zoom).toHaveText('100px/s');

  // The next row (43 s) is wholly in view: Alt+Down moves nothing.
  await page.keyboard.press('Alt+ArrowDown');
  await expect(row('0:43.000')).toBeFocused();
  await page.waitForTimeout(300);
  await near(quarter(41));

  // The view is kept: back after a reload.
  await page.waitForTimeout(700);
  await page.reload();
  await expect(row('0:01.000')).toBeVisible({ timeout: 20000 });
  await near(quarter(41));

  // Out of the rows, the wheel scrolls the view by hand, to end at 55.5 s,
  // inside the proposal from 55 to 56 s, and it stays there.
  await page.locator('body').click({ position: { x: 2, y: 2 } });
  const t = await track.boundingBox();
  const s = await scroller.boundingBox();
  await page.mouse.move(s.x + 300, t.y + 50);
  await page.mouse.wheel(0, 5550 - width - (await scrollLeft()));
  await expect.poll(scrollLeft).toBe(5550 - width);
  await page.waitForTimeout(500);
  expect(await scrollLeft()).toBe(5550 - width);

  // A click on that proposal, partly out of view, selects it and moves
  // nothing: brought in, it jumped away from the pointer.
  await page.mouse.click(s.x + 1 + width - 10, t.y + 50);
  await expect(page.locator('[data-segment-id]').filter({ has: row('0:55.000') })).toHaveAttribute(
    'data-selected',
    '',
  );
  await page.waitForTimeout(300);
  expect(await scrollLeft()).toBe(5550 - width);

  // Entering a row back at the start: in it comes again.
  await row('0:03.000').click();
  await near(Math.max(0, quarter(3)));

  // While the recording plays, the timeline follows playback and a row
  // entered moves nothing of its own.
  // Playback to 2.5 s, a gap, by a click on the track, then played.
  {
    const box = await scroller.boundingBox();
    const tr = await track.boundingBox();
    await page.mouse.click(box.x + 1 + 250, tr.y + 50);
  }
  await expect.poll(playback).toBeCloseTo(2.5, 1);
  await page.keyboard.press('Space');
  const moving = await expect
    .poll(playback, { timeout: 5000 })
    .toBeGreaterThan(0.2)
    .then(() => true)
    .catch(() => false);
  test.skip(!moving, 'headless playback did not move');
  await row('0:41.000').click();
  await page.waitForTimeout(400);
  expect(await scrollLeft()).toBeLessThan(1000);
  await page.keyboard.press('Shift+Space');
});
