import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createSmallProject } from './smallProject.js';

// A person's place in a long text: it reopens at the sentence last worked on,
// and a lexicon opened from it has the way back (2026-12-26). A project of its
// own, with a lexicon: 60 one-word sentences, so three pages of 25.

let client;
let small;
let vocab;
const word = (i) => `wo${String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26))}`;
const N = 41; // sentence 42, on the second page

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  small = await createSmallProject(
    client,
    'last sentence',
    Array.from({ length: 60 }, (_, i) => [[word(i), '', [[word(i), '', '']]]]),
  );
  const name = `Lexicon ${Date.now()}`;
  vocab = { ...(await client.vocabLayers.create(small.projectId, name)), name };
  await client.projects.linkVocab(small.projectId, vocab.id);
});

test.afterAll(async () => {
  if (vocab) await client.projects.unlinkVocab(small.projectId, vocab.id).catch(() => {});
  if (vocab) await client.vocabLayers.delete(vocab.id).catch(() => {});
  if (small) await client.projects.delete(small.projectId).catch(() => {});
});

test.beforeEach(async ({ page }) => {
  await seedAuth(page);
});

const docUrl = (query = '') =>
  `/#/projects/${small.projectId}/documents/${small.documentId}${query}`;
const drawn = (page) =>
  page.locator('.igt-island .igt-token-col').first().waitFor({ state: 'visible', timeout: 20_000 });
const label = (page) => page.locator('.igt-toolbar .igt-pager__label');
// The sentence whose word is word(i), and that word's morpheme cell and opener.
const sentence = (page, i) =>
  page.locator('.igt-sentence', { has: page.locator(`[data-word="${small.words[i].id}"]`) });
const cell = (page, i) => page.locator(`input.igt-morph-field[data-word="${small.words[i].id}"]`);
const chipOf = (page, i) => page.locator(`[data-vocab-opener="${small.morphemes[i].id}"]`);
const popover = (page) => page.locator('.igt-vocab-pop');

// Work in sentence 42: open the text, turn the page, put the caret in its word.
const workThere = async (page) => {
  await page.goto(docUrl('?tab=analyze'));
  await drawn(page);
  await page.locator('.igt-toolbar .igt-pager__btn[aria-label="Next page"]').click();
  await expect(label(page)).toHaveText('26–50 of 60');
  // The sentences above take their real heights only once drawn, which moves
  // the page just after it is turned: be at the sentence, whole and still.
  await expect(async () => {
    const top = () => sentence(page, N).evaluate((el) => el.getBoundingClientRect().top);
    await sentence(page, N).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const before = await top();
    await page.waitForTimeout(300);
    expect(await top()).toBe(before);
    await expect(sentence(page, N)).toBeInViewport({ ratio: 0.9, timeout: 100 });
  }).toPass({ timeout: 15_000 });
  await cell(page, N).click();
  await expect(cell(page, N)).toBeFocused();
};
const expectThere = async (page) => {
  await drawn(page);
  await expect(label(page)).toHaveText('26–50 of 60');
  await expect(sentence(page, N)).toBeInViewport({ ratio: 0.9 });
};

test('a text opened from the project list is at the sentence last worked on', async ({ page }) => {
  await workThere(page);
  await page.goto(`/#/projects/${small.projectId}`);
  await page.getByRole('link', { name: 'Doc', exact: true }).first().click();
  await expectThere(page);
  await expect(page).toHaveURL(/[?&]page=2(&|$)/);
});

test('a reload and a tab switch keep the sentence', async ({ page }) => {
  await workThere(page);
  await page.reload();
  await expectThere(page);
  await page.getByRole('tab', { name: 'Tokenize' }).click();
  await expect(page.locator('.igt-island')).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByRole('tab', { name: 'Analyze' }).click();
  await expectThere(page);
});

test('an address copied from page 1 opens page 1, and Back leaves the text in one press', async ({
  page,
}) => {
  await page.goto(`/#/projects/${small.projectId}`);
  await page.getByRole('link', { name: 'Doc', exact: true }).first().click();
  await drawn(page);
  await expect(page).toHaveURL(/[?&]tab=analyze(&|$)/);
  await expect(page).toHaveURL(/[?&]page=1(&|$)/);
  const copied = page.url();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`projects/${small.projectId}$`));
  await workThere(page);
  await page.goto('about:blank');
  await page.goto(copied);
  await drawn(page);
  await expect(label(page)).toHaveText('1–25 of 60');
  // On page 1 a reload stays there, at the sentence worked on.
  await cell(page, 20).click();
  await page.reload();
  await drawn(page);
  await expect(label(page)).toHaveText('1–25 of 60');
  await expect(sentence(page, 20)).toBeInViewport({ ratio: 0.9 });
});

