// History in a long document: the reader's place kept from one entry to the
// next, to what an entry changed and back, the changes marked in the grid with
// the step from one to the next, and the view last chosen.
import { test, expect, seedAuth } from './fixtures.js';
import { seedLongDoc } from './seedLongDoc.js';

const SHOTS = process.env.PLAID_E2E_SCREENS;
const shot = async (page, name) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

test.use({ viewport: { width: 1500, height: 900 } });

let S;
const ids = {};
// --plaid-highlight, the fill of a search hit.
const YELLOW = 'rgb(253, 243, 165)';

test.beforeAll(async () => {
  S = await seedLongDoc({ name: `History place ${Date.now()}` });
  const { client, projectId, morphemes: m, spanLayers: L, sentences: s } = S;
  const { id: vocab } = await client.vocabLayers.create(projectId, 'Lexicon');
  const { id: item } = await client.vocabItems.create(vocab, 'pele');
  await client.withOperation('Early glosses', async () => {
    for (const i of [2, 3]) await client.spans.create(L.Gloss, [m[i][0]], 'early');
  });
  // On the second, third and fourth pages of 25.
  await client.withOperation('Far changes', async () => {
    await client.spans.create(L.Gloss, [m[40][1]], 'far');
    await client.spans.create(L.Gloss, [m[59][2]], 'far');
    await client.vocabLinks.create(item, [m[59][0]]);
    await client.spans.create(L.Translation, [s[59]], 'A new translation');
    await client.spans.create(L.Gloss, [m[80][0]], 'far');
  });
  const { entries } = await client.documents.auditPage(S.documentId, {});
  for (const e of entries) ids[e.message] = e.id;
});

test.afterAll(async () => {
  await S?.client.projects.delete(S.projectId).catch(() => {});
});

const open = async (page, query = '?tab=analyze&page=3') => {
  await seedAuth(page);
  await page.goto(`/#/projects/${S.projectId}/documents/${S.documentId}${query}`);
};
// Pressed where they stand: Playwright's own click scrolls a control of the
// pinned band into view, and the page with it.
const press = (locator) => locator.evaluate((el) => el.click());
const pressHistory = (page) => press(page.getByRole('button', { name: 'History', exact: true }));
// Open and the page done sliding aside for it.
const openRail = async (page) => {
  await pressHistory(page);
  await expect(entry(page, 'Far changes')).toBeVisible();
  await page.waitForFunction(() => !document.getAnimations().some((a) => a.transitionProperty));
};
const entry = (page, text) => page.locator('[data-history-item]').filter({ hasText: text }).first();
const pick = (page, text) => press(entry(page, text));
const viewButton = (page, name) =>
  page.getByRole('group', { name: 'View' }).getByRole('button', { name });
const sentence = (page, i) => page.locator(`[data-place="${S.sentences[i]}"]`);
const topOf = async (locator) => (await locator.boundingBox())?.y ?? null;
// Within a few pixels: the browser holds the text in place as the line over a
// past state comes and goes, to about a line of padding.
const near = (locator, y, by = 10) =>
  expect.poll(async () => Math.abs((await topOf(locator)) - y) <= by).toBe(true);

const scrollTo = async (page, i, y) => {
  await sentence(page, i).evaluate((el, want) => {
    el.scrollIntoView({ block: 'start' });
    window.scrollBy(0, el.getBoundingClientRect().top - want);
  }, y);
  // The heights of the sentences come as they are drawn.
  await sentence(page, i).evaluate((el, want) => {
    window.scrollBy(0, el.getBoundingClientRect().top - want);
  }, y);
  await near(sentence(page, i), y);
};

test('a reader stays at the sentence from entry to entry, and back to the document now', async ({
  page,
}) => {
  await open(page);
  await expect(sentence(page, 58)).toBeAttached({ timeout: 20000 });
  await scrollTo(page, 58, 230);
  await openRail(page);
  await near(sentence(page, 58), 230);

  await pick(page, 'Far changes');
  await expect(page.getByText(/This is the document as of/)).toBeVisible();
  await near(sentence(page, 58), 230);
  await pick(page, 'Early glosses');
  await expect(page).toHaveURL(new RegExp(ids['Early glosses']));
  await expect(page.getByText(/This is the document as of/)).toBeVisible();
  await near(sentence(page, 58), 230);
  await pressHistory(page);
  await expect(page.getByText(/This is the document as of/)).toHaveCount(0);
  await near(sentence(page, 58), 230);
  await expect(page).toHaveURL(/page=3/);
});

// The page wraps to a narrower width beside the rail, above the reader too.
test('opening and closing the rail holds the text where it is', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page);
  await expect(sentence(page, 58)).toBeAttached({ timeout: 20000 });
  await scrollTo(page, 58, 60);
  await openRail(page);
  await near(sentence(page, 58), 60);
  await pressHistory(page);
  await near(sentence(page, 58), 60);
});

