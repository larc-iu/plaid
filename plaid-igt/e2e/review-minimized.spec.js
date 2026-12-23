import PlaidClient, { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject } from './fixtureProject.js';

// The word's accept and the review jumps with a row minimized: they act on
// what the grid shows, so nothing in the minimized row is confirmed and no
// jump stops there. And an accept leaves no focus target behind to pull the
// caret back at a later redraw.

const BODY = 'zua zub zuc';
const MACHINE = { prov: 'inferred', provSource: 'service:x' };

let client;
let projectId;
let documentId;

const layerOf = (raw, role) =>
  raw.textLayers[0].tokenLayers.find((l) => l.config?.plaid?.role === role);

test.beforeEach(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `E2E Review Minimized ${Date.now()}`,
    docName: 'Review Document',
    body: BODY,
  }));
  const raw = await client.documents.get(documentId, true);
  const wordL = layerOf(raw, ROLES.WORD);
  const morphL = layerOf(raw, ROLES.MORPHEME);
  const words = [...wordL.tokens].sort((a, b) => a.begin - b.begin);
  const pos = wordL.spanLayers.find((l) => l.name === 'Part of Speech');
  const gloss = morphL.spanLayers.find((l) => l.name === 'Gloss');
  for (const w of words.slice(0, 2)) {
    await client.spans.create(pos.id, [w.id], 'N', MACHINE);
    const m = morphL.tokens.find((x) => x.begin === w.begin);
    await client.spans.create(gloss.id, [m.id], 'G', MACHINE);
  }
  const last = words[2];
  await client.spans.create(pos.id, [last.id], 'N', MACHINE);
});

test.afterEach(async () => {
  if (projectId) await client.projects.delete(projectId).catch(() => {});
});

// Analyze open with the word Part of Speech row minimized, and its glosses.
const openMinimized = async (page) => {
  await seedAuth(page);
  await page.addInitScript(
    (key) => localStorage.setItem(key, JSON.stringify(['word:Part of Speech'])),
    `plaid_igt_collapsed_rows:${projectId}`,
  );
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
  await page.locator('.igt-island .igt-sentence').first().waitFor({ state: 'visible' });
  await page.waitForLoadState('networkidle');
  const glosses = page.locator('.igt-field[data-tier="ma:Gloss"]:not([disabled])');
  await expect(glosses).toHaveCount(3);
  return glosses;
};

test('the word keys leave a minimized row alone, and the caret stays where it is put', async ({
  page,
}) => {
  const glosses = await openMinimized(page);

  // The jump passes over the minimized Part of Speech, onto the gloss.
  await glosses.nth(0).focus();
  await page.keyboard.press('Control+Shift+ArrowDown');
  await expect(glosses.nth(1)).toBeFocused();

  await glosses.nth(0).focus();
  await page.keyboard.press('Control+Enter');
  await expect(glosses.nth(1)).toBeFocused();
  await page.waitForTimeout(400);
  await page.keyboard.type('new');
  await glosses.nth(2).click();
  await expect(glosses.nth(2)).toBeFocused();
  await expect(glosses.nth(1)).toHaveValue('new');
  await expect(page.locator('.igt-status[data-state="saving"]')).toHaveCount(0);

  const raw = await client.documents.get(documentId, true);
  const wordL = layerOf(raw, ROLES.WORD);
  const pos = wordL.spanLayers.find((l) => l.name === 'Part of Speech').spans;
  expect(pos.map((s) => s.metadata?.provConfirmed ?? null)).toEqual([null, null, null]);
  const gloss = layerOf(raw, ROLES.MORPHEME).spanLayers.find((l) => l.name === 'Gloss').spans;
  expect(gloss.find((s) => s.value === 'G').metadata.provConfirmed).toBe(true);
  expect(gloss.map((s) => s.value).sort()).toEqual(['G', 'new']);
});

test('Ctrl+Backspace leaves a minimized row alone, from a cell and from a link chip', async ({
  page,
}) => {
  const before = await client.documents.get(documentId, true);
  const vocab = await client.vocabLayers.create(projectId, `E2E Minimized ${Date.now()}`);
  const entry = await client.vocabItems.create(vocab.id, 'zub', { morphType: 'stem' });
  const second = layerOf(before, ROLES.MORPHEME).tokens.find((m) => m.begin === 4);
  await client.vocabLinks.create(entry.id, [second.id], MACHINE);
  const glosses = await openMinimized(page);

  await glosses.nth(0).focus();
  await page.keyboard.press('Control+Backspace');
  await expect(glosses.nth(0)).toHaveValue('');
  await page.locator('button.igt-vocab__hint--machine').focus();
  await page.keyboard.press('Control+Backspace');
  await expect(glosses.nth(1)).toHaveValue('');
  // Only the minimized row holds a proposal on the last word.
  await glosses.nth(2).focus();
  await page.keyboard.press('Control+Backspace');
  await expect(
    page.locator('[data-sonner-toast]', { hasText: 'Nothing to discard on this word' }),
  ).toBeVisible();
  await expect(page.locator('.igt-status[data-state="saving"]')).toHaveCount(0);

  const raw = await client.documents.get(documentId, true);
  const pos = layerOf(raw, ROLES.WORD).spanLayers.find((l) => l.name === 'Part of Speech').spans;
  expect(pos.map((s) => [s.value, s.metadata])).toEqual(Array(3).fill(['N', MACHINE]));
  const morphL = layerOf(raw, ROLES.MORPHEME);
  expect(morphL.spanLayers.find((l) => l.name === 'Gloss').spans).toEqual([]);
  expect((morphL.vocabs || []).flatMap((v) => v.vocabLinks || [])).toEqual([]);
});
