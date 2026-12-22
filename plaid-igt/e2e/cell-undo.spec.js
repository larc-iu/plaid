import { test, expect, seedAuth } from './fixtures.js';
import { getFixture, makeClient } from './fixtureProject.js';

// Ctrl+Z is the browser's own, and its stack spans every input of the page: a
// press after a cell was left put that cell's earlier text back on screen,
// where it read as saved and never was. In the grid it undoes typing in the
// cell with focus and touches no other.

// The fixture document is every spec's: leave it as it was found.
let before;
test.beforeEach(async () => {
  const { documentId } = await getFixture();
  before = { id: documentId, at: new Date().toISOString() };
});
test.afterEach(async () => {
  await makeClient().documents.restore(before.id, before.at);
});

test('Ctrl+Z after leaving a cell changes nothing on screen or in the document', async ({
  page,
}) => {
  const { projectId, documentId } = await getFixture();
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
  await page.locator('.igt-island .igt-token-col').first().waitFor();
  await page.waitForLoadState('networkidle');
  const saved = () => expect(page.locator('.igt-status[data-state="saving"]')).toHaveCount(0);
  // One cell of every row: an orthography, a word's and a morpheme's field, a
  // morpheme's form and a sentence's translation.
  const keys = await page.evaluate(() => {
    const first = {};
    for (const el of document.querySelectorAll('.igt-field')) {
      first[el.dataset.tier] ??= el.dataset.cellKey;
    }
    return Object.values(first);
  });
  expect(keys.map((k) => k.split(':')[0]).sort()).toEqual(['ma', 'mf', 'or', 'sa', 'wa']);
  const typeInto = async (cell, value) => {
    await cell.click();
    await page.keyboard.press('Control+a');
    await page.keyboard.type(value);
    await page.keyboard.press('Enter');
  };
  for (const key of keys) {
    const cell = page.locator(`.igt-field[data-cell-key="${key}"]`);
    await typeInto(cell, 'uno');
    await typeInto(cell, 'dos');
    await page.keyboard.press('Control+z');
    await expect(cell).toHaveValue('dos');
    await page.keyboard.press('Control+Shift+z');
    await expect(cell).toHaveValue('dos');
  }
  await saved();

  // In the cell with focus it still undoes, and leaving saves the result.
  const translation = page.locator(
    `.igt-field[data-cell-key="${keys.find((k) => k.startsWith('sa:'))}"]`,
  );
  await translation.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('tres');
  await page.keyboard.press('Control+z');
  await expect(translation).toHaveValue('dos');
  await page.keyboard.press('Control+z');
  await expect(translation).toHaveValue('uno');
  await page.keyboard.press('Enter');
  await saved();

  await page.waitForLoadState('networkidle');
  await page.reload();
  await page.locator('.igt-island .igt-token-col').first().waitFor();
  for (const key of keys) {
    const cell = page.locator(`.igt-field[data-cell-key="${key}"]`);
    await expect(cell).toHaveValue(key.startsWith('sa:') ? 'uno' : 'dos');
  }
});
