import { test, expect, seedAuth } from './fixtures.js';
import { initLayers, makeClient, resolveLayers } from './fixtureProject.js';
import { seeded } from './searchCorpus.js';
import {
  compileSearch,
  countByKeys,
  countResults,
  refinePattern,
  searchTarget,
} from '../src/search/index.js';

// One lexicon entry among several spelled alike, in a project full of them:
// two lexicons that share spellings, senses spelled like their headword, words
// and morphemes with two links, and multi-word expressions.

const SHOTS = process.env.SHOTS_DIR;
const shot = (page, name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });

const SPELLINGS = [
  'ka',
  'ba',
  'say "no"',
  'a\\b',
  'e\u0301',
  '-NEG',
  'שלום',
  ...Array.from({ length: 40 }, (_, i) => `x${i}`),
];
let client;
let projectId;
let project;
let target;
let limits;
let lexicon;
let entries;
/** entry id -> the tokens linked to it, by unit. */
const linked = new Map();

const made = async (send, list) => {
  const ids = [];
  for (let i = 0; i < list.length; i += 500)
    ids.push(...((await send(list.slice(i, i + 500))).ids ?? []));
  return ids;
};

test.beforeAll(async () => {
  test.setTimeout(180_000);
  client = makeClient();
  const rnd = seeded(5);
  ({ id: projectId } = await client.projects.create(`search entry ${Date.now()}`));
  await initLayers(client, projectId);
  lexicon = await client.vocabLayers.create(projectId, 'Main');
  const loans = await client.vocabLayers.create(projectId, 'Loans');
  const items = [
    ...SPELLINGS.flatMap((form, i) =>
      Array.from({ length: i < 2 ? 2 : rnd.int(1, 5) }, () => ({ vocabLayerId: lexicon.id, form })),
    ),
    ...SPELLINGS.slice(2, 20).flatMap((form) =>
      Array.from({ length: rnd.int(1, 2) }, () => ({ vocabLayerId: loans.id, form })),
    ),
  ];
  const ids = await made((part) => client.vocabItems.bulkCreate(part), items);
  entries = items.map((item, i) => ({ ...item, id: ids[i] }));
  // Senses spelled as their headword is.
  const senses = entries
    .filter((e, i) => e.vocabLayerId === lexicon.id && i > 10 && i % 4 === 0)
    .map((e) => ({ ...e, id: undefined, metadata: { parent: e.id, senseOrder: 1 } }));
  const senseIds = await made(
    (part) => client.vocabItems.bulkCreate(part),
    senses.map(({ vocabLayerId, form, metadata }) => ({ vocabLayerId, form, metadata })),
  );
  entries.push(...senses.map((s, i) => ({ ...s, id: senseIds[i] })));

  const layers = resolveLayers(await client.projects.get(projectId));
  for (const name of ['One', 'Two']) {
    const doc = await client.documents.create(projectId, name);
    const body = Array.from({ length: 1500 }, () => 'ka').join(' ');
    const text = await client.texts.create(layers.textLayerId, doc.id, body);
    const add = (tokenLayerId, places) =>
      made(
        (part) => client.tokens.bulkCreate(part),
        places.map((p) => ({ tokenLayerId, text: text.id, ...p })),
      );
    const words = Array.from({ length: 1500 }, (_, i) => ({ begin: i * 3, end: i * 3 + 2 }));
    await add(
      layers.sentenceLayerId,
      Array.from({ length: 250 }, (_, i) => ({
        begin: i * 18,
        end: Math.min(i * 18 + 18, body.length),
      })),
    );
    const wordIds = await add(layers.wordLayerId, words);
    const morphemeIds = await add(
      layers.morphemeLayerId,
      words.flatMap((w) => [1, 2].map((precedence) => ({ ...w, precedence }))),
    );
    const links = [];
    const link = (tokens) => {
      const e = rnd.chance(0.25) ? entries[rnd.int(0, 3)] : rnd.pick(entries);
      links.push({ vocabItem: e.id, tokens });
      for (const id of tokens) {
        if (!linked.has(e.id)) linked.set(e.id, new Set());
        linked.get(e.id).add(id);
      }
    };
    morphemeIds.forEach((id) => rnd.chance(0.6) && link([id]));
    wordIds.forEach((id, i) => {
      if (rnd.chance(0.3)) link([id]);
      // A multi-word expression, whose words may have links of their own.
      if (i % 9 === 0 && wordIds[i + 2]) link([id, wordIds[i + rnd.int(1, 2)]]);
    });
    await made((part) => client.vocabLinks.bulkCreate(part), links);
  }
  project = await client.projects.get(projectId);
  target = { ...searchTarget(project), entries };
  limits = await client.server.limits();
});
test.afterAll(async () => {
  if (projectId) await client.projects.delete(projectId);
});

