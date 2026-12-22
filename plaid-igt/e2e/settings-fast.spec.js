import { test, expect, seedAuth } from './fixtures.js';
import { createScratchProject, makeClient, roleOf } from './fixtureProject.js';

// Settings lists changed faster than a slow server saves them, on a project of
// the spec's own.

const client = makeClient();
let projectId;
let documentId;

test.beforeEach(async ({ page }) => {
  ({ projectId, documentId } = await createScratchProject({
    name: `settings fast ${Date.now()}`,
    docName: 'doc',
    body: 'uno dos',
  }));
  await client.projects.setConfig(projectId, 'igt', 'tagsets', {
    Pos: { mode: 'suggest', delimiters: '', values: [] },
  });
  await seedAuth(page);
  await page.route('**/api/**', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 80));
    await route.continue().catch(() => {});
  });
  await page.goto(`/#/projects/${projectId}/annotation`);
});
test.afterEach(async () => {
  await client.projects.delete(projectId).catch(() => {});
});

const config = async () => (await client.projects.get(projectId)).config.igt;

test('tags typed one after another are all stored whole', async ({ page }) => {
  await page.getByTitle('Expand').first().click();
  const box = page.getByPlaceholder('Add a value');
  await box.click();
  const tags = ['NOM', 'ACC', 'ERG', 'DAT', 'LOC'];
  for (const tag of tags) {
    await page.keyboard.type(tag, { delay: 60 });
    await page.keyboard.press('Enter');
  }
  await expect
    .poll(async () => (await config()).tagsets.Pos.values.map((v) => v.value), { timeout: 20000 })
    .toEqual(tags);
  await expect(box).toHaveValue('');
  await expect(page.locator('input[aria-label^="Value "]')).toHaveCount(tags.length);
});

test('two metadata fields ticked one after the other are both kept', async ({ page }) => {
  const box = (name) => page.getByLabel(new RegExp(`(En|Dis)able ${name}`));
  const before = await box('Genre').isChecked();
  await box('Genre').click();
  await box('Transcriber').click();
  const stored = async () => {
    const names = ((await config()).documentMetadata || []).map((f) => f.name);
    return ['Genre', 'Transcriber'].map((n) => names.includes(n));
  };
  await expect.poll(stored, { timeout: 15000 }).toEqual([!before, !before]);
  await page.waitForTimeout(1500);
  expect(await stored()).toEqual([!before, !before]);
  await expect(box('Genre')).toBeChecked({ checked: !before });
});

test('Cancel on the ignored-tokens warning leaves the list as it was', async ({ page }) => {
  const word = async () =>
    (await client.projects.get(projectId)).textLayers
      .flatMap((l) => l.tokenLayers)
      .find((l) => roleOf(l) === 'word');
  const layer = await word();
  await client.tokenLayers.setConfig(layer.id, 'plaid', 'ignoredTokens', {
    type: 'blacklist',
    blacklist: [','],
    whitelist: [],
  });
  const raw = await client.documents.get(documentId, true);
  const words = raw.textLayers.flatMap((l) => l.tokenLayers).find((l) => l.id === layer.id);
  const dos = words.tokens.find((t) => t.begin === 4);
  await client.spans.create(words.spanLayers[0].id, [dos.id], 'x');
  await page.reload();

  const box = page.getByPlaceholder(/tokens to ignore/);
  await expect(box).toHaveValue(',');
  await box.click();
  await page.keyboard.press('End');
  await page.keyboard.type(', dos', { delay: 100 });
  await page.keyboard.press('Enter');
  const notice = page
    .locator('[role=alert]')
    .filter({ hasText: 'hides the annotations on 1 word' });
  await notice.getByRole('button', { name: 'Cancel' }).click();
  await expect(notice).toHaveCount(0);
  await expect(box).toHaveValue(',');
  await box.blur();
  await page.waitForTimeout(1500);
  expect((await word()).config.plaid.ignoredTokens.blacklist).toEqual([',']);
});
