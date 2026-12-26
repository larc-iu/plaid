import { test, expect, seedAuth } from './fixtures.js';
import { createScratchProject, makeClient, roleOf } from './fixtureProject.js';
import { ROLES } from '@larc-iu/plaid-client';

// Merging entries from a vocabulary's Entries tab: two entries spelled alike,
// one linked from words of two documents, are ticked and merged into the
// other. The words then link to the survivor, in the documents as the server
// has them and in Analyze, the merged entry is gone, and History shows the
// merge in the document and in the vocabulary, where Undo takes it back. Each
// test has a project of its own, since each writes.
//
// PLAID_E2E_SCREENS, when set, is a directory each view is saved to.

const SHOTS = process.env.PLAID_E2E_SCREENS;
const shot = async (page, name) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

const client = makeClient();
let projectId;
let docIds;
let vocabId;
let keep;
let lose;

const morphemeLayer = (doc) =>
  doc.textLayers.flatMap((l) => l.tokenLayers).find((l) => roleOf(l) === ROLES.MORPHEME);
// The entry each morpheme of the document links to, in the text's order.
const linkedEntries = async (docId) => {
  const layer = morphemeLayer(await client.documents.get(docId, true));
  const links = (layer.vocabs || []).flatMap((v) => v.vocabLinks || []);
  const entryOf = (l) => l.vocabItem?.id ?? l.vocabItem;
  return [...layer.tokens]
    .sort((a, b) => a.begin - b.begin)
    .map((m) => {
      const link = links.find((l) => l.tokens.some((x) => (x.id ?? x) === m.id));
      return link ? entryOf(link) : null;
    });
};
const entryIds = async () =>
  (await client.vocabLayers.get(vocabId, true)).items.map((it) => it.id).sort();

test.beforeEach(async ({ page }) => {
  const made = await createScratchProject({
    name: `E2E Vocab Merge ${Date.now()}`,
    docName: 'Story one',
    body: 'kai pele',
  });
  projectId = made.projectId;
  vocabId = (await client.vocabLayers.create(projectId, 'Merge lexicon')).id;
  keep = (await client.vocabItems.create(vocabId, 'kai', { gloss: 'eat' })).id;
  lose = (await client.vocabItems.create(vocabId, 'kai', { gloss: 'food' })).id;
  await client.vocabItems.create(vocabId, 'pele', { gloss: 'lava' });
  const copy = await client.documents.copy(made.documentId, 'Story two');
  docIds = [made.documentId, copy.id];
  for (const id of docIds) {
    const [kai] = [...morphemeLayer(await client.documents.get(id, true)).tokens].sort(
      (a, b) => a.begin - b.begin,
    );
    await client.vocabLinks.create(lose, [kai.id]);
  }
  await seedAuth(page);
});

test.afterEach(async () => {
  await client.projects.delete(projectId).catch(() => {});
});

const tick = (page, name) => page.getByRole('checkbox', { name: `Select ${name}`, exact: true });
const openMerge = async (page) => {
  await tick(page, 'kai 1').check({ timeout: 20_000 });
  await expect(page.getByText('1 entry ticked')).toBeVisible();
  await tick(page, 'kai 2').check();
  await page.getByRole('button', { name: 'Merge', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Merge 2 entries' });
  await expect(dialog.getByText('2 links in 2 documents will follow.')).toBeVisible();
  return dialog;
};

test('two entries become one, and every text follows', async ({ page }) => {
  // The entry merged away is the one open.
  await page.goto(`/#/vocabularies/${vocabId}?item=${lose}`);
  const dialog = await openMerge(page);
  await expect(dialog.getByRole('radio', { name: 'Keep kai 1' })).toBeChecked();
  await shot(page, 'merge-dialog');
  await dialog.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(page.getByText('1 entry merged. 2 links moved to “kai 1”.')).toBeVisible();

  // The survivor is open and listed, and nothing is ticked.
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`item=${keep}`));
  await expect(page.locator('input[id$="-form"]')).toHaveValue('kai');
  await expect(page.getByRole('link', { name: /^kai/ })).toHaveCount(1);
  await expect(page.getByText(/entr(y|ies) ticked/)).toHaveCount(0);
  // The Merge button went with the ticks, so focus is on the survivor's row.
  await expect(page.getByRole('link', { name: /^kai/ })).toBeFocused();
  await shot(page, 'merge-after');

  const entries = await entryIds();
  expect(entries).toContain(keep);
  expect(entries).not.toContain(lose);
  for (const id of docIds) expect(await linkedEntries(id)).toEqual([keep, null]);

  // In Analyze the word's link opens the survivor.
  await page.goto(`/#/projects/${projectId}/documents/${docIds[0]}?tab=analyze`);
  await page.locator('.igt-morph-col .igt-vocab__opener').first().click({ timeout: 20_000 });
  const popover = page.locator('.igt-vocab-pop');
  await expect(popover.locator(`a[href*="${keep}"]`)).toBeVisible();
  await expect(popover.locator(`a[href*="${lose}"]`)).toHaveCount(0);

  // The document's History has it, and the vocabulary's says what it did.
  const entry = (await client.documents.audit(docIds[0])).at(-1);
  expect(entry.message).toBe('Merge 1 lexicon entry into “kai 1”');
  await page.goto(`/#/vocabularies/${vocabId}`);
  await page.getByRole('button', { name: 'History', exact: true }).first().click();
  await page.getByText('Merge 1 lexicon entry into “kai 1”').click();
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Changes' }).click();
  const changes = page.getByTestId('history-changes');
  await expect(changes).toContainText('Merged into kai', { timeout: 20_000 });
  await expect(page.getByTestId('link-counts')).toContainText('Story one');
  await expect(page.getByTestId('link-counts')).toContainText('Story two');
  await shot(page, 'merge-history');

  // Undo there: the merged entry is back, with its links.
  await changes.getByRole('button', { name: 'Undo', exact: true }).click();
  const undo = page.getByRole('dialog', { name: 'Undo this entry?' });
  await expect(undo.getByText('Comparing…')).toHaveCount(0, { timeout: 20_000 });
  await undo.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(undo).toHaveCount(0, { timeout: 20_000 });
  await expect(tick(page, 'kai 2')).toBeVisible({ timeout: 20_000 });
  expect(await entryIds()).toEqual(expect.arrayContaining([keep, lose]));
  for (const id of docIds) expect(await linkedEntries(id)).toEqual([lose, null]);
});

test('someone else deletes the entry to keep: nothing is merged', async ({ page }) => {
  await page.goto(`/#/vocabularies/${vocabId}`);
  const dialog = await openMerge(page);
  await client.vocabItems.delete(keep);
  await dialog.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(page.getByText('Failed to apply')).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('link', { name: /^kai/ })).toHaveCount(1);
  expect(await entryIds()).toContain(lose);
  for (const id of docIds) expect(await linkedEntries(id)).toEqual([lose, null]);
});