test('Changes opens at the sentence, or the nearest changed, and the document takes the reader back', async ({
  page,
}) => {
  await open(page, `?tab=analyze&page=3&history=${ids['Far changes']}`);
  await expect(page.locator('.igt-field.igt-changed').first()).toBeVisible({ timeout: 20000 });
  await scrollTo(page, 57, 260);

  await press(viewButton(page, 'Changes'));
  const changed = page.getByTestId('history-changes');
  await expect(changed.locator('[data-sentence]')).toHaveCount(3);
  await expect(changed.locator(`[data-place="${S.sentences[59]}"]`)).toBeInViewport();
  await press(viewButton(page, 'Document'));
  await near(sentence(page, 57), 260);
  await expect(page).toHaveURL(/page=3/);

  // The Tokenize tab has the sentences too.
  await open(page, `?tab=tokenize&history=${ids['Far changes']}`);
  await expect(sentence(page, 70)).toBeAttached();
  await scrollTo(page, 70, 300);
  await press(viewButton(page, 'Changes'));
  await expect(changed.locator('[data-sentence]')).toHaveCount(3);
  await press(viewButton(page, 'Document'));
  await near(sentence(page, 70), 300);
});

test('the changes are marked in the grid, and stepped through on every page', async ({ page }) => {
  await open(page, `?tab=analyze&page=1`);
  await expect(sentence(page, 0)).toBeVisible({ timeout: 20000 });
  await openRail(page);
  const reads = [];
  page.on('request', (r) => {
    if (/\/audit\/.*changes/.test(r.url())) reads.push(r.url());
  });
  await pick(page, 'Far changes');
  await expect(page.getByText('3 sentences changed')).toBeVisible();
  const read = reads.length;
  expect(read).toBeGreaterThan(0);

  const next = page.getByRole('button', { name: 'Next change' });
  const previous = page.getByRole('button', { name: 'Previous change' });
  await press(next);
  await expect(page.getByText('1 of 3')).toBeVisible();
  await expect(sentence(page, 40)).toBeInViewport();
  await press(next);
  await expect(page.getByText('2 of 3')).toBeVisible();
  await expect(sentence(page, 59)).toBeInViewport();
  // A gloss, a link, the translation, and the sentence's number.
  const here = sentence(page, 59);
  await expect(here.locator('.igt-morph-cell .igt-changed')).toHaveCount(1);
  await expect(here.locator('.igt-vocab__opener.igt-changed')).toHaveText('pele');
  await expect(here.locator('[data-cell-key^="sa:"].igt-changed')).toHaveValue('A new translation');
  for (const mark of await here.locator('.igt-changed').all()) {
    expect(await mark.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(YELLOW);
  }
  await expect(here.locator('.igt-sentence__num .igt-changed')).toHaveText('60');
  await expect(sentence(page, 58).locator('.igt-changed')).toHaveCount(0);
  await page.waitForTimeout(SHOTS ? 2500 : 0);
  await shot(page, 'highlight-document');
  await press(next);
  await expect(sentence(page, 80)).toBeInViewport();
  await press(next);
  await expect(page.getByText('1 of 3')).toBeVisible();
  await press(previous);
  await expect(page.getByText('3 of 3')).toBeVisible();

  // What the entry changed is read once for both views.
  await press(viewButton(page, 'Changes'));
  await expect(page.getByTestId('history-changes').locator('[data-sentence]')).toHaveCount(3);
  await shot(page, 'changes-view');
  await press(viewButton(page, 'Document'));
  await expect(page.locator('.igt-field.igt-changed').first()).toBeVisible();
  expect(reads.length).toBe(read);

  // Off, nothing is marked, nothing moves, and it stays off after a reload.
  const cell = page.locator('.igt-field.igt-changed').first();
  const key = await cell.getAttribute('data-cell-key');
  const same = page.locator(`[data-cell-key="${key}"]`);
  const box = await same.boundingBox();
  await press(page.getByRole('switch', { name: 'Highlight changes' }));
  await expect(page.locator('.igt-changed')).toHaveCount(0);
  expect(await same.boundingBox()).toEqual(box);
  await expect(next).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('switch', { name: 'Highlight changes' })).not.toBeChecked();
  await expect(sentence(page, 80)).toBeAttached({ timeout: 20000 });
  await expect(page.locator('.igt-changed')).toHaveCount(0);
});

test('an entry opens on the view last chosen, and a link on its own', async ({ page }) => {
  await open(page);
  await expect(sentence(page, 58)).toBeAttached({ timeout: 20000 });
  await openRail(page);
  const changed = page.getByTestId('history-changes');
  await pick(page, 'Far changes');
  await expect(page.getByText(/This is the document as of/)).toBeVisible();
  await expect(changed).toHaveCount(0);
  await press(viewButton(page, 'Changes'));
  await expect(changed).toBeVisible();

  await pick(page, 'Early glosses');
  await expect(page).toHaveURL(/historyView=changes/);
  await expect(changed.locator('[data-sentence]')).toHaveCount(2);

  // A link to the document as of an entry shows it, and is no choice.
  const link = `?tab=analyze&page=1&history=${ids['Far changes']}`;
  await open(page, link);
  await page.reload();
  await expect(page.getByText(/This is the document as of/)).toBeVisible({ timeout: 20000 });
  await expect(changed).toHaveCount(0);
  await pick(page, 'Early glosses');
  await expect(changed.locator('[data-sentence]')).toHaveCount(2);

  // The document chosen, a job's link still opens what it changed.
  await press(viewButton(page, 'Document'));
  await expect(changed).toHaveCount(0);
  await open(page, `${link}&historyView=changes`);
  await page.reload();
  await expect(changed.locator('[data-sentence]')).toHaveCount(3, { timeout: 20000 });
  await pick(page, 'Early glosses');
  await expect(page.getByText(/This is the document as of/)).toBeVisible();
  await expect(changed).toHaveCount(0);
});
