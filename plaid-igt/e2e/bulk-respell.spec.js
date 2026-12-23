import { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth } from './fixtures.js';
import { createScratchProject, makeClient, roleOf } from './fixtureProject.js';

// Respell with a pattern for the start of a word, on a real core: the words
// and the lexicon entries it stores, the morpheme forms it leaves because they
// would no longer spell the word, and the one operation it makes in History.

const client = makeClient();
let projectId;
let documentId;
let vocabId;

const layersOf = (x) => {
  const baseline = x.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const at = (role) => baseline.tokenLayers.find((l) => roleOf(l) === role);
  return { baseline, word: at(ROLES.WORD), morpheme: at(ROLES.MORPHEME) };
};

test.beforeEach(async ({ page }) => {
  ({ projectId, documentId } = await createScratchProject({
    name: `E2E Bulk Respell ${Date.now()}`,
    docName: 'Story one',
    body: 'kataka moa',
  }));
  // "kataka" is kata-ka, each morpheme with a form of its own.
  const { baseline, morpheme } = layersOf(await client.documents.get(documentId, true));
  const first = morpheme.tokens.find((m) => m.begin === 0);
  await client.tokens.setMetadata(first.id, { form: 'kata' });
  await client.tokens.create(morpheme.id, baseline.text.id, first.begin, first.end, 2, {
    form: 'ka',
  });
  ({ id: vocabId } = await client.vocabLayers.create(projectId, 'Lexicon'));
  for (const form of ['ka lima', 'kataka', 'moa']) await client.vocabItems.create(vocabId, form);
  await seedAuth(page);
});

test.afterEach(async () => {
  await client.projects.delete(projectId).catch(() => {});
});

const stored = async () => {
  const { baseline, morpheme } = layersOf(await client.documents.get(documentId, true));
  return {
    text: baseline.text.body,
    forms: morpheme.tokens
      .filter((m) => m.begin === 0)
      .sort((a, b) => a.precedence - b.precedence)
      .map((m) => m.metadata.form),
    entries: (await client.vocabLayers.get(vocabId, true)).items.map((it) => it.form).sort(),
  };
};

test('a pattern for the start of a word leaves its forms, and an entry keeps no outer space', async ({
  page,
}) => {
  const before = (await client.documents.audit(documentId)).length;
  await page.goto(`/#/projects/${projectId}?tab=bulk&op=respell`);
  await page.getByLabel('Find', { exact: true }).fill('^ka');
  await page.getByRole('combobox').click();
  await page.getByRole('option', { name: /regex/ }).first().click();
  await page.getByLabel('Also respell lexicon entries').check();
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(
    page.getByText(
      'The morpheme forms stay as they are, since respelled they would not spell the new word.',
    ),
  ).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Apply 3 changes', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Apply/ })).toHaveCount(0, { timeout: 20_000 });
  expect(await stored()).toEqual({
    text: 'taka moa',
    forms: ['kata', 'ka'],
    entries: ['lima', 'moa', 'taka'],
  });
  const after = await client.documents.audit(documentId);
  expect(after).toHaveLength(before + 1);
});
