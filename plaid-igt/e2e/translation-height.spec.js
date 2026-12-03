import { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth } from './fixtures.js';
import { createScratchProject, makeClient, roleOf } from './fixtureProject.js';

// A sentence's translation box is as tall as its text needs at the width the
// grid has now. An edit draws again only the sentences it changed, so a box
// in another sentence keeps the height it was given, and that height has to
// follow the grid's width by itself: here the window narrows, a gloss is
// written in the first sentence, and the second sentence's box must still
// hold its whole text.

const BODY = 'aa bb cc. dd ee ff.';
const LONG =
  'A free translation long enough to wrap onto several lines once the grid is narrow, ' +
  'which is what decides how tall its box has to be, and the box is sized to it when it is ' +
  'drawn, so a box that is not drawn again has to be sized again when the width changes.';

let projectId;
let documentId;
const client = makeClient();

test.beforeAll(async () => {
  ({ projectId, documentId } = await createScratchProject({
    name: `translation-height-${Date.now() % 1e7}`,
    docName: 'Two sentences',
    body: BODY,
  }));
  const raw = await client.documents.get(documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const sentences = tl.tokenLayers.find((l) => roleOf(l) === ROLES.SENTENCE);
  await client.tokens.split(sentences.tokens[0].id, BODY.indexOf('dd'));
  const after = await client.documents.get(documentId, true);
  const layer = after.textLayers
    .find((l) => roleOf(l) === ROLES.BASELINE)
    .tokenLayers.find((l) => roleOf(l) === ROLES.SENTENCE);
  const translation = layer.spanLayers.find((s) => s.name === 'Translation');
  for (const s of layer.tokens) await client.spans.create(translation.id, [s.id], LONG);
});

test.afterAll(async () => {
  await client.projects.delete(projectId).catch(() => {});
});

test('a translation box in a sentence not drawn again keeps the height its text needs at the new width', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
  const boxes = page.locator('textarea.igt-field--sentence');
  await expect(boxes).toHaveCount(2);
  const overflow = (i) => boxes.nth(i).evaluate((el) => el.scrollHeight - el.clientHeight);
  await expect.poll(() => overflow(1)).toBeLessThanOrEqual(1);

  // A first edit, and the project's counts arriving, each draw the page
  // once in full; the edit after the narrowing is the one under test.
  const gloss = page.locator('.igt-field[data-cell-key^="ma:"]').first();
  const write = async (value) => {
    await gloss.click();
    await gloss.fill(value);
    await gloss.press('Tab');
    await expect(gloss).toHaveValue(value);
    await expect(page.locator('.igt-status[data-state="saving"]')).toHaveCount(0);
  };
  await write('ONE');
  await page.waitForTimeout(1500);
  await page.setViewportSize({ width: 560, height: 900 });
  await write('TWO');

  await expect.poll(() => overflow(1)).toBeLessThanOrEqual(1);
});
