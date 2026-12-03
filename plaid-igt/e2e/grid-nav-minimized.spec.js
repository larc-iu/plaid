import PlaidClient, { ROLES, cpLength } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { getFixture, roleOf } from './fixtureProject.js';

// An arrow key with a row minimized. A minimized row's inputs are still in the
// grid but drawn with no box, so they sit at the window's corner as far as a
// measurement goes. ArrowUp from the top field row of a word far to the right
// in a long sentence, under a short one, must reach the sentence above, not one
// of those inputs, which would leave the caret where it was. Throwaway document
// in "E2E IGT Fixture", deleted afterwards.

const SHORT = 'ab cd';
const LONG = 'uno dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce';
const BODY = `${SHORT} ${LONG}`;

let client;
let projectId;
let documentId;

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId } = await getFixture());
  const full = await client.projects.get(projectId);
  const textLayer = full.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = (role) => textLayer.tokenLayers.find((l) => roleOf(l) === role);
  const created = await client.documents.create(projectId, `grid-nav-minimized ${Date.now()}`);
  documentId = created.id;
  await client.texts.create(textLayer.id, documentId, BODY);
  const raw = await client.documents.get(documentId, true);
  const TEXT = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE).text.id;
  const words = [...BODY.matchAll(/\S+/g)].map((m) => ({
    begin: m.index,
    end: m.index + m[0].length,
  }));
  const split = cpLength(SHORT);
  await client.tokens.bulkCreate([
    // A partition covers the text: the space between belongs to the first.
    { tokenLayerId: layer(ROLES.SENTENCE).id, text: TEXT, begin: 0, end: split + 1 },
    { tokenLayerId: layer(ROLES.SENTENCE).id, text: TEXT, begin: split + 1, end: cpLength(BODY) },
  ]);
  await client.tokens.bulkCreate(
    words.map((w) => ({ tokenLayerId: layer(ROLES.WORD).id, text: TEXT, ...w })),
  );
  await client.tokens.bulkCreate(
    words.map((w) => ({ tokenLayerId: layer(ROLES.MORPHEME).id, text: TEXT, ...w, precedence: 1 })),
  );
});

test.afterAll(async () => {
  if (documentId) await client.documents.delete(documentId).catch(() => {});
});

test('ArrowUp with a row minimized reaches the sentence above', async ({ page }) => {
  await seedAuth(page);
  // The word Part of Speech row minimized, as the row menu leaves it.
  await page.addInitScript(
    (key) => localStorage.setItem(key, JSON.stringify(['word:Part of Speech'])),
    `plaid_igt_collapsed_rows:${projectId}`,
  );
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
  await page.locator('.igt-island .igt-sentence').nth(1).waitFor({ state: 'visible' });
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.igt-row-label.is-row-collapsed').first()).toBeAttached();

  // The orthography cell of the right-most word on the long sentence's first
  // line, the top field row of the grid.
  const key = await page.evaluate(() => {
    const cells = [
      ...document
        .querySelectorAll('.igt-sentence')[1]
        .querySelectorAll('.igt-field[data-cell-key^="or:"]'),
    ].map((el) => ({ el, r: el.getBoundingClientRect() }));
    const top = Math.min(...cells.map((c) => c.r.top));
    const line = cells.filter((c) => c.r.top < top + 4);
    return line.reduce((a, b) => (b.r.right > a.r.right ? b : a)).el.dataset.cellKey;
  });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.locator(`.igt-field[data-cell-key="${key}"]`).focus();
  await page.keyboard.press('ArrowUp');
  const landed = await page.evaluate(() => {
    const el = document.activeElement;
    const sentences = [...document.querySelectorAll('.igt-sentence')];
    return {
      key: el?.dataset?.cellKey ?? null,
      sentence: sentences.indexOf(el?.closest('.igt-sentence')),
    };
  });
  expect(landed.key).not.toBe(key);
  expect(landed.sentence).toBe(0);
});
