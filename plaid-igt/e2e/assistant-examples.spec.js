import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import {
  assistantProject,
  deleteAssistantProject,
  skipUnlessAgent,
  startIgtAssistant,
} from './assistantService.js';

// Example sentences made into a document: the real IGT assistant on a scripted
// model plans it, the card counts it and shows the word linked, and after
// Approve the entry's Examples panel shows the sentences of the new document.
// Run for both sources, both buttons, and a project with and without
// morphemes, since the link is on the morpheme in one and the word in the other.

const DOC = 'Example sentences';
const TABLE =
  'form,sentence,english\nkai,Kai ni po.,He eats.\nkai,ha kaila,He ate.\nnga,nga po,x\n';

let client;
let userId;
const made = [];

test.beforeAll(() => {
  ({ userId } = readToken());
  client = new PlaidClient(CORE, readToken().token);
});

test.afterAll(async () => {
  for (const { projectId, vocabularyId } of made) {
    await deleteAssistantProject(client, userId, projectId);
    await client.vocabLayers.delete(vocabularyId).catch(() => {});
  }
});

const spanLayersOf = (project) =>
  project.textLayers
    .flatMap((l) => l.tokenLayers)
    .flatMap((l) => (l.spanLayers || []).map((s) => ({ ...s, tokenLayer: l })));

// A project with one entry, "kai", and its translations' field.
async function setUp({ morphemes, table, texts }) {
  const { projectId } = await assistantProject('assistant examples');
  const { id: vocabularyId } = await client.vocabLayers.create(projectId, `Examples ${Date.now()}`);
  made.push({ projectId, vocabularyId });
  const { id: entryId } = await client.vocabItems.create(vocabularyId, 'kai', {
    gloss: 'eat',
    ...(table
      ? { examples: [{ text: 'ha' }] }
      : {
          examples: texts ?? [
            { text: 'Kai ni po.', translation: 'He eats.' },
            { text: 'ha kaila', translation: 'He ate.' },
            { text: 'ha' },
          ],
        }),
  });
  const project = await client.projects.get(projectId);
  const spans = spanLayersOf(project);
  const field = spans.find((s) => s.config?.igt?.scope === 'Sentence');
  // The panel shows the field that holds the translation role.
  await client.spanLayers.setConfig(field.id, 'igt', 'sentenceRole', 'translation');
  if (!morphemes) {
    for (const s of spans.filter((x) => x.config?.igt?.scope === 'Morpheme'))
      await client.spanLayers.delete(s.id);
    const layer = project.textLayers
      .flatMap((l) => l.tokenLayers)
      .find((l) => l.config?.plaid?.role === 'morpheme');
    await client.tokenLayers.setConfig(layer.id, 'igt', 'showInAnalyze', false);
  }
  return { projectId, vocabularyId, entryId, field };
}

// The assistant running `script` in the project, asked for its plan, while
// `check(card)` runs.
async function withPlan(page, { projectId, script, table = false }, check) {
  const serviceId = 'igt:assist:e2e-examples';
  const service = await startIgtAssistant({
    token: readToken().token,
    projectId,
    serviceId,
    script: [...script, { content: 'The plan makes a document of the examples.' }],
  });
  try {
    await expect
      .poll(
        async () =>
          (await client.messages.discoverServices(projectId)).some(
            (s) => s.serviceId === serviceId && s.online,
          ),
        { timeout: 90_000, message: () => `the assistant never came online:\n${service.log()}` },
      )
      .toBe(true);
    await page.goto(`/#/projects/${projectId}?tab=assistant`);
    const box = page.getByRole('textbox', { name: 'Message' });
    await expect(box).toBeEditable({ timeout: 30_000 });
    if (table) {
      await page
        .locator('input[type="file"]')
        .setInputFiles({ name: 'ex.csv', mimeType: 'text/csv', buffer: Buffer.from(TABLE) });
      await expect(page.getByText('ex.csv').first()).toBeVisible();
    }
    await box.fill('Make my example sentences searchable.');
    await box.press('Enter');
    await expect(page.getByText('The plan makes a document of the examples.')).toBeVisible({
      timeout: 60_000,
    });
    await check(page.getByTestId('examples-change'));
  } finally {
    await test.info().attach('assistant service log', {
      body: service.log(),
      contentType: 'text/plain',
    });
    await service.stop();
    await client.messages.discardService(projectId, serviceId).catch(() => {});
  }
}

