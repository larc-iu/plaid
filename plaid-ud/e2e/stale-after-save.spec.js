// Two people in one document. Ana's Text Editor save is on its way when she
// types a lemma in Annotate, and Ben changes that one meanwhile. The server
// takes the text edit whatever the document's version, so the page reads what
// Ben wrote, and her lemma over his is refused with the conflict note. Alone,
// every lemma lands.
// Seeds 'the dog runs fast' in a throwaway project for each test.
import { test, expect, seedAuth } from './fixtures.js';
import { countingTab } from '../../plaid-ui/e2e/writeDelay.js';
import { seedUdDoc } from './seedUdDoc.js';
import { getUdLayerInfo } from '../src/utils/udLayerUtils.js';

const S = {};
const BODY = 'the dog runs fast';

test.beforeEach(async () => {
  Object.assign(
    S,
    await seedUdDoc(`Stale after save ${Date.now()}`, BODY, [
      [0, 3],
      [4, 7],
      [8, 12],
      [13, 17],
    ]),
  );
  S.lemma = (await S.client.spans.create(S.layers.lemma, [S.morphIds[1]], 'old')).id;
});

test.afterEach(async () => {
  await S.client?.projects.delete(S.projectId).catch(() => {});
});

async function stored() {
  const info = getUdLayerInfo(await S.client.documents.get(S.documentId, true));
  const lemmas = (info.lemmaLayer.spans || []).map((s) => [
    S.morphIds.indexOf(s.tokens[0]),
    s.value,
  ]);
  return { body: info.textLayer.text.body, lemmas: Object.fromEntries(lemmas) };
}

const lemma = (page, word) => page.locator(`[id="${S.morphIds[word]}-lemma"]`);

async function type(page, word, value) {
  await lemma(page, word).click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type(value);
  await page.keyboard.press('Enter');
}

// Ana's save of the text with " home" typed at its end, held, then `lemmas`
// typed in Annotate behind it. Answers her tab and the release.
async function saveThenType(browser, lemmas) {
  const ana = await countingTab(browser);
  const { page } = ana;
  await seedAuth(page);
  await page.goto(`/#/projects/${S.projectId}/documents/${S.documentId}/edit`);
  const box = page.getByPlaceholder('Type or paste the text. One sentence per line.');
  await box.waitFor();
  await page.waitForLoadState('networkidle');
  await box.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' home');
  const release = ana.hold();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => ana.writes).toBeGreaterThan(0);
  await page.getByRole('main').getByRole('tab', { name: 'Annotate', exact: true }).click();
  // The tab asks while the save is on its way. The save is sent all the same.
  await page.getByRole('alertdialog').getByRole('button', { name: 'Leave' }).click();
  await lemma(page, 0).waitFor();
  for (const [word, value] of lemmas) await type(page, word, value);
  return { ...ana, release };
}

test('a lemma typed behind a text save is refused over the one someone else changed', async ({
  browser,
}) => {
  const ana = await saveThenType(browser, [[1, 'ANA']]);
  await S.client.spans.update(S.lemma, 'BEN');
  ana.release();
  await expect(lemma(ana.page, 1)).toHaveValue('BEN');
  await expect(ana.page.locator(`[id="${S.morphIds[1]}-lemma-conflict"]`)).toHaveText(
    'Yours: ANA · Enter to keep yours',
  );
  await ana.page.waitForLoadState('networkidle');
  expect(await stored()).toEqual({ body: `${BODY} home`, lemmas: { 1: 'BEN' } });
  await ana.ctx.close();
});

test('with nobody else writing, the lemmas typed behind a text save land', async ({ browser }) => {
  const ana = await saveThenType(browser, [
    [1, 'ANA'],
    [0, 'thee'],
  ]);
  ana.release();
  await expect.poll(stored).toEqual({ body: `${BODY} home`, lemmas: { 0: 'thee', 1: 'ANA' } });
  await expect(lemma(ana.page, 1)).toHaveValue('ANA');
  await expect(ana.page.locator('.editable-field--conflict')).toHaveCount(0);
  await ana.ctx.close();
});
