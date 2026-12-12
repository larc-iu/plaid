import { test, expect, seedAuth } from './fixtures.js';
import { mediaProject, storedSegments, openMedia } from './mediaFixture.js';

// Luke 2026-12-12: "I still can't seem to drag to create an overlapping
// segment", and "the 'new segment' thing shouldn't be visible unless i'm
// actually working on a new segment". Every drag, from a gap or the ruler,
// marks exactly the stretch dragged, over its neighbours, and the save keeps
// it, read back from the server. The New segment row is drawn only while a
// stretch is marked, while it has the focus, or while it holds text. Real
// pointer and key events, throwaway projects.

const SHOTS = process.env.FREEDRAG_SHOTS;

const near = (a, b) => Math.abs(a - b) < 0.05;
const newRow = (page) => page.locator('[data-new-segment]');

// The whole recording across the width, and the x of a time on it, measured
// from the left edges of two blocks whose starts are known: the `a`th and
// the `b`th from the left.
const fit = async (page, [a, ta], [b, tb]) => {
  await page.getByRole('button', { name: 'Fit', exact: true }).click();
  const track = page.locator('[data-timeline="track"]');
  const scroller = track.locator('xpath=..');
  await expect
    .poll(async () => (await track.boundingBox()).width <= (await scroller.boundingBox()).width)
    .toBe(true);
  const t = await track.boundingBox();
  const lefts = (
    await page
      .locator('[data-segment-block]')
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().left))
  ).sort((p, q) => p - q);
  const xa = lefts[a];
  const pps = (lefts[b] - xa) / (tb - ta);
  return {
    x: (s) => xa + (s - ta) * pps,
    y: t.y + t.height / 2,
    // The ruler stands over the track, 16 px high.
    ruler: t.y - 8,
  };
};

const drag = async (page, from, to, y) => {
  await page.mouse.move(from, y);
  await page.mouse.down();
  await page.mouse.move((from + to) / 2, y, { steps: 5 });
  await page.mouse.move(to, y, { steps: 5 });
  await page.mouse.up();
};

