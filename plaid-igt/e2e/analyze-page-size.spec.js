import PlaidClient, { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { getFixture, roleOf } from './fixtureProject.js';

// Sentences per page in Analyze: the select beside the pager (or beside the
// count, while the document fits on one page) changes how many sentences a
// page holds, the page shown keeps the sentence the reader was on, and the
// choice is kept in the browser across a reload. Throwaway document of 12
// one-line sentences in "E2E IGT Fixture", deleted afterwards.

let client;
let projectId;
let documentId;

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId } = await getFixture());
  const full = await client.projects.get(projectId);
  const textLayer = full.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = (role) => textLayer.tokenLayers.find((l) => roleOf(l) === role);
  const created = await client.documents.create(projectId, `page-size ${Date.now()}`);
  documentId = created.id;
  const lines = Array.from({ length: 12 }, (_, i) => `ps${i + 1}a ps${i + 1}b`);
  const body = lines.join('\n');
  await client.texts.create(textLayer.id, documentId, body);
  const raw = await client.documents.get(documentId, true);
  const TEXT = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE).text.id;
  const sentences = [];
  const words = [];
  let at = 0;
  lines.forEach((line, i) => {
    const end = at + line.length + (i < lines.length - 1 ? 1 : 0);
    sentences.push({ begin: at, end });
    for (const m of line.matchAll(/\S+/g)) {
      words.push({ begin: at + m.index, end: at + m.index + m[0].length });
    }
    at = end;
  });
  await client.tokens.bulkCreate(
    sentences.map((s) => ({ tokenLayerId: layer(ROLES.SENTENCE).id, text: TEXT, ...s })),
  );
  await client.tokens.bulkCreate(
    words.map((w) => ({ tokenLayerId: layer(ROLES.WORD).id, text: TEXT, ...w })),
  );
});

test.afterAll(async () => {
  if (documentId) await client.documents.delete(documentId).catch(() => {});
});

const label = (page) => page.locator('.igt-toolbar .igt-pager__label');
const sizeSelect = (page) => page.getByRole('combobox', { name: 'Sentences per page' }).first();
const firstNumber = (page) =>
  page.locator('.igt-sentence .igt-sentence__num span[aria-hidden="true"]').first();

test('the size picked beside the count pages the document, and a reload keeps it', async ({
  page,
}) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
  await page.locator('.igt-island .igt-token-col').first().waitFor({ state: 'visible' });
  await page.waitForLoadState('networkidle');

  // Twelve sentences fit on a page of 25: no pager, the select still shows.
  await expect(page.locator('.igt-toolbar .igt-toolbar__count')).toHaveText('12 sentences');
  await expect(sizeSelect(page)).toHaveValue('25');
  await sizeSelect(page).selectOption('5');
  await expect(label(page)).toHaveText('1–5 of 12');
  await expect(page.locator('.igt-sentence')).toHaveCount(5);
  expect(new URL(page.url().replace('/#/', '/')).searchParams.get('page')).toBeNull();

  await page.locator('.igt-toolbar .igt-pager__btn[aria-label="Next page"]').click();
  await expect(label(page)).toHaveText('6–10 of 12');
  await expect(page).toHaveURL(/[?&]page=2(&|$)/);

  await page.reload();
  await page.locator('.igt-island .igt-token-col').first().waitFor({ state: 'visible' });
  await expect(label(page)).toHaveText('6–10 of 12');
  await expect(sizeSelect(page)).toHaveValue('5');
  await expect(firstNumber(page)).toHaveText('6');
  expect(await page.evaluate(() => localStorage.getItem('plaid_igt_analyze_page_size'))).toBe('5');

  // Back to 10: sentence 6, the first on screen, is on the first page, and
  // the URL says so in place.
  await sizeSelect(page).selectOption('10');
  await expect(label(page)).toHaveText('1–10 of 12');
  await expect(page).not.toHaveURL(/[?&]page=/);
  // The foot pager carries the same select.
  await expect(page.locator('.igt-pager-foot select.igt-pager__size')).toHaveValue('10');
});

// Chrome changes a closed select on each arrow key. From the foot, the select
// stays on screen with focus, and when the new size leaves one page and the
// foot pager goes, focus moves to the select in the run row.
test('arrow keys in the foot select keep focus on a select that is drawn', async ({ page }) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
  await page.locator('.igt-island .igt-token-col').first().waitFor({ state: 'visible' });
  await page.waitForLoadState('networkidle');
  await sizeSelect(page).selectOption('5');
  await expect(label(page)).toHaveText('1–5 of 12');

  const foot = page.locator('.igt-pager-foot select.igt-pager__size');
  await foot.focus();
  await page.keyboard.press('ArrowDown');
  await expect(label(page)).toHaveText('1–10 of 12');
  await expect(foot).toBeFocused();
  await expect(foot).toBeInViewport();

  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.igt-toolbar .igt-toolbar__count')).toHaveText('12 sentences');
  await expect(foot).toHaveCount(0);
  await expect(page.locator('.igt-toolbar select.igt-pager__size')).toBeFocused();
  await expect(page.locator('.igt-toolbar select.igt-pager__size')).toHaveValue('25');
});
