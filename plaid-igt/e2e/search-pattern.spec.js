import { test, expect, seedAuth } from './fixtures.js';
import { makeClient } from './fixtureProject.js';
import { createSearchCorpus } from './searchCorpus.js';

// The Search tab's pattern box: what it takes, what it says of a pattern it
// cannot read, and the results it lists. What patterns mean is
// search-meaning.spec.js, and the simple form search-simple.spec.js.

let client;
let corpus;

test.beforeAll(async () => {
  client = makeClient();
  corpus = await createSearchCorpus(client, { name: `search pattern ${Date.now()}` });
});
test.afterAll(async () => {
  if (corpus) await client.projects.delete(corpus.projectId);
});
test.beforeEach(({ page }) => seedAuth(page));

const box = (page) => page.getByLabel('Pattern', { exact: true });
const mode = (page, name) => page.getByRole('button', { name, exact: true });
const open = async (page, pattern) => {
  const q = pattern ? `&q=${encodeURIComponent(pattern)}` : '';
  await page.goto(`/#/projects/${corpus.projectId}?tab=search${q}`);
  // A pattern in the address opens in advanced search by itself.
  if (!pattern) await mode(page, 'Advanced search').click();
  await expect(box(page)).toBeVisible();
};
const inAddress = (page) =>
  new URLSearchParams(new URL(page.url()).hash.split('?')[1] ?? '').get('q');

const sentences = () => corpus.documents.flatMap((d) => d.sentences);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
// The words with a "go" on one of their morphemes, by hand.
const isGo = (w) => w.morphemes.some((m) => m.fields.Gloss?.value === 'go');
const goWords = () => sentences().flatMap((s) => s.words.filter(isGo));
const goLine = () => {
  const inSentences = sentences().filter((s) => s.words.some(isGo)).length;
  const docs = corpus.documents.filter((d) => d.sentences.some((s) => s.words.some(isGo))).length;
  return `${plural(goWords().length, 'hit', 'hits')} in ${plural(inSentences, 'sentence', 'sentences')} in ${plural(docs, 'document', 'documents')}`;
};

test('a typed pattern runs on Ctrl+Enter, and a hit opens its sentence', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('button', { name: 'Run pattern' })).toBeDisabled();
  await box(page).fill('w{ m[gloss="go"] }');
  // Enter alone is a new line, as in any text box.
  await box(page).press('Enter');
  await expect(box(page)).toHaveValue('w{ m[gloss="go"] }\n');
  await box(page).press('Backspace');
  await box(page).press('Control+Enter');
  await expect(page.getByText(goLine(), { exact: true })).toBeVisible();
  expect(inAddress(page)).toBe('w{ m[gloss="go"] }');
  await expect(page.locator('mark').first()).toBeVisible();
  const marked = await page.locator('mark').allTextContents();
  expect(marked.sort()).toEqual(
    goWords()
      .map((w) => w.surface)
      .sort(),
  );

  // A link, so it opens in a tab of its own as well.
  const hit = page.getByTitle('Open in Analyze').first();
  expect(await hit.getAttribute('href')).toContain(`/projects/${corpus.projectId}/documents/`);
  await hit.click();
  await expect(page).toHaveURL(/tab=analyze/);
  // Back is the search as it was, run again.
  await page.goBack();
  await expect(box(page)).toHaveValue('w{ m[gloss="go"] }');
  await expect(page.getByText(goLine(), { exact: true })).toBeVisible();
});

