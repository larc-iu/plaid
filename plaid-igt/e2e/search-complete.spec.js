import { test, expect, seedAuth } from './fixtures.js';
import { makeClient, resolveLayers } from './fixtureProject.js';
import { createSearchCorpus } from './searchCorpus.js';

// Completion in the pattern box, against the values a real project holds, and
// a row of a count table as a search. What is offered at each place is
// src/search/complete.test.js.

const SHOTS = process.env.SHOTS_DIR;
const shot = (page, name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });

let client;
let corpus;
const HEBREW = 'שלום עולם';

test.beforeAll(async () => {
  client = makeClient();
  corpus = await createSearchCorpus(client, { name: `search complete ${Date.now()}` });
  // Sixty more parts of speech, and two glosses to quote or read right to left.
  const { projectId, project } = corpus;
  const layers = resolveLayers(project);
  await client.projects.setConfig(projectId, 'igt', 'documentMetadata', [
    { name: 'Genre' },
    { name: 'Rec. no.' },
  ]);
  const doc = await client.documents.create(projectId, 'Doc "D"', {
    Genre: 'song',
    'Rec. no.': 'K 7',
  });
  const body = Array.from({ length: 60 }, () => 'ka').join(' ');
  const text = await client.texts.create(layers.textLayerId, doc.id, body);
  const tokens = async (tokenLayerId, places) =>
    (
      await client.tokens.bulkCreate(
        places.map(([begin, end]) => ({ tokenLayerId, text: text.id, begin, end })),
      )
    ).ids;
  const places = Array.from({ length: 60 }, (_, i) => [i * 3, i * 3 + 2]);
  await tokens(layers.sentenceLayerId, [[0, body.length]]);
  const words = await tokens(layers.wordLayerId, places);
  const morphemes = await tokens(layers.morphemeLayerId, places);
  const spans = project.textLayers.flatMap((t) => t.tokenLayers).flatMap((t) => t.spanLayers);
  const layer = (name) => spans.find((l) => l.name === name).id;
  await client.spans.bulkCreate(
    words.map((id, i) => ({
      spanLayerId: layer('Part of Speech'),
      tokens: [id],
      value: `tag${i + 10}`,
    })),
  );
  await client.spans.bulkCreate(
    [HEBREW, HEBREW, 'say "no"'].map((value, i) => ({
      spanLayerId: layer('Gloss'),
      tokens: [morphemes[i]],
      value,
    })),
  );
});
test.afterAll(async () => {
  if (corpus) await client.projects.delete(corpus.projectId);
});
test.beforeEach(({ page }) => seedAuth(page));

const box = (page) => page.getByLabel('Pattern', { exact: true });
const options = (page) => page.getByRole('option');
const chosen = (page) => page.locator('[role="option"][aria-selected="true"]');
const open = async (page, pattern) => {
  const q = pattern ? `&q=${encodeURIComponent(pattern)}` : '';
  await page.goto(`/#/projects/${corpus.projectId}?tab=search${q}`);
  if (!pattern) await page.getByRole('button', { name: 'Advanced', exact: true }).click();
  await expect(box(page)).toBeVisible();
};
const inAddress = (page) =>
  new URLSearchParams(new URL(page.url()).hash.split('?')[1] ?? '').get('q');

test('a pattern is written from the list alone, and runs', async ({ page }) => {
  await open(page);
  await box(page).focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(options(page)).toHaveText(['s', 'w', 'm']);
  await shot(page, '1-units');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await page.keyboard.type('[');
  await expect(options(page)).toHaveText(['Gloss', 'form', 'entry']);
  await shot(page, '2-fields');
  await page.keyboard.press('Enter');
  await page.keyboard.type('=');
  await expect(options(page).filter({ hasText: HEBREW })).toHaveText(`${HEBREW}2`);
  await shot(page, '3-values');
  await page.keyboard.type('neg');
  await expect(options(page)).toHaveCount(1);
  await shot(page, '4-narrowed');
  await page.keyboard.press('Tab');
  await expect(box(page)).toHaveValue('m[Gloss="-NEG"');
  await page.keyboard.type(']@a count by ');
  await expect(options(page)).toHaveText(['a.Gloss', 'a.form', 'a.entry', 'doc']);
  await shot(page, '5-count-by');
  await page.keyboard.type('a.f');
  await page.keyboard.press('Enter');
  await expect(box(page)).toHaveValue('m[Gloss="-NEG"]@a count by a.form');
  await page.keyboard.press('Control+Enter');
  await expect(page.getByText(/distinct values?/)).toBeVisible();
  await expect(options(page)).toHaveCount(0);

  // One undo takes back what an option wrote.
  await page.keyboard.press('Control+z');
  await expect(box(page)).not.toHaveValue(/a\.form$/);
});

