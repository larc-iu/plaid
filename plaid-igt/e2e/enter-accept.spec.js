import PlaidClient, { ROLES, stampInferred, cpLength } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { getFixture, roleOf } from './fixtureProject.js';

// Plain Enter on an unchanged machine value accepts that one cell (Luke,
// 2026-12-07): on a word with a machine gloss and a machine POS, Enter on the
// gloss confirms the gloss alone, which a reload shows, and Ctrl+Enter then
// confirms the rest. Throwaway document in the "E2E IGT Fixture" project.

let client;
let projectId;
let documentId;
let wordId;
let morphId;
let glossId;
let posId;
let posName;

test.beforeEach(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId } = await getFixture());
  const full = await client.projects.get(projectId);
  const textLayer = full.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = (role) => textLayer.tokenLayers.find((l) => roleOf(l) === role);
  const WORD = layer(ROLES.WORD);
  const MORPH = layer(ROLES.MORPHEME);
  const gloss = MORPH.spanLayers.find((s) => s.name === 'Gloss');
  const pos = WORD.spanLayers.find((s) => s.name === 'Part of Speech');
  posName = pos.name;
  const body = `kel${Date.now().toString(36)} mora`;
  const created = await client.documents.create(projectId, `enter-accept ${Date.now()}`);
  documentId = created.id;
  await client.texts.create(textLayer.id, documentId, body);
  const raw = await client.documents.get(documentId, true);
  const TEXT = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE).text.id;
  const words = [...body.matchAll(/\S+/g)].map((m) => ({
    begin: m.index,
    end: m.index + m[0].length,
  }));
  await client.tokens.bulkCreate([
    { tokenLayerId: layer(ROLES.SENTENCE).id, text: TEXT, begin: 0, end: cpLength(body) },
  ]);
  wordId = (
    await client.tokens.bulkCreate(words.map((w) => ({ tokenLayerId: WORD.id, text: TEXT, ...w })))
  ).ids[0];
  morphId = (
    await client.tokens.bulkCreate(
      words.map((w) => ({ tokenLayerId: MORPH.id, text: TEXT, ...w, precedence: 1 })),
    )
  ).ids[0];
  glossId = (await client.spans.create(gloss.id, [morphId], 'MACH', stampInferred('service:test')))
    .id;
  posId = (await client.spans.create(pos.id, [wordId], 'N', stampInferred('service:test'))).id;
});

test.afterEach(async () => {
  if (documentId) await client.documents.delete(documentId).catch(() => {});
  documentId = null;
});

const confirmed = async (id) => (await client.spans.get(id)).metadata?.provConfirmed === true;

test('Enter accepts one machine gloss of a word, and Ctrl+Enter the rest', async ({ page }) => {
  await seedAuth(page);
  const url = `/#/projects/${projectId}/documents/${documentId}?tab=analyze`;
  await page.goto(url);
  await page.locator('.igt-island .igt-token-col').first().waitFor({ state: 'visible' });
  const glossCell = page.locator(`.igt-field[data-cell-key="ma:${morphId}:Gloss"]`);
  const posCell = page.locator(`.igt-field[data-cell-key="wa:${wordId}:${posName}"]`);
  await expect(glossCell).toHaveClass(/igt-field--machine/);
  await expect(posCell).toHaveClass(/igt-field--machine/);
  await expect(glossCell).toHaveAttribute('title', /Enter to accept it, Ctrl\+Enter to accept/);

  await glossCell.click();
  await page.keyboard.press('Enter');
  await expect(glossCell).not.toBeFocused();
  // The page shows it at once and writes it after: wait for the server.
  await expect.poll(() => confirmed(glossId)).toBe(true);
  expect(await confirmed(posId)).toBe(false);
  const gloss = await client.spans.get(glossId);
  expect(gloss.value).toBe('MACH');
  expect(gloss.metadata?.provSource).toBe('service:test');

  await page.reload();
  await page.locator('.igt-island .igt-token-col').first().waitFor({ state: 'visible' });
  await expect(glossCell).toHaveClass(/igt-field--verified/);
  await expect(posCell).toHaveClass(/igt-field--machine/);

  await posCell.click();
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => confirmed(posId)).toBe(true);
  await expect(posCell).toHaveClass(/igt-field--verified/);
  expect((await client.spans.get(posId)).value).toBe('N');
});
