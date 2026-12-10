import PlaidClient, { ROLES, cpSlice } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject, roleOf } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// Transcribing before diarization: segments with no speaker made to overlap,
// by a typed time and by a drag on the timeline, are saved, and each one
// without a speaker in the overlap is given a placeholder, Speaker 1, Speaker
// 2, read back from the server. A throwaway project.

let client;
let projectId;
let documentId;

const SHOTS = process.env.MEDIAFIX_OUT;

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `media overlap ${Date.now()}`,
    docName: 'overlap',
    body: '',
  }));
  await client.documents.uploadMedia(
    documentId,
    new File([wavBytes(12)], 'overlap.wav', { type: 'audio/wav' }),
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
      regions: [1, 3, 4, 6],
      dismissed: [],
    },
  });
});

const segments = async () => {
  const raw = await client.documents.get(documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = tl.tokenLayers.find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT);
  return (layer?.tokens || [])
    .map((tok) => [
      cpSlice(tl.text.body, tok.begin, tok.end),
      tok.metadata.timeBegin,
      tok.metadata.timeEnd,
      tok.metadata.speaker ?? null,
    ])
    .sort((a, b) => a[1] - b[1] || a[2] - b[2]);
};

test('segments with no speaker overlap and are given placeholder speakers', async ({ page }) => {
  test.setTimeout(120_000);
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  const proposal = (time) => page.getByLabel(`Proposed segment at ${time}, text`);
  await expect(proposal('0:01.000')).toBeVisible({ timeout: 20000 });
  await proposal('0:01.000').fill('uno');
  await proposal('0:01.000').press('Enter');
  await expect(page.getByLabel('Segment 1 text')).toHaveValue('uno', { timeout: 10000 });
  await proposal('0:04.000').fill('dos');
  await proposal('0:04.000').press('Enter');
  await expect(page.getByLabel('Segment 2 text')).toHaveValue('dos', { timeout: 10000 });
  await expect.poll(segments).toEqual([
    ['uno', 1, 3, null],
    ['dos', 4, 6, null],
  ]);

  // The second's start typed back into the first.
  const start = page.getByLabel('Segment 2 start seconds');
  await start.click();
  await start.fill('02');
  await start.press('Enter');
  await expect.poll(segments).toEqual([
    ['uno', 1, 3, 'Speaker 1'],
    ['dos', 2, 6, 'Speaker 2'],
  ]);
  await expect(page.getByLabel('Segment 1 speaker')).toHaveValue('Speaker 1');
  await expect(page.getByLabel('Segment 2 speaker')).toHaveValue('Speaker 2');

  // A new segment dragged out over the second: Speaker 2 is taken there.
  const pps = Number(
    (
      await page
        .getByText(/\d+px\/s/)
        .first()
        .textContent()
    ).match(/\d+/)[0],
  );
  const track = page.locator('[data-timeline="track"]');
  const box = await track.boundingBox();
  const scroll = await page.evaluate(
    () => document.querySelector('[data-timeline="track"]').parentElement.scrollLeft,
  );
  const xAt = (s) => box.x + s * pps - scroll;
  const y = box.y + box.height - 6;
  await page.mouse.move(xAt(8), y);
  await page.mouse.down();
  await page.mouse.move(xAt(6.5), y, { steps: 5 });
  await page.mouse.move(xAt(5), y, { steps: 5 });
  await page.mouse.up();
  const text = page.getByPlaceholder('Text of this segment');
  await expect(text).toBeVisible({ timeout: 5000 });
  await text.fill('tres');
  await text.press('Control+Enter');
  await expect
    .poll(async () => (await segments()).find((s) => s[0] === 'tres')?.[3])
    .toBe('Speaker 1');
  const made = (await segments()).find((s) => s[0] === 'tres');
  expect(made[1]).toBeCloseTo(5, 1);
  expect(made[2]).toBeCloseTo(8, 1);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/overlap-speakers.png` });
});