test('a value reads its own way and is written with its quotes', async ({ page }) => {
  await open(page);
  await box(page).pressSequentially('m[Gloss=');
  const row = options(page).filter({ hasText: HEBREW }).locator('[dir="auto"]');
  expect(await row.evaluate((el) => getComputedStyle(el).direction)).toBe('rtl');
  expect(await box(page).evaluate((el) => getComputedStyle(el).direction)).toBe('ltr');
  await page.keyboard.type('"say');
  await options(page).click();
  await expect(box(page)).toHaveValue('m[Gloss="say \\"no\\""');
  await expect(box(page)).toBeFocused();
  await page.keyboard.type(']');
  await page.keyboard.press('Control+Enter');
  await expect(page.getByText('1 hit in 1 sentence in 1 document')).toBeVisible();
});

test('the list stops at fifty values and counts the rest', async ({ page }) => {
  await open(page);
  await box(page).pressSequentially('w[`Part of Speech` = ');
  await expect(options(page)).toHaveCount(50);
  await expect(page.getByText(/^\d+ more values$/)).toBeVisible();
  await shot(page, '6-more');
  await page.keyboard.type('tag6');
  await expect(options(page)).toHaveCount(10);
});

test('the list stands under what it completes, on any line', async ({ page }) => {
  await open(page);
  await box(page).pressSequentially('w[form] # all');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(options(page)).toHaveText(['w']);
  const text = await box(page).boundingBox();
  const list = await page.locator('[data-completion]').boundingBox();
  // The third line, and the start of it: 10 px of padding and 19.5 a line.
  expect(Math.abs(list.x - text.x - 10)).toBeLessThan(3);
  expect(list.y - text.y).toBeGreaterThan(10 + 3 * 19.5 - 4);
  expect(list.y - text.y).toBeLessThan(10 + 3 * 19.5 + 10);
});

test('documents complete by name and by field', async ({ page }) => {
  await open(page);
  await box(page).pressSequentially('w[] where ');
  await expect(options(page)).toHaveText(['doc', 'doc.Genre', 'doc.`Rec. no.`']);
  await page.keyboard.type('doc.G');
  await page.keyboard.press('Enter');
  await page.keyboard.type(' = ');
  await expect(options(page)).toHaveText(['song1', 'story1', 'talk1']);
  await page.keyboard.press('Enter');
  await page.keyboard.type(' and doc = "D"');
  // The text typed is closed, so nothing is left to complete.
  await expect(options(page)).toHaveCount(0);
  await page.keyboard.press('Backspace');
  await expect(options(page)).toHaveText(['Doc "D"1', 'Doc A1', 'Doc B1', 'Doc C1']);
  await page.keyboard.press('Enter');
  await expect(box(page)).toHaveValue('w[] where doc.Genre = "song" and doc = "Doc \\"D\\""');
  await page.keyboard.press('Control+Enter');
  await expect(page.getByText('60 hits in 1 sentence in 1 document')).toBeVisible();
});

test('a document field with dots in its name has its values', async ({ page }) => {
  await open(page);
  await box(page).pressSequentially('w[] where doc.`Rec. no.` = ');
  await expect(options(page)).toHaveText(['K 71']);
});

