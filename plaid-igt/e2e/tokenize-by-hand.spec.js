import PlaidClient, { ROLES, cpLength, cpSlice } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { getFixture, roleOf } from './fixtureProject.js';

// The Tokenize tab's gestures that a headless DOM cannot vouch for: a real drag
// across plain text (H-TEXT-1), Ctrl+click on a word with an opening mark
// (H-TEXT-3), and an edit made while a Baseline save is on its way (H-TEXT-2).
// Throwaway documents in "E2E IGT Fixture", deleted afterwards.

let client;
let projectId;
let layers;
const made = [];

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId } = await getFixture());
  const full = await client.projects.get(projectId);
  const text = full.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = (role) => text.tokenLayers.find((l) => roleOf(l) === role).id;
  layers = { text: text.id, sentence: layer(ROLES.SENTENCE), word: layer(ROLES.WORD) };
});

test.afterAll(async () => {
  for (const id of made) await client.documents.delete(id).catch(() => {});
});

// A document of one sentence, each of `words` made a word where it first stands.
async function seed(body, words = []) {
  const { id } = await client.documents.create(projectId, `by-hand ${Date.now()}`);
  made.push(id);
  const text = await client.texts.create(layers.text, id, body);
  await client.tokens.bulkCreate([
    { tokenLayerId: layers.sentence, text: text.id, begin: 0, end: cpLength(body) },
  ]);
  if (words.length) {
    await client.tokens.bulkCreate(
      words.map((w) => {
        const begin = body.indexOf(w);
        return { tokenLayerId: layers.word, text: text.id, begin, end: begin + w.length };
      }),
    );
  }
  return id;
}

async function stored(id, layer) {
  const raw = await client.documents.get(id, true);
  const tl = raw.textLayers.find((l) => l.id === layers.text);
  return tl.tokenLayers
    .find((l) => l.id === layers[layer])
    .tokens.sort((a, b) => a.begin - b.begin)
    .map((t) => cpSlice(tl.text.body, t.begin, t.end));
}

