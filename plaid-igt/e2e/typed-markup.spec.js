import PlaidClient, { ROLES, cpLength } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { initLayers, roleOf } from './fixtureProject.js';

// Markup and script addresses typed wherever one person types and another
// reads: names, the text, values, an entry, a comment, a guideline, metadata.
// The dev server sends no Content-Security-Policy, so whatever a page draws as
// markup here runs, and `window.ran` counts it.

const IMG = '<img src=x onerror="window.ran=1">';
const SVG = '<svg/onload="window.ran=1">';
const LINK = '[press](javascript:window.ran=1)';
const PROSE = `Read ${IMG} ${SVG} ${LINK} <a href="data:text/html,x">raw</a> **bold**`;

let client;
let projectId;
let documentId;
let vocabId;
let itemId;

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  const stamp = Date.now();
  projectId = (await client.projects.create(`Markup ${stamp} ${IMG}`)).id;
  await initLayers(client, projectId);
  const project = await client.projects.get(projectId);
  const text = project.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = (role) => text.tokenLayers.find((l) => roleOf(l) === role);
  const odd = await client.spanLayers.create(layer(ROLES.WORD).id, `Odd ${SVG}`);
  await client.spanLayers.setConfig(odd.id, 'igt', 'scope', 'Word');
  await client.projects.setConfig(projectId, 'igt', 'documentMetadata', [{ name: `Meta ${IMG}` }]);

  const vocab = await client.vocabLayers.create(projectId, `Lexicon ${stamp} ${IMG}`);
  vocabId = vocab.id;
  await client.vocabLayers.setConfig(vocabId, 'igt', 'fields', { gloss: { inline: true } });
  itemId = (await client.vocabItems.create(vocabId, IMG, { gloss: SVG })).id;

  const doc = await client.documents.create(projectId, `Doc ${IMG}`, { [`Meta ${IMG}`]: SVG });
  documentId = doc.id;
  const body = `kata ${IMG} nela`;
  const made = await client.texts.create(text.id, documentId, body);
  const words = [
    { begin: 0, end: 4 },
    { begin: 5, end: 5 + IMG.length },
    { begin: 6 + IMG.length, end: body.length },
  ];
  await client.tokens.bulkCreate([
    { tokenLayerId: layer(ROLES.SENTENCE).id, text: made.id, begin: 0, end: cpLength(body) },
  ]);
  const { ids: wordIds } = await client.tokens.bulkCreate(
    words.map((w) => ({ tokenLayerId: layer(ROLES.WORD).id, text: made.id, ...w })),
  );
  const { ids: morphIds } = await client.tokens.bulkCreate(
    words.map((w) => ({
      tokenLayerId: layer(ROLES.MORPHEME).id,
      text: made.id,
      ...w,
      precedence: 1,
    })),
  );
  await client.tokens.bulkCreate([
    {
      tokenLayerId: layer(ROLES.TIME_ALIGNMENT).id,
      text: made.id,
      begin: 0,
      end: cpLength(body),
      metadata: { timeBegin: 0, timeEnd: 1, speaker: IMG },
    },
  ]);
  await client.spans.create(odd.id, [wordIds[0]], IMG);
  await client.vocabLinks.create(itemId, [morphIds[1]]);
  await client.comments.create('document', documentId, PROSE, `Doc ${IMG}`);
  await client.comments.create('token', wordIds[0], PROSE, IMG);
  await client.comments.create('vocab-item', itemId, PROSE, IMG);
  await client.guidelines.create(projectId, `Guide ${IMG}`, { body: PROSE });
});

test.afterAll(async () => {
  if (projectId) await client.projects.delete(projectId);
});

const PAGES = {
  projects: () => '/#/projects',
  documents: () => `/#/projects/${projectId}?tab=documents`,
  activity: () => `/#/projects/${projectId}?tab=activity`,
  guidelines: () => `/#/projects/${projectId}?tab=guidelines`,
  search: () => `/#/projects/${projectId}?tab=search`,
  validate: () => `/#/projects/${projectId}?tab=validate`,
  bulk: () => `/#/projects/${projectId}?tab=bulk`,
  settings: () => `/#/projects/${projectId}?tab=settings`,
  details: () => `/#/projects/${projectId}/documents/${documentId}?tab=details`,
  baseline: () => `/#/projects/${projectId}/documents/${documentId}?tab=baseline`,
  tokenize: () => `/#/projects/${projectId}/documents/${documentId}?tab=tokenize`,
  analyze: () => `/#/projects/${projectId}/documents/${documentId}?tab=analyze`,
  media: () => `/#/projects/${projectId}/documents/${documentId}?tab=media`,
  comments: () => `/#/projects/${projectId}/documents/${documentId}?tab=comments`,
  history: () => `/#/projects/${projectId}/documents/${documentId}?tab=history`,
  vocabulary: () => `/#/vocabularies/${vocabId}`,
  entry: () => `/#/vocabularies/${vocabId}?item=${itemId}`,
};

// What the page holds that ran, or would run if pressed.
const planted = async (page) => {
  // An event of planted markup comes a moment after the markup.
  await page.waitForTimeout(500);
  return page.evaluate(() => ({
    ran: window.ran ?? 0,
    handlers: document.querySelectorAll('[onerror], [onload]').length,
    addresses: [...document.querySelectorAll('a[href]')]
      .map((a) => a.getAttribute('href').trim())
      .filter((h) => /^(javascript|data|vbscript):/i.test(h)),
  }));
};
const NOTHING = { ran: 0, handlers: 0, addresses: [] };
const bold = (page) => page.locator('strong', { hasText: 'bold' }).first();

for (const [name, path] of Object.entries(PAGES)) {
  test(`${name}: markup someone typed is read, never run`, async ({ page }) => {
    await seedAuth(page);
    await page.goto(path());
    await expect(page.getByText('onerror=').first()).toBeVisible();
    // A page with a live event stream is never idle.
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    expect(await planted(page)).toEqual(NOTHING);
  });
}

test('a comment draws its Markdown and none of its markup', async ({ page }) => {
  await seedAuth(page);
  await page.goto(PAGES.comments());
  await page.getByRole('button', { name: 'Open this thread' }).first().click();
  await expect(bold(page)).toBeVisible();
  expect(await planted(page)).toEqual(NOTHING);
});

test('a guideline draws its Markdown and none of its markup, read and in its editor', async ({
  page,
}) => {
  await seedAuth(page);
  await page.goto(PAGES.guidelines());
  await page.getByText('Guide <img').first().click();
  await expect(bold(page)).toBeVisible();
  expect(await planted(page)).toEqual(NOTHING);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.locator('.guideline-editor__doc strong')).toBeVisible();
  expect(await planted(page)).toEqual(NOTHING);
});
