import PlaidClient, { stampInferred } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createSmallProject } from './smallProject.js';

// A person who types or clicks faster than the page draws: each action acts on
// what the one before it made, on a processor slowed four times. In a project
// of its own, deleted afterwards.

test.describe.configure({ mode: 'default' });

const client = new PlaidClient(CORE, readToken().token);
let small;
let vocabId;

test.beforeAll(async () => {
  const sentences = Array.from({ length: 21 }, (_, i) =>
    ['a', 'b', 'c'].map((x) => [`fh${i + 1}${x}`, '', [[`fh${i + 1}${x}`, '', '']]]),
  );
  small = await createSmallProject(client, 'Fast hands', sentences);
  vocabId = (await client.vocabLayers.create(small.projectId, 'Fast lexicon')).id;
});

test.afterAll(async () => {
  if (small) await client.projects.delete(small.projectId).catch(() => {});
});

const slow = async (page) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
};

async function openAnalyze(page) {
  await seedAuth(page);
  await page.addInitScript(() => localStorage.setItem('plaid_igt_analyze_page_size', '5'));
  await page.goto(`/#/projects/${small.projectId}/documents/${small.documentId}?tab=analyze`);
  await page.locator('.igt-island .igt-token-col').first().waitFor({ state: 'visible' });
  await page.waitForLoadState('networkidle');
  await slow(page);
}

const cell = (page, i, field) =>
  page.locator(`.igt-field[data-cell-key="ma:${small.morphemes[i].id}:${field}"]`);
const valueOf = async (i, field) => (await small.read(field))[i];

test('a key right after Ctrl+Enter acts on the word it moves to', async ({ page }) => {
  const made = await client.spans.bulkCreate(
    [0, 1].map((i) => ({
      spanLayerId: small.fields.gloss,
      tokens: [small.morphemes[i].id],
      value: `G${i}`,
      metadata: stampInferred('service:test'),
    })),
  );
  try {
    await openAnalyze(page);
    await cell(page, 0, 'Gloss').click();
    await page.keyboard.press('Control+Enter');
    await page.keyboard.press('Enter');
    await expect(cell(page, 1, 'Gloss')).toHaveClass(/igt-field--verified/);
    await expect(cell(page, 2, 'Gloss')).toBeFocused();
  } finally {
    await client.spans.bulkDelete(made.ids);
  }
});

test('what is typed right after a click on the + row is the new entry’s form', async ({ page }) => {
  await openAnalyze(page);
  await page.locator(`button[data-vocab-opener="${small.morphemes[3].id}"]`).click();
  await page.locator('.igt-vocab-pop__create').click();
  await page.keyboard.type('zed');
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => (await client.vocabLayers.get(vocabId, true)).items.map((it) => it.form))
    .toEqual(['zed']);
});

test('a cell of another sentence clicked while the sentence link list is open keeps the keys', async ({
  page,
}) => {
  await openAnalyze(page);
  await page.locator('.igt-sentence').first().locator('.igt-slink-add').click();
  await expect(page.locator('[data-sentence-link-popover]')).toBeVisible();
  // The cells of the sentence itself are out of reach meanwhile.
  await cell(page, 4, 'pos').click();
  await page.keyboard.type('noun');
  await page.keyboard.press('Enter');
  await expect.poll(() => valueOf(4, 'mpos')).toBe('noun');
});

test('what is typed right after Enter created an entry stays in its form', async ({ page }) => {
  await seedAuth(page);
  await page.goto(`/#/vocabularies/${vocabId}?item=new`);
  const form = page.getByRole('textbox', { name: /^Form/ });
  await expect(form).toBeFocused();
  await page.waitForLoadState('networkidle');
  await slow(page);
  await page.keyboard.type('quick');
  await page.keyboard.press('Enter');
  await page.keyboard.type('ly');
  await expect(page).not.toHaveURL(/item=new/);
  // The form is the created entry's by now, and says so by its tabs.
  await expect(page.getByRole('tab', { name: 'Concordance' })).toBeVisible();
  await expect(form).toHaveValue('quickly');
  await expect(form).toBeFocused();
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => (await client.vocabLayers.get(vocabId, true)).items.map((it) => it.form))
    .toContain('quickly');
});
