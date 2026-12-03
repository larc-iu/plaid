// A change to the tree alone can move the words: the tree is as tall as its
// deepest stack of arcs, and the grid under it makes room for exactly that.
// What is placed off the measured words (the enhanced edges under them) has to
// move with them.
//
// Seeds 'a b c d e': root(d), d->b, b->a, b->c, d->e, two levels deep, and
// one enhanced edge a->e under the words. Relations store source=head,
// target=dependent.
import { test, expect, seedAuth } from './fixtures.js';
import { seedUdDoc } from './seedUdDoc.js';
import { getUdLayerInfo } from '../src/utils/udLayerUtils.js';

const S = {};
const BODY = 'a b c d e';
const WORDS = [
  [0, 1],
  [2, 3],
  [4, 5],
  [6, 7],
  [8, 9],
];

test.beforeAll(async () => {
  Object.assign(S, await seedUdDoc(`Arc restack ${Date.now()}`, BODY, WORDS));
  const { client, layers, morphIds } = S;
  const info = getUdLayerInfo(await client.projects.get(S.projectId));
  const lemma = [];
  for (const [i, value] of ['a', 'b', 'c', 'd', 'e'].entries()) {
    lemma.push((await client.spans.create(layers.lemma, [morphIds[i]], value)).id);
  }
  const [a, b, c, d, e] = lemma;
  await client.relations.create(layers.relation, d, d, 'root');
  await client.relations.create(layers.relation, d, b, 'nsubj');
  await client.relations.create(layers.relation, b, a, 'det');
  await client.relations.create(layers.relation, b, c, 'amod');
  await client.relations.create(layers.relation, d, e, 'obj');
  await client.relations.create(info.enhancedRelationLayer.id, a, e, 'dep');
});

test.afterAll(async () => {
  if (S.client && S.projectId) {
    await S.client.projects
      .delete(S.projectId)
      .catch((e) => console.error('cleanup failed:', e.message));
  }
});

// How far the band of enhanced edges hangs below the bottom of the words.
const bandOffset = async (page) => {
  const band = await page.locator('.enhanced-arcs').boundingBox();
  const word = await page.locator('.token-form').first().boundingBox();
  return Math.round(band.y - (word.y + word.height));
};

test('a longer arc raises the words, and the enhanced band goes with them', async ({ page }) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${S.projectId}/documents/${S.documentId}/annotate`);
  await expect(page.locator('.tree-deprel-text')).toHaveCount(6, { timeout: 15000 });
  await expect(page.locator('.enhanced-arc-path')).toHaveCount(1);
  // The arcs are drawn a moment after the words are measured.
  await page.waitForTimeout(500);
  const offset = await bandOffset(page);
  const wordBefore = await page.locator('.token-form').first().boundingBox();

  // Drag e onto a: a's head is now e, an arc over the whole sentence, one
  // level above everything else.
  const areas = page.locator('.tree-token-area');
  const from = await areas.nth(4).boundingBox();
  const to = await areas.nth(0).boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();

  // The words moved down by a level of arcs.
  await expect
    .poll(async () => (await page.locator('.token-form').first().boundingBox()).y)
    .toBeGreaterThan(wordBefore.y + 10);
  // And the band under them is where it was relative to them.
  await expect.poll(() => bandOffset(page)).toBe(offset);
});
