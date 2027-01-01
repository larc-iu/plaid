import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, signInAdmin, CORE } from './fixtures.js';
import { createScratchProject, makeClient, resolveLayers } from './fixtureProject.js';

// How much of an annotation field is filled in, as a column of the project's
// document list: switched on per field in Settings, counted in the field's own
// units, a machine's value only once it is confirmed, sorted by the share, and
// read again after an edit. A reader sees the columns.

const READER = { email: 'list-progress-reader@x.com', password: 'list-progress-pass-1' };
const MACHINE = { prov: 'inferred', provSource: 'service:test', provProb: 0.6 };
const CONFIRMED = { ...MACHINE, provConfirmed: true };
const CONTRIBUTED = { prov: 'contributed', provSource: 'user:x@x.com' };
const client = makeClient();
let projectId;
let fields;

// Each word's morphemes and word value on a document tokenized at its spaces,
// one morpheme a word to begin with.
const annotate = async (documentId, layers, { glosses, pos, translation }) => {
  const raw = await client.documents.get(documentId, true);
  const tokenLayers = raw.textLayers.find((l) => l.id === layers.textLayerId).tokenLayers;
  const tokensOf = (id) =>
    [...tokenLayers.find((l) => l.id === id).tokens].sort((a, b) => a.begin - b.begin);
  const words = tokensOf(layers.wordLayerId);
  const morphemes = tokensOf(layers.morphemeLayerId);
  const value = (layer, token, [text, metadata]) =>
    client.spans.create(layer, [token], text, metadata);
  for (const [i, given] of glosses.entries()) {
    if (given === null) {
      await client.tokens.delete(morphemes[i].id);
      continue;
    }
    for (const [j, one] of given.entries()) {
      let token = morphemes[i].id;
      if (j > 0) {
        const { begin, end } = words[i];
        const text = raw.textLayers.find((l) => l.id === layers.textLayerId).text.id;
        ({ id: token } = await client.tokens.create(
          layers.morphemeLayerId,
          text,
          begin,
          end,
          j + 1,
        ));
      }
      if (one) await value(fields.Gloss, token, one);
    }
  }
  for (const [i, one] of pos.entries()) {
    if (one) await value(fields['Part of Speech'], words[i].id, one);
  }
  if (translation) {
    await value(fields.Translation, tokensOf(layers.sentenceLayerId)[0].id, translation);
  }
};

test.beforeAll(async () => {
  let documentId;
  ({ projectId, documentId } = await createScratchProject({
    name: `list progress ${Date.now()}`,
    docName: 'Alpha',
    body: 'uno dos tres , cuatro',
  }));
  const project = await client.projects.get(projectId);
  const layers = resolveLayers(project);
  fields = Object.fromEntries(
    project.textLayers
      .flatMap((l) => l.tokenLayers)
      .flatMap((l) => l.spanLayers || [])
      .map((l) => [l.name, l.id]),
  );
  // Four words and five morphemes: "dos" has two, and "cuatro", which nobody
  // has divided, is one. The comma is ignored, whatever it holds.
  await annotate(documentId, layers, {
    glosses: [
      [['one']],
      [
        ['two', CONFIRMED],
        ['PL', MACHINE],
      ],
      [null],
      [['x']],
      null,
    ],
    pos: [['num'], ['num', CONTRIBUTED], ['num', MACHINE], ['punct'], null],
    translation: ['One two three, four', MACHINE],
  });
  const beta = await client.documents.create(projectId, 'Beta');
  const text = await client.texts.create(layers.textLayerId, beta.id, 'si no');
  const on = (tokenLayerId, begin, end) => ({ tokenLayerId, text: text.id, begin, end });
  await client.tokens.bulkCreate([on(layers.sentenceLayerId, 0, 5)]);
  const spots = [
    [0, 2],
    [3, 5],
  ];
  for (const layer of [layers.wordLayerId, layers.morphemeLayerId]) {
    await client.tokens.bulkCreate(spots.map(([begin, end]) => on(layer, begin, end)));
  }
  await annotate(beta.id, layers, {
    glosses: [[['yes']], [null]],
    pos: [null, null],
    translation: ['Yes no'],
  });
  await client.documents.create(projectId, 'Gamma');
});
test.afterAll(async () => {
  await client.projects.delete(projectId).catch(() => {});
});

