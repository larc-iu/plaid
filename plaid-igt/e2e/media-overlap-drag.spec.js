import PlaidClient, { ROLES, cpSlice } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject, roleOf } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// A drag that starts inside a segment is an overlap meant, also when the
// speaker saved last is that segment's. The New segment row then offers no
// speaker over the stretch, so the save is not refused for one voice
// overlapping itself, and each segment with none in the overlap is given
// "Speaker N", read back from the server. The speaker saved last is still
// offered afterwards. A click on a block still selects it. Real pointer
// events, a throwaway project.

let client;
let projectId;
let documentId;

const SHOTS = process.env.MEDIAFIX_OUT;

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `media overlap drag ${Date.now()}`,
    docName: 'overlap drag',
    body: '',
  }));
  await client.documents.uploadMedia(
    documentId,
    new File([wavBytes(20)], 'overlap-drag.wav', { type: 'audio/wav' }),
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
      regions: [1, 3, 4, 6, 12, 14],
      dismissed: [],
    },
  });
});

test.afterAll(async () => {
  if (!projectId) return;
  await client.projects.delete(projectId).catch((e) => console.error('cleanup failed:', e.message));
});

const segments = async () => {
  const raw = await client.documents.get(documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = tl.tokenLayers.find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT);
  return (layer?.tokens || [])
    .map((tok) => [
      cpSlice(tl.text.body, tok.begin, tok.end),
      // To a tenth: a pixel at the fitted zoom is a few hundredths.
      Math.round(tok.metadata.timeBegin * 10) / 10,
      Math.round(tok.metadata.timeEnd * 10) / 10,
      tok.metadata.speaker ?? null,
    ])
    .sort((a, b) => a[1] - b[1] || a[2] - b[2]);
};

test('a drag from inside a segment of the speaker saved last makes the overlap', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await seedAuth(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);

  // "one" (1 to 3 s) and "two" (4 to 6 s), both Ana's: the speaker typed for
  // "one" is offered for "two", and Ana is the speaker saved last.
  await expect(page.getByLabel('Proposed segment at 0:01.000, text')).toBeVisible({
    timeout: 20000,
  });
  await page.getByLabel('Proposed segment at 0:01.000, speaker').fill('Ana');
  for (const [time, text, n] of [
    ['0:01.000', 'one', 1],
    ['0:04.000', 'two', 2],
  ]) {
    const box = page.getByLabel(`Proposed segment at ${time}, text`);
    await box.fill(text);
    await box.press('Enter');
    await expect(page.getByLabel(`Segment ${n} text`)).toHaveValue(text, { timeout: 10000 });
  }
  await expect.poll(segments).toEqual([
    ['one', 1, 3, 'Ana'],
    ['two', 4, 6, 'Ana'],
  ]);
  await page.locator('body').click({ position: { x: 2, y: 2 } });
  await page.keyboard.press('Escape');
  const speaker = page.getByLabel('New segment speaker');
  // The New segment row, empty and left, is not drawn.
  await expect(page.locator('[data-new-segment]')).toHaveCount(0);

  // The whole recording in view.
  await page.getByRole('button', { name: 'Fit', exact: true }).click();
  const track = page.locator('[data-timeline="track"]');
  const scroller = track.locator('xpath=..');
  await expect
    .poll(async () => (await track.boundingBox()).width <= (await scroller.boundingBox()).width)
    .toBe(true);
  const t = await track.boundingBox();
  const x = (s) => t.x + (s * t.width) / 20;
  const y = t.y + t.height / 2;

  // A click on "one" selects it, and marks no stretch.
  await page.mouse.click(x(2), y);
  await expect(page.locator('[data-selection-ribbon]')).toHaveAttribute(
    'aria-label',
    'Selected segment',
  );
  await expect(page.locator('[data-new-segment]')).toHaveCount(0);

  // From inside "two", the selected one or not, on past its end.
  await page.mouse.move(x(4.5), y);
  await page.mouse.down();
  await page.mouse.move(x(5.5), y, { steps: 5 });
  await page.mouse.move(x(7), y, { steps: 5 });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/overlap-drag-mid.png` });
  await page.mouse.up();
  const text = page.getByLabel('New segment text');
  await expect(text).toBeFocused({ timeout: 5000 });
  await expect(page.locator('[data-new-segment]')).toHaveAttribute('data-new-segment', 'stretch');
  await expect(speaker).toHaveValue('');
  await text.fill('over');
  await text.press('Enter');
  await expect
    .poll(async () => (await segments()).find((seg) => seg[0] === 'over'))
    .toEqual(['over', 4.5, 7, 'Speaker 1']);

  // From inside "one" into "two" and "over": Ana and Speaker 1 are taken.
  await page.mouse.move(x(2), y - 10);
  await page.mouse.down();
  await page.mouse.move(x(5), y - 10, { steps: 8 });
  await page.mouse.up();
  await expect(text).toBeFocused({ timeout: 5000 });
  await expect(speaker).toHaveValue('');
  await text.fill('again');
  await text.press('Enter');
  await expect.poll(segments).toEqual([
    ['one', 1, 3, 'Ana'],
    ['again', 2, 5, 'Speaker 2'],
    ['two', 4, 6, 'Ana'],
    ['over', 4.5, 7, 'Speaker 1'],
  ]);

  // Ana is still the speaker offered, here and over a stretch clear of her.
  await expect(speaker).toHaveValue('Ana');
  await page.mouse.move(x(8), y);
  await page.mouse.down();
  await page.mouse.move(x(10), y, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('[data-new-segment]')).toHaveAttribute('data-new-segment', 'stretch');
  await expect(speaker).toHaveValue('Ana');
  await page.keyboard.press('Escape');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/overlap-drag-lanes.png` });
});
