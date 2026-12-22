import PlaidClient, { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject, roleOf } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { storedSegments } from './mediaFixture.js';

// A transcript of 2,000 segments opens at once, draws only the rows near its
// view, and still scrolls to its end, saves an edit of its last segment, and
// brings a segment clicked on the timeline into view. Segment i (from 0) is
// "w<i> ka" from 0.6 i s to 0.6 i + 0.5 s, on a 20-minute silent recording,
// in a throwaway project.

const N = 2000;
const at = (i) => +(i * 0.6).toFixed(3);
let client;
let projectId;
let documentId;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  client = new PlaidClient(CORE, readToken().token);
  const texts = Array.from({ length: N }, (_, i) => `w${i} ka`);
  ({ projectId, documentId } = await createScratchProject({
    name: `media many segments ${Date.now()}`,
    docName: 'many segments',
    body: texts.join(' '),
  }));
  const raw = await client.documents.get(documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const align = tl.tokenLayers.find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT);
  let from = 0;
  const ops = texts.map((text, i) => {
    const op = {
      tokenLayerId: align.id,
      text: tl.text.id,
      begin: from,
      end: from + text.length,
      metadata: {
        timeBegin: at(i),
        timeEnd: +(at(i) + 0.5).toFixed(3),
        ...(i % 3 === 0 ? { speaker: 'Ana' } : {}),
      },
    };
    from += text.length + 1;
    return op;
  });
  for (let i = 0; i < ops.length; i += 1000) await client.tokens.bulkCreate(ops.slice(i, i + 1000));
  await client.documents.uploadMedia(
    documentId,
    new File([wavBytes(at(N) + 2)], 'many.wav', { type: 'audio/wav' }),
  );
});

test.afterAll(async () => {
  if (!projectId) return;
  await client.projects.delete(projectId).catch((e) => console.error('cleanup failed:', e.message));
});

test('a 2,000-segment transcript opens at once, scrolls to its end, saves there, and follows the timeline', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await seedAuth(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  const text = (n) => page.locator(`textarea[aria-label="Segment ${n} text"]`);
  const started = Date.now();
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(text(1)).toBeVisible({ timeout: 30000 });
  // Generous: the whole list took several seconds on a slow machine.
  expect(Date.now() - started).toBeLessThan(15000);
  // Only the rows near the view are drawn.
  expect(await page.locator('[data-segment-id]').count()).toBeLessThan(200);
  const list = page.locator('[data-segment-id]').first().locator('xpath=..');

  // To the end of the rows, as a drag of the scroll bar would: the last rows
  // are measured as they are drawn, so it is scrolled again until they rest.
  await expect
    .poll(
      async () => {
        await list.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        return text(N).isVisible();
      },
      { timeout: 20000 },
    )
    .toBe(true);

  // The last segment edited, and saved as the row is left.
  await text(N).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' fin');
  await page.keyboard.press('Tab');
  await expect
    .poll(async () => (await storedSegments(client, documentId)).at(-1)[0], { timeout: 15000 })
    .toBe(`w${N - 1} ka fin`);

  // A segment far back clicked on the timeline: its row is drawn, selected,
  // and in view.
  const n = 1000;
  const scroller = page.locator('[data-timeline="track"]').locator('xpath=..');
  await scroller.evaluate(
    (el, x) => {
      el.scrollLeft = x;
    },
    at(n - 1) * 100 - 300,
  );
  await page.waitForTimeout(300);
  await expect(page.getByText(/^\d+px\/s$/)).toHaveText('100px/s');
  // The track's box moves with the timeline's scroll, so a time's x is its
  // left plus the time at 100 px a second.
  const track = await page.locator('[data-timeline="track"]').boundingBox();
  await page.mouse.click(track.x + (at(n - 1) + 0.25) * 100, track.y + track.height / 2);
  const row = page.locator(`[data-segment-id]`).filter({ has: text(n) });
  await expect(row).toHaveAttribute('data-selected', '');
  await expect(text(n)).toBeInViewport();
  const inBox = await row.evaluate((el) => {
    const box = el.parentElement.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return r.top >= box.top && r.bottom <= box.bottom;
  });
  expect(inBox).toBe(true);
});

test('Tab and Shift+Tab from a row scrolled out of view go to the rows beside it', async ({
  page,
}) => {
  await seedAuth(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  const text = (n) => page.locator(`textarea[aria-label="Segment ${n} text"]`);
  const speaker = (n) => page.locator(`input[aria-label="Segment ${n} speaker"]`);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(text(5)).toBeVisible({ timeout: 30000 });
  const list = page.locator('[data-segment-id]').first().locator('xpath=..');
  await text(5).click();
  await list.hover();
  await page.mouse.wheel(0, 2500);
  await expect(text(5)).not.toBeInViewport();
  await page.keyboard.press('Tab');
  await expect(speaker(6)).toBeFocused();
  await expect(speaker(6)).toBeInViewport();

  await list.evaluate((el) => {
    el.scrollTop = 48 * 70;
  });
  await speaker(73).click();
  await list.hover();
  await page.mouse.wheel(0, -2500);
  await expect(speaker(73)).not.toBeInViewport();
  await page.keyboard.press('Shift+Tab');
  await expect(text(72)).toBeFocused();
  await expect(text(72)).toBeInViewport();
});
