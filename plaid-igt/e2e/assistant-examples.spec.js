import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import {
  assistantProject,
  deleteAssistantProject,
  skipUnlessAgent,
  startIgtAssistant,
} from './assistantService.js';

// The text examples of a lexicon made into a document: the real IGT assistant
// on a scripted model plans it, the card counts it and shows the word linked,
// and after Approve the entry's Examples panel shows the sentences of the new
// document in place of the texts.

const DOC = 'Example sentences';

let client;
let userId;
let projectId;
let vocabularyId;
let entryId;

test.beforeAll(async () => {
  ({ userId } = readToken());
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId } = await assistantProject('assistant examples'));
  ({ id: vocabularyId } = await client.vocabLayers.create(projectId, `Examples ${Date.now()}`));
  ({ id: entryId } = await client.vocabItems.create(vocabularyId, 'kai', {
    gloss: 'eat',
    examples: [
      { text: 'Kai ni po.', translation: 'He eats.' },
      { text: 'ha kaila' },
      { text: 'ha' },
    ],
  }));
});

test.afterAll(async () => {
  await deleteAssistantProject(client, userId, projectId);
  await client?.vocabLayers.delete(vocabularyId).catch(() => {});
});

test('text examples become sentences of a document on Approve', async ({ page }) => {
  skipUnlessAgent(test);
  test.setTimeout(180_000);
  await seedAuth(page);
  const lexicon = (await client.vocabLayers.get(vocabularyId)).name;
  const project = await client.projects.get(projectId);
  const field = project.textLayers
    .flatMap((l) => l.tokenLayers)
    .flatMap((l) => l.spanLayers || [])
    .find((s) => s.config?.igt?.scope === 'Sentence');
  // The panel shows the field that holds the translation role.
  await client.spanLayers.setConfig(field.id, 'igt', 'sentenceRole', 'translation');
  const serviceId = 'igt:assist:e2e-examples';
  const plan = {
    action: 'plan',
    lexicon,
    document: DOC,
    translation_field: field.name,
    words: [{ number: 2, word: 2, form: 'kaila' }],
  };
  const service = await startIgtAssistant({
    token: readToken().token,
    projectId,
    serviceId,
    script: [
      { calls: [{ name: 'make_examples', arguments: { action: 'unsettled', lexicon } }] },
      { calls: [{ name: 'make_examples', arguments: plan }] },
      { content: 'The plan makes a document of the examples.' },
    ],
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
    await box.fill('Make my example sentences searchable.');
    await box.press('Enter');
    await expect(page.getByText('The plan makes a document of the examples.')).toBeVisible({
      timeout: 60_000,
    });
    const card = page.getByTestId('examples-change');
    await expect(card).toContainText(`New document ${DOC}`);
    await expect(card.locator('strong', { hasText: 'kaila' })).toBeVisible();
    await expect(card.getByTestId('examples-left')).toContainText('1Still text examples');

    await page.getByRole('button', { name: 'Approve as unverified' }).click();
    await expect(page.getByText('Applied', { exact: true })).toBeVisible({ timeout: 30_000 });
    const { metadata } = await client.vocabItems.get(entryId);
    expect(metadata.examples.map((e) => e.text ?? 'sentence')).toEqual([
      'sentence',
      'sentence',
      'ha',
    ]);

    // An unverified link counts: the panel shows both sentences.
    await page.goto(`/#/vocabularies/${vocabularyId}?item=${entryId}`);
    await expect(page.locator('ol').getByText(DOC, { exact: true })).toHaveCount(2, {
      timeout: 15_000,
    });
    await expect(page.locator('ol').getByText('‘He eats.’')).toBeVisible();
    await expect(page.getByText(/no longer exists/)).toHaveCount(0);
  } finally {
    await test.info().attach('assistant service log', {
      body: service.log(),
      contentType: 'text/plain',
    });
    await service.stop();
    await client.messages.discardService(projectId, serviceId).catch(() => {});
  }
});
