// Two people in one document, each in a browser of their own. Ana types two
// lemmas on a slow connection and leaves Annotate before they save, for
// another tab, another document or the project's documents, and Ben changes
// the second meanwhile. Hers was typed over a value that is gone, so it is
// refused, as it is with Annotate still open. Alone, both land.
// Seeds two documents in throwaway projects for each test.
import { test, expect, seedAuth } from './fixtures.js';
import { countingTab } from '../../plaid-ui/e2e/writeDelay.js';
import { seedUdDoc } from './seedUdDoc.js';
import { getUdLayerInfo } from '../src/utils/udLayerUtils.js';

const WORDS = [
  [0, 3],
  [4, 7],
  [8, 12],
  [13, 17],
];
let S;
let other;

test.beforeEach(async () => {
  S = await seedUdDoc(`Leave while saving ${Date.now()}`, 'the dog runs fast', WORDS);
  other = await seedUdDoc(`Leave while saving, other ${Date.now()}`, 'the cat naps here', WORDS);
  await S.client.spans.create(S.layers.lemma, [S.morphIds[1]], 'old');
});

test.afterEach(async () => {
  for (const seeded of [S, other]) {
    await seeded?.client.projects.delete(seeded.projectId).catch(() => {});
  }
});

const stored = async () => {
  const info = getUdLayerInfo(await S.client.documents.get(S.documentId, true));
  return Object.fromEntries(
    (info.lemmaLayer.spans || []).map((s) => [S.morphIds.indexOf(s.tokens[0]), s.value]),
  );
};

const lemma = (page, word) => page.locator(`[id="${S.morphIds[word]}-lemma"]`);

async function type(page, word, value) {
  await lemma(page, word).click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type(value);
  await page.keyboard.press('Enter');
}

const annotate = (seeded) =>
  `/#/projects/${seeded.projectId}/documents/${seeded.documentId}/annotate`;

async function open(browser) {
  const tab = await countingTab(browser);
  await seedAuth(tab.page);
  await tab.page.goto(annotate(S));
  await lemma(tab.page, 1).waitFor();
  await tab.page.waitForLoadState('networkidle');
  return tab;
}

const goToTab = (page, name) =>
  page.getByRole('main').getByRole('tab', { name, exact: true }).click();

const goToHash = (page, hash) => page.evaluate((h) => (window.location.hash = h), hash);

// Every way off Annotate that keeps the page, each to a screen that has loaded.
const WAYS = {
  'nothing else': async () => {},
  Comments: async (page) => {
    await goToTab(page, 'Comments');
    await expect(lemma(page, 1)).toHaveCount(0);
  },
  'the Text Editor': async (page) => {
    await goToTab(page, 'Text Editor');
    await page.getByPlaceholder('Type or paste the text. One sentence per line.').waitFor();
  },
  'another document': async (page) => {
    await goToHash(page, annotate(other).slice(2));
    await page.locator(`[id="${other.morphIds[1]}-lemma"]`).waitFor();
  },
  "the project's documents": async (page) => {
    await goToHash(page, `/projects/${S.projectId}`);
    await expect(lemma(page, 1)).toHaveCount(0);
  },
};

for (const [where, leave] of Object.entries(WAYS)) {
  test(`a lemma waiting to save when Annotate is left for ${where} is refused over someone else's`, async ({
    browser,
  }) => {
    const ana = await open(browser);
    const ben = await open(browser);
    const release = ana.hold();
    await type(ana.page, 0, 'thee');
    await type(ana.page, 1, 'ANA');
    await leave(ana.page);
    await type(ben.page, 1, 'BEN');
    await expect.poll(stored).toEqual({ 1: 'BEN' });
    release();
    await expect.poll(stored).toEqual({ 0: 'thee', 1: 'BEN' });
    await ana.page.waitForLoadState('networkidle');
    await ana.page.waitForTimeout(800);
    expect(await stored()).toEqual({ 0: 'thee', 1: 'BEN' });
    // Said wherever she is.
    await expect(
      ana.page.locator('[data-sonner-toast]').filter({ hasText: 'changed this to BEN.' }),
    ).toBeVisible();
    await ana.ctx.close();
    await ben.ctx.close();
  });

  test(`alone, lemmas waiting to save when Annotate is left for ${where} land`, async ({
    browser,
  }) => {
    const ana = await open(browser);
    const release = ana.hold();
    await type(ana.page, 0, 'thee');
    await type(ana.page, 1, 'ANA');
    await leave(ana.page);
    release();
    await expect.poll(stored).toEqual({ 0: 'thee', 1: 'ANA' });
    expect(ana.writes).toBe(2);
    await expect(ana.page.locator('[data-sonner-toast]')).toHaveCount(0);
    await ana.ctx.close();
  });
}

test('back on Annotate, the refused lemma is under the stored one, and Enter keeps it', async ({
  browser,
}) => {
  const ana = await open(browser);
  const ben = await open(browser);
  const { page } = ana;
  const release = ana.hold();
  await type(page, 0, 'thee');
  await type(page, 1, 'ANA');
  await WAYS.Comments(page);
  await type(ben.page, 1, 'BEN');
  await expect.poll(stored).toEqual({ 1: 'BEN' });
  release();
  await expect.poll(stored).toEqual({ 0: 'thee', 1: 'BEN' });
  await goToTab(page, 'Annotate');
  await expect(lemma(page, 1)).toHaveValue('BEN');
  await expect(page.locator(`[id="${S.morphIds[1]}-lemma-conflict"]`)).toHaveText(
    'Yours: ANA · Enter to keep yours',
  );
  await lemma(page, 1).click();
  await page.keyboard.press('Enter');
  await expect.poll(stored).toEqual({ 0: 'thee', 1: 'ANA' });
  await ana.ctx.close();
  await ben.ctx.close();
});
