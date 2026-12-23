import { test, expect, seedAuth } from './fixtures.js';
import { mediaProject, openMedia, storedSegments } from './mediaFixture.js';

// Shift+Space in a row plays its segment on from where the segment itself
// left playback: its old end once it is extended, its pause once it is merged
// into the one before it, and the pause of the proposal it was typed into. A
// segment that overlaps the one played before starts at its own start. A
// throwaway project.

let ctx;
test.beforeAll(async () => {
  ctx = await mediaProject({
    name: 'media plays on',
    body: 'uno dos tres',
    segments: [
      { text: 'uno', b: 0.5, e: 2, speaker: 'Ana' },
      { text: 'dos', b: 1.2, e: 3, speaker: 'Ben' },
      { text: 'tres', b: 3, e: 6, speaker: 'Ben' },
    ],
    proposals: [{ b: 8, e: 12 }],
    seconds: 16,
  });
});

test.afterAll(async () => {
  await ctx?.client.projects.delete(ctx.projectId).catch(() => {});
});

const now = (page) =>
  page.evaluate(() => {
    const el = document.querySelector('video');
    return { t: el.currentTime, paused: el.paused };
  });
// The browser tells of a play up to a tenth of a second after it began.
const near = (from, at) => {
  expect(from).toBeGreaterThan(at - 0.05);
  expect(from).toBeLessThan(at + 0.3);
};
const paused = (page) => expect.poll(async () => (await now(page)).paused).toBe(true);
// Plays the row from its box until `t`, pauses, and answers where that was.
const playTo = async (page, row, t) => {
  await row.press('Shift+Space');
  await expect.poll(async () => (await now(page)).t).toBeGreaterThan(t);
  await row.press('Shift+Space');
  await paused(page);
  return (await now(page)).t;
};
// Where the row's next play begins. The play event is a task of its own, which
// can come after `paused` is false, so the read waits for the event itself.
const playsFrom = async (page, row) => {
  await page.evaluate(() => {
    const el = document.querySelector('video');
    window.__from = null;
    el.addEventListener('play', () => (window.__from = el.currentTime), { once: true });
  });
  await row.press('Shift+Space');
  await expect.poll(() => page.evaluate(() => window.__from)).not.toBeNull();
  const from = await page.evaluate(() => window.__from);
  await row.press('Shift+Space');
  await paused(page);
  return from;
};

test('a segment plays on from where it was left itself, also once it has changed', async ({
  page,
}) => {
  await seedAuth(page);
  await page.addInitScript(() => localStorage.setItem('plaid_igt_play_on_focus', 'false'));
  await openMedia(page, ctx.projectId, ctx.documentId);
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeEnabled({
    timeout: 15_000,
  });
  const row = (n) => page.getByLabel(`Segment ${n} text`);

  // Played to its end, then the segment that overlaps it: from its own start.
  await row(1).click();
  await row(1).press('Shift+Space');
  await expect.poll(async () => (await now(page)).t).toBeCloseTo(2, 2);
  await paused(page);
  await row(2).click();
  near(await playsFrom(page, row(2)), 1.2);

  // Played to its end, the end extended by a second: on from the old end.
  await row(1).click();
  await row(1).press('Shift+Space');
  await expect.poll(async () => (await now(page)).t).toBeCloseTo(2, 2);
  await paused(page);
  await row(1).press('F2');
  const seconds = page.getByLabel('Segment 1 end seconds');
  await seconds.focus();
  await seconds.press('ArrowUp');
  await seconds.press('Enter');
  await expect
    .poll(async () => (await storedSegments(ctx.client, ctx.documentId))[0].slice(1, 3))
    .toEqual([0.5, 3]);
  await row(1).click();
  near(await playsFrom(page, row(1)), 2);

  // Paused partway and merged into the one before it.
  await row(3).click();
  const third = await playTo(page, row(3), 3.6);
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('Shift+M');
  await expect(row(2)).toHaveValue('dos tres');
  await row(2).click();
  near(await playsFrom(page, row(2)), third);

  // A proposal paused partway, typed into, and gone back into.
  const proposal = page.getByLabel('Proposed segment at 0:08.000, text');
  await proposal.click();
  const at = await playTo(page, proposal, 8.6);
  await proposal.fill('cuatro');
  await proposal.press('Enter');
  await expect(row(3)).toHaveValue('cuatro');
  await row(3).click();
  near(await playsFrom(page, row(3)), at);
});
