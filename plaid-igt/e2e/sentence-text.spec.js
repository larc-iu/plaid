import PlaidClient, { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, signInAdmin, readToken, CORE } from './fixtures.js';
import { createSmallProject } from './smallProject.js';
import { roleOf } from './fixtureProject.js';

// Edit text on a sentence in Analyze (2026-12-26): the sentence's own text in
// a box over its words, saved as the Baseline tab saves it, with nobody
// leaving the grid. Against a real core, each test on a document of its own.
//
// PLAID_E2E_SCREENS, when set, is a directory the open box is saved to.

const SHOTS = process.env.PLAID_E2E_SCREENS;
const READER = { email: 'sentence-text-reader@x.com', password: 'sentence-pass-1' };

const glossed = (form) => [form, '', [[form, form.toUpperCase(), '']]];
const SENTENCES = [
  ['kai', 'pele'],
  ['tuna', 'nimma', 'soro'],
  ['wela', 'moku'],
];

let client;
let small;
test.beforeEach(async ({ page }) => {
  client = new PlaidClient(CORE, readToken().token);
  small = await createSmallProject(
    client,
    'sentence text',
    SENTENCES.map((s) => s.map(glossed)),
  );
  await seedAuth(page);
});
test.afterEach(async () => {
  await client.projects.delete(small.projectId).catch(() => {});
});

const slow = async (page) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
};
const openAnalyze = async (page, documentId = small.documentId) => {
  await page.goto(`/#/projects/${small.projectId}/documents/${documentId}?tab=analyze`);
  await page.locator('.igt-island .igt-token-col').first().waitFor({ state: 'visible' });
  await page.waitForLoadState('networkidle');
};
const sentence = (page, n) => page.locator('.igt-sentence').nth(n - 1);
const editText = async (page, n) => {
  await sentence(page, n).hover();
  await sentence(page, n).getByRole('button', { name: 'Edit text' }).click();
};
const box = (page) => page.getByRole('textbox', { name: /^Text of sentence/ });
const gloss = (page, i) =>
  page.locator(`.igt-field[data-cell-key="ma:${small.morphemes[i].id}:Gloss"]`);
// The caret at `at` in the box, `length` characters after it selected.
const select = (page, at, length = 0) =>
  box(page).evaluate((el, [from, to]) => el.setSelectionRange(from, to), [at, at + length]);

