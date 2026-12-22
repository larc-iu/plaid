import { test, expect, seedAuth, collectClientErrors } from './fixtures.js';
import {
  makeClient,
  getFixtureProjectId,
  freshDoc,
  cleanupDoc,
  wavBytes,
} from './bugbash/harness.mjs';

// Browser-mediated media flow that the headless harness can't reach: the real
// hidden <input type=file> -> onChange -> doc.uploadMedia() -> reload -> the
// DocumentMedia tab swapping from the upload prompt to the player + timeline.
// Runs against a THROWAWAY document in the shared fixture project.

let ctx;

test.beforeAll(async () => {
  const client = makeClient();
  const projectId = await getFixtureProjectId(client);
  const { documentId } = await freshDoc(client, projectId, {
    body: 'the quick brown fox jumps over the lazy dog',
    name: `UI Media Test ${Date.now()}`,
  });
  ctx = { client, projectId, documentId };
});

test.afterAll(async () => {
  if (ctx) await cleanupDoc(ctx.client, ctx.documentId);
});

// By its address: the tab is the page's to open, and a click made as the
// document lands raced its landing tab (FLK3-6).
async function openMedia(page) {
  await page.goto(`/#/projects/${ctx.projectId}/documents/${ctx.documentId}?tab=media`);
  await expect(page.getByRole('tab', { name: 'Media' })).toHaveAttribute('aria-selected', 'true');
  await page.waitForLoadState('networkidle');
}

test('file picker uploads media and reveals the timeline', async ({ page }) => {
  const diag = collectClientErrors(page);
  await seedAuth(page);
  await openMedia(page);

  // Upload prompt visible (no media yet).
  await expect(page.getByText('Upload media file')).toBeVisible();

  // Drive the real hidden file input with a valid 6s WAV.
  await page.locator('input[type="file"]').setInputFiles({
    name: 'ui-test.wav',
    mimeType: 'audio/wav',
    buffer: wavBytes(6),
  });

  // The PUT /media must succeed and the component must swap to the timeline.
  await expect(page.getByText('Timeline', { exact: true })).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('Upload media file')).toHaveCount(0);

  // The "?" legend floats over the tab from the end of the player row.
  const help = page.getByRole('button', { name: 'Keys and marks' });
  await help.click();
  await expect(page.getByRole('region', { name: 'Keys and marks' })).toContainText('Transcript');
  await help.click();
  await expect(page.getByRole('region', { name: 'Keys and marks' })).toHaveCount(0);

  // The media PUT round-tripped (mediaUrl now set on the document).
  const putMedia = diag.apiCalls.find((c) => c.method === 'PUT' && /\/media(\?|$)/.test(c.url));
  expect(putMedia, 'a PUT .../media call was made').toBeTruthy();
  expect(putMedia.status, 'media upload succeeded').toBeLessThan(400);

  // Whether headless Chromium decoded the audio (duration > 0). Informational:
  // the drag-select-to-create path needs this AND a registered ASR service.
  const pxLabel = await page
    .getByText(/\d+px\/s/)
    .first()
    .textContent()
    .catch(() => null);
  console.log('timeline zoom label:', pxLabel);

  console.log('--- failed requests ---');
  for (const f of diag.failures) console.log(JSON.stringify(f));
  // Ignore media GETs (waveform/playback range requests can legitimately 4xx).
  const realFailures = diag.failures.filter((f) => !/\/media(\?|$)/.test(f.url || ''));
  expect.soft(realFailures, 'no unexpected API failures during upload').toEqual([]);
});

