import { test, expect, seedAuth } from './fixtures.js';
import { createScratchProject, makeClient, roleOf } from './fixtureProject.js';

// The ignored-tokens lists save when their box is left. A reload before that
// asks first, and Back saves what is typed.

const client = makeClient();
let project;

test.beforeEach(async () => {
  project = await createScratchProject({
    name: `ignored tokens ${Date.now()}`,
    docName: 'first',
    body: 'dogs gato',
  });
});
test.afterEach(async () => {
  await client.projects.delete(project.projectId).catch(() => {});
});

const stored = async () => {
  const p = await client.projects.get(project.projectId);
  const words = p.textLayers.flatMap((l) => l.tokenLayers || []).find((l) => roleOf(l) === 'word');
  return words.config.plaid.ignoredTokens.whitelist ?? [];
};

test('a reload asks before a typed list is lost, and Back saves it', async ({ page }) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${project.projectId}`);
  await expect(page.getByText('first').first()).toBeVisible();
  await page.goto(`/#/projects/${project.projectId}/annotation`);
  const box = page.getByPlaceholder(/^Separate with commas/);
  await box.click();
  await box.pressSequentially("'");

  const asked = [];
  page.on('dialog', async (d) => {
    asked.push(d.type());
    await d.dismiss();
  });
  await page.reload({ timeout: 3000 }).catch(() => {});
  expect(asked).toEqual(['beforeunload']);
  await expect(box).toHaveValue("'");
  expect(await stored()).toEqual([]);

  await page.goBack();
  await expect(box).toHaveCount(0);
  await expect.poll(stored).toEqual(["'"]);
});