const stored = async (documentId = small.documentId) => {
  const raw = await client.documents.get(documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const cps = [...tl.text.body];
  const texts = (role) =>
    tl.tokenLayers
      .find((l) => roleOf(l) === role)
      .tokens.slice()
      .sort((a, b) => a.begin - b.begin)
      .map((tok) => cps.slice(tok.begin, tok.end).join(''));
  return { body: tl.text.body, sentences: texts(ROLES.SENTENCE), words: texts(ROLES.WORD) };
};
const bodyNow = async () => (await stored()).body;

test('a typo in a glossed word is fixed in place, and the word keeps its gloss', async ({
  page,
}) => {
  await openAnalyze(page);
  await gloss(page, 3).click();
  await editText(page, 2);
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toHaveValue('tuna nimma soro');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/sentence-text.png` });
  await select(page, 7, 1);
  await page.keyboard.press('Delete');
  await page.keyboard.press('Enter');
  await expect(box(page)).toHaveCount(0);
  // Back on the cell he was in, which takes a value at once.
  await expect(gloss(page, 3)).toBeFocused();
  await expect(gloss(page, 3)).toHaveValue('NIMMA');
  expect(await stored()).toEqual({
    body: 'kai pele tuna nima soro wela moku',
    sentences: ['kai pele ', 'tuna nima soro ', 'wela moku'],
    words: ['kai', 'pele', 'tuna', 'nima', 'soro', 'wela', 'moku'],
  });
  await expect(page.locator(`[data-word-col="${small.words[3].id}"]`)).toContainText('nima');
  expect((await small.read('gloss'))[3]).toBe('NIMMA');
});

test('the bubble of Edit text or Link keeps the rest of its sentence out of reach', async ({
  page,
}) => {
  await openAnalyze(page);
  const top = () => sentence(page, 2).evaluate((el) => el.getBoundingClientRect().top);
  const grid = (n) => sentence(page, n).locator('.igt-grid');
  const link = page.locator('[data-sentence-link-popover]');
  await sentence(page, 2).hover(); // scrolls it into view
  const before = await top();
  await editText(page, 2);
  await expect(box(page)).toBeFocused();
  expect(await top()).toBe(before);
  await expect(grid(2)).toHaveAttribute('inert', '');
  // A press on the faded words closes it, and lands on none of them.
  await gloss(page, 3).click({ force: true });
  await expect(box(page)).toHaveCount(0);
  await expect(gloss(page, 3)).not.toBeFocused();
  await expect(grid(2)).not.toHaveAttribute('inert');
  // Link, straight from the open bubble and back.
  await editText(page, 2);
  await sentence(page, 2).getByRole('button', { name: 'Link', exact: true }).click();
  await expect(box(page)).toHaveCount(0);
  await expect(link).toBeVisible();
  await expect(grid(2)).toHaveAttribute('inert', '');
  await expect(grid(1)).not.toHaveAttribute('inert');
  await page.keyboard.press('Escape');
  await expect(link).toHaveCount(0);
  await expect(grid(2)).not.toHaveAttribute('inert');
  await expect(sentence(page, 2).locator('.igt-slink-add')).toBeFocused();
  // Text not saved keeps its bubble, and another sentence takes a press.
  await editText(page, 2);
  await page.keyboard.type(' lau');
  await gloss(page, 0).click();
  await expect(gloss(page, 0)).toBeFocused();
  await expect(box(page)).toHaveValue('tuna nimma soro lau');
});

test('the keyboard passes over a sentence held by its bubble', async ({ page }) => {
  await openAnalyze(page);
  await editText(page, 2);
  await page.keyboard.type(' lau');
  await gloss(page, 1).click();
  await page.keyboard.press('Tab');
  await expect(gloss(page, 5)).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(gloss(page, 1)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(gloss(page, 5)).toBeFocused();
  // Out of the last row of sentence 1, down into sentence 3.
  await sentence(page, 1).locator('textarea.igt-field--sentence').last().click();
  await page.keyboard.press('ArrowDown');
  await expect(sentence(page, 3).locator('.igt-field:focus')).toHaveCount(1);
  await expect(box(page)).toHaveValue('tuna nimma soro lau');
});

test('the bubble stands clear of the page’s bars, and long text scrolls in it', async ({
  page,
}) => {
  await openAnalyze(page);
  const bars = () =>
    page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop));
  const bubble = () =>
    page.locator('.igt-sentence-text').evaluate((el) => {
      const { top, bottom } = el.getBoundingClientRect();
      return { top, bottom, under: el.classList.contains('igt-sentence-text--under') };
    });
  // The tools of sentence 2 `room` pixels under the bars, then its bubble.
  const openAt = async (room) => {
    const top = (await bars()) + room;
    await sentence(page, 2).evaluate(
      (el, y) => window.scrollBy(0, el.getBoundingClientRect().top - y),
      top,
    );
    await sentence(page, 2)
      .locator('.igt-text-edit')
      .evaluate((el) => el.click());
    await expect(box(page)).toBeFocused();
  };
  await openAt(150);
  expect((await bubble()).under).toBe(false);
  await page.keyboard.insertText(' lau'.repeat(300));
  expect((await bubble()).top).toBeGreaterThanOrEqual(await bars());
  await page.keyboard.press('Escape');
  await openAt(20);
  expect((await bubble()).under).toBe(true);
  await page.keyboard.insertText(' lau'.repeat(300));
  expect((await bubble()).bottom).toBeLessThanOrEqual(page.viewportSize().height);
});

test('a word added at the end stays in the sentence, and a word deleted asks first', async ({
  page,
}) => {
  await openAnalyze(page);
  await editText(page, 1);
  await page.keyboard.type(' lau');
  await page.keyboard.press('Enter');
  await expect(box(page)).toHaveCount(0);
  expect(await stored()).toEqual({
    body: 'kai pele lau tuna nimma soro wela moku',
    sentences: ['kai pele lau ', 'tuna nimma soro ', 'wela moku'],
    words: ['kai', 'pele', 'lau', 'tuna', 'nimma', 'soro', 'wela', 'moku'],
  });
  await editText(page, 2);
  await select(page, 0, 5);
  await page.keyboard.press('Delete');
  await page.keyboard.press('Enter');
  const question = page.getByRole('alertdialog');
  await expect(question).toContainText('Deletes 1 word and');
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(question).toHaveCount(0);
  await expect(box(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await question.getByRole('button', { name: 'Save anyway' }).click();
  await expect(box(page)).toHaveCount(0);
  expect((await stored()).sentences).toEqual(['kai pele lau ', 'nimma soro ', 'wela moku']);
  // Focus is on the sentence again and not nowhere.
  await expect(sentence(page, 2).getByRole('button', { name: 'Edit text' })).toBeFocused();
});

test('Escape, an emptied box and a line break save nothing', async ({ page }) => {
  const before = await stored();
  await openAnalyze(page);
  await gloss(page, 0).click();
  await page.keyboard.press('Shift+F2');
  await expect(box(page)).toBeFocused();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Enter');
  await expect(sentence(page, 1).getByRole('alert')).toHaveText('Type at least one character.');
  await page.evaluate(() => document.execCommand('insertText', false, 'kai\npele'));
  await page.keyboard.press('Enter');
  await expect(sentence(page, 1).getByRole('alert')).toContainText('No line breaks.');
  // The browser's undo goes back through what was typed.
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect(box(page)).toHaveValue('kai pele');
  await page.keyboard.type('xyz');
  await page.keyboard.press('Escape');
  await expect(box(page)).toHaveCount(0);
  await expect(gloss(page, 0)).toBeFocused();
  expect(await stored()).toEqual(before);
});

test('keys typed right after opening are the box’s, and right after Enter the cell’s', async ({
  page,
}) => {
  await openAnalyze(page);
  await slow(page);
  // The reads and the save a network away, so what follows Enter comes first.
  await page.route(/\/api\/v1\/(texts|documents)\//, async (route) => {
    await new Promise((r) => setTimeout(r, 600));
    await route.continue();
  });
  await gloss(page, 0).click();
  await page.keyboard.press('Shift+F2');
  await page.keyboard.type(' lau');
  await expect(box(page)).toHaveValue('kai pele lau');
  await page.keyboard.press('Enter');
  await page.keyboard.type('SEA');
  await expect(box(page)).toHaveValue('kai pele lau');
  await expect(box(page)).toHaveCount(0);
  await expect(gloss(page, 0)).toBeFocused();
  await expect(gloss(page, 0)).toHaveValue('SEA');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await small.read('gloss'))[0]).toBe('SEA');
  expect(await bodyNow()).toBe('kai pele lau tuna nimma soro wela moku');
  // A deleted letter: the document is read before the save too. The Enter
  // after the gloss saves it and goes on, as it does in the grid.
  await gloss(page, 3).click();
  await page.keyboard.press('Shift+F2');
  await select(page, 7, 1);
  await page.keyboard.press('Delete');
  await page.keyboard.press('Enter');
  await page.keyboard.type('FISH');
  await page.keyboard.press('Enter');
  await expect(box(page)).toHaveCount(0);
  await expect.poll(async () => (await small.read('gloss'))[3]).toBe('FISH');
  expect(await bodyNow()).toBe('kai pele lau tuna nima soro wela moku');
  expect((await small.read('gloss')).filter((g) => g !== 'SEA' && g !== 'FISH')).toEqual([
    'PELE',
    'TUNA',
    'SORO',
    'WELA',
    'MOKU',
  ]);
});

test('History names the sentence, and Undo puts its text back', async ({ page }) => {
  await openAnalyze(page);
  await editText(page, 2);
  await select(page, 7, 1);
  await page.keyboard.press('Delete');
  await page.keyboard.press('Enter');
  await expect(box(page)).toHaveCount(0);
  await expect.poll(bodyNow).toBe('kai pele tuna nima soro wela moku');
  await page.getByRole('button', { name: 'History', exact: true }).click();
  const newest = page
    .getByRole('region', { name: 'History' })
    .locator('[data-history-item^="u:"]')
    .first();
  await expect(newest).toContainText('Edit text of sentence 2', { timeout: 15_000 });
  await newest.getByText('Edit text of sentence 2').click();
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Changes' }).click();
  const changes = page.getByTestId('history-changes');
  await changes.getByRole('button', { name: 'Undo', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Comparing…')).toHaveCount(0, { timeout: 20_000 });
  await dialog.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(dialog).toHaveCount(0, { timeout: 20_000 });
  await expect.poll(bodyNow).toBe('kai pele tuna nimma soro wela moku');
  expect((await small.read('gloss'))[3]).toBe('NIMMA');
});

test('opening a History entry asks about typed text, and Leave drops it', async ({ page }) => {
  await openAnalyze(page);
  await editText(page, 2);
  await page.keyboard.type('x');
  await page.getByRole('button', { name: 'History', exact: true }).click();
  const entry = page
    .getByRole('region', { name: 'History' })
    .locator('[data-history-item^="u:"]')
    .first();
  const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
  await entry.click();
  await expect(dialog).toContainText('Leaving loses it.');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(box(page)).toHaveValue('tuna nimma sorox');
  await entry.click();
  await dialog.getByRole('button', { name: 'Leave' }).click();
  await expect(page).toHaveURL(/history=/);
  await expect(box(page)).toHaveCount(0);
  // Back leaves the entry with nothing more to ask, and the sentence is free.
  await page.goBack();
  await expect(page).not.toHaveURL(/history=/);
  await expect(dialog).toHaveCount(0);
  await expect(box(page)).toHaveCount(0);
  await editText(page, 2);
  await expect(box(page)).toHaveValue('tuna nimma soro');
});

test('Back pressed right after a History entry is picked leaves the entry', async ({ page }) => {
  await openAnalyze(page);
  await editText(page, 2);
  await page.keyboard.type('x');
  await page.keyboard.press('Enter');
  await expect(box(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'History', exact: true }).click();
  const entry = page
    .getByRole('region', { name: 'History' })
    .locator('[data-history-item^="u:"]')
    .first();
  await expect(entry).toBeVisible({ timeout: 15_000 });
  await slow(page);
  // Before the page has drawn the entry's address.
  await entry.click();
  await page.goBack();
  await expect(page).not.toHaveURL(/history=/);
  await expect(page.getByText(/^Read-only\. This is the document as of/)).toHaveCount(0);
  await expect(sentence(page, 2).getByRole('button', { name: 'Edit text' })).toBeAttached();
});

test('text typed where two sentences meet with no space stays in the one edited', async ({
  page,
}) => {
  const raw = await client.projects.get(small.projectId);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = (role) => tl.tokenLayers.find((l) => roleOf(l) === role).id;
  const { id: documentId } = await client.documents.create(small.projectId, 'No spaces');
  const text = await client.texts.create(tl.id, documentId, '你好。我很好。');
  await client.tokens.bulkCreate([
    { tokenLayerId: layer(ROLES.SENTENCE), text: text.id, begin: 0, end: 3 },
    { tokenLayerId: layer(ROLES.SENTENCE), text: text.id, begin: 3, end: 7 },
  ]);
  await client.tokens.bulkCreate([
    { tokenLayerId: layer(ROLES.WORD), text: text.id, begin: 0, end: 2 },
    { tokenLayerId: layer(ROLES.WORD), text: text.id, begin: 3, end: 6 },
  ]);
  await openAnalyze(page, documentId);
  await editText(page, 1);
  await page.keyboard.type('吗？');
  await page.keyboard.press('Enter');
  await expect(box(page)).toHaveCount(0);
  expect((await stored(documentId)).sentences).toEqual(['你好。吗？', '我很好。']);
  await editText(page, 2);
  await select(page, 0);
  await page.keyboard.type('嗯，');
  await page.keyboard.press('Enter');
  await expect(box(page)).toHaveCount(0);
  expect((await stored(documentId)).sentences).toEqual(['你好。吗？', '嗯，我很好。']);
  // The last character deleted and typed again with more is text at the end too.
  await editText(page, 1);
  await page.keyboard.press('Backspace');
  await page.keyboard.type('？好');
  await page.keyboard.press('Enter');
  await expect(box(page)).toHaveCount(0);
  expect((await stored(documentId)).sentences).toEqual(['你好。吗？好', '嗯，我很好。']);
});

test('a reader is offered no Edit text', async ({ page }) => {
  const exists = await client.users.get(READER.email).then(
    () => true,
    () => false,
  );
  if (!exists) await (await signInAdmin(CORE)).users.create(READER.email, READER.password, false);
  await client.projects.addReader(small.projectId, READER.email);
  const { token } = await PlaidClient.login(CORE, READER.email, READER.password);
  await seedAuth(page, { token, userId: READER.email, isAdmin: false });
  await openAnalyze(page);
  await sentence(page, 1).hover();
  await expect(sentence(page, 1).getByRole('button', { name: /^Copy/ }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit text' })).toHaveCount(0);
});
