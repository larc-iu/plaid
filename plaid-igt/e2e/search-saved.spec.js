import { test, expect, seedAuth } from './fixtures.js';
import { makeClient } from './fixtureProject.js';
import { createSearchCorpus } from './searchCorpus.js';

// Saved searches on the Search tab, kept by the server for the person.

let client;
let corpus;

test.beforeAll(async () => {
  client = makeClient();
  corpus = await createSearchCorpus(client, { name: `search saved ${Date.now()}` });
});
test.afterAll(async () => {
  if (corpus) await client.projects.delete(corpus.projectId);
});
test.beforeEach(({ page }) => seedAuth(page));

const button = (page, name) => page.getByRole('button', { name, exact: true });
const rows = (page) => page.locator('[data-saved-search]');
const row = (page, name) => rows(page).filter({ hasText: name });
const saveAs = async (page, name) => {
  await button(page, 'Save search').click();
  await page.getByLabel('Search name').fill(name);
  await page.getByLabel('Search name').press('Enter');
  await expect(page.getByText(`Saved as “${name}”`)).toBeVisible();
};
// Nothing waits to be written: leaving the page would ask nothing.
const written = (page) =>
  expect
    .poll(() =>
      page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))),
    )
    .toBe(true);

test('a search is saved, opened again after a reload, renamed and deleted', async ({
  page,
  context,
}) => {
  const at = `/#/projects/${corpus.projectId}?tab=search`;
  const text = page.getByPlaceholder('Search this project…');
  const box = page.getByLabel('Pattern', { exact: true });
  await page.goto(at);
  await expect(text).toBeVisible();
  await expect(button(page, 'Saved searches')).toHaveCount(0);
  await expect(button(page, 'Save search')).toHaveCount(0);

  await text.fill('ka');
  await text.press('Enter');
  await saveAs(page, 'Forms with ka');
  await button(page, 'Add row').click();
  await page.getByPlaceholder('Search…').fill('ba');
  await page.getByPlaceholder('Search…').press('Enter');
  await saveAs(page, 'ka before ba');
  await button(page, 'Advanced').click();
  await box.fill('w{ ^ m[gloss="go"] }');
  await box.press('Control+Enter');
  await saveAs(page, 'Initial go');
  await button(page, 'Simple').click();
  await written(page);

  await page.goto('/#/projects');
  await page.goto(at);
  await page.reload();
  await button(page, 'Saved searches').click();
  await expect(rows(page).getByRole('link')).toHaveText([
    'Forms with ka',
    'Initial go',
    'ka before ba',
  ]);

  // A real link, which a new tab opens as well.
  const [other] = await Promise.all([
    context.waitForEvent('page'),
    page.getByRole('link', { name: 'Initial go' }).click({ modifiers: ['ControlOrMeta'] }),
  ]);
  await expect(other.getByLabel('Pattern', { exact: true })).toHaveValue('w{ ^ m[gloss="go"] }');
  await expect(other.getByText('Saved as “Initial go”')).toBeVisible();
  await other.close();

  await page.getByRole('link', { name: 'Forms with ka' }).click();
  await expect(text).toHaveValue('ka');
  await expect(page.getByTitle('Open in Analyze').first()).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
  await expect(page.getByPlaceholder('Search…')).toHaveCount(0);
  await button(page, 'Saved searches').click();
  await page.getByRole('link', { name: 'ka before ba' }).click();
  await expect(text).toHaveValue('ka');
  await expect(page.getByPlaceholder('Search…')).toHaveValue('ba');
  await button(page, 'Saved searches').click();
  await row(page, 'ka before ba').getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('link', { name: 'Initial go' }).click();
  await expect(box).toHaveValue('w{ ^ m[gloss="go"] }');
  await expect(page.getByTitle('Open in Analyze').first()).toBeVisible();

  await button(page, 'Saved searches').click();
  await row(page, 'Initial go').getByRole('button', { name: 'Rename' }).click();
  await page.getByLabel('Search name').fill('Go first');
  await page.getByLabel('Search name').press('Enter');
  await expect(page.getByText('Saved as “Go first”')).toBeVisible();
  await row(page, 'Forms with ka').getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(rows(page)).toHaveCount(1);
  await written(page);

  // A pattern in the address opens in advanced search, and the choice stays.
  await page.reload();
  await button(page, 'Saved searches').click();
  await expect(rows(page).getByRole('link')).toHaveText(['Go first']);
  await row(page, 'Go first').getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(button(page, 'Saved searches')).toHaveCount(0);
  await expect(button(page, 'Save search')).toBeVisible();
  await written(page);
  await page.goto('/#/projects');
  await page.goto(at);
  await expect(text).toBeVisible();
});