test('an entry is offered by its form, and by its number where several share one', async ({
  page,
}) => {
  await open(page);
  await box(page).pressSequentially('m[entry=');
  const linked = corpus.documents
    .flatMap((d) => d.sentences.flatMap((s) => s.words.flatMap((w) => w.morphemes)))
    .flatMap((m) => m.links.map((l) => l.entry));
  const forms = [...new Set(linked.map((e) => e.form))];
  const n = (key, value) => linked.filter((e) => e[key] === value).length;
  const kas = corpus.entries.filter((e) => e.form === 'ka');
  await expect(options(page)).toHaveCount(forms.length + kas.length);
  const texts = await options(page).allTextContents();
  expect(texts.toSorted()).toEqual(
    [
      ...forms.map((f) => `${f}${n('form', f)}`),
      ...kas.map(({ id }, i) => `ka${i + 1}${n('id', id)}`),
    ].sort(),
  );
});

test('Escape closes the list alone, in Search, Bulk Edit and a note', async ({ page }) => {
  await open(page);
  await box(page).pressSequentially('m[');
  await expect(options(page)).toHaveCount(3);
  await page.keyboard.press('Escape');
  await expect(options(page)).toHaveCount(0);
  await expect(box(page)).toBeFocused();

  await page.goto(`/#/projects/${corpus.projectId}?tab=bulk`);
  await page.getByRole('tab', { name: 'Replace in a field' }).click();
  await box(page).pressSequentially('m[Gloss=');
  await expect(chosen(page)).toHaveCount(1);
  await shot(page, '7-bulk');
  await page.keyboard.press('Escape');
  await expect(options(page)).toHaveCount(0);
  await expect(box(page)).toHaveValue('m[Gloss=');

  await page.goto(`/#/projects/${corpus.projectId}?tab=notes`);
  await page.getByRole('button', { name: 'New note' }).click();
  await page.getByLabel('Title').fill('A note');
  await page.getByRole('button', { name: 'Add claim' }).click();
  await page.getByRole('button', { name: 'Add search' }).click();
  await box(page).pressSequentially('w[');
  await expect(chosen(page)).toHaveText('`Part of Speech`');
  await shot(page, '8-note');
  await page.keyboard.press('Escape');
  await expect(options(page)).toHaveCount(0);
  // The editor stays, with what was typed.
  await expect(box(page)).toHaveValue('w[');
  await expect(box(page)).toBeFocused();
});

test('a click on a value of a count table narrows the search to it', async ({ page }) => {
  await open(page, 'm[Gloss]@a count by a.Gloss');
  const row = page.getByRole('row').filter({ hasText: '-NEG' });
  const count = Number(await row.getByRole('cell').last().textContent());
  await shot(page, '9-count-table');
  await row.getByRole('button', { name: '-NEG' }).click();
  await expect(box(page)).toHaveValue('m[Gloss & Gloss="-NEG"]@a');
  await expect(page.getByText(new RegExp(`^${count} hits in`))).toBeVisible();
  expect(inAddress(page)).toBe('m[Gloss & Gloss="-NEG"]@a');
  await shot(page, '10-narrowed-search');

  // From the simple form's frequencies as well.
  await page.goto(`/#/projects/${corpus.projectId}?tab=search`);
  await page.getByRole('button', { name: 'Simple', exact: true }).click();
  await page.getByPlaceholder('Search this project…').fill('k');
  await page.getByRole('button', { name: 'Frequencies' }).click();
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('row').getByRole('button', { name: 'kaba', exact: true }).click();
  await expect(box(page)).toHaveValue('w[form=/k/i & form="kaba"]@a');
  await expect(page.getByText(/^\d+ hits? in/)).toBeVisible();
});

test('the list goes with the text when the box is scrolled', async ({ page }) => {
  await page.goto(`/#/projects/${corpus.projectId}?tab=search&q=m%5B%5D`);
  const area = page.locator('#search-pattern');
  await area.fill('# a line\n'.repeat(12) + '\n# a line'.repeat(20));
  await area.press('Control+Home');
  for (let i = 0; i < 12; i += 1) await area.press('ArrowDown');
  await area.pressSequentially('m[');
  const list = page.locator('[data-completion]');
  await expect(list).toBeVisible();
  const before = await list.boundingBox();
  await area.hover();
  await page.mouse.wheel(0, 40);
  await expect.poll(async () => (await list.boundingBox())?.y).toBeCloseTo(before.y - 40, -1);
  // Out of view with its text, it closes.
  await page.mouse.wheel(0, 400);
  await expect(list).toHaveCount(0);
});