for (const { source, button, morphemes } of [
  { source: 'entries', button: 'Approve as unverified', morphemes: true },
  { source: 'table', button: 'Approve as verified', morphemes: true },
  { source: 'entries', button: 'Approve as verified', morphemes: false },
  { source: 'table', button: 'Approve as unverified', morphemes: false },
]) {
  test(`examples from ${source}, ${button}, morphemes ${morphemes ? 'on' : 'off'}`, async ({
    page,
  }) => {
    skipUnlessAgent(test);
    test.setTimeout(180_000);
    await seedAuth(page);
    const table = source === 'table';
    const { projectId, vocabularyId, entryId, field } = await setUp({ morphemes, table });
    const lexicon = (await client.vocabLayers.get(vocabularyId)).name;
    const from = {
      lexicon,
      ...(table && {
        file: 'ex.csv',
        form_column: 'form',
        sentence_column: 'sentence',
        translation_column: 'english',
      }),
    };
    const plan = {
      ...from,
      action: 'plan',
      document: DOC,
      translation_field: field.name,
      words: [{ number: 2, word: 2, form: 'kaila' }],
    };
    const script = [
      { calls: [{ name: 'make_examples', arguments: { action: 'unsettled', ...from } }] },
      { calls: [{ name: 'make_examples', arguments: plan }] },
    ];
    await withPlan(page, { projectId, script, table }, async (card) => {
      await expect(card).toContainText(`New document ${DOC}`);
      await expect(card.locator('strong', { hasText: 'kaila' })).toBeVisible();
      await expect(card.getByTestId('examples-left')).toContainText(
        table ? '1Rows whose form is no entry' : '1Still text examples',
      );

      await page.getByRole('button', { name: button }).click();
      await expect(page.getByText('Applied', { exact: true })).toBeVisible({ timeout: 30_000 });

      // Stored: the document, and the link on the token the example names.
      const { metadata } = await client.vocabItems.get(entryId);
      const refs = metadata.examples.filter((e) => e.document);
      const raw = await client.documents.get(refs[0].document, true);
      expect(raw.name).toBe(DOC);
      const [text] = raw.textLayers;
      expect(text.text.body).toBe('Kai ni po.\nha kaila');
      const role = morphemes ? 'morpheme' : 'word';
      const linkedLayer = text.tokenLayers.find((l) => l.config?.plaid?.role === role);
      const links = (linkedLayer.vocabs || []).flatMap((v) => v.vocabLinks);
      expect(links.map((l) => l.vocabItem.id ?? l.vocabItem)).toEqual([entryId, entryId]);
      for (const l of links)
        expect(l.metadata.provConfirmed).toBe(button === 'Approve as verified' ? true : undefined);
      expect(refs.map((e) => e.document)).toEqual([raw.id, raw.id]);
      expect(refs.map((e) => e.token).sort()).toEqual(links.flatMap((l) => l.tokens).sort());
      expect(metadata.examples.map((e) => e.text ?? 'sentence')).toEqual(
        table ? ['ha', 'sentence', 'sentence'] : ['sentence', 'sentence', 'ha'],
      );

      // Shown, whichever button was pressed.
      await page.goto(`/#/vocabularies/${vocabularyId}?item=${entryId}`);
      const examples = page.locator('ol');
      await expect(examples.getByText(DOC, { exact: true })).toHaveCount(2, { timeout: 15_000 });
      await expect(examples.getByText('‘He eats.’')).toBeVisible();
      await expect(examples.getByText('‘He ate.’')).toBeVisible();
      await expect(page.getByText(/no longer exists/)).toHaveCount(0);
    });
  });
}

test('every word the assistant picked is on the card behind Show all', async ({ page }) => {
  skipUnlessAgent(test);
  test.setTimeout(180_000);
  await seedAuth(page);
  const texts = Array.from({ length: 60 }, (_, i) => ({ text: `ha kaila${i}` }));
  const { projectId, vocabularyId } = await setUp({ morphemes: true, texts });
  const lexicon = (await client.vocabLayers.get(vocabularyId)).name;
  const words = texts.map((_, i) => ({ number: i + 1, word: 2, form: `kaila${i}` }));
  const plan = { lexicon, action: 'plan', document: DOC, words };
  const script = [{ calls: [{ name: 'make_examples', arguments: plan }] }];
  await withPlan(page, { projectId, script }, async (card) => {
    const samples = card.getByTestId('examples-sample');
    await expect(samples).toHaveCount(50);
    await card.getByRole('button', { name: 'Show all 60' }).click();
    await expect(samples).toHaveCount(60);
    await samples.last().scrollIntoViewIfNeeded();
    await expect(samples.last().locator('strong')).toHaveText('kaila59');
    await expect(samples.last()).toBeInViewport();
    // Its own box scrolls, not the card.
    const box = await samples.last().locator('xpath=..').boundingBox();
    expect(box.height).toBeLessThanOrEqual(320);

    await page.getByRole('button', { name: 'Approve as verified' }).click();
    await expect(page.getByText('Applied', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(samples).toHaveCount(50);
    await expect(card).toContainText('Words picked by the assistant: 50 of 60');
    await expect(card.getByRole('button', { name: /Show all/ })).toHaveCount(0);
  });
});
