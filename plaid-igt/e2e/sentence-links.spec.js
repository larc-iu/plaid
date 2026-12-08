import { readFileSync } from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import PlaidClient, { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject, roleOf } from './fixtureProject.js';

// Links between two sentences of one document, as a person makes them: a
// project made before them shows the default labels in Settings, a
// maintainer's first link in the Analyze grid (sentence 3 to sentence 1)
// makes the layers, both chips show, a chip jumps to the other sentence,
// the link survives a reload, is relabelled and removed from a chip, and
// History names each step. A label renamed in Settings is the link's new
// label. Then the LaTeX book prints each linked sentence as its own example,
// with a reference to the other's number.
//
// PLAID_E2E_SCREENS, when set, is a directory each view is saved to.

test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.PLAID_E2E_SCREENS;
const shot = async (page, name) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

const BODY = 'kai pele.\ntuna nima.\nkai pela.';
let client;
let projectId;
let documentId;
let sentenceIds;

const docPath = (extra = '') => `/#/projects/${projectId}/documents/${documentId}${extra}`;
const sentence = (page, n) => page.locator('.igt-sentence').nth(n - 1);
const chips = (page, n) => sentence(page, n).locator('.igt-slink__go');

// The document's links as the server holds them: [source, target, label] by
// sentence number.
const storedLinks = async () => {
  const raw = await client.documents.get(documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const sent = tl.tokenLayers.find((l) => roleOf(l) === ROLES.SENTENCE);
  const ends = (sent.spanLayers || []).find((l) => l.config?.igt?.sentenceLinks === 'ends');
  const number = new Map(
    [...sent.tokens].sort((a, b) => a.begin - b.begin).map((s, i) => [s.id, i + 1]),
  );
  const on = new Map((ends?.spans || []).map((sp) => [sp.id, number.get(sp.tokens[0])]));
  return (ends?.relationLayers?.[0]?.relations || []).map((r) => [
    on.get(r.source),
    on.get(r.target),
    r.value,
  ]);
};

const saved = (page) =>
  expect(page.locator('.igt-status[data-state="saving"]')).toHaveCount(0, { timeout: 15_000 });

// A fresh project of its own for each test, so each runs alone and again:
// one document of three sentences, one per line, as a first Baseline save
// makes them.
const freshProject = async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `E2E Sentence Links ${Date.now()}`,
    docName: 'Elicitation',
    body: BODY,
  }));
  const raw = await client.documents.get(documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const [only] = tl.tokenLayers.find((l) => roleOf(l) === ROLES.SENTENCE).tokens;
  const second = await client.tokens.split(only.id, BODY.indexOf('tuna'));
  const third = await client.tokens.split(second.id, BODY.indexOf('kai pela'));
  sentenceIds = [only.id, second.id, third.id];
};

// Settings, Annotation, Sentence links: a project made before them shows
// the default labels and nothing else to press.
const seeDefaults = async (page) => {
  await page.goto(`/#/projects/${projectId}/annotation`);
  const card = page.locator('[data-sentence-links-settings]');
  await expect(card.locator('[data-link-label]')).toHaveCount(5, { timeout: 20_000 });
  await expect(card.getByText(/set up/i)).toHaveCount(0);
};

test.afterEach(async () => {
  if (projectId) await client.projects.delete(projectId).catch(() => {});
  projectId = null;
});

