import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// The selected block's controls stand on it, in a ribbon over its top edge,
// not in the timeline's header (the owner, 2026-12-12: "it's not really clear
// that this applies to the selected segment"). The ribbon follows the block
// through edge drags and scrolls, stays inside the view, is gone with the
// block out of view, and leaves both edges and the neighbours to the
// pointer. Its buttons are Tab stops after Fit, and S, M and Escape act as
// before. A 40 s recording, two segments typed into proposals, a 0.2 s
// proposal and one near the end, on a throwaway project.

let client;
let projectId;
let documentId;

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `media selection ribbon ${Date.now()}`,
    docName: 'selection ribbon',
    body: '',
  }));
  await client.documents.uploadMedia(
    documentId,
    new File([wavBytes(40)], 'ribbon.wav', { type: 'audio/wav' }),
  );
  const media = await fetch(`${CORE}/api/v1/documents/${documentId}/media`, {
    headers: { Authorization: `Bearer ${readToken().token}` },
  });
  expect(media.ok).toBe(true);
  const before = (await client.documents.get(documentId)).metadata || {};
  await client.documents.setMetadata(documentId, {
    ...before,
    speechDetection: {
      media: await mediaFingerprint(await media.blob()),
      method: 'builtin:silero',
      regions: [1, 4, 5, 8, 9, 12, 14, 14.2, 37, 39.9],
      dismissed: [],
    },
  });
});

test.afterAll(async () => {
  if (!projectId) return;
  await client.projects.delete(projectId).catch((e) => console.error('cleanup failed:', e.message));
});

