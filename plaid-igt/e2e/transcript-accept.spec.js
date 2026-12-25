import { ROLES, stampInferred } from '@larc-iu/plaid-client';
import { test, expect, seedAuth } from './fixtures.js';
import { roleOf } from './fixtureProject.js';
import { mediaProject, openMedia } from './mediaFixture.js';

// A transcriber service's segments that are right as they stand: one accepted
// with Enter, one with the check on its row. The marks go,
// stay gone after a reload, and History titles each accept.
//
// PLAID_E2E_SCREENS, when set, is a directory the rows are saved to.

const SHOTS = process.env.PLAID_E2E_SCREENS;
const MACHINE = /plaid-prov--machine/;

let made;
const segments = async () => {
  const raw = await made.client.documents.get(made.documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = tl.tokenLayers.find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT);
  return layer.tokens.slice().sort((a, b) => a.begin - b.begin);
};

test.beforeAll(async () => {
  made = await mediaProject({
    name: 'transcript accept',
    body: 'uno dos\ntres cuatro\ncinco seis\nsiete ocho',
    segments: [
      { text: 'uno dos', b: 0, e: 2 },
      { text: 'tres cuatro', b: 2, e: 4 },
      { text: 'cinco seis', b: 4, e: 6 },
      { text: 'siete ocho', b: 6, e: 8 },
    ],
    seconds: 10,
  });
  // The first three are a service's, the last a person's.
  for (const token of (await segments()).slice(0, 3)) {
    await made.client.tokens.setMetadata(token.id, {
      ...token.metadata,
      ...stampInferred('service:test-asr'),
    });
  }
});
test.afterAll(async () => {
  if (made) await made.client.projects.delete(made.projectId).catch(() => {});
});

test('a machine segment is accepted as it is, by Enter and by the check', async ({ page }) => {
  await seedAuth(page);
  await openMedia(page, made.projectId, made.documentId);
  const text = (n) => page.getByLabel(`Segment ${n} text`);
  const row = (n) => page.locator('[data-segment-id]').nth(n - 1);
  const accept = (n) => row(n).getByRole('button', { name: 'Accept', exact: true });
  const shot = async (name) => {
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
  };
  await expect(text(1)).toHaveClass(MACHINE);
  await expect(accept(3)).toBeVisible();
  await expect(accept(4)).toHaveCount(0);
  await text(1).click();
  await shot('accept-before');

  // Esc and the arrows accept nothing.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Alt+ArrowDown');
  await expect(text(2)).toBeFocused();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(text(1)).toBeFocused();
  await expect(text(1)).toHaveClass(MACHINE);

  // Enter: the mark goes and the caret is in the next row. The text box keeps
  // its place and size.
  const boxes = () => Promise.all([1, 2, 3, 4].map((n) => text(n).boundingBox()));
  const before = await boxes();
  expect(new Set(before.map((b) => b.width)).size).toBe(1);
  // Its lines too break where they did: the words are as wide without the mark.
  const wide = () =>
    text(1).evaluate(async (el) => {
      const line = document.createElement('span');
      line.className = el.className;
      line.style.cssText = 'position:absolute;width:max-content;white-space:nowrap;padding:0';
      line.textContent = 'ka-metola ʃɪkáŋ ngai va fifth affix '.repeat(8);
      el.parentElement.append(line);
      await document.fonts.load(getComputedStyle(line).font, line.textContent);
      await document.fonts.ready;
      const { width } = line.getBoundingClientRect();
      const slanted = getComputedStyle(line).fontStyle;
      line.remove();
      return { width, slanted };
    });
  const marked = await wide();
  expect(marked.slanted).toBe('italic');
  await page.keyboard.press('Enter');
  await expect(text(1)).not.toHaveClass(MACHINE);
  const plain = await wide();
  expect(plain.slanted).toBe('normal');
  expect(plain.width).toBeCloseTo(marked.width, 1);
  await expect(accept(1)).toHaveCount(0);
  await expect(text(2)).toBeFocused();

  // By the check: the caret stays where it was.
  await accept(3).click();
  await expect(text(3)).not.toHaveClass(MACHINE);
  await expect(text(2)).toBeFocused();
  await expect(text(2)).toHaveClass(MACHINE);
  expect(await boxes()).toEqual(before);
  await shot('accept-after');

  await expect
    .poll(async () => (await segments()).map((s) => s.metadata.provConfirmed ?? null))
    .toEqual([true, null, true, null]);
  expect((await segments())[0].metadata).toMatchObject({
    prov: 'inferred',
    provSource: 'service:test-asr',
    timeBegin: 0,
    timeEnd: 2,
  });

  await page.goto('about:blank');
  await openMedia(page, made.projectId, made.documentId);
  await expect(text(2)).toHaveClass(MACHINE);
  await expect(text(1)).not.toHaveClass(MACHINE);
  await expect(text(3)).not.toHaveClass(MACHINE);

  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(page.getByText('Accept segment')).toHaveCount(2);
  await page.getByText('Accept segment').first().click();
  await expect(page.getByText(/This is the document as of/)).toBeVisible({ timeout: 15000 });
  await shot('accept-history');
});