test('a pattern run is in the address, so a reload runs it again', async ({ page }) => {
  await page.goto(`/#/projects/${corpus.projectId}`);
  await page
    .getByRole('tab', { name: 'Search' })
    .or(page.getByRole('link', { name: 'Search' }))
    .first()
    .click();
  await mode(page, 'Advanced search').click();
  await box(page).fill('w[form="ka"] count');
  await page.getByRole('button', { name: 'Run pattern' }).click();
  const ka = sentences().flatMap((s) => s.words.filter((w) => w.surface === 'ka')).length;
  await expect(page.getByText(new RegExp(`^${plural(ka, 'hit', 'hits')} in `))).toBeVisible();
  // The totals alone.
  await expect(page.getByTitle('Open in Analyze')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Download CSV' })).toHaveCount(0);
  await page.reload();
  await expect(page.getByText(new RegExp(`^${plural(ka, 'hit', 'hits')} in `))).toBeVisible();
});

test('an error names the place and what was expected, and editing clears it', async ({ page }) => {
  await open(page, 'w[form="ka"]');
  await expect(page.getByTitle('Open in Analyze').first()).toBeVisible();
  await box(page).fill('w{\n  m[glos="go"]\n}');
  await box(page).press('Control+Enter');
  const error = page.getByRole('alert');
  await expect(error).toContainText('Error in the pattern (line 2, column 5)');
  await expect(error).toContainText(
    'A morpheme has no field “glos”. The fields of a morpheme are “form”, “entry” and “Gloss”',
  );
  // The caret stands under the field.
  expect(await error.locator('pre').textContent()).toBe('  m[glos="go"]\n    ^');
  // The hits of the pattern before are gone.
  await expect(page.getByTitle('Open in Analyze')).toHaveCount(0);
  await box(page).fill('w{\n  m[gloss="go"]\n}');
  await expect(error).toHaveCount(0);
  await box(page).press('Control+Enter');
  await expect(page.getByText(goLine(), { exact: true })).toBeVisible();

  await box(page).fill('m[gloss="go"');
  await page.getByRole('button', { name: 'Run pattern' }).click();
  await expect(error).toContainText(
    'Expected “]” to close the bracket of line 1, column 2, but found the end of the pattern',
  );
});

test('count by is a table of every value', async ({ page }) => {
  await open(page, 'm[gloss]@a count by a.gloss, doc');
  const table = page.locator('table');
  await expect(table.getByRole('columnheader')).toHaveText([/a\.gloss/i, /doc/i, /Count/]);
  const byHand = new Map();
  for (const d of corpus.documents)
    for (const m of d.sentences.flatMap((s) => s.words).flatMap((w) => w.morphemes)) {
      const value = m.fields.Gloss?.value;
      if (value) byHand.set(`${value} ${d.name}`, (byHand.get(`${value} ${d.name}`) ?? 0) + 1);
    }
  const rows = await table
    .locator('tbody tr')
    .evaluateAll((trs) => trs.map((tr) => [...tr.cells].map((c) => c.textContent)));
  expect(new Map(rows.map(([g, d, n]) => [`${g} ${d}`, Number(n)]))).toEqual(byHand);
});

test('an example goes into the box and runs in this project', async ({ page }) => {
  await open(page);
  const link = page.getByRole('button', { name: 'Pattern examples' });
  await link.press('Enter');
  const examples = page.locator(`[id="${await link.getAttribute('aria-controls')}"]`);
  const names = await examples.getByRole('button').allTextContents();
  expect(names.length).toBeGreaterThan(10);
  for (const name of names) {
    if (!(await examples.isVisible())) await link.click();
    await examples.getByRole('button', { name, exact: true }).click();
    await expect(examples).toHaveCount(0);
    const pattern = await box(page).inputValue();
    expect(pattern, name).not.toBe('');
    await box(page).press('Control+Enter');
    await expect(page.getByText('Searching…')).toHaveCount(0);
    expect(inAddress(page), name).toBe(pattern);
    await expect(page.getByRole('alert'), pattern).toHaveCount(0);
  }
});

test('simple search is what opens, and its pattern shows in advanced search', async ({ page }) => {
  await page.goto(`/#/projects/${corpus.projectId}?tab=search`);
  const text = page.getByPlaceholder('Search this project…');
  await expect(text).toBeVisible();
  await expect(box(page)).toHaveCount(0);
  await expect(page.getByText('Pattern examples')).toHaveCount(0);
  await text.fill('ka.');
  await text.press('Enter');
  await expect(page.getByText(/^No hits for/)).toBeVisible();
  await text.fill('ka');
  await text.press('Enter');
  // The hits are in the card of the form.
  const card = page.locator('[data-search-card]');
  await expect(card.getByTitle('Open in Analyze').first()).toBeVisible();
  // A hit opened and Back again: the form is as it was, and its other view
  // runs.
  await page.getByTitle('Open in Analyze').first().click();
  await expect(page).toHaveURL(/tab=analyze/);
  await page.goBack();
  await expect(text).toHaveValue('ka');
  await expect(page.getByTitle('Open in Analyze').first()).toBeVisible();
  // The other view is the same search counted.
  await page.getByRole('button', { name: 'Frequencies', exact: true }).click();
  await expect(card.locator('table')).toBeVisible();
  expect(inAddress(page)).toBe('w[form=/ka/i]@a count by a.form');
  await mode(page, 'Advanced search').click();
  await expect(text).toHaveCount(0);
  await expect(box(page)).toHaveValue('w[form=/ka/i]@a count by a.form');
  await expect(card.locator('table')).toBeVisible();
  // A pattern typed by hand is no search of the form's, so its hits go with it.
  await box(page).fill('w[form="ba"]');
  await box(page).press('Control+Enter');
  await expect(card.locator('table')).toHaveCount(0);
  await expect(card.getByTitle('Open in Analyze').first()).toBeVisible();
  await mode(page, 'Simple search').click();
  await expect(text).toHaveValue('ka');
  await expect(page.getByTitle('Open in Analyze')).toHaveCount(0);
  expect(inAddress(page)).toBe(null);
  await text.press('Enter');
  await expect(card.locator('table')).toBeVisible();
});

test('the browser remembers advanced search, and a linked pattern does not change it', async ({
  page,
}) => {
  await open(page, 'w[form="ka"]');
  await page.goto('/#/projects');
  await page.goto(`/#/projects/${corpus.projectId}?tab=search`);
  await expect(page.getByPlaceholder('Search this project…')).toBeVisible();
  await mode(page, 'Advanced search').click();
  await page.reload();
  await expect(box(page)).toBeVisible();
  await mode(page, 'Simple search').click();
  await page.reload();
  await expect(page.getByPlaceholder('Search this project…')).toBeVisible();
});
