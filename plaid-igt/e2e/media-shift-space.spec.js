import PlaidClient, { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject, roleOf } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// Shift+Space is one press, one action, read from the element itself (the
// owner, 2026-12-12: "shift space is flaky in media: somehow it appears to do
// nothing while still toggling the play/pause button"). Three ways it was:
// in a row during free playback it played the row's segment on, so nothing
// changed but the row's button. A held key toggled once per repeat. And a
// split at playback while paused ended the kept stretch where playback rests,
// so the next play stopped at once. A pause still keeps the stretch (pause and
// resume, not replay): Space and the Play button play on inside it, and Loop
// goes on looping. One segment from 0.5 to 4.062 s and a proposal, on a
// throwaway project, with real key events.

let client;
let projectId;
let documentId;

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `media shift space ${Date.now()}`,
    docName: 'shift space',
    body: '',
  }));
  await client.documents.uploadMedia(
    documentId,
    new File([wavBytes(30)], 'shift-space.wav', { type: 'audio/wav' }),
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
      regions: [0.5, 4.062, 9, 12.386],
      dismissed: [],
    },
  });
});

const segmentTimes = async () => {
  const raw = await client.documents.get(documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = tl.tokenLayers.find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT);
  return (layer?.tokens || []).map((tok) => [tok.metadata.timeBegin, tok.metadata.timeEnd]);
};

test.afterAll(async () => {
  if (!projectId) return;
  await client.projects.delete(projectId).catch((e) => console.error('cleanup failed:', e.message));
});

test('Shift+Space plays or pauses once per press, whatever was played before', async ({ page }) => {
  test.setTimeout(120_000);
  await seedAuth(page);
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  const proposal = page.getByLabel('Proposed segment at 0:00.500, text');
  await expect(proposal).toBeVisible({ timeout: 20000 });
  await proposal.fill('one');
  await proposal.press('Enter');
  const text = page.getByLabel('Segment 1 text');
  await expect(text).toHaveValue('one', { timeout: 10000 });

  const media = () =>
    page.evaluate(() => {
      const el = document.querySelector('audio, video');
      return { at: el.currentTime, paused: el.paused };
    });
  const playButton = page.getByRole('button', { name: /^(Play|Pause)$/ });
  const rowButton = page
    .locator('[data-segment-id]')
    .filter({ has: text })
    .getByRole('button', { name: /^(Play|Pause) segment$/ });
  // What the element does, held 300 ms after the key went up, and the button
  // saying the same.
  const settled = async (paused) => {
    await page.waitForTimeout(300);
    expect((await media()).paused).toBe(paused);
    await expect(playButton).toHaveAccessibleName(paused ? 'Play' : 'Pause');
  };
  const pauseNow = async () => {
    await page.evaluate(() => document.querySelector('audio, video').pause());
    await expect.poll(async () => (await media()).paused).toBe(true);
  };
  const toStart = async () => {
    await page.getByRole('slider', { name: 'Playback position' }).focus();
    await page.keyboard.press('Home');
    await expect.poll(async () => (await media()).at).toBe(0);
  };
  const held = async (repeats) => {
    await page.keyboard.down('Shift');
    await page.keyboard.down('Space');
    for (let i = 0; i < repeats; i++) {
      await page.waitForTimeout(40);
      await page.keyboard.down('Space'); // a repeat: the key is already down
    }
    await page.keyboard.up('Space');
    await page.keyboard.up('Shift');
  };

  // 1. Free playback from the Play button, into the segment, then Shift+Space
  // with the caret in its row: it pauses, and the row's button says Play.
  await toStart();
  await playButton.click();
  await expect.poll(async () => (await media()).at, { timeout: 10000 }).toBeGreaterThan(1);
  await text.focus();
  await page.keyboard.press('Shift+Space');
  await settled(true);
  await expect(rowButton).toHaveAccessibleName('Play segment');
  // And the next press plays the segment on from there.
  const pausedAt = (await media()).at;
  await page.keyboard.press('Shift+Space');
  await settled(false);
  expect((await media()).at).toBeGreaterThan(pausedAt);
  await expect(rowButton).toHaveAccessibleName('Pause segment');
  await pauseNow();

  // 2. A held key acts once, in a row and on the page: four keydowns, the
  // last three repeats, played and paused four times before.
  await text.focus();
  await held(3);
  await settled(false);
  await page.evaluate(() => document.activeElement.blur());
  await held(3);
  await settled(true);
  // Nothing was typed into the row.
  await expect(text).toHaveValue('one');

  // 3. Played from the row and paused partway with Space on the page, then
  // Space again: it plays on from there and stops at the segment's end.
  await toStart();
  await text.focus();
  await page.keyboard.press('Shift+Space');
  await expect.poll(async () => (await media()).at, { timeout: 10000 }).toBeGreaterThan(1);
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('Space');
  await settled(true);
  const restAt = (await media()).at;
  await page.keyboard.press('Space');
  await settled(false);
  expect((await media()).at).toBeGreaterThan(restAt);
  await expect.poll(async () => (await media()).paused, { timeout: 10000 }).toBe(true);
  expect((await media()).at).toBeCloseTo(4.062, 1);

  // 4. Loop on, played from the row, paused and played again with the Play
  // button: it goes on looping inside the segment, and the row says so.
  const loop = page.getByRole('button', { name: 'Loop segment' });
  await loop.click();
  await toStart();
  await text.focus();
  await page.keyboard.press('Shift+Space');
  await expect.poll(async () => (await media()).at, { timeout: 10000 }).toBeGreaterThan(1);
  await playButton.click();
  await settled(true);
  await playButton.click();
  await settled(false);
  await expect(rowButton).toHaveAccessibleName('Pause segment');
  // Sampled every 50 ms: the default poll slows to once a second, and a loop
  // 3.5 s long spends too little of each round near its end to be caught there.
  const often = { timeout: 15000, intervals: [50] };
  await expect.poll(async () => (await media()).at, often).toBeGreaterThan(3);
  await expect.poll(async () => (await media()).at, often).toBeLessThan(2);
  expect((await media()).paused).toBe(false);
  await expect(rowButton).toHaveAccessibleName('Pause segment');
  await loop.click();
  await pauseNow();

  // 5. Paused partway through the segment and split there with S, then
  // the Play button: it plays on past the split, where it stopped at once.
  await toStart();
  await text.focus();
  await page.keyboard.press('Shift+Space');
  await expect.poll(async () => (await media()).at, { timeout: 10000 }).toBeGreaterThan(1.5);
  await page.keyboard.press('Shift+Space');
  await settled(true);
  const splitAt = (await media()).at;
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('s');
  // Split in time: the segment no longer runs from 0.5 to 4.062.
  await expect.poll(segmentTimes, { timeout: 10000 }).not.toEqual([[0.5, 4.062]]);
  await playButton.click();
  await settled(false);
  expect((await media()).at).toBeGreaterThan(splitAt + 0.1);
  await pauseNow();
});
