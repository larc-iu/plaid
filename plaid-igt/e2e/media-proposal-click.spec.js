import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// A click on a speech-detection proposal on the timeline lands in its row,
// the second click as the first. A drag over a proposal or a segment marks a
// stretch, which the new-segment row under the transcript takes. A throwaway
// project.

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

test('a click on a proposal focuses its row and a drag over one marks a stretch for the new row', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  const row = (time) => page.getByLabel(`Proposed segment at ${time}, text`);
  await expect(row('0:01.000')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('[data-vad-proposal]')).toHaveCount(3);
  const track = page.locator('[data-timeline="track"]');
  const at = async (sec) => {
    const box = await track.boundingBox();
    const width = await track.evaluate((el) => el.scrollWidth);
    return [box.x + (sec / 12) * width, box.y + box.height / 2];
  };
  const newRow = page.locator('[data-new-segment]');

  // Every click lands in the proposal's row, and nothing opens over the
  // timeline: there is no popover any more.
  const block = page.locator('[data-vad-proposal]').first();
  for (const n of [1, 2, 3]) {
    await block.click();
    await expect(row('0:01.000'), `click ${n}`).toBeFocused();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  await page.keyboard.type('ka');
  await expect(row('0:01.000')).toHaveValue('ka');

  // A drag inside a proposal marks a stretch, which the new-segment row takes
  // with the caret, and stores nothing. Escape lets it go.
  const drag = async (from, to) => {
    await page.mouse.move(...(await at(from)));
    await page.mouse.down();
    await page.mouse.move(...(await at(to)), { steps: 8 });
    await page.mouse.up();
  };
  await drag(4.5, 5.5);
  await expect(newRow).toHaveAttribute('data-new-segment', 'stretch');
  await expect(page.getByLabel('New segment text')).toBeFocused();
  await expect(page.locator('[data-selection-strip]')).toContainText('0:04.5');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(newRow).toHaveAttribute('data-new-segment', 'playback');

  // The same over a segment: the typed proposal at 1 s is one now.
  await expect(page.getByLabel('Segment 1 text')).toBeVisible({ timeout: 10000 });
  await drag(1.5, 2.5);
  await expect(newRow).toHaveAttribute('data-new-segment', 'stretch');
  await expect(page.getByLabel('New segment text')).toBeFocused();
});