async function open(page, id, tab) {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${id}?tab=${tab}`);
}

// Drag from before character `from` of plain stretch `a` to after character
// `to` of plain stretch `b`.
async function drag(page, [a, from], [b, to]) {
  const at = (n, i, side) =>
    page
      .locator('.untokenized')
      .nth(n)
      .evaluate(
        (el, { i, side }) => {
          const r = document.createRange();
          r.setStart(el.firstChild, i);
          r.setEnd(el.firstChild, i + 1);
          const box = r.getBoundingClientRect();
          return {
            x: side === 'end' ? box.right - 0.5 : box.left + 0.5,
            y: box.y + box.height / 2,
          };
        },
        { i, side },
      );
  await page.locator('.untokenized').first().waitFor();
  const p = await at(a, from, 'start');
  const q = await at(b, to, 'end');
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(q.x, q.y, { steps: 6 });
  await page.mouse.up();
}

test('a drag that takes in a leading space makes the word without it', async ({ page }) => {
  const id = await seed('uno dos tres');
  await open(page, id, 'tokenize');
  await drag(page, [0, 3], [0, 6]);
  await expect(page.locator('.token')).toHaveText('dos');
  await expect.poll(() => stored(id, 'word')).toEqual(['dos']);
});

test('a drag across a word into the next stretch makes none, and says so', async ({ page }) => {
  const id = await seed('uno dos tres cuatro', ['dos']);
  await open(page, id, 'tokenize');
  await drag(page, [0, 0], [1, 7]);
  await expect(page.getByText('No word made')).toBeVisible();
  await expect(page.locator('.token')).toHaveCount(1);
  expect(await stored(id, 'word')).toEqual(['dos']);
});

test('Ctrl+click takes the opening mark into the new sentence', async ({ page }) => {
  const id = await seed('Hola. ¿Qué tal?', ['Hola', 'Qué', 'tal']);
  await open(page, id, 'tokenize');
  await page.locator('.token', { hasText: 'Qué' }).click({ modifiers: ['Control'] });
  await expect.poll(() => stored(id, 'sentence')).toEqual(['Hola. ', '¿Qué tal?']);
  // It is the first word of its sentence now, and nothing happens.
  await page.locator('.token', { hasText: 'Qué' }).click({ modifiers: ['Control'] });
  await page.waitForLoadState('networkidle');
  expect(await stored(id, 'sentence')).toEqual(['Hola. ', '¿Qué tal?']);
});

test('an edit while a Baseline save is on its way is refused, and lands after it', async ({
  page,
}) => {
  const id = await seed('El perro come. La gata duerme.', ['El', 'perro', 'La', 'gata', 'duerme']);
  let release;
  const held = new Promise((r) => (release = r));
  await page.route('**/api/v1/texts/**', async (route) => {
    if (route.request().method() === 'PATCH') await held;
    await route.continue();
  });
  await open(page, id, 'baseline');
  await page.getByRole('button', { name: 'Edit text' }).click();
  await page.locator('textarea').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.type('Ay ');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByRole('tab', { name: 'Tokenize' }).click();
  const gata = page.locator('.token', { hasText: 'gata' });
  await gata.click({ modifiers: ['Control'] });
  await expect(page.getByText('The baseline text is still being saved.')).toBeVisible();
  release();
  await expect(page.locator('.sentence-container')).toContainText('Ay El perro');
  await page.waitForLoadState('networkidle');
  expect(await stored(id, 'sentence')).toHaveLength(1);
  await gata.click({ modifiers: ['Control'] });
  await expect
    .poll(() => stored(id, 'sentence'))
    .toEqual(['Ay El perro come. La ', 'gata duerme.']);
});

// igt-baseline-text-r1#3: the server refused every word of the run for the one
// that crossed the break.
test('Tokenize makes a word on each side of a sentence break between letters', async ({ page }) => {
  const body = 'q\u0301a \u{20000}\u597d\u4e16\u754c \u0642\u0644\u0645.\u200f ba';
  const { id } = await client.documents.create(projectId, `by-hand ${Date.now()}`);
  made.push(id);
  const text = await client.texts.create(layers.text, id, body);
  await client.tokens.bulkCreate([
    { tokenLayerId: layers.sentence, text: text.id, begin: 0, end: 6 },
    { tokenLayerId: layers.sentence, text: text.id, begin: 6, end: cpLength(body) },
  ]);
  await client.tokens.bulkCreate([{ tokenLayerId: layers.word, text: text.id, begin: 0, end: 3 }]);
  await open(page, id, 'tokenize');
  await page.getByRole('button', { name: 'Tokenize', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Tokenize', exact: true }).click();
  await expect
    .poll(() => stored(id, 'word'))
    .toEqual(['q\u0301a', '\u{20000}\u597d', '\u4e16\u754c', '\u0642\u0644\u0645', 'ba']);
});

// igt-baseline-text-r1#2: a text another app made has no sentences, and the
// Tokenize tab says to save it again.
test('an unchanged Baseline save makes the sentences of a text with none', async ({ page }) => {
  const { id } = await client.documents.create(projectId, `by-hand ${Date.now()}`);
  made.push(id);
  await client.texts.create(layers.text, id, 'uno dos\ntr\u{1d465}s\n\ncuatro');
  await open(page, id, 'tokenize');
  await expect(page.getByText('No sentences yet')).toBeVisible();
  await page.getByRole('tab', { name: 'Baseline' }).click();
  await page.getByRole('button', { name: 'Edit text' }).click();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('button', { name: 'Edit text' })).toBeVisible();
  await expect
    .poll(() => stored(id, 'sentence'))
    .toEqual(['uno dos\n', 'tr\u{1d465}s\n\n', 'cuatro']);
});

// igt-baseline-text-r2#3: the row ran off the side of the page.
test('the split points of a long word stay inside the page', async ({ page }) => {
  for (const letter of ['a', '\u0628']) {
    const word = letter.repeat(60);
    const id = await seed(`uno ${word}`, [word]);
    await open(page, id, 'tokenize');
    await page.locator('.token').click();
    const box = page.locator('.splitter-box');
    await expect(box).toBeVisible();
    const outside = await box.evaluate((el) => {
      const page = el.closest('.sentence-container').getBoundingClientRect();
      return [...el.querySelectorAll('.splitter-split-point')].filter((p) => {
        const r = p.getBoundingClientRect();
        return r.left < page.left || r.right > page.right;
      }).length;
    });
    expect(outside).toBe(0);
    await page.locator('.splitter-split-point').last().click();
    await expect.poll(() => stored(id, 'word')).toEqual([letter.repeat(59), letter]);
  }
});

// igt-baseline-text-r1#1: the merged word keeps one vocabulary link, and the
// other went with no question.
test('merging two linked words asks first, and Cancel changes nothing', async ({ page }) => {
  const id = await seed('uno dos tres', ['uno', 'dos']);
  const vocab = (await client.projects.get(projectId)).vocabs.find((v) => v.name === 'IGT Lexicon');
  const wordTokens = async () =>
    (await client.documents.get(id, true)).textLayers
      .find((l) => l.id === layers.text)
      .tokenLayers.find((l) => l.id === layers.word);
  const items = [];
  try {
    for (const word of (await wordTokens()).tokens) {
      const item = await client.vocabItems.create(vocab.id, `merge-${Date.now()}`);
      items.push(item.id);
      await client.vocabLinks.create(item.id, [word.id]);
    }
    const before = (await client.documents.get(id)).version;
    await open(page, id, 'tokenize');
    const merge = async () => {
      await page.locator('.token', { hasText: 'uno' }).hover();
      await page.mouse.down();
      await page.locator('.token', { hasText: 'dos' }).hover();
      await page.mouse.up();
    };
    const asked = page.getByRole('alertdialog');
    await merge();
    await expect(asked).toContainText('1');
    await asked.getByRole('button', { name: 'Cancel' }).click();
    await expect(asked).toBeHidden();
    await page.waitForLoadState('networkidle');
    expect((await client.documents.get(id)).version).toBe(before);
    expect(await stored(id, 'word')).toEqual(['uno', 'dos']);

    await merge();
    await asked.getByRole('button', { name: /merge/i }).click();
    await expect.poll(() => stored(id, 'word')).toEqual(['uno dos']);
  } finally {
    for (const item of items) await client.vocabItems.delete(item).catch(() => {});
  }
});

// On Linux and Windows this is a right-click with Ctrl held. On a Mac it is
// Ctrl+click.
test('a right-click with Ctrl held splits the sentence and deletes no word', async ({ page }) => {
  const id = await seed('uno dos', ['uno', 'dos']);
  await open(page, id, 'tokenize');
  await page.locator('.token', { hasText: 'dos' }).click({
    button: 'right',
    modifiers: ['Control'],
  });
  await expect.poll(() => stored(id, 'sentence')).toEqual(['uno ', 'dos']);
  expect(await stored(id, 'word')).toEqual(['uno', 'dos']);
});
