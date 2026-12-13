import { test, expect, seedAuth } from './fixtures.js';
import { mediaProject } from './mediaFixture.js';

// A recording of tens of MB plays at once after a seek, and a segment played
// again from its start after it ended plays at once (the owner, 2026-12-13:
// "when it gets to the end and i space+shift again to repeat, the play button
// on the segment switches to pause as if it's playing, but nothing happens
// for 2-3s", and "that pause also happens if i just seek somewhere and hit
// play"). Streamed by range, a seek to a stretch the player has not read
// waits a round trip or more for it. The whole file is read behind the player
// and played from once it is here (PLAY_FROM_FILE_LIMIT). Here every request
// takes 800 ms more, as on a far line. A throwaway project.

const LATENCY_MS = 800;
const BOUND_MS = 500;
// About four minutes of 44.1 kHz stereo, 40 MB, as the owner's recordings
// are. Low noise, so no part of it is all zeros.
const SECONDS = 230;
const wav = (seconds) => {
  const rate = 44100;
  const channels = 2;
  const dataSize = seconds * rate * channels * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  let s = 1;
  for (let i = 44; i < buf.length; i += 2) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    buf.writeInt16LE(((s >> 16) % 600) - 300, i);
  }
  return buf;
};

let ctx;
test.beforeAll(async () => {
  ctx = await mediaProject({
    name: 'media play from file',
    body: 'uno dos',
    segments: [
      { text: 'uno', b: 100, e: 103 },
      { text: 'dos', b: 150, e: 152 },
    ],
    wav: wav(SECONDS),
  });
});

test.afterAll(async () => {
  await ctx?.client.projects.delete(ctx.projectId).catch(() => {});
});

// From the call to the sound moving, in ms, when the element said `playing`,
// and when the row's button first said Pause (`label`: whether to wait for
// it), measured in the page.
const armed = (page, from, label) =>
  page.evaluate(
    ({ from, label }) => {
      const el = document.querySelector('video');
      const t0 = performance.now();
      window.__heard = new Promise((resolve) => {
        let pauseShown = null;
        let playing = null;
        let moving = null;
        el.addEventListener('playing', () => (playing ??= performance.now() - t0), { once: true });
        const poll = () => {
          const now = performance.now() - t0;
          if (pauseShown === null && document.querySelector('[aria-label="Pause segment"]')) {
            pauseShown = now;
          }
          if (moving === null && !el.paused && el.currentTime > from + 0.02) moving = now;
          if ((moving !== null && (!label || pauseShown !== null)) || now > 20_000) {
            resolve({ moving: moving ?? Infinity, pauseShown, playing });
          } else requestAnimationFrame(poll);
        };
        requestAnimationFrame(poll);
      });
    },
    { from, label },
  );

test('a seek then play, and a segment played again after its end, play at once on a far line', async ({
  page,
  context,
}) => {
  test.setTimeout(240_000);
  await seedAuth(page);
  await page.addInitScript(() => localStorage.setItem('plaid_igt_play_on_focus', 'false'));
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: LATENCY_MS,
    downloadThroughput: (100 * 1e6) / 8,
    uploadThroughput: -1,
  });
  await page.goto(`/#/projects/${ctx.projectId}/documents/${ctx.documentId}?tab=media`);
  const row = page.getByLabel('Segment 1 text');
  await expect(row).toBeVisible({ timeout: 30_000 });
  // The whole file arrives behind the player, which then plays it. Waited
  // for, not asserted here: without it the timings below are what fails.
  const fromFile = () =>
    page.evaluate(() => document.querySelector('video')?.currentSrc.startsWith('blob:'));
  await expect
    .poll(fromFile, { timeout: 60_000 })
    .toBe(true)
    .catch(() => {});
  await page.waitForFunction(() => document.querySelector('video').readyState >= 1);

  // A segment, then the same segment again once it has ended.
  await row.click();
  for (const time of ['first', 'again']) {
    await armed(page, 100, true);
    await row.press('Shift+Space');
    const { moving, pauseShown, playing } = await page.evaluate(() => window.__heard);
    test
      .info()
      .annotations.push({ type: `segment ${time}`, description: `${Math.round(moving)} ms` });
    console.log(`segment ${time}: ${Math.round(moving)} ms, Pause at ${Math.round(pauseShown)} ms`);
    expect(moving).toBeLessThan(BOUND_MS);
    // The button says Pause once the sound plays, not when it is asked for.
    expect(pauseShown).not.toBeNull();
    expect(pauseShown).toBeGreaterThanOrEqual(playing);
    await page.waitForFunction(() => document.querySelector('video').paused, null, {
      timeout: 10_000,
    });
    await expect(page.getByLabel('Pause segment')).toHaveCount(0);
  }

  // A seek to a stretch nobody has played, then Space outside a text box.
  await page.locator('[data-media-player]').click({ position: { x: 2, y: 2 } });
  for (const at of [40, 200]) {
    await page.evaluate((at) => {
      document.activeElement?.blur();
      document.querySelector('video').currentTime = at;
    }, at);
    await armed(page, at, false);
    await page.keyboard.press('Space');
    const { moving } = await page.evaluate(() => window.__heard);
    test
      .info()
      .annotations.push({ type: `seek to ${at}`, description: `${Math.round(moving)} ms` });
    console.log(`seek to ${at}: ${Math.round(moving)} ms`);
    expect(moving).toBeLessThan(BOUND_MS);
    await page.keyboard.press('Space');
    await page.waitForFunction(() => document.querySelector('video').paused);
  }
  expect(await fromFile()).toBe(true);
});