test('a maintainer’s first link makes the layers, and a link is made, followed, relabelled and removed', async ({
  page,
}) => {
  await freshProject();
  await seedAuth(page);
  await seeDefaults(page);
  await shot(page, 'settings');

  await page.goto(docPath('?tab=analyze'));
  await expect(page.locator('.igt-sentence')).toHaveCount(3, { timeout: 20_000 });
  await sentence(page, 3).hover();
  await sentence(page, 3).locator('.igt-slink-add').click();
  const picker = page.locator('[data-sentence-link-popover]');
  await expect(picker).toBeVisible();
  await expect(picker.locator('select')).toHaveValue('ungrammatical form of');
  await shot(page, 'picker');
  // By the keyboard: narrow to sentence 1, Enter.
  await page.keyboard.type('1');
  await expect(picker.locator('[role="option"]')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(picker).toHaveCount(0);

  await expect(chips(page, 3)).toHaveText(['ungrammatical form of 1']);
  await expect(chips(page, 1)).toHaveText(['3 ungrammatical form of']);
  await saved(page);
  expect(await storedLinks()).toEqual([[3, 1, 'ungrammatical form of']]);
  await shot(page, 'chips');

  // A chip is a link to the other sentence.
  await chips(page, 3).click();
  await expect(page).toHaveURL(new RegExp(`focusSentence=${sentenceIds[0]}`));
  await expect(sentence(page, 1)).toHaveClass(/igt-sentence--flash/);

  await page.reload();
  await expect(chips(page, 1)).toHaveText(['3 ungrammatical form of'], { timeout: 20_000 });

  // Relabel from a chip.
  await sentence(page, 1).locator('.igt-slink__edit').click();
  await picker.getByRole('button', { name: 'paraphrase of' }).click();
  await expect(chips(page, 3)).toHaveText(['paraphrase of 1']);
  await saved(page);
  expect(await storedLinks()).toEqual([[3, 1, 'paraphrase of']]);

  // Remove from a chip.
  await sentence(page, 3).locator('.igt-slink__edit').click();
  await picker.getByRole('button', { name: 'Remove link' }).click();
  await expect(page.locator('.igt-slink')).toHaveCount(0);
  await saved(page);
  expect(await storedLinks()).toEqual([]);

  // History names each step.
  const messages = (await client.documents.audit(documentId)).map((e) => e.message);
  for (const m of ['Link sentences', 'Change the sentence link', 'Remove the sentence link']) {
    expect(messages).toContain(m);
  }
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(page.getByText('Remove the sentence link').first()).toBeVisible({ timeout: 15_000 });
});

test('the LaTeX book prints each linked sentence as its own example with a reference to the other', async ({
  page,
}) => {
  await freshProject();
  // A LaTeX book preset, as a maintainer saves one.
  await client.projects.setConfig(projectId, 'igt', 'export', {
    presets: [
      { id: 'book', name: 'Book', format: 'latex', includeVocabularies: false, options: {} },
    ],
  });
  // Sentence 3 is an ungrammatical form of sentence 1, made as the grid makes it.
  await seedAuth(page);
  await page.goto(docPath('?tab=analyze'));
  await expect(page.locator('.igt-sentence')).toHaveCount(3, { timeout: 20_000 });
  await sentence(page, 3).hover();
  await sentence(page, 3).locator('.igt-slink-add').click();
  await page.keyboard.type('1');
  await page.keyboard.press('Enter');
  await saved(page);
  expect(await storedLinks()).toEqual([[3, 1, 'ungrammatical form of']]);

  await page.goto(docPath('?tab=export'));
  await page.reload();
  await page.getByText('Book', { exact: true }).click();
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export', exact: true }).click(),
  ]);
  const zip = unzipSync(new Uint8Array(readFileSync(await file.path())));
  const chapter = strFromU8(zip[Object.keys(zip).find((p) => p.startsWith('texts/'))]);
  const examples = chapter.split('\n\n').filter((b) => /^\\ex\n/.test(b));
  // Each sentence keeps the number the Analyze tab gives it.
  expect(examples).toHaveLength(3);
  expect(chapter).not.toContain('\\pex');
  expect(examples[0]).toContain('\\PlaidLinkFrom{3}{ungrammatical form of}');
  expect(examples[2]).toContain('\\PlaidLinkTo{ungrammatical form of}{1}');
});

test('a label renamed in Settings relabels the link, in one History entry', async ({ page }) => {
  await freshProject();
  await seedAuth(page);
  await page.goto(docPath('?tab=analyze'));
  await expect(page.locator('.igt-sentence')).toHaveCount(3, { timeout: 20_000 });
  await sentence(page, 2).hover();
  await sentence(page, 2).locator('.igt-slink-add').click();
  await page.keyboard.type('1');
  await page.keyboard.press('Enter');
  await saved(page);
  expect(await storedLinks()).toEqual([[2, 1, 'ungrammatical form of']]);

  await page.goto(`/#/projects/${projectId}/annotation`);
  const card = page.locator('[data-sentence-links-settings]');
  await card
    .getByRole('button', { name: 'Rename “ungrammatical form of”' })
    .click({ timeout: 20_000 });
  const input = card.getByRole('textbox', { name: 'New name for “ungrammatical form of”' });
  await input.fill('ill-formed variant of');
  await input.press('Enter');
  await expect(card.locator('[data-link-label="ill-formed variant of"]')).toBeVisible({
    timeout: 15_000,
  });
  expect(await storedLinks()).toEqual([[2, 1, 'ill-formed variant of']]);
  const messages = (await client.documents.audit(documentId)).map((e) => e.message);
  expect(messages.filter((m) => m === 'Rename a sentence link label')).toHaveLength(1);

  await page.goto(docPath('?tab=analyze'));
  await page.reload();
  await expect(chips(page, 2)).toHaveText(['ill-formed variant of 1'], { timeout: 20_000 });
});
