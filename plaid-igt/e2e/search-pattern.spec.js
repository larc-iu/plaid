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
const open = async (page, pattern) => {
  const q = pattern ? `&q=${encodeURIComponent(pattern)}` : '';
  await page.goto(`/#/projects/${corpus.projectId}?tab=search${q}`);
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
  await page.getByText('Pattern examples').click();
  const examples = page.locator('details').filter({ hasText: 'Pattern examples' });
  const names = await examples.getByRole('button').allTextContents();
  expect(names.length).toBeGreaterThan(10);
  for (const name of names) {
    await examples.getByRole('button', { name, exact: true }).click();
    const pattern = await box(page).inputValue();
    expect(pattern, name).not.toBe('');
    await box(page).press('Control+Enter');
    await expect(page.getByText('Searching…')).toHaveCount(0);
    expect(inAddress(page), name).toBe(pattern);
    await expect(page.getByRole('alert'), pattern).toHaveCount(0);
  }
});

test('the simple form writes its pattern into the box and runs it', async ({ page }) => {
  await open(page);
  const text = page.getByPlaceholder('Search this project…');
  await text.fill('ka.');
  await text.press('Enter');
  await expect(box(page)).not.toHaveValue('');
  const contains = await box(page).inputValue();
  expect(contains).toMatch(/^w\[form=\/.*\/i\]$/);
  await expect(page.getByText(/^No hits for/)).toBeVisible();
  await text.fill('ka');
  await text.press('Enter');
  // A hit opened and Back again: the form is as it was, and its other view
  // runs.
  await page.getByTitle('Open in Analyze').first().click();
  await expect(page).toHaveURL(/tab=analyze/);
  await page.goBack();
  await expect(text).toHaveValue('ka');
  await expect(page.getByTitle('Open in Analyze').first()).toBeVisible();
  // The other view is the same search counted.
  await page.getByRole('button', { name: 'Frequencies', exact: true }).click();
  await expect(box(page)).toHaveValue(/count by a\.form$/);
  await expect(page.locator('table')).toBeVisible();
  // A pattern changed by hand is not the form's, whose views are not offered
  // for it. Search in the form offers them again.
  const hits = page.getByRole('button', { name: 'Hits', exact: true });
  const frequencies = page.getByRole('button', { name: 'Frequencies', exact: true });
  await box(page).fill('w[form="ba"]');
  await expect(hits).toBeDisabled();
  await expect(frequencies).toBeDisabled();
  await box(page).press('Control+Enter');
  await expect(page.locator('table')).toHaveCount(0);
  await expect(hits).toHaveAttribute('aria-pressed', 'true');
  await expect(box(page)).toHaveValue('w[form="ba"]');
  await text.press('Enter');
  await expect(page.locator('table')).toBeVisible();
  await hits.click();
  await expect(box(page)).toHaveValue('w[form=/ka/i]');
});
