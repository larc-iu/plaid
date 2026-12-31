import { test, expect, seedAuth } from './fixtures.js';
import { createScratchProject, makeClient, roleOf } from './fixtureProject.js';
import { ROLES } from '@larc-iu/plaid-client';

// Merging entries from an open entry of a vocabulary: of two entries spelled
// alike, one linked from words of two documents, one is open and the other is
// added in the Merge dialog and merged. The words then link to the survivor, in the documents as the server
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

const mergeAction = (page) => page.getByRole('button', { name: 'Merge', exact: true });
const mergeDialog = (page) => page.getByRole('dialog', { name: 'Merge entries' });
const row = (page, id) => page.locator(`li a[href*="item=${id}"]`);

test('the kept entry, left open, shows the uses it took', async ({ page }) => {
  await page.goto(`/#/vocabularies/${vocabId}?item=${keep}`);
  const tab = page.getByRole('tab', { name: /^Concordance/ });
  await expect(tab).toContainText('0', { timeout: 20_000 });
  await mergeAction(page).click();
  const dialog = mergeDialog(page);
  await dialog.getByRole('option').click();
  // The entry spelled alike stands below now, so the list does not deny it.
  await expect(dialog.getByText('No other entry is spelled alike.')).toHaveCount(0);
  await expect(dialog.getByText('2 links in 2 documents will follow.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(tab).toContainText('2');
});

test('two entries become one, and every text follows', async ({ page }) => {
  const mine = { text: 'kai ni', translation: 'I eat' };
  const theirs = [{ text: ' kai ni', translation: 'my food' }, { text: 'kai ta' }];
  const setExamples = (id, value) =>
    client.vocabItems.patchMetadata(id, [{ op: 'set', path: ['examples'], value }]);
  await setExamples(keep, [mine]);
  await setExamples(lose, theirs);
  const metadataOf = async (id) =>
    (await client.vocabLayers.get(vocabId, true)).items.find((it) => it.id === id)?.metadata;
  // The entry merged away is the one open. Keyboard only.
  await page.goto(`/#/vocabularies/${vocabId}?item=${lose}`);
  const dialog = mergeDialog(page);
  const search = dialog.getByRole('combobox');
  await mergeAction(page).focus({ timeout: 20_000 });
  await page.keyboard.press('Enter');
  await expect(search).toBeFocused();
  // Escape closes it, and focus is on Merge again.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(mergeAction(page)).toBeFocused();

  // The entry spelled alike is offered before anything is typed.
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('option')).toHaveCount(1);
  await expect(dialog.getByRole('option')).toContainText('eat');
  await expect(dialog).toHaveCSS('opacity', '1');
  await shot(page, 'merge-suggested');
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('radio', { name: 'Keep kai 2' })).toBeChecked();
  await expect(dialog.getByText('0 links in 0 documents will follow.')).toBeVisible();
  // Any other entry is found by typing, and one added can be taken out.
  await page.keyboard.type('lav');
  await expect(dialog.getByRole('option')).toHaveCount(1);
  await shot(page, 'merge-search');
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: 'Remove pele' }).press('Enter');
  await expect(dialog.getByRole('radio')).toHaveCount(2);
  await expect(search).toBeFocused();

  // From the box, Tab and the arrows choose the one to keep.
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('radio', { name: 'Keep kai 2' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(dialog.getByRole('radio', { name: 'Keep kai 1' })).toBeChecked();
  await expect(dialog.getByText('2 links in 2 documents will follow.')).toBeVisible();
  await shot(page, 'merge-dialog');
  await dialog.getByRole('button', { name: 'Merge', exact: true }).press('Enter');
  await expect(page.getByText('1 entry merged. 2 links moved to “kai 1”.')).toBeVisible();

  // The survivor is open and listed, with focus on its row.
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`item=${keep}`));
  await expect(page.locator('input[id$="-form"]')).toHaveValue('kai');
  await expect(page.getByRole('link', { name: /^kai/ })).toHaveCount(1);
  await expect(page.getByRole('link', { name: /^kai/ })).toBeFocused();
  await shot(page, 'merge-after');

  const entries = await entryIds();
  expect(entries).toContain(keep);
  expect(entries).not.toContain(lose);
  for (const id of docIds) expect(await linkedEntries(id)).toEqual([keep, null]);
  // Its text example ends the survivor's, less the one the survivor had.
  expect(await metadataOf(keep)).toEqual({ gloss: 'eat', examples: [mine, { text: 'kai ta' }] });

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
  await expect(row(page, lose)).toBeVisible({ timeout: 20_000 });
  expect(await entryIds()).toEqual(expect.arrayContaining([keep, lose]));
  expect(await metadataOf(keep)).toEqual({ gloss: 'eat', examples: [mine] });
  expect(await metadataOf(lose)).toEqual({ gloss: 'food', examples: theirs });
  for (const id of docIds) expect(await linkedEntries(id)).toEqual([lose, null]);
});

test('someone else deletes the entry to keep: nothing is merged', async ({ page }) => {
  await page.goto(`/#/vocabularies/${vocabId}?item=${keep}`);
  await mergeAction(page).click({ timeout: 20_000 });
  const dialog = mergeDialog(page);
  await dialog.getByRole('option').click();
  await expect(dialog.getByText('2 links in 2 documents will follow.')).toBeVisible();
  await client.vocabItems.delete(keep);
  await dialog.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(page.getByText('Failed to apply')).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('link', { name: /^kai/ })).toHaveCount(1);
  expect(await entryIds()).toContain(lose);
  for (const id of docIds) expect(await linkedEntries(id)).toEqual([lose, null]);
});

test('typing in the open entry is asked about first', async ({ page }) => {
  await page.goto(`/#/vocabularies/${vocabId}?item=${keep}`);
  const form = page.locator('input[id$="-form"]');
  await form.fill('kaia', { timeout: 20_000 });
  await mergeAction(page).click();
  const ask = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' });
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(mergeDialog(page)).toHaveCount(0);
  await expect(form).toHaveValue('kaia');
  await mergeAction(page).click();
  await ask.getByRole('button', { name: 'Discard changes' }).click();
  await expect(mergeDialog(page).getByRole('combobox')).toBeFocused();
  await mergeDialog(page).getByRole('option').click();
  await mergeDialog(page).getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(page.getByText('1 entry merged.')).toBeVisible();
  await expect(form).toHaveValue('kai');
  await expect(row(page, keep)).toBeFocused();
  expect(await entryIds()).not.toContain(lose);
});

test('the arrow keys choose down the whole list, with the pointer resting on it', async ({
  page,
}) => {
  for (let i = 0; i < 9; i += 1) await client.vocabItems.create(vocabId, 'kai', { gloss: `g${i}` });
  await page.goto(`/#/vocabularies/${vocabId}?item=${keep}`);
  await mergeAction(page).click({ timeout: 20_000 });
  const options = mergeDialog(page).getByRole('option');
  await expect(options).toHaveCount(10);
  await options.nth(3).hover();
  await expect(options.nth(3)).toHaveAttribute('aria-selected', 'true');
  for (let i = 4; i < 10; i += 1) {
    await page.keyboard.press('ArrowDown');
    // The rows scroll under the pointer, which the browser reports a moment later.
    await page.waitForTimeout(150);
    await expect(options.nth(i)).toHaveAttribute('aria-selected', 'true');
  }
  await expect(options.nth(9)).toBeInViewport();
});
