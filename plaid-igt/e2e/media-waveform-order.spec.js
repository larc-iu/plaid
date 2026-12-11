import PlaidClient, { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject, roleOf } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';

// The transcript and the timeline's segments come from the document alone,
// so they are on screen, and the rows take typing, while the recording's
// bytes have not come: not for the player, and not for the waveform. Here the
// recording is held back for good, and the length the timeline lays out with
// is the one the server read from the file at upload. A throwaway project.

let projectId;
let documentId;

test.beforeAll(async () => {
  const client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `media waveform order ${Date.now()}`,
    docName: 'waveform order',
    body: 'uno dos tres',
  }));
  await client.documents.uploadMedia(
    documentId,
    new File([wavBytes(12)], 'order.wav', { type: 'audio/wav' }),
  );
  const raw = await client.documents.get(documentId, true);
  expect(raw.mediaDuration).toBeCloseTo(12, 1);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = tl.tokenLayers.find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT);
  const text = tl.text.id;
  await client.tokens.bulkCreate(
    [
      [0, 3, 1, 3],
      [4, 7, 4, 6],
      [8, 12, 8, 10],
    ].map(([begin, end, timeBegin, timeEnd]) => ({
      tokenLayerId: layer.id,
      text,
      begin,
      end,
      metadata: { timeBegin, timeEnd },
    })),
  );
});

test('rows and segment blocks show, and a row takes typing, before the recording arrives', async ({
  page,
}) => {
  test.setTimeout(60_000);
  // The recording itself, through its link, never answers, and nor does its
  // envelope, which would draw the waveform. The link does.
  await page.route(/\/media(\/envelope)?\?/, () => {});
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);

  const rows = page.locator('[data-segment-id] textarea');
  await expect(rows).toHaveCount(3, { timeout: 20000 });
  const track = page.locator('[data-timeline="track"]');
  await expect(track.getByText('dos', { exact: true })).toBeVisible();
  await expect(track.getByText('tres', { exact: true })).toBeVisible();
  // Nothing of the recording has come: no length from the element, and no
  // waveform drawn.
  expect(
    await page.evaluate(() => {
      const el = document.querySelector('audio, video');
      return el ? el.readyState : 0;
    }),
  ).toBe(0);
  await expect(track.locator('canvas')).toHaveCount(0);

  await rows.nth(1).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' y');
  await expect(rows.nth(1)).toHaveValue('dos y');
  await page.keyboard.press('Escape');
});
