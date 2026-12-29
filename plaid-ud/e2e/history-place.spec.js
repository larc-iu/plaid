// The reader's place in a treebank, kept while a History entry is opened, left
// for another, and closed.
import { test, expect, seedAuth } from './fixtures.js';
import { seedUdDoc } from './seedUdDoc.js';

const COUNT = 60;
const S = {};

test.beforeAll(async () => {
  let body = '';
  const words = [];
  const sentences = [];
  for (let i = 0; i < COUNT; i += 1) {
    const begin = body.length;
    for (const w of ['the', 'dog', 'runs']) {
      words.push([body.length, body.length + w.length]);
      body += `${w} `;
    }
    sentences.push([begin, body.length]);
  }
  Object.assign(S, await seedUdDoc(`History place ${Date.now()}`, body, words, sentences));
  for (const value of ['one', 'two']) {
    await S.client.withOperation(`Lemma ${value}`, () =>
      S.client.spans.create(S.layers.lemma, [S.morphIds[value === 'one' ? 0 : 3]], value),
    );
  }
});

test.afterAll(async () => {
  await S.client?.projects.delete(S.projectId).catch(() => {});
});

test('the sentence at the top stays there from entry to entry and back', async ({ page }) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${S.projectId}/documents/${S.documentId}/annotate?page=2`);
  const row = page.locator(`[data-place="${S.sentenceIds[36]}"]`);
  await expect(row).toBeVisible({ timeout: 15000 });
  // Pressed where it stands: Playwright's click scrolls the page to a control.
  const press = (locator) => locator.evaluate((el) => el.click());
  const rail = page.getByRole('button', { name: 'History', exact: true });
  const entry = (text) => page.locator('[data-history-item]').filter({ hasText: text }).first();
  await press(rail);
  await expect(entry('Lemma one')).toBeVisible();
  await page.waitForFunction(() => !document.getAnimations().some((a) => a.transitionProperty));
  await row.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 200));
  const top = async () => (await row.boundingBox())?.y ?? -1;
  const stays = () => expect.poll(async () => Math.abs((await top()) - 200) <= 10).toBe(true);
  await stays();

  await press(entry('Lemma one'));
  await expect(page.getByText(/This is the document as of/)).toBeVisible();
  await stays();
  await press(entry('Lemma two'));
  await expect(page.getByText(/This is the document as of/)).toBeVisible();
  await stays();
  await press(rail);
  await expect(page.getByText(/This is the document as of/)).toHaveCount(0);
  await stays();
  await expect(page).toHaveURL(/page=2/);
});
