import { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth } from './fixtures.js';
import { roleOf } from './fixtureProject.js';
import { mediaProject } from './mediaFixture.js';

// A sentence's play button on the Analyze tab plays the stretch of the
// recording its segments cover, each segment whole, and stops at its end.
// Three sentences, "kai pele." "tuna nima." "kai pela.", and two segments:
// "pele. tuna" (2 to 3.5 s) over the edge of the first two, and "nima."
// (4 to 5 s). The second sentence plays from 2 s to 5 s, through the gap.
// The third has no segment and no button. A throwaway project.

const BODY = 'kai pele. tuna nima. kai pela.';
let client;
let projectId;
let documentId;

test.beforeAll(async () => {
  ({ client, projectId, documentId } = await mediaProject({
    name: 'analyze play sentence',
    body: BODY,
    segments: [
      { text: 'pele. tuna', b: 2, e: 3.5 },
      { text: 'nima.', b: 4, e: 5 },
    ],
    seconds: 10,
  }));
  const raw = await client.documents.get(documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const [only] = tl.tokenLayers.find((l) => roleOf(l) === ROLES.SENTENCE).tokens;
  const second = await client.tokens.split(only.id, BODY.indexOf('tuna'));
  await client.tokens.split(second.id, BODY.indexOf('kai pela'));
});

test.afterAll(async () => {
  if (!projectId) return;
  await client.projects.delete(projectId).catch((e) => console.error('cleanup failed:', e.message));
});

test('a sentence plays its segments, whole, and stops at the end', async ({ page }) => {
  test.setTimeout(60_000);
  await seedAuth(page);
  // The player's element is the page's own and in no tree: every element
  // that plays is kept, with where it was when it started playing.
  await page.addInitScript(() => {
    window.__played = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (!window.__played.includes(this)) {
        window.__played.push(this);
        this.addEventListener('playing', () => {
          this.__startedAt = this.currentTime;
        });
      }
      return play.call(this);
    };
  });
  const linkAsks = [];
  page.on('request', (r) => {
    if (/\/media\/link$/.test(new URL(r.url()).pathname)) linkAsks.push(r.url());
  });
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
  const sentences = page.locator('.igt-sentence');
  await expect(sentences).toHaveCount(3, { timeout: 20_000 });
  const play = (n) => sentences.nth(n - 1).locator('.igt-play');
  await expect(play(1)).toHaveAttribute('aria-label', 'Play sentence');
  await expect(play(2)).toHaveAttribute('aria-label', 'Play sentence');
  await expect(play(3)).toHaveCount(0);
  // Nothing of the recording is read until a press.
  expect(linkAsks).toHaveLength(0);

  await play(2).click();
  await expect(play(2)).toHaveAttribute('aria-label', 'Stop');
  await expect
    .poll(() => page.evaluate(() => window.__played[0]?.__startedAt ?? null), { timeout: 15_000 })
    .not.toBeNull();
  const startedAt = await page.evaluate(() => window.__played[0].__startedAt);
  expect(startedAt).toBeGreaterThanOrEqual(2);
  expect(startedAt).toBeLessThan(2.3);
  // It plays on through the gap at 3.5 to 4 s and stops at 5 s.
  await expect(play(2)).toHaveAttribute('aria-label', 'Play sentence', { timeout: 10_000 });
  const end = await page.evaluate(() => ({
    paused: window.__played[0].paused,
    at: window.__played[0].currentTime,
  }));
  expect(end).toEqual({ paused: true, at: 5 });
  expect(linkAsks).toHaveLength(1);

  // Pressed again while it plays, it stops there.
  await play(1).click();
  await expect(play(1)).toHaveAttribute('aria-label', 'Stop');
  await expect
    .poll(() => page.evaluate(() => window.__played[0].currentTime), { timeout: 10_000 })
    .toBeGreaterThan(2.1);
  await play(1).click();
  await expect(play(1)).toHaveAttribute('aria-label', 'Play sentence');
  const stopped = await page.evaluate(() => ({
    paused: window.__played[0].paused,
    at: window.__played[0].currentTime,
  }));
  expect(stopped.paused).toBe(true);
  expect(stopped.at).toBeLessThan(3.5);
  expect(await page.evaluate(() => window.__played.length)).toBe(1);
});
