import { test, expect, seedAuth, readToken } from './fixtures.js';
import { makeClient } from './fixtureProject.js';
import { createSearchCorpus } from './searchCorpus.js';
import { deleteAssistantProject, skipUnlessAgent, startIgtAssistant } from './assistantService.js';

// A search the assistant writes: the real IGT assistant on a scripted model
// tries a pattern that does not read, checks one that does and shows it. The
// reply's card has that pattern alone, how many hits it has, and a link that
// opens the Search tab with the pattern in the box and the same number found.

const PATTERN = 'w{ m[gloss="go"] }';
const BROKEN = 'w{ m[gloss="go" }';
const call = (action, pattern) => ({
  content: '',
  calls: [{ name: 'search_pattern', arguments: { action, pattern } }],
});
const SCRIPT = [
  call('show', BROKEN),
  call('check', PATTERN),
  call('show', PATTERN),
  { content: 'This finds every word with a morpheme glossed go.' },
];

let client;
let corpus;

test.beforeAll(async () => {
  client = makeClient();
  corpus = await createSearchCorpus(client, { name: `assistant search ${Date.now()}` });
});
test.afterAll(async () => {
  await deleteAssistantProject(client, readToken().userId, corpus?.projectId);
});

test('a search the assistant writes opens in the Search tab with its results', async ({ page }) => {
  skipUnlessAgent(test);
  await seedAuth(page);
  const { projectId } = corpus;
  const service = await startIgtAssistant({
    token: readToken().token,
    projectId,
    serviceId: 'igt:assist:e2e-search',
    script: SCRIPT,
  });
  try {
    await page.goto(`/#/projects/${projectId}?tab=assistant`);
    const message = page.getByRole('textbox', { name: 'Message' });
    await expect(message).toBeEditable({ timeout: 60_000 });
    await message.fill('Write me a search for words glossed go.');
    await message.press('Enter');

    await expect(page.getByText('This finds every word')).toBeVisible({ timeout: 60_000 });
    const card = page.getByTestId('search-card');
    await expect(card).toHaveCount(1);
    await expect(card.locator('code')).toHaveText(PATTERN);
    await expect(card.getByRole('button', { name: 'Copy' })).toBeVisible();

    // The number on the card is the corpus's own, counted by hand.
    const isGo = (w) => w.morphemes.some((m) => m.fields.Gloss?.value === 'go');
    const inSentences = corpus.documents.flatMap((d) => d.sentences.map((s) => ({ d, s })));
    const found = inSentences.filter(({ s }) => s.words.some(isGo));
    const hits = found.flatMap(({ s }) => s.words.filter(isGo)).length;
    const n = (k, one) => `${k} ${one}${k === 1 ? '' : 's'}`;
    const line = `${n(hits, 'hit')} in ${n(found.length, 'sentence')} in ${n(new Set(found.map((f) => f.d)).size, 'document')}`;
    expect(hits).toBeGreaterThan(0);
    await expect(card.getByText(line, { exact: true })).toBeVisible();

    // The record holds the card, so a reload draws it again.
    await page.reload();
    await expect(card.locator('code')).toHaveText(PATTERN);

    await card.getByRole('link', { name: 'Open in Search' }).click();
    await expect(page).toHaveURL(/tab=search/);
    await expect(page.getByLabel('Pattern', { exact: true })).toHaveValue(PATTERN);
    const results = page.locator('[data-search-card]');
    await expect(results.getByText(line, { exact: true })).toBeVisible();
    await expect(results.locator('mark').first()).toBeVisible();
  } finally {
    await service.stop();
  }
});
