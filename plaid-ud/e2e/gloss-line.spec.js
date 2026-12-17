// The read-only gloss line under the words, in a real browser: a document
// that also has an interlinear analysis (a morpheme layer with its role and a
// gloss field on it, as plaid-igt makes them) shows each word's morphemes and
// glosses between its form and its LEMMA, the arcs over the words stay where
// the words are, the GLOSS header hides the line and the browser remembers
// it, and opening the document writes nothing.
import { test, expect, seedAuth } from './fixtures.js';
import { seedUdDoc } from './seedUdDoc.js';

const BODY = 'dogs bark';
const WORDS = [
  [0, 4],
  [5, 9],
];

const S = {};

test.beforeAll(async () => {
  Object.assign(S, await seedUdDoc(`Gloss line ${Date.now()}`, BODY, WORDS));
  const { client, layers, morphIds, textId, textLayerId, wordLayerId } = S;
  const lemmas = [];
  for (let i = 0; i < morphIds.length; i++) {
    lemmas.push(
      (await client.spans.create(layers.lemma, [morphIds[i]], BODY.slice(...WORDS[i]))).id,
    );
  }
  await client.relations.create(layers.relation, lemmas[1], lemmas[0], 'nsubj');

  // IGT's analysis of the same tokens: dog -s, bark =ni, glossed. The ni
  // stores no morph type: it is linked to a vocabulary entry that is an
  // enclitic, so it joins with "=".
  const morphemeLayer = await client.tokenLayers.create(
    textLayerId,
    'Morphemes',
    'any',
    wordLayerId,
  );
  await client.tokenLayers.setConfig(morphemeLayer.id, 'plaid', 'role', 'morpheme');
  const gloss = await client.spanLayers.create(morphemeLayer.id, 'Gloss');
  await client.spanLayers.setConfig(gloss.id, 'igt', 'scope', 'Morpheme');
  const made = await client.tokens.bulkCreate([
    {
      tokenLayerId: morphemeLayer.id,
      text: textId,
      begin: 0,
      end: 4,
      precedence: 1,
      metadata: { form: 'dog' },
    },
    {
      tokenLayerId: morphemeLayer.id,
      text: textId,
      begin: 0,
      end: 4,
      precedence: 2,
      metadata: { form: 's', morphType: 'suffix' },
    },
    {
      tokenLayerId: morphemeLayer.id,
      text: textId,
      begin: 5,
      end: 9,
      precedence: 1,
      metadata: { form: 'bark' },
    },
    {
      tokenLayerId: morphemeLayer.id,
      text: textId,
      begin: 5,
      end: 9,
      precedence: 2,
      metadata: { form: 'ni' },
    },
  ]);
  const [dog, s, bark, ni] = made.ids;
  const vocab = await client.vocabLayers.create(S.projectId, 'Lexicon');
  const entry = await client.vocabItems.create(vocab.id, 'ni', { morphType: 'enclitic' });
  await client.vocabLinks.create(entry.id, [ni]);
  await client.spans.bulkCreate([
    { spanLayerId: gloss.id, tokens: [dog], value: 'dog' },
    { spanLayerId: gloss.id, tokens: [s], value: 'PL' },
    { spanLayerId: gloss.id, tokens: [bark], value: 'bark' },
    { spanLayerId: gloss.id, tokens: [ni], value: 'FOC' },
  ]);
});

test.afterAll(async () => {
  if (S.client && S.projectId) {
    await S.client.projects
      .delete(S.projectId)
      .catch((e) => console.error('cleanup failed:', e.message));
  }
});

const open = async (page) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${S.projectId}/documents/${S.documentId}/annotate`);
  await expect(page.locator('.sentence-container').first()).toBeVisible({ timeout: 15000 });
};

test('each word shows its morphemes and glosses between its form and its LEMMA', async ({
  page,
}) => {
  const before = (await S.client.documents.get(S.documentId)).version;
  await open(page);
  const cells = page.locator('.token-column .gloss-cell');
  await expect(cells).toHaveCount(2);
  await expect(cells.nth(0).locator('.gloss-line--form')).toHaveText(['dog', 's']);
  await expect(cells.nth(0).locator('.gloss-joiner')).toHaveText('-');
  await expect(cells.nth(0).locator('.plaid-sc')).toHaveText('PL');
  await expect(cells.nth(1).locator('.gloss-line--form')).toHaveText(['bark', 'ni']);
  // The linked enclitic joins by its entry's type.
  await expect(cells.nth(1).locator('.gloss-joiner')).toHaveText('=');

  const column = page.locator('.token-column').first();
  const form = await column.locator('.token-form').boundingBox();
  const line = await cells.nth(0).boundingBox();
  const lemma = await column.locator('input[id$="-lemma"]').boundingBox();
  expect(line.y).toBeGreaterThanOrEqual(form.y + form.height - 1);
  expect(lemma.y).toBeGreaterThanOrEqual(line.y + line.height - 1);

  // The arc's label sits between the two words it joins, above them.
  const label = page.locator('.sentence-container').getByText('nsubj', { exact: true }).first();
  await expect(label).toBeVisible();
  const lb = await label.boundingBox();
  const forms = page.locator('.token-form');
  const a = await forms.nth(0).boundingBox();
  const b = await forms.nth(1).boundingBox();
  expect(lb.x + lb.width / 2).toBeGreaterThan(a.x + a.width / 2);
  expect(lb.x + lb.width / 2).toBeLessThan(b.x + b.width / 2);
  expect(lb.y).toBeLessThan(a.y);

  // Opening the document, and showing the line, wrote nothing.
  expect((await S.client.documents.get(S.documentId)).version).toBe(before);
});

test('the GLOSS header hides the line, and the browser remembers it', async ({ page }) => {
  await open(page);
  const header = page.locator('.labels-column .row-label', { hasText: 'GLOSS' });
  await expect(page.locator('.gloss-cell')).toHaveCount(2);
  await header.click();
  await expect(page.locator('.gloss-cell')).toHaveCount(0);
  await expect(header).toHaveAttribute('title', 'Show GLOSS');
  await page.reload();
  await expect(page.locator('.sentence-container').first()).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.labels-column .row-label', { hasText: 'GLOSS' })).toBeVisible();
  await expect(page.locator('.gloss-cell')).toHaveCount(0);
  await page.locator('.labels-column .row-label', { hasText: 'GLOSS' }).click();
  await expect(page.locator('.gloss-cell')).toHaveCount(2);
});