test('a search goes to a new note, and a hit of it under its claim', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/#/projects/${corpus.projectId}?tab=search`);
  const text = page.getByPlaceholder('Search this project…');
  await text.fill('ka');
  await text.press('Enter');
  const hits = page.locator('[data-hits-of]');
  await expect(hits.first()).toBeVisible();
  const shot = async (name) => {
    if (!process.env.NOTES_SHOTS) return;
    // Past the dialog's fade.
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${process.env.NOTES_SHOTS}/${name}.png` });
  };
  await shot('1-search-results');
  const dialog = page.getByRole('dialog');
  await button(page, 'Add to note').first().click();
  await dialog.getByLabel('Label').fill('Forms with ka');
  await dialog.getByLabel('Title').fill('Verbs');
  await dialog.getByLabel('Claim', { exact: true }).fill('Some forms have ka.');
  await shot('1-add-search');
  await button(dialog, 'Add').click();
  await expect(dialog).toHaveCount(0);
  const toNote = page.getByRole('link', { name: 'Verbs' });
  await expect(page.getByText('Added to Verbs')).toBeVisible();
  await shot('1-added');

  // The note and claim last added to are chosen for the hit.
  await hits.first().getByRole('button', { name: 'Add to note' }).first().click();
  await expect(dialog.getByRole('radio', { name: 'Verbs' })).toBeChecked();
  await expect(dialog.getByRole('radio', { name: '1. Some forms have ka.' })).toBeChecked();
  await shot('1-pin-hit');
  await button(dialog, 'Add').click();
  await expect(dialog).toHaveCount(0);
  // The same one again is refused, and says why.
  await hits.first().getByRole('button', { name: 'Add to note' }).first().click();
  await button(dialog, 'Add').click();
  await expect(dialog.getByRole('alert')).toHaveText('The sentence is pinned already.');
  await button(dialog, 'Cancel').click();

  // Advanced search adds the pattern that ran, not the one typed since.
  await button(page, 'Advanced').click();
  const box = page.getByLabel('Pattern', { exact: true });
  await box.fill('w{ ^ m[gloss="go"] }');
  await box.press('Control+Enter');
  await expect(hits.first()).toBeVisible();
  await expect(button(page, 'Save search')).toBeVisible();
  await box.fill('w[');
  await button(page, 'Add to note').first().click();
  await dialog.getByRole('radio', { name: 'New claim' }).check();
  await dialog.getByLabel('Claim', { exact: true }).fill('Go comes first.');
  await button(dialog, 'Add').click();

  await toNote.last().click();
  const claims = page.locator('[data-claim]');
  await expect(claims).toHaveCount(2);
  await expect(page).toHaveURL(/tab=notes&note=[^&]+&claim=/);
  await expect(claims.nth(1)).toBeFocused();
  await expect(claims.nth(0).locator('[data-search="q1"]')).toContainText('Forms with ka');
  await expect(claims.nth(0).locator('[data-example]')).toHaveCount(1);
  await expect(claims.nth(0).locator('[data-example] mark').first()).toBeVisible();
  await expect(claims.nth(1).locator('[data-search="q2"]')).toContainText('w{ ^ m[gloss="go"] }');
});
