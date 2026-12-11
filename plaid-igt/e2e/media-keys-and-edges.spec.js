import PlaidClient, { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject, roleOf } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';
import { assistantHarness } from '../../plaid-ui/e2e/assistantChrome.js';

// The Media tab's single keys act only from the tab, the shared edge of two
// touching segments moves either way, a proposal's edge stops at a segment,
// Shift+Space in the New segment row plays the dragged stretch, and Home on
// the seek bar goes to the start. Two segments touching at 3 s and a proposal
// from 8 to 10 s, on a throwaway project.

let client;
let projectId;
let documentId;

const chrome = assistantHarness({
  app: 'igt',
  expect,
  client: () => client,
  userId: () => readToken().userId,
  projectId: () => projectId,
  documentPath: (id) => `/#/projects/${projectId}/documents/${id}?tab=media`,
  contentSelector: '[data-timeline="track"]',
});

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `media keys and edges ${Date.now()}`,
    docName: 'keys and edges',
    body: '',
  }));
  await client.documents.uploadMedia(
    documentId,
    new File([wavBytes(12)], 'edges.wav', { type: 'audio/wav' }),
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
      regions: [1, 3, 3, 5, 8, 10],
      dismissed: [],
    },
  });
});

test.afterAll(async () => {
  if (!projectId) return;
  await client.projects.delete(projectId).catch((e) => console.error('cleanup failed:', e.message));
});

const tenth = (t) => Math.round(t * 10) / 10;
const segments = async () => {
  const raw = await client.documents.get(documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = tl.tokenLayers.find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT);
  return (
    (layer?.tokens || [])
      // A drag is to the pixel, and the edge keeps where in its grip it was
      // pressed, so times are compared to the tenth of a second.
      .map((tok) => [tenth(tok.metadata.timeBegin), tenth(tok.metadata.timeEnd)])
      .sort((a, b) => a[0] - b[0])
  );
};
const keptRegions = async () =>
  ((await client.documents.get(documentId)).metadata?.speechDetection?.regions ?? []).map(tenth);

