import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// The timeline's view and the transcript's rows as playback moves. A document
// never opened opens at 100 px/s, the zoom buttons halve and double it, and
// Fit shows the whole recording. A proposal's edge is dragged with its times
// showing, and it stays a proposal. A seek brings the row playback is in into
// view, and a reload goes on from where playback was. An emptied row says why
// it was put back, and Alt+Down from outside a row goes into one without
// scrolling the page. A throwaway project: a 62 s recording with thirty
// proposals, one a second from 1 s.

let projectId;
let documentId;

test.beforeAll(async () => {
  const client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `media timeline view ${Date.now()}`,
    docName: 'timeline view',
    body: '',
  }));
  await client.documents.uploadMedia(
    documentId,
    new File([wavBytes(62)], 'view.wav', { type: 'audio/wav' }),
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

test('the view opens at 100 px/s, follows a seek, and comes back after a reload', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  const row = (time) => page.getByLabel(`Proposed segment at ${time}, text`);
  await expect(row('0:01.000')).toBeVisible({ timeout: 20000 });
  const zoom = page.getByText(/^\d+px\/s$/);
  await expect(zoom).toHaveText('100px/s');
  const track = page.locator('[data-timeline="track"]');
  const xAt = async (sec) => {
    const box = await track.boundingBox();
    const width = await track.evaluate((el) => el.scrollWidth);
    return box.x + (sec / 62) * width;
  };
  const yMid = async () => {
    const box = await track.boundingBox();
    return box.y + box.height / 2;
  };

  // A proposal's right edge, pressed just inside the line, where its grip
  // is, dragged half a second on: its times show as it goes, and it stays a
  // proposal.
  await page.mouse.move((await xAt(2)) - 2, await yMid());
  await page.mouse.down();
  await page.mouse.move(await xAt(2.25), await yMid(), { steps: 4 });
  await page.mouse.move(await xAt(2.5), await yMid(), { steps: 4 });
  await expect(page.locator('[data-drag-times]')).toContainText('0:01.000');
  await expect(page.locator('[data-drag-times]')).toContainText('0:02.5');
  await page.mouse.up();
  await expect(page.locator('[data-drag-times]')).toHaveCount(0);
  await expect(page.locator('[data-vad-proposal^="vad-1.000-2.5"]')).toHaveCount(1);
  await expect(page.getByLabel('Segment 1 text')).toHaveCount(0);

  // The zoom buttons halve and double it. Fit shows the whole recording.
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await expect(zoom).toHaveText('50px/s');
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect(zoom).toHaveText('100px/s');
  await page.getByRole('button', { name: 'Fit', exact: true }).click();
  await expect(zoom).not.toHaveText('100px/s');

  // A click on the gap at 54.2 s seeks there. Alt+Down goes into the row
  // after it, which comes into view, the page not moving. With the caret in
  // no row, a seek brings the row playback is in into view.
  await expect(row('0:55.000')).not.toBeInViewport();
  await page.mouse.click(await xAt(54.2), await yMid());
  await page.keyboard.press('Alt+ArrowDown');
  await expect(row('0:55.000')).toBeFocused();
  await expect(row('0:55.000')).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.evaluate(() => document.activeElement.blur());
  await page.mouse.click(await xAt(41.5), await yMid());
  await expect(row('0:41.000')).toBeInViewport();
  await expect(row('0:55.000')).not.toBeInViewport();

  // A reload goes on from where playback was left.
  await page.reload();
  await expect(row('0:01.000')).toBeAttached({ timeout: 20000 });
  await expect
    .poll(() => page.evaluate(() => document.querySelector('audio, video')?.currentTime))
    .toBeCloseTo(41.5, 0);
});

test('an emptied row says why it is put back', async ({ page }) => {
  test.setTimeout(90_000);
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  const first = page.getByLabel(/^Proposed segment at 0:01\.000, text$/);
  await expect(first).toBeVisible({ timeout: 20000 });
  await first.fill('ka');
  await first.press('Enter');
  const text = page.getByLabel('Segment 1 text');
  await expect(text).toHaveValue('ka', { timeout: 10000 });
  await text.fill('');
  await text.press('Enter');
  await expect(page.getByText('A segment needs text. Delete it with the bin.')).toBeVisible();
  await expect(text).toHaveValue('ka');
});