test('a word pressed on Tokenize opens there, whatever page the address names', async ({
  page,
}) => {
  await workThere(page);
  await page.goto('about:blank');
  await page.goto(docUrl('?tab=tokenize&page=2'));
  await page.locator('.token', { hasText: word(2) }).click();
  await page.getByRole('tab', { name: 'Analyze' }).click();
  await drawn(page);
  await expect(label(page)).toHaveText('1–25 of 60');
  await expect(page).toHaveURL(/[?&]page=1(&|$)/);
  await expect(sentence(page, 2)).toHaveClass(/igt-sentence--flash/);
});

test('a link to a sentence that is gone opens at the one last worked on', async ({ page }) => {
  await workThere(page);
  await page.goto('about:blank');
  await page.goto(docUrl('?tab=analyze&focusSentence=00000000-0000-4000-8000-000000000000'));
  await expectThere(page);
});

test('a link to a page or to a sentence opens there', async ({ page }) => {
  await workThere(page);
  await page.goto('about:blank');
  await page.goto(docUrl('?tab=analyze&page=3'));
  await drawn(page);
  await expect(label(page)).toHaveText('51–60 of 60');
  await page.goto('about:blank');
  const first = await client.documents.get(small.documentId, true);
  const s = first.textLayers
    .flatMap((l) => l.tokenLayers)
    .flatMap((l) => l.tokens)
    .find((x) => x.begin === small.words[2].begin && x.end > small.words[2].end);
  await page.goto(docUrl(`?tab=analyze&focusSentence=${s.id}`));
  await drawn(page);
  await expect(label(page)).toHaveText('1–25 of 60');
  await expect(sentence(page, 2)).toHaveClass(/igt-sentence--flash/);
});

test('New entry makes and links the entry in the text, and the lexicon has the way back', async ({
  page,
}) => {
  await workThere(page);
  await chipOf(page, N).click();
  const row = popover(page).locator('.igt-vocab-pop__create');
  await expect(row).toHaveText(new RegExp(`^\\s*\\+\\s+New entry “${word(N)}”\\s*$`));
  await row.dblclick();
  await expect
    .poll(async () => {
      const held = await client.vocabLayers.get(vocab.id, true);
      return (held.items || []).map((x) => x.form);
    })
    .toEqual([word(N)]);
  // Still in the text, at the sentence.
  await expect(page).toHaveURL(new RegExp(`documents/${small.documentId}`));
  await expectThere(page);
  await expect(page.locator('.igt-status[data-state="idle"]')).toBeAttached();

  // The linked entry, in the same tab.
  if (!(await popover(page).isVisible())) await chipOf(page, N).click();
  await popover(page).locator('.igt-vocab-pop__goto').click();
  await expect(page).toHaveURL(new RegExp(`vocabularies/${vocab.id}\\?item=`));
  const back = (p) => p.getByRole('link', { name: /^Back to .?Doc/ });
  await expect(back(page)).toBeVisible();
  await page.reload();
  await back(page).click();
  await expectThere(page);

  // The whole lexicon, in a new tab.
  await chipOf(page, N).click();
  const [tab] = await Promise.all([
    page.context().waitForEvent('page'),
    popover(page).locator('.igt-vocab-pop__open').click(),
  ]);
  await expect(back(tab)).toBeVisible({ timeout: 20_000 });
  // The link stays as the lexicon is moved about in.
  await tab.getByRole('tab', { name: 'Comments' }).click();
  await back(tab).click();
  await expectThere(tab);
  await expect(page).toHaveURL(new RegExp(`documents/${small.documentId}`));
});

test('the lexicon link under an open New entry form opens the form there, filled in', async ({
  page,
}) => {
  await workThere(page);
  await chipOf(page, N + 1).click();
  await popover(page).locator('.igt-vocab-pop__create').click();
  await popover(page).locator('.igt-vocab-pop__create-input').fill('zor mi');
  const [tab] = await Promise.all([
    page.context().waitForEvent('page'),
    popover(page).locator('.igt-vocab-pop__open').click(),
  ]);
  await expect(tab).toHaveURL(new RegExp(`vocabularies/${vocab.id}\\?item=new&`));
  const form = tab.locator('input[id$="-form"]');
  await expect(form).toHaveValue('zor mi', { timeout: 20_000 });
  await expect(tab.getByRole('link', { name: /^Back to .?Doc/ })).toBeVisible();
  tab.on('dialog', (d) => d.accept());
  await tab.reload();
  await expect(form).toHaveValue('zor mi', { timeout: 20_000 });
  await tab.getByRole('button', { name: 'Create', exact: true }).click();
  await expect
    .poll(async () =>
      ((await client.vocabLayers.get(vocab.id, true)).items || []).map((x) => x.form),
    )
    .toContain('zor mi');
  await expect(tab).not.toHaveURL(/form=/);
});

test('a lexicon opened on its own, or from a text that cannot be read, has no way back', async ({
  page,
}) => {
  const shown = page.getByRole('heading', { name: vocab.name });
  for (const from of ['', `?from=${small.projectId}.${vocab.id}`, '?from=nonsense']) {
    await page.goto('about:blank');
    await page.goto(`/#/vocabularies/${vocab.id}${from}`);
    await expect(shown).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('link', { name: /^Back to/ })).toHaveCount(0);
  }
});