const headings = (page) => page.locator('thead th');
const row = (page, name) => page.locator('tbody tr').filter({ hasText: name });
const numbers = async (page, name, expected) => {
  for (const [i, text] of expected.entries()) {
    await expect(
      row(page, name)
        .locator('td')
        .nth(4 + i),
    ).toHaveText(text);
  }
};
const order = (page) => page.locator('tbody tr td:first-child');

test('fields switched on in Settings show how much of them is filled in', async ({
  page,
  browser,
}) => {
  await seedAuth(page);
  const counted = [];
  page.on('request', (r) => {
    if (r.url().includes('/query/annotation-counts')) counted.push(r.url());
  });

  // None is on: no column and no request.
  await page.goto(`/#/projects/${projectId}`);
  await expect(row(page, 'Alpha').locator('td').nth(1)).toHaveText('4');
  await expect(headings(page)).toHaveCount(4);
  expect(counted).toEqual([]);

  await page.goto(`/#/projects/${projectId}/annotation`);
  for (const name of ['Morpheme Gloss', 'Sentence Translation', 'Word Part of Speech']) {
    const box = page.getByLabel(`Show ${name} in document list`);
    await expect(box).not.toBeChecked();
    await box.click();
    await expect(box).toBeChecked();
  }
  await expect
    .poll(async () =>
      (await client.projects.get(projectId)).textLayers
        .flatMap((l) => l.tokenLayers)
        .flatMap((l) => l.spanLayers || [])
        .filter((l) => l.config.igt.inList === true)
        .map((l) => l.name)
        .sort(),
    )
    .toEqual(['Gloss', 'Part of Speech', 'Translation']);

  const shown = async (on) => {
    await expect(headings(on)).toHaveText([
      'Document',
      'Words',
      'Updated',
      'Your last edit',
      'Word Part of Speech',
      'Morpheme Gloss',
      'Sentence Translation',
    ]);
    await numbers(on, 'Alpha', ['2 / 4', '2 / 5', '0 / 1']);
    await numbers(on, 'Beta', ['0 / 2', '1 / 2', '1 / 1']);
    await numbers(on, 'Gamma', ['—', '—', '—']);
  };
  await page.goto(`/#/projects/${projectId}`);
  await shown(page);
  await page.reload();
  await shown(page);

  // By the share filled in, not by the number.
  await page.getByRole('button', { name: 'Morpheme Gloss' }).click();
  await expect(order(page)).toHaveText(['Gamma', 'Alpha', 'Beta']);
  await page.getByRole('button', { name: 'Morpheme Gloss' }).click();
  await expect(order(page)).toHaveText(['Beta', 'Alpha', 'Gamma']);

  // A reader sees the same.
  const exists = await client.users.get(READER.email).then(
    () => true,
    () => false,
  );
  if (!exists) await (await signInAdmin(CORE)).users.create(READER.email, READER.password, false);
  const { token } = await PlaidClient.login(CORE, READER.email, READER.password);
  await client.projects.addReader(projectId, READER.email);
  const context = await browser.newContext();
  const other = await context.newPage();
  await seedAuth(other, { token, userId: READER.email, isAdmin: false });
  await other.goto(`/#/projects/${projectId}`);
  await shown(other);
  await context.close();

  // Two values typed in Analyze, one in the word nobody has divided, count when
  // the list is opened again, and the order with them.
  await row(page, 'Alpha').getByRole('link').first().click();
  await page.getByRole('tab', { name: 'Analyze' }).click();
  for (const [form, gloss] of [
    ['tres', 'three'],
    ['cuatro', 'four'],
  ]) {
    await page.getByRole('textbox', { name: `Gloss for morpheme ${form}` }).fill(gloss);
    await page.keyboard.press('Enter');
  }
  await page.getByRole('link', { name: /^list progress/ }).click();
  await numbers(page, 'Alpha', ['2 / 4', '4 / 5', '0 / 1']);
  await expect(order(page)).toHaveText(['Alpha', 'Beta', 'Gamma']);
});