test('the transcript adds a segment at the playhead and Enter saves an edit', async ({ page }) => {
  const diag = collectClientErrors(page);
  await seedAuth(page);
  await openMedia(page);
  await expect(page.getByText('Timeline', { exact: true })).toBeVisible({ timeout: 15000 });

  // The flow needs a decoded recording (duration > 0). Headless Chromium
  // decodes the 6s WAV, so this is an assertion and not a skip: `isVisible()`
  // does not auto-wait, so a genuine regression in the skip button or in the
  // hint string, or a slow decode, hid the whole transcript-editing test
  // behind a skip rather than failing.
  await page.getByRole('button', { name: 'Skip forward 5 seconds' }).click();
  await expect(page.getByText(/to 0:05\.000 \(playback\)/)).toBeVisible({ timeout: 15000 });

  // Type what was "heard" and save: the segment runs from 0 to the playhead.
  const fresh = page.getByLabel('New segment text');
  await fresh.fill('hello there');
  await fresh.press('Enter');
  const row = page.getByLabel('Segment 1 text');
  await expect(row).toHaveValue('hello there', { timeout: 15000 });
  // The times are text until one is clicked, or F2 is pressed in the row.
  const start = page.getByRole('button', { name: /^Segment 1 start,/ });
  const end = page.getByRole('button', { name: /^Segment 1 end,/ });
  await expect(start).toHaveText('0:00.000');
  await expect(end).toHaveText('0:05.000');
  await expect(page.getByRole('group', { name: 'Segment 1 end' })).toHaveCount(0);
  await expect(fresh).toHaveValue('');

  // A boundary nudged by keyboard in its milliseconds box is saved when the
  // time is left, and survives a reload: the patch went to the server. Tab
  // from the end closes the boxes and puts the focus in the row's text.
  await end.click();
  const endGroup = page.getByRole('group', { name: 'Segment 1 end' });
  const endMs = page.getByLabel('Segment 1 end milliseconds');
  await endMs.focus();
  await endMs.press('ArrowDown');
  await expect(endGroup).toHaveAttribute('data-value', '0:04.990');
  await endMs.press('Tab');
  await expect(endGroup).toHaveCount(0);
  await expect(end).toHaveText('0:04.990');
  await expect(row).toBeFocused();
  await openMedia(page);
  await expect(page.getByRole('button', { name: /^Segment 1 end,/ })).toHaveText('0:04.990', {
    timeout: 15000,
  });
  await expect(page.getByLabel('Segment 1 text')).toHaveValue('hello there');

  // A row's Tab stops are its speaker and its text. F2 opens the start's
  // boxes, Tab goes on to the end's, and Tab from the end comes back.
  const speaker = page.getByLabel('Segment 1 speaker');
  await speaker.focus();
  await speaker.press('Tab');
  await expect(row).toBeFocused();
  // The New segment row is drawn only while a new segment is being made, so
  // Tab from the last row leaves the transcript. Alt+Down past the last row
  // stays in it, and Enter reaches the New segment row.
  await row.press('Alt+ArrowDown');
  await expect(row).toBeFocused();
  await expect(page.getByLabel('New segment text')).toHaveCount(0);
  await row.press('Enter');
  await expect(page.getByLabel('New segment text')).toBeFocused();
  await row.focus();
  await row.press('F2');
  await expect(page.getByLabel('Segment 1 start milliseconds')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Segment 1 end milliseconds')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(row).toBeFocused();
  await expect(page.getByRole('group', { name: 'Segment 1 start' })).toHaveCount(0);

  // A click on the segment in the timeline selects it and marks its
  // transcript row, the caret staying out of it, and Enter goes into the row.
  // Nothing opens over the timeline, and the page itself does not move: only
  // the transcript's own box may scroll, or the timeline would leave the
  // viewport.
  // Playwright scrolls a target into view before it clicks, and the page is
  // still settling after the tab opened, so that scroll is taken out of the
  // interval measured: the page is where the click finds it before it is read.
  const segment = page.locator('[title^="hello there"]');
  await segment.scrollIntoViewIfNeeded();
  const pageY = await page.evaluate(() => window.scrollY);
  await segment.click();
  await expect(
    page.locator('[data-segment-id]').filter({ has: page.getByLabel('Segment 1 text') }),
  ).toHaveAttribute('data-selected', '');
  await expect(page.getByLabel('Segment 1 text')).not.toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Segment 1 text')).toBeFocused();
  await expect(page.getByText('New segment', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(pageY);

  // Editing the row: Enter saves (the token is recreated) and moves on to the
  // new-segment row, which is the last thing after the last segment.
  const rowAgain = page.getByLabel('Segment 1 text');
  await rowAgain.fill('hello there friend');
  await rowAgain.press('Enter');
  await expect(page.getByLabel('Segment 1 text')).toHaveValue('hello there friend', {
    timeout: 15000,
  });
  await expect(page.getByLabel('New segment text')).toBeFocused();
  // The focus moves as the edit shows, before the server has it. The tests
  // after this one start from the stored segment, so the edit must land
  // before this page closes.
  await expect
    .poll(
      async () => {
        const fresh = await ctx.client.documents.get(ctx.documentId, true);
        return fresh.textLayers[0].text.body;
      },
      { timeout: 15000 },
    )
    .toContain('hello there friend');

  const realFailures = diag.failures.filter((f) => !/\/media(\?|$)/.test(f.url || ''));
  expect.soft(realFailures, 'no unexpected API failures during transcription').toEqual([]);
});

test('Shift+Space in a row pauses and plays on from there; only a finished segment starts over', async ({
  page,
}) => {
  const diag = collectClientErrors(page);
  await seedAuth(page);
  await openMedia(page);
  const row = page.getByLabel('Segment 1 text');
  await expect(row).toHaveValue('hello there friend', { timeout: 15000 });
  // The rows are drawn before the recording has loaded, and a play asked for
  // before then is dropped. The row's play button waits for it too.
  await expect(page.getByRole('button', { name: 'Play segment' })).toBeEnabled({ timeout: 15000 });
  const state = () =>
    page.evaluate(() => {
      const el = document.querySelector('audio, video');
      return el ? { t: el.currentTime, paused: el.paused } : null;
    });
  const paused = async () => (await state())?.paused;
  const time = async () => (await state())?.t;

  // Into the row: the segment (0 to 4.99 s) plays from its start. Focus plays
  // it when the tab is set to, and the play starts in the focus handler.
  await row.focus();
  if (await paused()) await row.press('Shift+Space');
  await expect.poll(paused).toBe(false);
  await expect.poll(time).toBeGreaterThan(0.5);

  // Pause mid-segment, then the chord again at once: playback goes on from
  // where it stopped, never back to the start. The chord comes before the
  // page has drawn the pause, as a quick hand's does.
  // The first pause is mostly when the player takes the whole recording in place of
  // the link, and its time is 0 until it has loaded it, so where it stopped is
  // read as the key goes down. The pause event comes up to 100 ms late.
  await page.evaluate(() => {
    const el = document.querySelector('audio, video');
    const pressed = () => (window.__pausedAt = el.currentTime);
    document.addEventListener('keydown', pressed, { once: true, capture: true });
  });
  await row.press('Shift+Space');
  await expect.poll(paused).toBe(true);
  await row.press('Shift+Space');
  await expect.poll(paused).toBe(false);
  const resumedAt = await time();
  const pausedAt = await page.evaluate(() => window.__pausedAt);
  expect(pausedAt).toBeLessThan(4);
  expect(resumedAt).toBeGreaterThanOrEqual(pausedAt);
  expect(resumedAt).toBeLessThan(pausedAt + 1.5);
  await expect.poll(time).toBeGreaterThan(pausedAt);

  // It stops at the segment's end; from there the chord starts the segment over.
  await expect.poll(paused, { timeout: 10000 }).toBe(true);
  // Polled: this may be the pause the player takes the whole recording at.
  await expect.poll(time).toBeGreaterThan(4.5);
  await row.press('Shift+Space');
  await expect.poll(paused).toBe(false);
  expect(await time()).toBeLessThan(1.5);
  await row.press('Shift+Space');
  await expect.poll(paused).toBe(true);

  const realFailures = diag.failures.filter((f) => !/\/media(\?|$)/.test(f.url || ''));
  expect.soft(realFailures, 'no unexpected API failures during playback').toEqual([]);
});

test('deleting a segment takes its text, and existing text is aligned by selecting it', async ({
  page,
}) => {
  const diag = collectClientErrors(page);
  await seedAuth(page);
  await openMedia(page);
  await expect(page.getByLabel('Segment 1 text')).toHaveValue('hello there friend', {
    timeout: 15000,
  });
  const bodyNow = async () => {
    const fresh = await ctx.client.documents.get(ctx.documentId, true);
    return fresh.textLayers[0].text.body;
  };
  const bodyBefore = await bodyNow();
  expect(bodyBefore).toContain('hello there friend');

  // A segment is its utterance: with nothing annotated on it, the trash takes
  // the row and its text at once, with no dialog. (An annotated one asks in
  // place; TranscriptList.test.jsx covers that.)
  await page.getByRole('button', { name: 'Delete segment', exact: true }).click();
  await expect(page.getByLabel('Segment 1 text')).toHaveCount(0);
  await expect(page.getByText(/No segments yet\. Add one/)).toBeVisible();
  const bodyAfter = bodyBefore.replace(/\s*hello there friend\s*/, '');
  await expect.poll(bodyNow).toBe(bodyAfter);

  // Drag a stretch from 1 s to 2 s on the timeline: the new-segment row takes
  // it, with the caret. Then choose the words the segment covers from the
  // baseline instead of typing them.
  const pxLabel = await page
    .getByText(/\d+px\/s/)
    .first()
    .textContent();
  const pps = parseInt(pxLabel, 10);
  const track = page.locator('[data-timeline="track"]');
  const box = await track.boundingBox();
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 1 * pps, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 1.5 * pps, y, { steps: 4 });
  await page.mouse.move(box.x + 2 * pps, y, { steps: 4 });
  await page.mouse.up();
  const newRow = page.locator('[data-new-segment]');
  await expect(newRow).toHaveAttribute('data-new-segment', 'stretch');
  await expect(page.getByLabel('New segment text')).toBeFocused();
  await expect(newRow).toContainText('Enter to save, Esc to clear.');
  // A drag stores nothing.
  await expect(page.getByLabel('Segment 1 text')).toHaveCount(0);
  await page.getByRole('button', { name: 'Existing text' }).click();
  const existing = page.getByLabel('Baseline text');
  await expect(existing).toHaveValue(bodyAfter);
  await expect(existing).toHaveAttribute('aria-readonly', 'true');
  await existing.press('x'); // nothing can be typed into it
  await expect(existing).toHaveValue(bodyAfter);
  // Enter with no words picked makes nothing.
  await existing.press('Enter');
  await expect(newRow).toContainText('Select the words this segment covers.');

  // Select "the quick brown" from the keyboard, starting inside the first word
  // and stopping inside the last: the selection snaps to whole words.
  await existing.click();
  await existing.press('Control+Home'); // Home alone is the start of the wrapped line
  await existing.press('ArrowRight');
  for (let i = 0; i < 12; i++) await existing.press('Shift+ArrowRight'); // "he quick bro"
  await expect(page.locator('[data-new-segment-hint]')).toContainText('“the quick brown”');
  await existing.press('Enter');
  // Made, the row lets the stretch go and is back to typing.
  await expect(newRow).toHaveAttribute('data-new-segment', 'playback');

  // The segment is over those words, and the baseline did not change.
  await expect(page.getByLabel('Segment 1 text')).toHaveValue('the quick brown', {
    timeout: 15000,
  });
  const start = page.getByRole('button', { name: /^Segment 1 start,/ });
  await expect(start).toHaveText(/^0:0[01]\./);
  await expect.poll(bodyNow).toBe(bodyAfter);

  // Deleting it takes those words out of the baseline too. The segment just
  // made is selected, so the timeline has a delete button for it as well.
  await page
    .locator('[data-segment-id]')
    .getByRole('button', { name: 'Delete segment', exact: true })
    .click();
  await expect(page.getByLabel('Segment 1 text')).toHaveCount(0);
  // Two writes, one after the other (the segment, then its words).
  await expect.poll(bodyNow, { timeout: 15000 }).toBe(bodyAfter.replace('the quick brown ', ''));

  const realFailures = diag.failures.filter((f) => !/\/media(\?|$)/.test(f.url || ''));
  expect.soft(realFailures, 'no unexpected API failures during delete and align').toEqual([]);
});

test('uploaded media can be deleted from the UI', async ({ page }) => {
  await seedAuth(page);
  await openMedia(page);

  // Media should already be present from the previous test (same throwaway doc).
  await expect(page.getByText('Timeline', { exact: true })).toBeVisible({ timeout: 15000 });

  // The delete control lives in the player and confirms through the app's own
  // dialog (an AlertDialog, not window.confirm), so accept it by its button.
  await page.getByRole('button', { name: 'Delete media file' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('Upload media file')).toBeVisible({ timeout: 15000 });
});
