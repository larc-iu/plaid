import PlaidClient, { ROLES, cpLength } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { getFixture, roleOf } from './fixtureProject.js';

// A multi-word expression stays within one sentence: with an expression's
// popover open, Shift+click on a word of another sentence sends nothing and
// starts a selection of its own there. Throwaway document and entry in the
// "E2E IGT Fixture" project, deleted afterwards.

const FIRST = 'kick the bucket';
// The word clicked is the last of the second sentence, clear of the popover
// that opens under the first sentence's first word.
const BODY = `${FIRST} we left it all today`;

let client;
let projectId;
let documentId;
let itemId;
let todayId;

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId } = await getFixture());
  const full = await client.projects.get(projectId);
  const textLayer = full.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = (role) => textLayer.tokenLayers.find((l) => roleOf(l) === role);
  const vocab = full.vocabs.find((v) => v.name === 'IGT Lexicon');
  const stamp = Date.now();
  itemId = (
    await client.vocabItems.create(vocab.id, `kick the bucket ${stamp}`, { morphType: 'phrase' })
  ).id;
  documentId = (await client.documents.create(projectId, `mwe-sentence ${stamp}`)).id;
  await client.texts.create(textLayer.id, documentId, BODY);
  const raw = await client.documents.get(documentId, true);
  const TEXT = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE).text.id;
  const words = [...BODY.matchAll(/\S+/g)].map((m) => ({
    begin: m.index,
    end: m.index + m[0].length,
  }));
  // Two sentences, which partition the text: "kick the bucket " and the rest.
  const cut = cpLength(FIRST) + 1;
  await client.tokens.bulkCreate([
    { tokenLayerId: layer(ROLES.SENTENCE).id, text: TEXT, begin: 0, end: cut },
    { tokenLayerId: layer(ROLES.SENTENCE).id, text: TEXT, begin: cut, end: cpLength(BODY) },
  ]);
  const WORD = layer(ROLES.WORD);
  await client.tokens.bulkCreate(words.map((w) => ({ tokenLayerId: WORD.id, text: TEXT, ...w })));
  const seeded = await client.documents.get(documentId, true);
  const wl = seeded.textLayers
    .find((l) => roleOf(l) === ROLES.BASELINE)
    .tokenLayers.find((l) => l.id === WORD.id);
  const ids = words.map((x) => wl.tokens.find((t) => t.begin === x.begin).id);
  todayId = ids[ids.length - 1];
  // "kick the bucket": one link over the first sentence's three words.
  await client.vocabLinks.create(itemId, ids.slice(0, 3));
});

test.afterAll(async () => {
  if (documentId) await client.documents.delete(documentId).catch(() => {});
  if (itemId) await client.vocabItems.delete(itemId).catch(() => {});
});

test('Shift+click on a word of another sentence starts a selection there and sends nothing', async ({
  page,
}) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
  await page.waitForLoadState('networkidle');
  const label = page.locator('button.igt-mwe__label');
  await expect(label).toHaveCount(1);
  await label.click();
  await expect(page.locator('.igt-vocab-pop')).toBeVisible();

  // Every request that can change something. A query is a POST but only
  // reads, and the grid sends its own as it draws.
  const writes = [];
  page.on('request', (r) => {
    const path = new URL(r.url()).pathname;
    if (r.method() !== 'GET' && path.startsWith('/api/v1/') && path !== '/api/v1/query')
      writes.push(`${r.method()} ${path}`);
  });
  await page
    // The word itself, not the link chip under it.
    .locator(`[data-word-col="${todayId}"] .igt-token-form .igt-vocab__face`)
    .click({ modifiers: ['Shift'] });

  await expect(page.locator('.igt-vocab-pop')).toHaveCount(0);
  const selected = page.locator('.igt-token-form.is-selected');
  await expect(selected).toHaveCount(1);
  await expect(
    page.locator(`[data-word-col="${todayId}"] .igt-token-form.is-selected`),
  ).toHaveCount(1);
  await expect(page.locator('button.igt-mwe__label[data-vocab-opener="mwe:new"]')).toBeVisible();
  // Long enough for a write the click set off to have gone.
  await page.waitForTimeout(500);
  expect(writes).toEqual([]);
  // The expression keeps its three words.
  const raw = await client.documents.get(documentId, true);
  const links = raw.textLayers
    .flatMap((l) => l.tokenLayers || [])
    .flatMap((l) => l.vocabs || [])
    .flatMap((v) => v.vocabLinks || [])
    .filter((l) => l.vocabItem?.id === itemId || l.vocabItem === itemId);
  expect(links.map((l) => l.tokens.length)).toEqual([3]);
});
