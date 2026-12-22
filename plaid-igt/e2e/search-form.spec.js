import { test, expect, seedAuth } from './fixtures.js';
import { makeClient, resolveLayers } from './fixtureProject.js';
import { createSearchCorpus } from './searchCorpus.js';

// The Search tab's form of several rows, against the same patterns typed by
// hand. What each join writes is src/search/simple.test.js.

const SHOTS = process.env.SHOTS_DIR;
const shot = (page, name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const HEBREW = 'שלום עולם';

let client;
let corpus;

test.beforeAll(async () => {
  client = makeClient();
  corpus = await createSearchCorpus(client, { name: `search form ${Date.now()}`, documents: 4 });
  // A sentence of two words with a gloss that reads right to left, twice.
  const { projectId, project } = corpus;
  const layers = resolveLayers(project);
  const doc = await client.documents.create(projectId, 'Doc H');
  const text = await client.texts.create(layers.textLayerId, doc.id, 'ka ba');
  const tokens = async (tokenLayerId, places) =>
    (
      await client.tokens.bulkCreate(
        places.map(([begin, end]) => ({ tokenLayerId, text: text.id, begin, end })),
      )
    ).ids;
  await tokens(layers.sentenceLayerId, [[0, 5]]);
  const places = [
    [0, 2],
    [3, 5],
  ];
  await tokens(layers.wordLayerId, places);
  const morphemes = await tokens(layers.morphemeLayerId, places);
  const spans = project.textLayers.flatMap((t) => t.tokenLayers).flatMap((t) => t.spanLayers);
  await client.spans.bulkCreate(
    morphemes.map((id) => ({
      spanLayerId: spans.find((l) => l.name === 'Gloss').id,
      tokens: [id],
      value: HEBREW,
    })),
  );
});
test.afterAll(async () => {
  if (corpus) await client.projects.delete(corpus.projectId);
});
test.beforeEach(async ({ page }) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${corpus.projectId}?tab=search`);
  await texts(page).first().waitFor();
});

const card = (page) => page.locator('[data-search-card]');
const texts = (page) => card(page).getByRole('textbox');
const options = (page) => page.locator('[data-completion]').getByRole('option');
const box = (page) => page.locator('#search-pattern');
const button = (page, name) => card(page).getByRole('button', { name, exact: true });
const row = (page, n) => page.getByRole('group', { name: `Row ${n}`, exact: true });
const answered = (page) => expect(page.getByText(/^\d+ hits? in/).first()).toBeVisible();

const choose = async (page, select, name) => {
  await select.click();
  await page.getByRole('option', { name, exact: true }).click();
};
/** The selects of a row, counted from its end: the match, then the place. */
const match = (line) => line.getByRole('combobox').nth(-2);
const place = (line) => line.getByRole('combobox').last();
const join = (line) => line.getByRole('combobox', { name: 'Relation to the row above' });

/** The value picked from the list under a box, by typing a part of it. */
const pick = async (page, input, part, value) => {
  await input.pressSequentially(part);
  await expect(options(page).filter({ hasText: value }).first()).toBeVisible();
  const at = (await options(page).allTextContents()).findIndex((x) => x.startsWith(value));
  for (let i = 0; i <= at; i += 1) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(input).toHaveValue(value);
};

/** The hits on screen: the line of counts, and each sentence shown. */
const found = (page) =>
  page.evaluate(() => [
    document.querySelector('[data-search-card] .border-t p').textContent,
    ...[...document.querySelectorAll('[data-hits-of]')].map((g) => g.innerText),
  ]);

/** Checks that the form wrote `pattern` and found what it finds typed. */
const asTyped = async (page, pattern) => {
  await answered(page);
  const inForm = await found(page);
  expect(Number(inForm[0].match(/^\d+/)[0])).toBeGreaterThan(0);
  const url = page.url();
  expect(new URLSearchParams(url.split('?').at(-1)).get('q')).toBe(pattern);
  // A page of its own, and a line break more so that the form did not write it.
  await page.goto('about:blank');
  await page.goto(`/#/projects/${corpus.projectId}?tab=search&q=m%5B%5D`);
  await box(page).fill(`\n${pattern}`);
  await page.keyboard.press('Control+Enter');
  await expect(page.getByText('Searching…')).toHaveCount(0);
  await answered(page);
  expect(await found(page)).toEqual(inForm);
  // The address of the form's search opens it with its rows.
  await page.goto('about:blank');
  await page.goto(url);
  await answered(page);
  expect(await found(page)).toEqual(inForm);
};

test('two rows, their values from the list', async ({ page }) => {
  await shot(page, '01-one-row');
  await choose(page, place(card(page)), 'Gloss (morpheme)');
  await texts(page).first().pressSequentially('n');
  await expect(options(page)).toHaveCount(1);
  await shot(page, '02-one-row-values');
  await texts(page).first().fill('');
  await pick(page, texts(page).first(), 'ne', '-NEG');
  await button(page, 'Add row').click();
  await expect(texts(page).nth(1)).toBeFocused();
  await expect(join(row(page, 2))).toHaveText('directly followed by');
  // The new row looks in the same place.
  await expect(place(row(page, 2))).toHaveText('Gloss (morpheme)');
  await pick(page, texts(page).nth(1), 'o', 'dog');
  await choose(page, join(row(page, 2)), 'later in the same sentence');
  await button(page, 'Search').click();
  await answered(page);
  await shot(page, '03-two-rows');
  await asTyped(page, 'm[Gloss=/-NEG/i] .. m[Gloss=/dog/i]');
  await expect(texts(page).nth(1)).toHaveValue('dog');
  await expect(join(row(page, 2))).toHaveText('later in the same sentence');
});

test('three rows, over words, morphemes, and sentences', async ({ page }) => {
  await choose(page, place(card(page)), 'Translation (sentence)');
  await pick(page, texts(page).first(), 'DOG', 'a dog');
  await button(page, 'Add row').click();
  await expect(join(row(page, 2))).toHaveText('in the same sentence');
  await choose(page, place(row(page, 2)), 'Part of Speech (word)');
  await choose(page, match(row(page, 2)), 'is exactly (same case)');
  await pick(page, texts(page).nth(1), 'v', 'v');
  await button(page, 'Add row').click();
  await choose(page, place(row(page, 3)), 'Gloss (morpheme)');
  await expect(join(row(page, 3))).toHaveText('in the same sentence');
  await choose(page, join(row(page, 3)), 'in a sentence with no');
  await pick(page, texts(page).nth(2), 'ps', '-PST');
  await button(page, 'Search').click();
  await answered(page);
  await shot(page, '04-three-rows');
  await asTyped(page, 's[Translation=/a dog/i]{ w[`Part of Speech`="v"], !m[Gloss="-PST"] }');
});

test('each join of a row', async ({ page }) => {
  await choose(page, place(card(page)), 'Morphemes');
  await texts(page).first().fill('k');
  await button(page, 'Add row').click();
  await texts(page).nth(1).fill('a');
  await button(page, 'Add row').click();
  await texts(page).nth(2).fill('b');
  await join(row(page, 2)).click();
  await expect(page.getByRole('option')).toHaveText([
    'directly followed by',
    'directly followed by, in the next word',
    'later in the same word',
    'later in the same sentence',
    'in the same sentence',
    'in a sentence with no',
  ]);
  await shot(page, '05-joins-open');
  await page.keyboard.press('Escape');
  const [k, a, b] = ['k', 'a', 'b'].map((x) => `m[form=/${x}/i]`);
  for (const [name, pattern] of [
    ['later in the same sentence', `${k} .. ${a} ${b}`],
    ['in the same sentence', `s{ ${k}, ${a} ${b} }`],
    ['in a sentence with no', `s{ ${k}, !( ${a} ${b} ) }`],
    ['directly followed by', `${k} ${a} ${b}`],
    ['directly followed by, in the next word', `w{ ${k} $ } w{ ^ ${a} ${b} }`],
    ['later in the same word', `w{ ${k} .. ${a} ${b} }`],
  ]) {
    await choose(page, join(row(page, 2)), name);
    await button(page, 'Search').click();
    await expect
      .poll(() => new URLSearchParams(page.url().split('?').at(-1)).get('q'))
      .toBe(pattern);
    await expect(page.getByText('Searching…')).toHaveCount(0);
    await expect(page.locator('[role="alert"]')).toHaveCount(0);
    await shot(page, `06-three-${name.replaceAll(' ', '-')}`);
  }
  // What a word around the rows cannot hold is not offered.
  await expect(join(row(page, 3))).toHaveText('directly followed by');
  await join(row(page, 3)).click();
  await expect(page.getByRole('option', { name: 'later in the same sentence' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await button(page, 'Frequencies').click();
  await expect(page.getByRole('columnheader', { name: 'Morphemes' })).toHaveCount(3);
  await shot(page, '07-three-frequencies');
  await button(page, 'Advanced').click();
  await expect(box(page)).toHaveValue(
    `w{ ${k}@a .. ${a}@b ${b}@c } count by a.form, b.form, c.form`,
  );
  await shot(page, '08-three-advanced');
});

// Entries are linked to words and to morphemes, and a sentence with one or
// with both is found once.
test('an entry in a sentence with no value of a field', async ({ page }) => {
  await choose(page, place(card(page)), 'Lexicon (linked entries)');
  await choose(page, match(card(page)), 'is exactly (same case)');
  await pick(page, texts(page).first(), 'k', 'ka');
  await button(page, 'Add row').click();
  await choose(page, place(row(page, 2)), 'Gloss (morpheme)');
  await choose(page, join(row(page, 2)), 'in a sentence with no');
  await texts(page).nth(1).fill('-NEG');
  await page.keyboard.press('Enter');
  await answered(page);
  const isKa = ({ links }) => links.some((l) => l.entry.form === 'ka');
  const words = (s) => s.words.filter((w) => !w.ignored);
  const sentences = corpus.documents
    .flatMap((d) => d.sentences)
    .filter((s) => words(s).some((w) => isKa(w) || w.morphemes.some(isKa)))
    .filter(
      (s) => !words(s).some((w) => w.morphemes.some((m) => m.fields.Gloss?.value === '-NEG')),
    );
  expect(sentences.length).toBeGreaterThan(1);
  await expect(page.getByText(new RegExp(`^${sentences.length} hits in`))).toBeVisible();
  await expect(page.getByTitle('Open in Analyze')).toHaveCount(sentences.length);
});

// Each hit is a whole sentence, and its words are marked: the ones with either
// row's value, and none for the row that is to be absent.
test('the matched words of a sentence are marked', async ({ page }) => {
  await choose(page, place(card(page)), 'Gloss (morpheme)');
  await texts(page).first().fill('-NEG');
  await button(page, 'Add row').click();
  await choose(page, join(row(page, 2)), 'in the same sentence');
  await choose(page, place(row(page, 2)), 'Part of Speech (word)');
  await texts(page).nth(1).fill('n');
  await button(page, 'Add row').click();
  await texts(page).nth(2).fill('zzz');
  await choose(page, join(row(page, 3)), 'in a sentence with no');
  const marked = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('[data-hits-of] a')].map(
        (hit) => hit.querySelectorAll('mark').length,
      ),
    );
  const isMarked = (w) =>
    !w.ignored &&
    (/n/i.test(w.fields['Part of Speech']?.value ?? '') ||
      w.morphemes.some((m) => /-neg/i.test(m.fields.Gloss?.value ?? '')));
  const wanted = corpus.documents
    .flatMap((d) => d.sentences)
    .filter(
      ({ words }) =>
        words.some((w) => !w.ignored && /n/i.test(w.fields['Part of Speech']?.value ?? '')) &&
        words.some((w) => w.morphemes.some((m) => /-neg/i.test(m.fields.Gloss?.value ?? ''))),
    )
    .map((s) => s.words.filter(isMarked).length);
  await button(page, 'Search').click();
  await answered(page);
  expect(wanted.length).toBeGreaterThan(1);
  await expect.poll(async () => (await marked()).sort()).toEqual(wanted.sort());
  await shot(page, '13-marked-in-sentences');
  // The same for a pattern typed by hand.
  await button(page, 'Advanced').click();
  await box(page).fill('s{ m[Gloss="-NEG"] }');
  await page.keyboard.press('Control+Enter');
  await answered(page);
  expect((await marked()).every((n) => n > 0)).toBe(true);
});

// With several rows the list stands over its box, on what is filled in already.
test('the values listed cover no row that is still to be filled in', async ({ page }) => {
  for (const width of [1280, 1024]) {
    await page.setViewportSize({ width, height: 800 });
    await page.reload();
    await choose(page, place(card(page)), 'Gloss (morpheme)');
    await button(page, 'Add row').click();
    await button(page, 'Add row').click();
    for (const i of [0, 1, 2]) {
      const text = texts(page).nth(i);
      await text.pressSequentially('o');
      await expect(options(page).first()).toBeVisible();
      const list = await page.locator('[data-completion]').boundingBox();
      const box = await text.boundingBox();
      expect(list.y + list.height, `${width}, row ${i + 1}`).toBeLessThanOrEqual(box.y);
      await shot(page, `15-values-row-${i + 1}-${width}`);
    }
  }
});

// The list of values covers none of the controls after the box.
test('the values listed at 1024 px', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await choose(page, place(card(page)), 'Gloss (morpheme)');
  await texts(page).first().pressSequentially('o');
  await expect(options(page).first()).toBeVisible();
  const list = await page.locator('[data-completion]').boundingBox();
  for (const name of ['Add row', 'Hits', 'Frequencies', 'Search']) {
    const b = await button(page, name).boundingBox();
    const apart =
      b.x >= list.x + list.width ||
      b.x + b.width <= list.x ||
      b.y >= list.y + list.height ||
      b.y + b.height <= list.y;
    expect(apart, name).toBe(true);
  }
  await shot(page, '14-values-1024');
  await page.keyboard.press('Escape');
  await button(page, 'Add row').click();
  await button(page, 'Search').click();
  await expect(texts(page).nth(1)).toBeFocused();
  await expect(texts(page).nth(1)).toHaveAttribute('aria-invalid', 'true');
  await shot(page, '15-empty-row');
});

test('a value read right to left, and a narrow window', async ({ page }) => {
  await choose(page, place(card(page)), 'Gloss (morpheme)');
  await pick(page, texts(page).first(), 'שלום', HEBREW);
  await button(page, 'Add row').click();
  await texts(page).nth(1).pressSequentially('עולם');
  await expect(options(page)).toHaveText([`${HEBREW}2`]);
  expect(
    await texts(page)
      .nth(1)
      .evaluate((el) => getComputedStyle(el).direction),
  ).toBe('rtl');
  await shot(page, '09-right-to-left-values');
  // One in each of two words.
  await page.keyboard.press('Escape');
  await choose(page, join(row(page, 2)), 'directly followed by, in the next word');
  await button(page, 'Search').click();
  await expect(page.getByText('1 hit in 1 sentence in 1 document')).toBeVisible();
  await shot(page, '10-right-to-left');
  await page.setViewportSize({ width: 640, height: 900 });
  await shot(page, '11-narrow');
  await row(page, 2).getByRole('button', { name: 'Remove row' }).click();
  await expect(texts(page)).toHaveCount(1);
  await shot(page, '12-narrow-one-row');
});
