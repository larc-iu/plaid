import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, signInAdmin, CORE } from './fixtures.js';
import { createScratchProject, makeClient } from './fixtureProject.js';

// A document field a maintainer chooses in Settings is a column of the
// project's document list: declared with fixed choices, chosen, set on a
// document, shown, sorted and searched by, and read by a reader.

const READER = { email: 'list-fields-reader@x.com', password: 'list-fields-pass-1' };
const client = makeClient();
let projectId;
let documentId;

test.beforeAll(async () => {
  ({ projectId, documentId } = await createScratchProject({
    name: `list fields ${Date.now()}`,
    docName: 'Alpha',
    body: 'uno dos',
  }));
  const beta = await client.documents.create(projectId, 'Beta');
  // A name the query has to quote, set by a script.
  await client.documents.setMetadata(beta.id, { 'Rec. "no"': 'tape 7' });
  await client.projects.setConfig(projectId, 'igt', 'tagsets', {
    States: {
      mode: 'closed',
      delimiters: '',
      values: [{ value: 'draft' }, { value: 'checked' }],
    },
  });
  await client.projects.setConfig(projectId, 'igt', 'documentMetadata', [
    { name: 'Date' },
    { name: 'Rec. "no"', inList: true },
  ]);
});
test.afterAll(async () => {
  await client.projects.delete(projectId).catch(() => {});
});

const headings = (page) => page.locator('thead th');
const row = (page, name) => page.locator('tbody tr').filter({ hasText: name });

test('a field with fixed choices is chosen for the document list, set on a document, and shown', async ({
  page,
  browser,
}) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/annotation`);
  const name = page.getByPlaceholder('Enter custom field name');
  await name.fill('Status');
  await name.press('Enter');
  const metadata = page.locator('tr').filter({ has: page.getByLabel('Remove Status') });
  // The saved row moves above the fields that are off, and a menu opened before
  // it does closes again.
  await expect(metadata.locator('+ tr')).toContainText('Speakers');
  await metadata.getByRole('combobox').click();
  await page.getByRole('option', { name: 'States' }).click();
  const chosen = page.getByLabel('Show Status in document list');
  await expect(chosen).not.toBeChecked();
  await chosen.click();
  await expect
    .poll(async () => (await client.projects.get(projectId)).config.igt.documentMetadata)
    .toEqual([
      { name: 'Date' },
      { name: 'Rec. "no"', inList: true },
      { name: 'Status', tagset: 'States', inList: true },
    ]);

  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=details`);
  await page.getByRole('combobox', { name: 'Status' }).click();
  await page.getByRole('option', { name: 'draft' }).click();
  const card = page
    .locator('div.flex-col')
    .filter({ has: page.getByLabel('Status') })
    .last();
  await card.locator('..').getByRole('button', { name: 'Save', exact: true }).click();
  await expect
    .poll(async () => (await client.documents.get(documentId)).metadata?.Status)
    .toBe('draft');

  const shown = async (on) => {
    await expect(headings(on)).toHaveText([
      'Document',
      'Words',
      'Updated',
      'Your last edit',
      'Rec. "no"',
      'Status',
    ]);
    await expect(row(on, 'Alpha').locator('td').nth(5)).toHaveText('draft');
    await expect(row(on, 'Alpha').locator('td').nth(4)).toHaveText(/^\s*$/);
    await expect(row(on, 'Beta').locator('td').nth(4)).toHaveText('tape 7');
    await expect(row(on, 'Beta').locator('td').nth(5)).toHaveText(/^\s*$/);
  };
  await page.goto(`/#/projects/${projectId}`);
  await shown(page);
  await page.reload();
  await shown(page);

  await page.getByRole('button', { name: 'Status' }).click();
  await expect(page.locator('tbody tr td:first-child')).toHaveText(['Beta', 'Alpha']);
  await page.getByPlaceholder('Search documents…').fill('draft');
  await expect(page.locator('tbody tr')).toHaveCount(1);

  // A reader sees the columns and their values. Before they are one, the
  // request the list makes answers them nothing.
  const exists = await client.users.get(READER.email).then(
    () => true,
    () => false,
  );
  if (!exists) await (await signInAdmin(CORE)).users.create(READER.email, READER.password, false);
  const { token } = await PlaidClient.login(CORE, READER.email, READER.password);
  const values = () =>
    new PlaidClient(CORE, token)
      .query({
        scope: { projectIds: [projectId] },
        where: [['document', '?d', {}]],
        return: { group: ['?d', '?d.metadata.Status'], aggregates: [['count']] },
      })
      .then(
        (r) => r.results,
        () => [],
      );
  expect(await values()).toEqual([]);
  await client.projects.addReader(projectId, READER.email);
  expect(await values()).toHaveLength(2);
  const context = await browser.newContext();
  const other = await context.newPage();
  await seedAuth(other, { token, userId: READER.email, isAdmin: false });
  await other.goto(`/#/projects/${projectId}`);
  await shown(other);
  await context.close();
});

test('many columns leave a document’s name readable, and every settings control in reach', async ({
  page,
}) => {
  const name = 'Beta, the frog story told by Maria in the old village in 1987';
  const { projectId: wide } = await createScratchProject({
    name: `wide list ${Date.now()}`,
    docName: name,
    body: 'uno',
  });
  try {
    const fields = Array.from({ length: 8 }, (_, i) => `A field with quite a long name ${i}`);
    await client.projects.setConfig(
      wide,
      'igt',
      'documentMetadata',
      fields.map((field) => ({ name: field, inList: true })),
    );
    await client.projects.setConfig(wide, 'igt', 'tagsets', {
      States: { mode: 'suggest', delimiters: '', values: [{ value: 'draft' }] },
    });
    await seedAuth(page);
    for (const width of [1400, 700]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/#/projects/${wide}`);
      await expect(headings(page)).toHaveCount(12);
      const box = await row(page, 'Beta').boundingBox();
      expect(box.height, `a row at ${width}`).toBeLessThan(100);
      // The table scrolls in its card, never the page.
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
    await page.goto(`/#/projects/${wide}/annotation`);
    const remove = page.getByLabel(`Remove ${fields[0]}`);
    await remove.waitFor();
    const reach = await remove.evaluate((el) => {
      const scroller = el.closest('table').parentElement;
      // What a person can scroll, where a script can scroll a clipped box too.
      if (getComputedStyle(scroller).overflowX === 'auto') scroller.scrollLeft = 9999;
      return scroller.getBoundingClientRect().right - el.getBoundingClientRect().right;
    });
    expect(reach).toBeGreaterThanOrEqual(0);
  } finally {
    await client.projects.delete(wide).catch(() => {});
  }
});
