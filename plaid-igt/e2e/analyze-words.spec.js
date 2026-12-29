import PlaidClient, { ROLES } from '@larc-iu/plaid-client';
import {
  test,
  expect,
  seedAuth,
  signInAdmin,
  openAnalyzeTab,
  readToken,
  CORE,
} from './fixtures.js';
import { createSmallProject } from './smallProject.js';
import { resolveLayers, roleOf } from './fixtureProject.js';

// A word split and joined where it is glossed (Luke, 2026-12-29): a space
// typed in Respell, and "Join with next word" in the word's popover. A user
// saw `im` and `er` in Analyze and had to go to another tab to make `imer`.
//
// PLAID_E2E_SCREENS, when set, is a directory pictures are saved to.

const SHOTS = process.env.PLAID_E2E_SCREENS;
const shot = async (page, name) => {
  if (!SHOTS) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

const MACHINE = { prov: 'inferred', provSource: 'service:test', provProb: 0.6 };
const glossed = (form, pos = '') => [form, pos, [[form, form.toUpperCase(), '']]];
const bare = (form) => [form, '', []];

let client;
let small;
let layers;
const made = [];
const layerOf = (textLayer, role) => textLayer.tokenLayers.find((l) => roleOf(l) === role);

// A project of `sentences` with a lexicon and the layers as setup makes them.
const open = async (page, name, sentences) => {
  client = new PlaidClient(CORE, readToken().token);
  small = await createSmallProject(client, name, sentences);
  made.push(small.projectId);
  layers = resolveLayers(await client.projects.get(small.projectId));
  await client.tokenLayers.setConfig(layers.wordLayerId, 'plaid', 'splitOnSpace', true);
  await client.tokenLayers.setConstraints(layers.wordLayerId, 'igt', [{ type: 'single-link' }]);
  await client.tokenLayers.setConstraints(layers.morphemeLayerId, 'igt', [
    { type: 'coextensive' },
    { type: 'single-link' },
  ]);
  await client.spanLayers.setConstraints(small.fields.wpos, 'igt', [{ type: 'single-span' }]);
  small.vocabId = (await client.vocabLayers.create(small.projectId, 'Lexicon')).id;
  await seedAuth(page);
};
const analyze = async (page) => {
  await openAnalyzeTab(page, small.projectId, small.documentId);
};
test.afterEach(async () => {
  for (const id of made.splice(0)) await client.projects.delete(id).catch(() => {});
});

// What the server holds, each thing by the words it stands on.
const stored = async (documentId = small.documentId) => {
  const [tl] = (await client.documents.get(documentId, true)).textLayers;
  const cps = [...tl.text.body];
  const read = (t) => cps.slice(t.begin, t.end).join('');
  const inOrder = (role) =>
    layerOf(tl, role)
      .tokens.slice()
      .sort((a, b) => a.begin - b.begin);
  const words = inOrder(ROLES.WORD);
  const word = layerOf(tl, ROLES.WORD);
  const at = (id) => words.findIndex((w) => w.id === id);
  return {
    body: tl.text.body,
    ids: words.map((t) => t.id),
    words: words.map(read),
    marks: words.map((w) => w.metadata ?? {}),
    pos: word.spanLayers
      .find((l) => l.name === 'pos')
      .spans.map((s) => [s.tokens.map(at), s.value, s.metadata ?? {}])
      .sort(),
    links: (word.vocabs ?? [])
      .flatMap((v) => v.vocabLinks ?? [])
      .map((l) => [l.tokens.map(at), l.vocabItem?.form])
      .sort(),
    morphemes: inOrder(ROLES.MORPHEME).map((m) => [read(m), m.metadata?.form ?? null]),
    glosses: layerOf(tl, ROLES.MORPHEME)
      .spanLayers.find((l) => l.name === 'Gloss')
      .spans.map((s) => s.value)
      .sort(),
  };
};
const storedWords = async () => (await stored()).words;

const columns = (page) => page.locator('.igt-island .igt-token-col[data-word-col]');
const showsWords = async (page, words) => {
  await expect(columns(page)).toHaveCount(words.length);
  for (const [i, word] of words.entries())
    await expect(columns(page).nth(i).locator('.igt-token-form')).toContainText(word);
};
const chip = (page, i) => page.locator(`[data-pop-opener="vocab:${small.words[i].id}"]`);
const popover = (page) => page.locator('.igt-vocab-pop');
const joinRow = (page) =>
  popover(page).getByRole('button', { name: 'Join with next word', exact: true });
const join = async (page, i) => {
  await chip(page, i).click();
  await joinRow(page).click();
};
const respell = async (page, i, typed) => {
  await columns(page).nth(i).locator('.igt-field').first().focus();
  await page.keyboard.press('F2');
  const box = page.locator('.igt-respell__box');
  await expect(box).toBeFocused();
  await box.fill(typed);
  await box.press('Enter');
  return box;
};
const question = (page) => page.getByRole('alertdialog');
const focusedWord = (page) =>
  page.evaluate(() => document.activeElement?.closest('[data-word-col]')?.dataset.wordCol ?? null);
const messages = async () => (await client.documents.audit(small.documentId)).map((e) => e.message);

test('two words with nothing on them join at once, and History undoes it', async ({ page }) => {
  await open(page, 'join bare', [[bare('kai'), bare('im'), bare('er')], [glossed('da')]]);
  await analyze(page);
  await chip(page, 1).click();
  await expect(joinRow(page)).toHaveAttribute('title', 'Join “im” and “er” into one word');
  await shot(page, 'popover');
  await joinRow(page).click();
  await expect(question(page)).toHaveCount(0);
  await showsWords(page, ['kai', 'imer', 'da']);
  await expect(chip(page, 1)).toBeFocused();
  await expect.poll(storedWords).toEqual(['kai', 'imer', 'da']);
  expect((await stored()).body).toBe('kai imer da');
  expect((await stored()).ids[1]).toBe(small.words[1].id);
  expect((await messages()).filter((m) => m === 'Join im + er')).toHaveLength(1);

  // The last word of a sentence, whose next word is another sentence's.
  await chip(page, 1).click();
  await expect(popover(page)).toBeVisible();
  await expect(joinRow(page)).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page
    .getByRole('region', { name: 'History' })
    .getByRole('button', { name: /Join im \+ er/ })
    .click();
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Changes' }).click();
  await page
    .getByTestId('history-changes')
    .getByRole('button', { name: 'Undo', exact: true })
    .click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Comparing…')).toHaveCount(0, { timeout: 20_000 });
  await dialog.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(dialog).toHaveCount(0, { timeout: 20_000 });
  await expect.poll(storedWords).toEqual(['kai', 'im', 'er', 'da']);
  expect((await stored()).body).toBe('kai im er da');
});

test('two glossed words ask first, and a cancel leaves them', async ({ page }) => {
  await open(page, 'join glossed', [[glossed('im', 'n'), glossed('er', 'v'), glossed('da')]]);
  await analyze(page);
  await join(page, 0);
  await expect(question(page)).toContainText('Join words?');
  await expect(question(page)).toContainText('Joins 2 words. Deletes 4 annotations.');
  await shot(page, 'join-question');
  await question(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(question(page)).toHaveCount(0);
  await expect(chip(page, 0)).toBeFocused();
  expect(await storedWords()).toEqual(['im', 'er', 'da']);

  await join(page, 0);
  await question(page).getByRole('button', { name: 'Join', exact: true }).click();
  await showsWords(page, ['imer', 'da']);
  await expect(chip(page, 0)).toBeFocused();
  await expect.poll(storedWords).toEqual(['imer', 'da']);
  expect((await stored()).pos.map(([, value]) => value)).toEqual(['n | v']);
  expect((await stored()).glosses).toEqual(['DA']);
  await page.reload();
  await showsWords(page, ['imer', 'da']);
});

// The same words, spaced and joined here, or touching and merged by the drag
// on the Tokenize tab: the server holds the same. A machine's morphemes and
// values, a link on each word, and an expression over the second and third.
test('a join leaves what the merge on the Tokenize tab leaves', async ({ page }) => {
  const seed = async (name, touching) => {
    await open(page, name, [[glossed('im', 'n'), glossed('er', 'v'), glossed('da', 'n')]]);
    const { id: documentId } = await client.documents.create(small.projectId, 'Story');
    small.documentId = documentId;
    const body = touching ? 'imer da' : 'im er da';
    const from = touching ? [0, 2, 5] : [0, 3, 6];
    const text = await client.texts.create(layers.textLayerId, documentId, body);
    const make = async (rows) =>
      (await client.tokens.bulkCreate(rows.map((r) => ({ text: text.id, ...r })))).ids;
    await make([{ tokenLayerId: layers.sentenceLayerId, begin: 0, end: body.length }]);
    const at = from.map((begin) => ({ begin, end: begin + 2 }));
    const words = await make(
      at.map((x) => ({ tokenLayerId: layers.wordLayerId, ...x, metadata: MACHINE })),
    );
    small.words = words.map((id) => ({ id }));
    const morphemes = await make(
      at.map((x, i) => ({
        tokenLayerId: layers.morphemeLayerId,
        ...x,
        precedence: 1,
        metadata: { form: ['im', 'er', 'da'][i], ...MACHINE },
      })),
    );
    const spans = (spanLayerId, on, values) =>
      client.spans.bulkCreate(
        on.map((id, i) => ({ spanLayerId, tokens: [id], value: values[i], metadata: MACHINE })),
      );
    await spans(small.fields.gloss, morphemes, ['in', 'him', 'there']);
    await spans(small.fields.wpos, words, ['n', 'v', 'adv']);
    const items = [];
    for (const form of ['im', 'er', 'er da'])
      items.push((await client.vocabItems.create(small.vocabId, form)).id);
    await client.vocabLinks.create(items[0], [words[0]]);
    await client.vocabLinks.create(items[1], [words[1]]);
    await client.vocabLinks.create(items[2], [words[1], words[2]]);
  };
  const strip = ({ ids: _, ...rest }) => rest;

  await seed('join as merge', false);
  await analyze(page);
  await join(page, 0);
  // Two morphemes, each with its gloss, and the second word's own link.
  const counts = 'Deletes 4 annotations and 1 vocabulary link.';
  await expect(question(page)).toContainText(counts);
  await question(page).getByRole('button', { name: 'Join', exact: true }).click();
  await showsWords(page, ['imer', 'da']);
  await expect.poll(storedWords).toEqual(['imer', 'da']);
  const joined = strip(await stored());

  await seed('merge as join', true);
  await page.goto(`/#/projects/${small.projectId}/documents/${small.documentId}?tab=tokenize`);
  await page.locator('.token', { hasText: 'im' }).hover();
  await page.mouse.down();
  await page.locator('.token', { hasText: 'er' }).hover();
  await page.mouse.up();
  await expect(question(page)).toContainText('4 annotations and 1 vocabulary link');
  await question(page).getByRole('button', { name: 'Merge', exact: true }).click();
  await expect.poll(storedWords).toEqual(['imer', 'da']);
  const merged = strip(await stored());
  expect(joined).toEqual(merged);
  expect(joined.links).toContainEqual([[0, 1], 'er da']);
});

test('two words that touch join too, and punctuation between two offers no join', async ({
  page,
}) => {
  await open(page, 'join touching', [[glossed('x')]]);
  const { id: documentId } = await client.documents.create(small.projectId, 'Touching');
  small.documentId = documentId;
  const text = await client.texts.create(layers.textLayerId, documentId, 'imer, da');
  const make = async (tokenLayerId, rows) =>
    (
      await client.tokens.bulkCreate(
        rows.map(([begin, end]) => ({ tokenLayerId, text: text.id, begin, end })),
      )
    ).ids;
  await make(layers.sentenceLayerId, [[0, 8]]);
  const ids = await make(layers.wordLayerId, [
    [0, 2],
    [2, 4],
    [6, 8],
  ]);
  small.words = ids.map((id) => ({ id }));
  await analyze(page);
  await chip(page, 1).click();
  await expect(popover(page)).toBeVisible();
  await expect(joinRow(page)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await join(page, 0);
  await showsWords(page, ['imer', 'da']);
  await expect.poll(storedWords).toEqual(['imer', 'da']);
  expect((await stored()).body).toBe('imer, da');
  expect(await messages()).toContain('Join im + er');
});

test('a space in Respell splits a word, whose larger part keeps the analysis', async ({ page }) => {
  await open(page, 'split', [[glossed('kai'), glossed('imerda', 'n'), glossed('so')]]);
  await analyze(page);
  await respell(page, 1, '  im  erda ');
  await expect(question(page)).toHaveCount(0);
  await showsWords(page, ['kai', 'im', 'erda', 'so']);
  await expect.poll(storedWords).toEqual(['kai', 'im', 'erda', 'so']);
  const now = await stored();
  expect(now.body).toBe('kai im erda so');
  expect(now.ids[2]).toBe(small.words[1].id);
  expect(now.pos.map(([at, value]) => [at, value])).toEqual([[[2], 'n']]);
  // The word's one morpheme spelled the word, and spells its part now.
  expect(now.morphemes).toEqual([
    ['kai', 'kai'],
    ['im', null],
    ['erda', 'erda'],
    ['so', 'so'],
  ]);
  // Focus on the first part, under the id the server gave it.
  await expect.poll(() => focusedWord(page)).toBe(now.ids[1]);
  expect(await messages()).toContain('Respell imerda → im erda');
  await shot(page, 'after-split');
  // A value typed in it goes to it.
  await page.getByRole('textbox', { name: 'Gloss for morpheme im' }).fill('IN');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await stored()).glosses).toContain('IN');
  await page.reload();
  await showsWords(page, ['kai', 'im', 'erda', 'so']);
});

test('a word typed after the one that is there is a word of its own', async ({ page }) => {
  await open(page, 'word beside', [[glossed('kai'), glossed('im', 'n')]]);
  await analyze(page);
  await respell(page, 1, 'im er');
  await expect(question(page)).toHaveCount(0);
  await showsWords(page, ['kai', 'im', 'er']);
  await expect.poll(storedWords).toEqual(['kai', 'im', 'er']);
  expect((await stored()).ids[1]).toBe(small.words[1].id);
  expect((await stored()).glosses).toEqual(['IM', 'KAI']);

  // A click elsewhere cancels, with a space typed as without.
  await columns(page).nth(0).locator('.igt-field').first().focus();
  await page.keyboard.press('F2');
  await page.locator('.igt-respell__box').fill('ka i');
  await columns(page).nth(1).locator('.igt-field').first().click();
  await expect(page.locator('.igt-respell__box')).toHaveCount(0);
  await showsWords(page, ['kai', 'im', 'er']);
  expect((await stored()).body).toBe('kai im er');
});

// What was just typed in a cell of either word is saved by leaving it, on the
// way to the popover, and goes with the join, a save still on its way too.
test('words with values just typed in them join, and the values are kept', async ({ page }) => {
  await open(page, 'join typed', [[bare('im'), bare('er'), glossed('da')]]);
  await analyze(page);
  await page.route('**/api/v1/**', async (route) => {
    if (route.request().method() !== 'GET') await new Promise((done) => setTimeout(done, 400));
    await route.continue().catch(() => {});
  });
  for (const [i, value] of ['n', 'v'].entries()) {
    await page.getByRole('textbox', { name: `pos for ${['im', 'er'][i]}`, exact: true }).click();
    await page.keyboard.type(value);
  }
  await join(page, 0);
  await expect(question(page)).toHaveCount(0);
  await showsWords(page, ['imer', 'da']);
  await expect.poll(storedWords, { timeout: 15_000 }).toEqual(['imer', 'da']);
  await expect.poll(async () => (await stored()).pos.map(([, value]) => value)).toEqual(['n | v']);
  await expect(chip(page, 0)).toBeFocused();
});

test('a respelling that deletes the word asks, and a cancel keeps what is typed', async ({
  page,
}) => {
  await open(page, 'split loses', [[glossed('kai'), glossed('im', 'n')]]);
  await analyze(page);
  const box = await respell(page, 1, 'ko ta');
  await expect(question(page)).toContainText('Split word?');
  await expect(question(page)).toContainText('Deletes 1 word and 3 annotations.');
  await question(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(question(page)).toHaveCount(0);
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('ko ta');
  expect((await stored()).body).toBe('kai im');
  await box.press('Escape');
  await expect(box).toHaveCount(0);
});

test('a split and the same space typed in Edit text leave the same words', async ({ page }) => {
  const shapes = [];
  for (const way of ['respell', 'edit text']) {
    await open(page, `split by ${way}`, [[glossed('kai'), glossed('imerda', 'n')]]);
    await analyze(page);
    if (way === 'respell') await respell(page, 1, 'im er da');
    else {
      await page.locator('.igt-sentence').first().hover();
      await page.locator('.igt-sentence').getByRole('button', { name: 'Edit text' }).click();
      const box = page.getByRole('textbox', { name: /^Text of sentence/ });
      for (const at of [8, 6]) {
        await box.evaluate((el, i) => el.setSelectionRange(i, i), at);
        await page.keyboard.type(' ');
      }
      await expect(box).toHaveValue('kai im er da');
      await page.keyboard.press('Enter');
    }
    await showsWords(page, ['kai', 'im', 'er', 'da']);
    await expect.poll(storedWords).toEqual(['kai', 'im', 'er', 'da']);
    await expect.poll(async () => (await stored()).morphemes[1]).toEqual(['im', 'im']);
    const { ids, ...rest } = await stored();
    shapes.push({ ...rest, kept: ids.indexOf(small.words[1].id) });
  }
  expect(shapes[0]).toEqual(shapes[1]);
});

test('a reader and a past version are offered neither', async ({ page, browser }) => {
  await open(page, 'join reader', [[glossed('im'), glossed('er')]]);
  await seedAuth(page);
  const { entries } = await client.documents.auditPage(small.documentId, {});
  await page.goto(
    `/#/projects/${small.projectId}/documents/${small.documentId}?tab=analyze&history=${entries.at(-1).id}`,
  );
  await expect(page.getByText(/This is the document as of/)).toBeVisible();
  await expect(columns(page)).toHaveCount(2);
  await expect(chip(page, 0)).toHaveCount(0);

  const email = `join-reader-${Date.now()}@x.com`;
  await (await signInAdmin(CORE)).users.create(email, 'reader-pass-1', false);
  await client.projects.addReader(small.projectId, email);
  const { token } = await PlaidClient.login(CORE, email, 'reader-pass-1');
  const context = await browser.newContext();
  const theirs = await context.newPage();
  await seedAuth(theirs, { token, userId: email, displayName: email, isAdmin: false });
  await openAnalyzeTab(theirs, small.projectId, small.documentId);
  await expect(columns(theirs)).toHaveCount(2);
  await expect(theirs.locator('[data-pop-opener^="vocab:"]')).toHaveCount(0);
  await context.close();
});