test('keys act from the tab only, and edges move as the review asked', async ({ page }) => {
  test.setTimeout(120_000);
  await chrome.withAssistant(page);
  await seedAuth(page);
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  const proposal = (time) => page.getByLabel(`Proposed segment at ${time}, text`);
  await expect(proposal('0:01.000')).toBeVisible({ timeout: 20000 });
  await proposal('0:01.000').fill('one');
  await proposal('0:01.000').press('Enter');
  await expect(page.getByLabel('Segment 1 text')).toHaveValue('one', { timeout: 10000 });
  await proposal('0:03.000').fill('two');
  await proposal('0:03.000').press('Enter');
  await expect(page.getByLabel('Segment 2 text')).toHaveValue('two', { timeout: 10000 });
  await expect.poll(segments).toEqual([
    [1, 3],
    [3, 5],
  ]);

  const track = page.locator('[data-timeline="track"]');
  const x = async (sec) => {
    const box = await track.boundingBox();
    const width = await track.evaluate((el) => el.scrollWidth);
    return box.x + (sec / 12) * width;
  };
  const y = async () => {
    const box = await track.boundingBox();
    return box.y + box.height / 2;
  };
  const drag = async (fromX, toX) => {
    await page.mouse.move(fromX, await y());
    await page.mouse.down();
    await page.mouse.move(toX, await y(), { steps: 8 });
    await page.mouse.up();
  };

  // REV M2: with segment 1 selected, S, M and Shift+M typed on a
  // header link or on a button of the assistant's panel do nothing.
  await page.mouse.click(await x(2), await y());
  const rowOf = (n) =>
    page.locator('[data-segment-id]').filter({ has: page.getByLabel(`Segment ${n} text`) });
  await expect(rowOf(1)).toHaveAttribute('data-selected', '');
  const header = page.getByRole('banner').getByRole('link', { name: 'Vocabularies' });
  await header.focus();
  for (const key of ['s', 'm', 'Shift+M']) await page.keyboard.press(key);
  await chrome.openDock(page);
  const panelButton = chrome.panelOf(page).getByRole('button').first();
  await panelButton.focus();
  for (const key of ['s', 'm', 'Shift+M']) await page.keyboard.press(key);
  await page.waitForTimeout(500);
  expect(await segments()).toEqual([
    [1, 3],
    [3, 5],
  ]);
  expect(await keptRegions()).toEqual([1, 3, 3, 5, 8, 10]);
  // The panel stays open: the timeline beside it is narrower, which is all.

  // REV M6: at the shared edge, a press just left of the line moves segment
  // 1's end, and one just right of it segment 2's start.
  await drag((await x(3)) - 2, await x(2.5));
  await expect.poll(segments).toEqual([
    [1, 2.5],
    [3, 5],
  ]);
  await drag((await x(3)) + 2, await x(2.5));
  await expect.poll(segments).toEqual([
    [1, 2.5],
    [2.5, 5],
  ]);
  // The shared edge is where the first drag left it, to the pixel.
  const [, second] = await client.documents.get(documentId, true).then((raw) =>
    raw.textLayers
      .find((l) => roleOf(l) === ROLES.BASELINE)
      .tokenLayers.find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT)
      .tokens.map((tok) => tok.metadata.timeBegin)
      .sort((a, b) => a - b),
  );
  await drag((await x(second)) + 2, await x(2.8));
  await expect.poll(segments).toEqual([
    [1, 2.5],
    [2.8, 5],
  ]);

  // REV M3: the proposal's start dragged into segment 2 stops at its end.
  await drag((await x(8)) + 2, await x(4));
  await expect(proposal('0:05.000')).toBeVisible();
  await expect.poll(keptRegions).toEqual([1, 3, 3, 5, 5, 10]);

  // REV R2-M1: an edge no block touches is taken 3 px outside it, 3 px
  // inside it and on its line.
  await drag((await x(10)) + 3, await x(10.5));
  await expect.poll(keptRegions).toEqual([1, 3, 3, 5, 5, 10.5]);
  await drag((await x(10.5)) - 3, await x(11));
  await expect.poll(keptRegions).toEqual([1, 3, 3, 5, 5, 11]);
  await drag(await x(11), await x(11.5));
  await expect.poll(keptRegions).toEqual([1, 3, 3, 5, 5, 11.5]);

  // REV R2-S1: a row whose text takes two lines is taller than a row of one,
  // and ends before the next row starts.
  const long = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ');
  await page.getByLabel('Segment 1 text').fill(long);
  await page.getByLabel('Segment 1 text').press('Enter');
  await expect(page.getByLabel('Segment 1 text')).toHaveValue(long, { timeout: 10000 });
  const one = await rowOf(2).boundingBox();
  const two = await rowOf(1).boundingBox();
  expect(two.height).toBeGreaterThan(one.height + 10);
  expect(two.y + two.height).toBeLessThanOrEqual(one.y + 0.5);
  const textBox = await page.getByLabel('Segment 1 text').boundingBox();
  expect(textBox.y + textBox.height).toBeLessThanOrEqual(two.y + two.height + 0.5);

  // REV M1: Shift+Space in the New segment row plays the dragged stretch.
  await drag(await x(5.6), await x(7));
  const newText = page.getByLabel('New segment text');
  await expect(newText).toBeFocused();
  await page.keyboard.press('Shift+Space');
  const media = () =>
    page.evaluate(() => {
      const el = document.querySelector('audio, video');
      return { at: el.currentTime, paused: el.paused };
    });
  await expect.poll(async () => (await media()).paused).toBe(false);
  const playing = await media();
  expect(playing.at).toBeGreaterThanOrEqual(5.5);
  expect(playing.at).toBeLessThan(7.1);
  await page.keyboard.press('Shift+Space');
  await expect.poll(async () => (await media()).paused).toBe(true);
  await page.keyboard.press('Escape');

  // Home on the seek bar goes to the start, the skip buttons being gone.
  await expect(page.getByRole('button', { name: 'Skip to beginning' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Skip to end' })).toHaveCount(0);
  await page.getByRole('slider', { name: 'Playback position' }).focus();
  await page.keyboard.press('Home');
  await expect.poll(async () => (await media()).at).toBe(0);
  for (const name of ['Playback speed', 'Volume']) {
    await expect(page.getByRole('slider', { name })).toHaveCount(1);
  }

  // In a window too short for the tab the page scrolls, and the player row
  // stays at the window's top.
  await page.setViewportSize({ width: 1280, height: 480 });
  const player = page.locator('[data-media-player]');
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
  await expect.poll(async () => Math.round((await player.boundingBox()).y)).toBe(0);
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeInViewport();
});
