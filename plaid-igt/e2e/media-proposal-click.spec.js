import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// A click on a speech-detection proposal or a segment on the timeline
// selects it and marks its row, the caret staying out of the text, the
// second click as the first. Enter goes into the row. Outside a text box S
// splits the selected one at playback, M merges it with the next and Shift+M
// with the previous. A drag over a proposal or a segment marks a stretch,
// which the new-segment row under the transcript takes. A throwaway project.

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

test('a click selects a proposal, S and M split and merge it, and a drag marks a stretch for the new row', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  // A time from a click is the mouse's pixel, so a row is found by its
  // start's leading digits.
  const label = (time) => new RegExp(`^Proposed segment at ${time.replace('.', '\\.')}\\d*, text$`);
  const row = (time) => page.getByLabel(label(time));
  await expect(row('0:01.000')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('[data-vad-proposal]')).toHaveCount(3);
  const track = page.locator('[data-timeline="track"]');
  const at = async (sec) => {
    const box = await track.boundingBox();
    const width = await track.evaluate((el) => el.scrollWidth);
    return [box.x + (sec / 12) * width, box.y + box.height / 2];
  };
  const newRow = page.locator('[data-new-segment]');

  const clickAt = async (sec) => page.mouse.click(...(await at(sec)));
  const rowBox = (label) =>
    page.locator('[data-segment-id]').filter({ has: page.getByLabel(label) });
  const typing = () =>
    page.evaluate(() => ['TEXTAREA', 'INPUT'].includes(document.activeElement?.tagName));

  // Every click selects the proposal and marks its row, and the caret stays
  // out of it. Nothing opens over the timeline. Enter goes into the row.
  for (const n of [1, 2, 3]) {
    await clickAt(2);
    await expect(rowBox('Proposed segment at 0:01.000, text'), `click ${n}`).toHaveAttribute(
      'data-selected',
      '',
    );
    expect(await typing(), `click ${n}`).toBe(false);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  await page.keyboard.press('Enter');
  await expect(row('0:01.000')).toBeFocused();
  await page.keyboard.type('ka');
  await expect(row('0:01.000')).toHaveValue('ka');
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Segment 1 text')).toHaveValue('ka', { timeout: 10000 });

  // Alt+Enter from an open time splits the segment at playback: a click on
  // its block moved playback to 2 s. A segment of one word is split in time,
  // and its other half proposed.
  await clickAt(2);
  await expect(rowBox('Segment 1 text')).toHaveAttribute('data-selected', '');
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Segment 1 text')).toBeFocused();
  await page.keyboard.press('F2');
  expect(await typing()).toBe(true);
  await page.keyboard.press('Alt+Enter');
  await expect(row('0:02.')).toBeVisible({ timeout: 10000 });

  // Outside a text box: M merges the proposal at 4 s with the one at 8 s,
  // S splits it at playback (7 s, where it was clicked), and Shift+M on the
  // right half merges it back.
  await clickAt(5);
  await expect(rowBox('Proposed segment at 0:04.000, text')).toHaveAttribute('data-selected', '');
  await page.keyboard.press('m');
  await expect(row('0:08.000')).toHaveCount(0);
  await expect(row('0:04.000')).toBeVisible();
  await clickAt(7);
  await page.keyboard.press('s');
  await expect(row('0:07.')).toBeVisible();
  await clickAt(9);
  await expect(rowBox(label('0:07.'))).toHaveAttribute('data-selected', '');
  await page.keyboard.press('Shift+M');
  await expect(row('0:07.')).toHaveCount(0);
  await expect(row('0:04.000')).toBeVisible();

  // Space on a button the mouse just pressed plays, and does not press the
  // button again.
  const loop = page.getByRole('button', { name: 'Loop segment' });
  await loop.click();
  await expect(loop).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Space');
  await expect(loop).toHaveAttribute('aria-pressed', 'true');
  await expect
    .poll(() => page.evaluate(() => !document.querySelector('audio, video')?.paused))
    .toBe(true);
  await page.keyboard.press('Space');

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
  // The stretch's ribbon stands over it, with Play only, and the row shows
  // its times.
  await expect(page.locator('[data-selection-ribbon="stretch"]')).toBeVisible();
  await expect(newRow).toContainText('0:04.5');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // Escape lets it go, and the row, empty and left, goes too.
  await page.keyboard.press('Escape');
  await expect(newRow).toHaveCount(0);

  // The same over a segment: the typed proposal at 1 s is one now.
  await drag(1.2, 1.8);
  await expect(newRow).toHaveAttribute('data-new-segment', 'stretch');
  await expect(page.getByLabel('New segment text')).toBeFocused();
});