test('a drag from a gap or the ruler runs over its neighbours, and the row shows only for it', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { client, projectId, documentId } = await mediaProject({
    name: 'free-drag',
    body: 'ana words bo words cy words',
    seconds: 30,
    segments: [
      { text: 'ana words', b: 4, e: 6, speaker: 'Ana' },
      { text: 'bo words', b: 9, e: 11, speaker: 'Bo' },
      { text: 'cy words', b: 14, e: 16 },
    ],
  });
  const stored = () => storedSegments(client, documentId);
  const find = async (text) => (await stored()).find((s) => s[0] === text);
  await seedAuth(page);
  await openMedia(page, projectId, documentId);
  await expect(page.getByLabel('Segment 3 text')).toHaveValue('cy words', { timeout: 20000 });
  const { x, y, ruler } = await fit(page, [0, 4], [1, 9]);
  const text = page.getByLabel('New segment text');
  const speaker = page.getByLabel('New segment speaker');

  // On open, no New segment row.
  await expect(newRow(page)).toHaveCount(0);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/no-stretch.png` });

  // Right to left from the gap at 7.5 s over Ana's end (4 to 6 s), to 5 s.
  await drag(page, x(7.5), x(5), y);
  await expect(newRow(page)).toHaveAttribute('data-new-segment', 'stretch');
  await expect(text).toBeFocused();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/stretch-over-neighbour.png` });
  await speaker.fill('Ben');
  await text.fill('left');
  await text.press('Enter');
  await expect
    .poll(async () => {
      const s = await find('left');
      return !!s && near(s[1], 5) && near(s[2], 7.5) && s[3];
    })
    .toBe('Ben');
  expect(await find('ana words')).toEqual(['ana words', 4, 6, 'Ana']);
  // Saved, the row keeps the caret for the next one. Escape leaves it, and it
  // goes.
  await expect(text).toBeFocused();
  // Escape goes back to the last row, so the keys still act on a row.
  await text.press('Escape');
  await expect(newRow(page)).toHaveCount(0);
  await expect(page.locator('[data-segment-id] textarea').last()).toBeFocused();

  // Left to right from the gap at 12 s into Cy's segment (14 to 16 s), which
  // has no speaker: Ben, saved last, is offered, and Cy is given Speaker 1.
  await drag(page, x(12), x(15), y);
  await expect(text).toBeFocused();
  await expect(speaker).toHaveValue('Ben');
  await text.fill('right');
  await text.press('Enter');
  await expect
    .poll(async () => {
      const s = await find('right');
      return !!s && near(s[1], 12) && near(s[2], 15) && s[3];
    })
    .toBe('Ben');
  await expect.poll(async () => (await find('cy words'))[3]).toBe('Speaker 1');
  await text.press('Escape');

  // From the gap at 8 s back across two segments, Ana's and Ben's "left",
  // to 3 s. Ben is not offered over a segment of his, so the save gives a
  // placeholder, and the lanes draw the overlap.
  await drag(page, x(8), x(3), y);
  await expect(text).toBeFocused();
  await expect(speaker).toHaveValue('');
  await text.fill('both');
  await text.press('Enter');
  await expect
    .poll(async () => {
      const s = await find('both');
      return !!s && near(s[1], 3) && near(s[2], 8) && s[3];
    })
    .toMatch(/^Speaker \d$/);
  expect(await find('ana words')).toEqual(['ana words', 4, 6, 'Ana']);
  const top = async (words) =>
    (await page.locator('[data-segment-block]').filter({ hasText: words }).boundingBox()).y;
  expect(await top('both')).not.toBe(await top('ana words'));
  await text.press('Escape');
  await expect(newRow(page)).toHaveCount(0);

  // From the ruler, 18 s back over Cy's segment and "right" to 13 s. A
  // stretch let go by a press on the track outside it takes the row with it.
  await drag(page, x(18), x(13), ruler);
  await expect(newRow(page)).toHaveAttribute('data-new-segment', 'stretch');
  // To the pixel: 13 s and 18 s give or take 25 ms.
  await expect(newRow(page)).toContainText(/0:1(2\.9[89]|3\.0[0-2])\d? to 0:1(7\.9[89]|8\.0[0-2])/);
  await page.mouse.click(x(25), y);
  await expect(newRow(page)).toHaveCount(0);

  // Enter from the last row reaches it, with nothing marked.
  const last = page.locator('[data-segment-id] textarea').last();
  await last.click();
  await last.press('Enter');
  await expect(text).toBeFocused();
  await expect(newRow(page)).toHaveAttribute('data-new-segment', 'playback');
  // Alt+Up goes back, and the row, empty, goes.
  await text.press('Alt+ArrowUp');
  await expect(newRow(page)).toHaveCount(0);
  // Tab from the last row's text: nothing on the page can take the focus
  // after it, so it leaves the page's stops, as from the last box of any page.
  await expect(last).toBeFocused();
  const after = await last.evaluate(
    (el) =>
      [...document.querySelectorAll('a[href], button, input, textarea, select, [tabindex]')].filter(
        (other) =>
          el.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING &&
          other.tabIndex >= 0 &&
          !other.disabled &&
          other.getClientRects().length > 0,
      ).length,
  );
  expect(after).toBe(0);
  await client.projects.delete(projectId);
});

// The row's going makes the rows' box taller. Scrolled to its end meanwhile,
// the box would scroll back, and the rows move under the pointer.
test('the rows stay put under the pointer when the row comes and goes', async ({ page }) => {
  test.setTimeout(120_000);
  const words = Array.from({ length: 24 }, (_, i) => `w${i}`);
  const { client, projectId, documentId } = await mediaProject({
    name: 'free-drag-scroll',
    body: words.join(' '),
    seconds: 30,
    segments: words.map((w, i) => ({ text: w, b: i, e: i + 0.5 })),
  });
  await seedAuth(page);
  await openMedia(page, projectId, documentId);
  await expect(page.getByLabel('Segment 24 text')).toHaveValue('w23', { timeout: 20000 });
  const { x, y } = await fit(page, [0, 0], [20, 20]);
  const list = page.locator('[data-segment-id]').first().locator('xpath=..');
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

  // A stretch in the gap after the last segment: the row comes, and the
  // rows do not move.
  const row = page.locator('[data-segment-id]').filter({ has: page.getByLabel('Segment 5 text') });
  const before = (await row.boundingBox()).y;
  await drag(page, x(26), x(28), y);
  await expect(newRow(page)).toHaveAttribute('data-new-segment', 'stretch');
  expect((await row.boundingBox()).y).toBeCloseTo(before, 0);

  // Scrolled to the end, a press on a row there lets the stretch go and the
  // row goes. The row pressed stays where it was.
  await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const pressed = page.getByLabel('Segment 24 text');
  const at = (await pressed.boundingBox()).y;
  await pressed.click();
  await expect(newRow(page)).toHaveCount(0);
  expect((await pressed.boundingBox()).y).toBeCloseTo(at, 0);
  await client.projects.delete(projectId);
});
