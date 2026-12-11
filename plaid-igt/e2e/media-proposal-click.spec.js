import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// A click on a speech-detection proposal on the timeline lands in its row,
// the second click as the first, and no "New segment" popover shows on the
// way (the owner, 2026-12-11: "the bubble popping under it just
// disappears"). A drag over a proposal or a segment keeps the popover it
// opens. Each step records every time the popover opened or closed, so a
// popover shown for a frame and closed is caught. A throwaway project.

let projectId;
let documentId;

test.beforeAll(async () => {
  const client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `media proposal click ${Date.now()}`,
    docName: 'proposal click',
    body: '',
  }));
  await client.documents.uploadMedia(
    documentId,
    new File([wavBytes(12)], 'click.wav', { type: 'audio/wav' }),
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
      regions: [1, 3, 4, 6, 8, 10],
      dismissed: [],
    },
  });
});

test('a click on a proposal focuses its row and a drag over one keeps its popover', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  const row = (time) => page.getByLabel(`Proposed segment at ${time}, text`);
  await expect(row('0:01.000')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('[data-vad-proposal]')).toHaveCount(3);

  // Every change of the popover's state, in order.
  await page.evaluate(() => {
    window.__popover = [];
    let was = false;
    new MutationObserver(() => {
      const el = document.querySelector('[role="dialog"][data-media-keys]');
      const is = el?.getAttribute('data-state') === 'open';
      if (is !== was) window.__popover.push(is ? 'open' : 'closed');
      was = is;
    }).observe(document.body, { subtree: true, childList: true, attributes: true });
  });
  const popoverChanges = () => page.evaluate(() => window.__popover.splice(0));
  const track = page.locator('[data-timeline="track"]');
  const at = async (sec) => {
    const box = await track.boundingBox();
    const width = await track.evaluate((el) => el.scrollWidth);
    return [box.x + (sec / 12) * width, box.y + box.height / 2];
  };

  // The first click selects the proposal through its row, and the second
  // lands inside that selection, which is where the popover used to open.
  const block = page.locator('[data-vad-proposal]').first();
  for (const n of [1, 2, 3]) {
    await block.click();
    await expect(row('0:01.000'), `click ${n}`).toBeFocused();
    await page.waitForTimeout(300);
    expect(await popoverChanges(), `click ${n}`).toEqual([]);
  }
  await page.keyboard.type('ka');
  await expect(row('0:01.000')).toHaveValue('ka');

  // A drag inside a proposal makes a stretch, and its popover stays.
  const drag = async (from, to) => {
    await page.mouse.move(...(await at(from)));
    await page.mouse.down();
    await page.mouse.move(...(await at(to)), { steps: 8 });
    await page.mouse.up();
  };
  await drag(4.5, 5.5);
  const popover = page.getByRole('dialog').filter({ hasText: 'New segment' });
  await expect(popover).toBeVisible();
  await page.waitForTimeout(300);
  await expect(popover).toBeVisible();
  await expect(popover.getByPlaceholder('Text of this segment')).toBeFocused();
  expect(await popoverChanges()).toEqual(['open']);
  await page.keyboard.press('Escape');
  await expect(popover).toBeHidden();
  await popoverChanges();

  // The same over a segment: the typed proposal at 1 s is one now.
  await expect(page.getByLabel('Segment 1 text')).toBeVisible({ timeout: 10000 });
  await drag(1.5, 2.5);
  await expect(popover).toBeVisible();
  await page.waitForTimeout(300);
  await expect(popover).toBeVisible();
  expect(await popoverChanges()).toEqual(['open']);
});
