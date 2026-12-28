import { stampInferred } from '@larc-iu/plaid-client';
import { test, expect, seedAuth } from './fixtures.js';
import { createScratchProject, makeClient, roleOf } from './fixtureProject.js';

// What a word's proposal is and what discarding it takes, on a project of the
// spec's own: a person's work on a machine-made morpheme stays, and words
// added on Baseline get their suggested analysis with no reload.

const client = makeClient();
const machine = stampInferred('service:e2e');
let project;

test.beforeEach(async () => {
  project = await createScratchProject({
    name: `word proposals ${Date.now()}`,
    docName: 'first',
    body: 'dogs gato',
  });
});
test.afterEach(async () => {
  await client.projects.delete(project.projectId).catch(() => {});
});

const morphemesOf = async () => {
  const raw = await client.documents.get(project.documentId, true);
  const baseline = raw.textLayers.find((l) => roleOf(l) === 'baseline');
  const layer = baseline.tokenLayers.find((l) => roleOf(l) === 'morpheme');
  const gloss = layer.spanLayers.find((l) => l.name === 'Gloss');
  return { layer, gloss, textId: baseline.text.id };
};
const open = (page, documentId, tab) =>
  page.goto(`/#/projects/${project.projectId}/documents/${documentId}?tab=${tab}`);

test('Ctrl+Backspace keeps a gloss a person typed on a machine-made morpheme', async ({ page }) => {
  const { layer, gloss, textId } = await morphemesOf();
  const first = layer.tokens.find((m) => m.begin === 0);
  await client.tokens.patchMetadata(first.id, [
    { op: 'set', path: ['form'], value: 'dog' },
    ...Object.entries(machine).map(([k, value]) => ({ op: 'set', path: [k], value })),
  ]);
  const second = await client.tokens.create(layer.id, textId, 0, 4, 2, {
    form: 's',
    ...machine,
  });
  await client.spans.create(gloss.id, [first.id], 'dog', machine);
  await client.spans.create(gloss.id, [second.id], 'POSS', machine);

  await seedAuth(page);
  await open(page, project.documentId, 'analyze');
  const cell = (id) => page.locator(`.igt-field[data-cell-key*="${id}"][data-cell-key$=":Gloss"]`);
  await cell(second.id).fill('PL');
  await cell(second.id).press('Tab');
  await cell(first.id).focus();
  await cell(first.id).press('Control+Backspace');
  await expect(cell(first.id)).toHaveValue('');
  await expect(cell(second.id)).toHaveValue('PL');
  await expect
    .poll(async () => (await morphemesOf()).gloss.spans.map((s) => s.value))
    .toEqual(['PL']);

  // Nothing is left to discard, and the key says so.
  await cell(second.id).press('Control+Backspace');
  await expect(
    page.locator('[data-sonner-toast]', { hasText: 'Nothing to discard on this word' }),
  ).toBeVisible();
  await expect(cell(second.id)).toHaveValue('PL');
});

test('words added on Baseline show their suggested analysis', async ({ page }) => {
  const { layer, gloss } = await morphemesOf();
  for (const [begin, value] of [
    [0, 'dog.PL'],
    [5, 'cat'],
  ]) {
    await client.spans.create(gloss.id, [layer.tokens.find((m) => m.begin === begin).id], value);
  }
  const second = await client.documents.create(project.projectId, 'second');
  await seedAuth(page);
  await open(page, second.id, 'baseline');
  const text = page.locator('textarea').first();
  const save = page.getByRole('button', { name: 'Save changes' });
  const tab = (name) => page.getByRole('tab', { name });
  const guesses = () =>
    page
      .locator('.igt-field[data-cell-key$=":Gloss"]')
      .evaluateAll((els) => els.map((e) => e.placeholder).filter(Boolean));

  await text.fill('dogs');
  await save.click();
  await tab('Analyze').click();
  await expect.poll(guesses, { timeout: 15000 }).toContain('dog.PL');

  await tab('Baseline').click();
  // Once Baseline is drawn: a sentence on Analyze has an Edit text of its own.
  await expect(page.getByRole('heading', { name: 'Baseline text' })).toBeVisible();
  await expect(page.locator('.igt-island')).toHaveCount(0);
  await page.getByRole('button', { name: 'Edit text', exact: true }).click();
  await text.fill('dogs\ngato');
  await save.click();
  await tab('Analyze').click();
  await expect.poll(guesses, { timeout: 15000 }).toContain('cat');
});

test('a connection dropped while a gloss is cleared leaves the other suggested analyses', async ({
  page,
}) => {
  const { layer, gloss } = await morphemesOf();
  for (const [begin, value] of [
    [0, 'dog.PL'],
    [5, 'cat'],
  ]) {
    await client.spans.create(gloss.id, [layer.tokens.find((m) => m.begin === begin).id], value);
  }
  const second = await client.documents.create(project.projectId, 'second');
  await seedAuth(page);
  await open(page, second.id, 'baseline');
  const text = page.locator('textarea').first();
  await text.fill('dogs gato');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByRole('tab', { name: 'Analyze' }).click();
  const cells = page.locator('.igt-field[data-cell-key$=":Gloss"]');
  await expect(cells.nth(0)).toHaveAttribute('placeholder', 'dog.PL', { timeout: 15000 });
  await cells.nth(1).fill('puss');
  await cells.nth(1).press('Tab');
  const stored = async () => {
    const raw = await client.documents.get(second.id, true);
    const tokens = raw.textLayers.find((l) => roleOf(l) === 'baseline').tokenLayers;
    const morphemes = tokens.find((l) => roleOf(l) === 'morpheme');
    return morphemes.spanLayers.find((l) => l.name === 'Gloss').spans.map((s) => s.value);
  };
  await expect.poll(stored).toEqual(['puss']);
  // Opened again, the word is analyzed and so is not asked about.
  await page.reload();
  await expect(cells.nth(0)).toHaveAttribute('placeholder', 'dog.PL', { timeout: 15000 });

  await page.context().setOffline(true);
  const dropped = page.waitForEvent('requestfailed', (r) => r.url().includes('/profiles'));
  await cells.nth(1).fill('');
  await cells.nth(1).press('Tab');
  await dropped;
  await page.waitForTimeout(500);
  await expect(cells.nth(0)).toHaveAttribute('placeholder', 'dog.PL');
  await page.context().setOffline(false);
  await expect.poll(stored, { timeout: 30000 }).toEqual([]);
  await expect(cells.nth(0)).toHaveAttribute('placeholder', 'dog.PL');

  // The next edit asks about the cleared word again.
  await cells.nth(0).fill('hound');
  await cells.nth(0).press('Tab');
  await expect(cells.nth(1)).toHaveAttribute('placeholder', 'cat', { timeout: 15000 });
});