test.describe('in the app', () => {
  test.beforeEach(({ page }) => seedAuth(page));
  const box = (page) => page.getByLabel('Pattern', { exact: true });
  const options = (page) => page.getByRole('option');
  const named = (page) => page.locator('[data-pattern-entries]');
  const open = async (page, pattern) => {
    const q = pattern ? `&q=${encodeURIComponent(pattern)}` : '';
    await page.goto(`/#/projects/${projectId}?tab=search${q}`);
  };
  const ka = () => entries.filter((e) => e.form === 'ka');
  const hits = (page, n) =>
    expect(page.getByText(`${n.toLocaleString('en')} hits in`)).toBeVisible();
  const lines = (page, label) =>
    page.locator(`[data-interlinear] [data-labels] > *`).filter({ hasText: label });
  const COUNT = '( w[entry="ka"]@a | m[entry="ka"]@a ) count by a.entry';

  test('a click on each row of a count shows the hits of its row', async ({ page }) => {
    for (const [i, { id }] of ka().entries()) {
      const n = linked.get(id).size;
      await open(page, COUNT);
      const row = page.getByRole('row').filter({ hasText: `ka${i + 1}` });
      await expect(row.locator('sub')).toHaveText(String(i + 1));
      await expect(row).toContainText(n.toLocaleString('en'));
      if (!i) await shot(page, 'entry-1-count');
      await row.getByRole('button').click();
      await hits(page, n);
      await expect(box(page)).toHaveValue(
        `( w[entry="ka" & entry.id="${id}"]@a | m[entry="ka" & entry.id="${id}"]@a )`,
      );
      await expect(named(page)).toHaveText(`Entry: ka${i + 1}`);
    }
    await shot(page, 'entry-2-clicked');
  });

  test('both are offered while typing, and a number finds one', async ({ page }) => {
    await open(page);
    await page.getByRole('button', { name: 'Advanced', exact: true }).click();
    await box(page).pressSequentially('m[entry="ka');
    await expect(options(page)).toHaveCount(3);
    await expect(options(page).nth(0)).toHaveText(/^ka[\d,]+$/);
    const [first, second] = ka();
    const labels = options(page).locator('sub');
    await expect(labels).toHaveCount(2);
    await shot(page, 'entry-3-typing');
    await box(page).pressSequentially(' 2');
    await expect(options(page)).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(box(page)).toHaveValue(`m[entry="ka" & entry.id="${second.id}"`);
    await page.keyboard.type(']');
    await page.keyboard.press('Control+Enter');
    const plan = compileSearch(`m[entry.id="${second.id}"]`, target, { limits });
    await hits(page, (await countResults(client, plan)).total);
    await expect(named(page)).toHaveText('Entry: ka2');

    // In another order each keeps its hits, and shows its new number.
    const order = (a, b) =>
      Promise.all(
        [a, b].map(({ id }, i) => client.vocabItems.setMetadata(id, { homograph: i + 1 })),
      );
    await order(second, first);
    await page.reload();
    await expect(named(page)).toHaveText('Entry: ka1');
    await hits(page, (await countResults(client, plan)).total);
    await order(first, second);
  });

  test('the form looks for one of them, and its frequencies say which', async ({ page }) => {
    await open(page);
    await page.getByRole('combobox').last().click();
    await page.getByRole('option', { name: 'Lexicon (linked entries)' }).click();
    const text = page.getByPlaceholder('Search this project…');
    // The select takes the focus back as it closes.
    await expect(page.getByRole('combobox').last()).toBeFocused();
    await text.pressSequentially('ka 2');
    await expect(options(page)).toHaveCount(1);
    await text.press('ArrowDown');
    await text.press('Enter');
    await expect(text).toHaveValue('ka');
    await expect(named(page)).toHaveText('Entry: ka2');
    await text.press('Enter');
    const [, second] = ka();
    await hits(page, linked.get(second.id).size);
    await shot(page, 'entry-4-form');
    await page.getByRole('button', { name: 'Frequencies', exact: true }).click();
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const table = page.getByRole('row').filter({ hasText: 'ka2' });
    await expect(table).toContainText(linked.get(second.id).size.toLocaleString('en'));
    await page.getByRole('button', { name: 'Hits', exact: true }).click();
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await hits(page, linked.get(second.id).size);
    await page.reload();
    await expect(named(page)).toHaveText('Entry: ka2');
    await hits(page, linked.get(second.id).size);
  });

  test('a saved search, a note and Bulk Edit find the one entry too', async ({ page }) => {
    const [, second] = ka();
    const pattern = `m[entry="ka" & entry.id="${second.id}"]`;
    const plan = compileSearch(pattern, target, { limits });
    const n = (await countResults(client, plan)).total;
    await open(page, pattern);
    await hits(page, n);
    await page.getByRole('button', { name: 'Save search', exact: true }).click();
    await page.getByLabel('Search name').fill('The second ka');
    await page.getByLabel('Search name').press('Enter');
    await expect(page.getByText('Saved as “The second ka”')).toBeVisible();
    await page.getByRole('button', { name: 'Saved searches', exact: true }).click();
    const saved = page.locator('[data-saved-search]');
    await expect(saved.locator('[data-pattern-entries]')).toHaveText('Entry: ka2');
    await shot(page, 'entry-5-saved');

    await page.goto(`/#/projects/${projectId}?tab=notes`);
    await page.getByRole('button', { name: 'New note' }).click();
    await page.getByLabel('Title').fill('Two entries');
    await page.getByRole('button', { name: 'Add claim' }).click();
    await page.getByLabel('Claim', { exact: true }).last().fill('One of them is common.');
    await page.locator('[data-claim]').getByRole('button', { name: 'Add search' }).click();
    const editor = page.locator('[data-search-editor]');
    await editor.getByLabel('Pattern', { exact: true }).fill(pattern);
    await expect(editor.locator('[data-pattern-entries]')).toHaveText('Entry: ka2');
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    const search = page.locator('[data-search="q1"]');
    await expect(search.locator('[data-count]')).toHaveText(`${n.toLocaleString('en')} morphemes`);
    await expect(search.locator('[data-pattern-entries]')).toHaveText('Entry: ka2');
    await shot(page, 'entry-6-note');

    await page.goto(
      `/#/projects/${projectId}?${new URLSearchParams({ tab: 'bulk', op: 'field', q: `${pattern}@x` })}`,
    );
    await expect(named(page)).toHaveText('Entry: ka2');
    await page.getByRole('combobox', { name: 'Field', exact: true }).click();
    await page.getByRole('option', { name: 'Gloss (morpheme)', exact: true }).click();
    await page.getByRole('button', { name: 'Set the whole value', exact: true }).click();
    await page.getByLabel('New value').fill('X');
    await box(page).press('Control+Enter');
    await expect(
      page.getByText(`${n.toLocaleString('en')} matches in 2 documents`, { exact: false }),
    ).toBeVisible();
    await shot(page, 'entry-7-bulk');
  });

  test('the hits show the entry of each word and morpheme, the one asked for marked', async ({
    page,
  }) => {
    const [, second] = ka();
    await open(page, `m[entry="ka" & entry.id="${second.id}"]`);
    const block = page.locator('[data-interlinear]').first();
    await expect(lines(page, /^Entry$/).first()).toBeVisible();
    const marked = block.locator(`[data-morpheme] [data-entry="${second.id}"]`);
    await expect(marked.first()).toHaveText('ka2');
    await expect(marked.first()).toHaveClass(/bg-highlight/);
    // None but those of that entry.
    await expect(block.locator('[data-entry].bg-highlight')).toHaveCount(await marked.count());
    await shot(page, 'entry-8-hits');
    // A search for something else has no such row.
    await open(page, 'w[form]');
    await expect(page.locator('[data-interlinear]').first()).toBeVisible();
    await expect(lines(page, /^Entry$/)).toHaveCount(0);
  });

  test('an entry respelled is found by its id, and named as it is now', async ({ page }) => {
    const [, second] = ka();
    const pattern = `m[entry="ka" & entry.id="${second.id}"]`;
    await open(page, pattern);
    const { total } = await countResults(client, compileSearch(pattern, target, { limits }));
    await hits(page, total);
    await client.vocabItems.update(second.id, 'kaa');
    // The line follows without a reload when the search runs again.
    await box(page).press('Control+Enter');
    await expect(named(page)).toHaveText('Entry: kaa');
    await hits(page, total);
    await expect(page.locator(`[data-entry="${second.id}"]`).first()).toHaveText('kaa');
    await client.vocabItems.update(second.id, 'ka');
  });

  test('a deleted entry stops the search with an error', async ({ page }) => {
    const { id } = await client.vocabItems.create(lexicon.id, 'gone');
    await client.vocabItems.delete(id);
    await open(page, `m[entry="gone" & entry.id="${id}"]`);
    await expect(
      page.getByText('No entry in the lexicons of this project has this id'),
    ).toBeVisible();
    await expect(named(page)).toHaveText('Entry: Unknown entry');
  });
});

// The queries a click runs, for every row of every table.
for (const pattern of [
  '( w[entry]@a | m[entry]@a ) count by a.entry',
  'm[entry]@a count by a.entry',
  'w[entry]@a count by a.entry',
  'w{ m[entry]@a } count by a.entry',
  'm[entry="ka"] m[entry]@b count by b.entry',
  '( w[entry="ka"]@a | m[entry=/x1/]@a ) count by a.entry',
])
  test(`each row of a count is the hits of its click: ${pattern}`, async () => {
    test.setTimeout(240_000);
    const run = (src) => compileSearch(src, target, { limits });
    const { rows } = await countByKeys(client, run(pattern));
    const byId = new Map(entries.map((e) => [e.id, e]));
    expect(rows.length).toBeGreaterThan(20);
    const differ = [];
    for (const { values, count } of rows) {
      const narrowed = refinePattern(pattern, [byId.get(values[0])]);
      const { total } = await countResults(client, run(narrowed));
      if (total !== count) differ.push({ narrowed, count, total });
    }
    expect(differ).toEqual([]);
    console.log(`${rows.length} rows of ${pattern}`);
  });
