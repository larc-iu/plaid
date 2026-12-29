import PlaidClient, { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createSmallProject } from './smallProject.js';
import { roleOf } from './fixtureProject.js';

// The space between two words deleted makes one word (Luke, 2026-12-29), on
// the Baseline tab and in Analyze's Edit text, in a project with the word and
// morpheme layers as setup makes them. The page shows the words the server
// holds, before and after a reload, and the save asks first only when the two
// words have something the one word cannot keep.

const glossed = (form, pos = '') => [form, pos, [[form, form.toUpperCase(), '']]];
const bare = (form) => [form, '', []];

let client;
let small;
const layerOf = (textLayer, role) => textLayer.tokenLayers.find((l) => roleOf(l) === role);

const open = async (page, name, sentences) => {
  client = new PlaidClient(CORE, readToken().token);
  small = await createSmallProject(client, name, sentences);
  const [textLayer] = small.project.textLayers;
  const word = layerOf(textLayer, ROLES.WORD);
  const morpheme = layerOf(textLayer, ROLES.MORPHEME);
  await client.tokenLayers.setConfig(word.id, 'plaid', 'splitOnSpace', true);
  await client.tokenLayers.setConstraints(morpheme.id, 'igt', [
    { type: 'coextensive' },
    { type: 'single-link' },
  ]);
  await client.spanLayers.setConstraints(small.fields.wpos, 'igt', [{ type: 'single-span' }]);
  await seedAuth(page);
};
test.afterEach(async () => {
  await client.projects.delete(small.projectId).catch(() => {});
});

const goTo = async (page, tab) => {
  await page.goto(`/#/projects/${small.projectId}/documents/${small.documentId}?tab=${tab}`);
  await page.waitForLoadState('networkidle');
};
const stored = async () => {
  const [tl] = (await client.documents.get(small.documentId, true)).textLayers;
  const cps = [...tl.text.body];
  const read = (t) => cps.slice(t.begin, t.end).join('');
  const inOrder = (role) =>
    layerOf(tl, role)
      .tokens.slice()
      .sort((a, b) => a.begin - b.begin);
  const pos = layerOf(tl, ROLES.WORD).spanLayers.find((l) => l.id === small.fields.wpos).spans;
  return {
    body: tl.text.body,
    ids: inOrder(ROLES.WORD).map((t) => t.id),
    words: inOrder(ROLES.WORD).map(read),
    pos: inOrder(ROLES.WORD).map((t) => pos.find((s) => s.tokens[0] === t.id)?.value ?? ''),
    morphemes: inOrder(ROLES.MORPHEME).map(read),
    glosses: layerOf(tl, ROLES.MORPHEME)
      .spanLayers.flatMap((l) => l.spans)
      .map((x) => x.value)
      .sort(),
  };
};
const columns = (page) => page.locator('.igt-island .igt-token-col[data-word-col]');
// The words Analyze shows, now and after a reload.
const showsWords = async (page, words) => {
  await expect(columns(page)).toHaveCount(words.length);
  for (const [i, word] of words.entries()) await expect(columns(page).nth(i)).toContainText(word);
};
const deleteAt = async (box, page, at) => {
  await box.focus();
  await box.evaluate((el, i) => el.setSelectionRange(i, i), at);
  await page.keyboard.press('Delete');
};

test('three split words are mended on the Baseline tab, and Analyze shows three words', async ({
  page,
}) => {
  await open(page, 'words joined baseline', [
    [bare('im'), bare('er'), bare('piatl'), bare('ak')],
    [bare('itr'), bare('aem'), glossed('da')],
  ]);
  await goTo(page, 'baseline');
  await page.getByRole('button', { name: 'Edit text' }).click();
  const box = page.getByPlaceholder('Type or paste the text');
  await expect(box).toHaveValue('im er piatl ak itr aem da');
  for (const at of [18, 11, 2]) await deleteAt(box, page, at);
  await expect(box).toHaveValue('imer piatlak itraem da');
  await page.getByRole('button', { name: 'Save changes' }).click();
  // Nothing on the six words, so nothing to ask.
  await expect(page.getByRole('button', { name: 'Edit text' })).toBeVisible();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  const words = ['imer', 'piatlak', 'itraem', 'da'];
  await expect.poll(async () => (await stored()).words).toEqual(words);
  const now = await stored();
  expect(now.body).toBe('imer piatlak itraem da');
  expect(now.ids).toEqual([0, 2, 4, 6].map((i) => small.words[i].id));
  await goTo(page, 'analyze');
  await showsWords(page, words);
  await page.reload();
  await showsWords(page, words);
});

test("Edit text in Analyze joins two glossed words after asking, and the word keeps both words' values", async ({
  page,
}) => {
  await open(page, 'words joined analyze', [
    [glossed('kai'), glossed('im', 'n'), glossed('er', 'v'), glossed('da')],
  ]);
  await goTo(page, 'analyze');
  await showsWords(page, ['kai', 'im', 'er', 'da']);
  await page.locator('.igt-sentence').first().hover();
  await page.locator('.igt-sentence').getByRole('button', { name: 'Edit text' }).click();
  const box = page.getByRole('textbox', { name: /^Text of sentence/ });
  await deleteAt(box, page, 6);
  await expect(box).toHaveValue('kai imer da');
  await page.keyboard.press('Enter');
  const question = page.getByRole('alertdialog');
  // Each morpheme's gloss and its form, as a merge on the Tokenize tab counts.
  await expect(question).toContainText('Joins 2 words. Deletes 4 annotations.');
  await question.getByRole('button', { name: 'Cancel' }).click();
  expect((await stored()).body).toBe('kai im er da');
  await page.keyboard.press('Enter');
  await question.getByRole('button', { name: 'Save anyway' }).click();
  await expect(box).toHaveCount(0);
  await showsWords(page, ['kai', 'imer', 'da']);
  const now = await stored();
  expect(now).toMatchObject({
    body: 'kai imer da',
    words: ['kai', 'imer', 'da'],
    pos: ['', 'n | v', ''],
  });
  expect(now.morphemes).not.toContain('im');
  expect(now.morphemes).not.toContain('er');
  await page.reload();
  await showsWords(page, ['kai', 'imer', 'da']);
});

test('a space moved on the Baseline tab moves the letters, asks nothing and keeps both words', async ({
  page,
}) => {
  await open(page, 'space moved baseline', [
    [glossed('itr', 'n'), glossed('aem', 'v'), bare('da')],
  ]);
  await goTo(page, 'baseline');
  await page.getByRole('button', { name: 'Edit text' }).click();
  const box = page.getByPlaceholder('Type or paste the text');
  await expect(box).toHaveValue('itr aem da');
  await deleteAt(box, page, 3);
  await box.evaluate((el) => el.setSelectionRange(1, 1));
  await page.keyboard.type(' ');
  await expect(box).toHaveValue('i traem da');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('button', { name: 'Edit text' })).toBeVisible();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect.poll(async () => (await stored()).words).toEqual(['i', 'traem', 'da']);
  const now = await stored();
  expect(now.ids).toEqual(small.words.map((w) => w.id));
  expect(now).toMatchObject({
    pos: ['n', 'v', ''],
    morphemes: ['i', 'traem'],
    glosses: ['AEM', 'ITR'],
  });
  await goTo(page, 'analyze');
  await showsWords(page, ['i', 'traem', 'da']);
});