test('the selected block carries its controls in a ribbon over it', async ({ page }) => {
  test.setTimeout(120_000);
  await seedAuth(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  for (const [time, text, n] of [
    ['0:01.000', 'one', 1],
    ['0:05.000', 'two', 2],
  ]) {
    const box = page.getByLabel(`Proposed segment at ${time}, text`);
    await expect(box).toBeVisible({ timeout: 20000 });
    await box.fill(text);
    await box.press('Enter');
    await expect(page.getByLabel(`Segment ${n} text`)).toHaveValue(text, { timeout: 10000 });
  }
  // Out of the rows, and nothing selected.
  await page.locator('body').click({ position: { x: 2, y: 2 } });
  await page.keyboard.press('Escape');

  const track = page.locator('[data-timeline="track"]');
  const scroller = track.locator('xpath=..');
  const ribbon = page.locator('[data-selection-ribbon]');
  // The x of a time on screen, read afresh (the view scrolls and zooms).
  const view = async () => {
    const t = await track.boundingBox();
    const s = await scroller.boundingBox();
    return { t, s, pps: t.width / 40, x: (sec) => t.x + (sec * t.width) / 40 };
  };
  const mid = async () => (await track.boundingBox()).y + 60;
  const clickAt = async (sec) => {
    const { x } = await view();
    await page.mouse.click(x(sec), await mid());
  };
  const drag = async (from, to, y) => {
    await page.mouse.move(from, y);
    await page.mouse.down();
    await page.mouse.move((from + to) / 2, y, { steps: 4 });
    await page.mouse.move(to, y, { steps: 4 });
    await page.mouse.up();
  };
  const shown = () =>
    ribbon.evaluate((el) => getComputedStyle(el).visibility === 'visible').catch(() => false);
  const rowSelected = (label) =>
    expect(
      page.locator('[data-segment-id]').filter({ has: page.getByLabel(label) }),
    ).toHaveAttribute('data-selected', '');

  // Nothing selected: no ribbon, and the header keeps the timeline's own.
  await expect(page.getByText('Drag on the timeline to add a segment')).toBeVisible();
  await expect(ribbon).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Split', exact: true })).toHaveCount(0);

  // A click on segment 1 (1 to 4 s): the ribbon stands on its top edge, its
  // left end at the block's, with Play, Split and Merge, and the only Split.
  await clickAt(2.5);
  await rowSelected('Segment 1 text');
  await expect(ribbon).toHaveAttribute('data-selection-ribbon', 'segment');
  await expect.poll(shown).toBe(true);
  {
    const { t, x } = await view();
    const r = await ribbon.boundingBox();
    expect(Math.abs(r.x - x(1))).toBeLessThan(3);
    expect(r.y + r.height).toBeGreaterThan(t.y - 5);
    expect(r.y + r.height).toBeLessThanOrEqual(t.y);
  }
  for (const name of ['Play selection', 'Split', 'Merge']) {
    await expect(ribbon.getByRole('button', { name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: 'Split', exact: true })).toHaveCount(1);

  // Tab from Fit reaches its buttons in order.
  await page.getByRole('button', { name: 'Fit', exact: true }).focus();
  const focusedName = () =>
    page.evaluate(
      () =>
        document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent,
    );
  for (let i = 0; i < 3 && (await focusedName()) !== 'Play selection'; i++) {
    await page.keyboard.press('Tab');
  }
  expect(await focusedName()).toBe('Play selection');
  await page.keyboard.press('Tab');
  expect(await focusedName()).toBe('Split');
  await page.keyboard.press('Tab');
  expect(await focusedName()).toBe('Merge');
  await page.locator('body').click({ position: { x: 2, y: 2 } });
  await clickAt(2.5);

  // Both edges of the selected block take the pointer, under the ribbon's
  // band, and the ribbon follows the left one.
  {
    const { x, t } = await view();
    await drag(x(4) - 2, x(4.5) - 2, t.y + 8);
    await expect(page.getByRole('button', { name: /^Segment 1 end,/ })).toHaveText(/^0:04\.5/, {
      timeout: 10000,
    });
    // Once the first drag's write is in.
    await expect(page.locator('[data-drag-times]')).toHaveCount(0, { timeout: 10000 });
    await drag(x(1) + 2, x(0.5) + 2, t.y + 8);
    await expect(page.getByRole('button', { name: /^Segment 1 start,/ })).toHaveText(/^0:00\.5/, {
      timeout: 10000,
    });
  }
  await rowSelected('Segment 1 text');
  {
    const { x } = await view();
    await expect
      .poll(async () => Math.abs((await ribbon.boundingBox()).x - x(0.5)))
      .toBeLessThan(3);
  }

  // A click on the neighbour (5 to 8 s) selects it, and the ribbon moves to it.
  await clickAt(6);
  await rowSelected('Segment 2 text');
  {
    const { x } = await view();
    await expect.poll(async () => Math.abs((await ribbon.boundingBox()).x - x(5))).toBeLessThan(3);
  }

  // Split on the ribbon splits it at playback (6 s, where it was clicked):
  // one word, so in time, the other half a proposal. M merges them back.
  await ribbon.getByRole('button', { name: 'Split', exact: true }).click();
  await expect(page.getByLabel('Proposed segment at 0:06.000, text')).toBeVisible({
    timeout: 10000,
  });
  await expect(ribbon).toHaveAttribute('data-selection-ribbon', 'segment');
  await page.keyboard.press('m');
  await expect(page.getByLabel('Proposed segment at 0:06.000, text')).toHaveCount(0, {
    timeout: 10000,
  });
  await expect(page.getByRole('button', { name: /^Segment 2 end,/ })).toHaveText('0:08.000');

  // A proposal's ribbon has the same buttons, dashed.
  await clickAt(10.5);
  await expect(ribbon).toHaveAttribute('data-selection-ribbon', 'proposal');
  await expect(ribbon.getByRole('button', { name: 'Split', exact: true })).toBeVisible();
  await expect(ribbon.getByRole('button', { name: 'Merge', exact: true })).toBeVisible();

  // Escape lets the selection go, and the ribbon with it.
  await page.keyboard.press('Escape');
  await expect(ribbon).toHaveCount(0);

  // Scrolled partly out, the ribbon stays at the view's left end over what is
  // left of the block. Wholly out, it is gone.
  await clickAt(2.5);
  await expect.poll(shown).toBe(true);
  {
    const { pps } = await view();
    await scroller.evaluate((el, x) => (el.scrollLeft = x), Math.round(3 * pps));
    const { s } = await view();
    await expect
      .poll(async () => Math.abs((await ribbon.boundingBox()).x - s.x - 1))
      .toBeLessThan(2);
    await expect.poll(shown).toBe(true);
    await scroller.evaluate((el, x) => (el.scrollLeft = x), Math.round(6 * pps));
    await expect.poll(shown).toBe(false);
    await scroller.evaluate((el) => (el.scrollLeft = 0));
    await expect.poll(shown).toBe(true);
  }

  // Fitted: the 0.2 s proposal gets a whole ribbon over it, and the one at
  // the far right one kept inside the view.
  await page.getByRole('button', { name: 'Fit', exact: true }).click();
  await clickAt(14.1);
  await expect(ribbon).toHaveAttribute('data-selection-ribbon', 'proposal');
  {
    const { x } = await view();
    const r = await ribbon.boundingBox();
    expect(r.width).toBeGreaterThan(100);
    expect(r.x).toBeLessThanOrEqual(x(14) + 1);
    expect(r.x + r.width).toBeGreaterThanOrEqual(x(14.2));
  }
  await clickAt(38);
  await expect(ribbon).toHaveAttribute('data-selection-ribbon', 'proposal');
  {
    const { s, x } = await view();
    const r = await ribbon.boundingBox();
    expect(r.x + r.width).toBeLessThanOrEqual(s.x + s.width);
    expect(r.x).toBeLessThan(x(37));
    expect(r.x + r.width).toBeGreaterThan(x(37));
  }

  // A stretch dragged out in a gap has Play only.
  {
    const { x } = await view();
    await drag(x(12.4), x(13.6), await mid());
  }
  await expect(ribbon).toHaveAttribute('data-selection-ribbon', 'stretch');
  await expect(ribbon.getByRole('button')).toHaveCount(1);
  await expect(ribbon.getByRole('button', { name: 'Play selection' })).toBeVisible();
});
