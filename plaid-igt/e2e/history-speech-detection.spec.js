import { test, expect, seedAuth } from './fixtures.js';
import { mediaProject, openMedia } from './mediaFixture.js';
import { voicedWav } from './voicedWav.js';

// Speech detection in the document's History: the built-in detector runs on a
// recording with two voiced stretches, a proposal is discarded, and each write
// has an entry titled as the Media tab says it, whose Changes view says the
// proposals in words. The owner saw "Save metadata" over raw JSON.
//
// PLAID_E2E_SCREENS, when set, is a directory the view is saved to.

const SHOTS = process.env.PLAID_E2E_SCREENS;

let made;
test.beforeAll(async () => {
  made = await mediaProject({
    name: 'history speech detection',
    wav: voicedWav(8, [
      [1, 2.6],
      [4, 6.2],
    ]),
  });
});
test.afterAll(async () => {
  if (made) await made.client.projects.delete(made.projectId).catch(() => {});
});

const FOUND = /^2 proposed segments from “Default”, 0 discarded, 0:0\d\.\d{3} of speech$/;
const LEFT = /^1 proposed segment from “Default”, 1 discarded, 0:0\d\.\d{3} of speech$/;

test('a detection and a discard are titled and shown in words', async ({ page }) => {
  await seedAuth(page);
  await openMedia(page, made.projectId, made.documentId);
  const titles = async () =>
    (await made.client.documents.audit(made.documentId)).map((e) => e.message);

  await page.getByRole('button', { name: 'Speech-to-text' }).click();
  const dialog = page.getByRole('dialog', { name: 'Speech-to-text' });
  await dialog.getByRole('button', { name: 'Detect', exact: true }).click();
  const rows = page.locator('[data-vad-proposal-row]');
  await expect(rows).toHaveCount(2, { timeout: 60_000 });
  await expect.poll(titles, { timeout: 15_000 }).toContain('Detect speech (2 proposed segments)');
  if (await dialog.isVisible()) await page.keyboard.press('Escape');
  await rows.last().getByRole('button', { name: 'Discard proposed segment' }).click();
  await expect(rows).toHaveCount(1);
  await expect.poll(titles, { timeout: 15_000 }).toContain('Discard proposed segment');
  expect(await titles()).not.toContain('Save metadata');

  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.getByText('Detect speech (2 proposed segments)').click();
  // An entry picked in the rail opens on the document as of it.
  const showChanges = () =>
    page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Changes' }).click();
  await showChanges();
  const changes = page.getByTestId('history-changes');
  await expect(changes.locator('dt')).toHaveText(['Speech detection'], { timeout: 15_000 });
  await expect(changes.locator('[data-change="added"]')).toHaveText(FOUND);
  await expect(changes).not.toContainText('speechDetection');
  await expect(changes).not.toContainText('{');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/history-speech.png` });

  await page.getByText('Discard proposed segment', { exact: true }).first().click();
  await expect(page.getByText(/This is the document as of/)).toBeVisible({ timeout: 15_000 });
  await showChanges();
  await expect(changes.locator('[data-change="changed"] > span')).toHaveText(LEFT, {
    timeout: 15_000,
  });
  await expect(changes.locator('[data-change="changed"] > del')).toHaveText(FOUND);
});
