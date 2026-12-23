import { test, expect, seedAuth } from './fixtures.js';
import { mediaProject } from './mediaFixture.js';

// Ctrl+wheel over the timeline zooms about the pointer: the time under it
// before is the time under it after, to the pixel, in one step, in many, and
// back again. What is drawn stays together: the segment, the proposal, the
// waveform, the ruler and the playhead agree on where a time is. The page
// itself neither zooms nor scrolls, and nothing is written. On an ordinary
// recording, a very short one and an hour.

const made = [];
const make = async (seconds) => {
  const at = seconds / 2;
  const p = await mediaProject({
    name: `media zoom pointer ${seconds}`,
    body: 'aa',
    segments: [{ text: 'aa', b: at, e: at + 0.4 }],
    proposals: [{ b: at + 0.5, e: at + 0.9 }],
    seconds,
  });
  made.push(p);
  return p;
};

test.afterAll(async () => {
  for (const { client, projectId } of made) {
    await client.projects.delete(projectId).catch((e) => console.error('cleanup:', e.message));
  }
});

const open = async (page, { projectId, documentId }) => {
  await seedAuth(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(page.locator('[data-timeline="track"] canvas')).toHaveCount(1, { timeout: 60_000 });
};

// The timeline as it stands: the box, the track's left edge, the zoom in
// force (read off the segment, 0.4 s wide), and where each layer has the
// time it stands for.
const read = (page, seconds) =>
  page.evaluate((length) => {
    const track = document.querySelector('[data-timeline="track"]');
    const box = track.parentElement;
    const b = box.getBoundingClientRect();
    const left = track.getBoundingClientRect().left;
    const x = (el) => (el ? el.getBoundingClientRect().left - left : null);
    const canvas = track.querySelector('canvas');
    // The canvas's holder is exactly the recording's length at this zoom.
    const pps = canvas.parentElement.getBoundingClientRect().width / length;
    return {
      viewLeft: b.left + box.clientLeft,
      width: box.clientWidth,
      y: track.getBoundingClientRect().top + 50,
      left,
      pps,
      scroll: box.scrollLeft,
      scrollMax: box.scrollWidth - box.clientWidth,
      segment: x(track.querySelector('[data-segment-block]')),
      proposal: x(track.querySelector('[data-vad-proposal]')),
      playhead: x(track.querySelector('[data-playhead]')),
      canvas: x(canvas),
      canvasEnd: canvas.getBoundingClientRect().right - left,
      ruler: [...track.querySelectorAll('[data-timeline="ruler"] text')].map((el) => {
        const parts = el.textContent.split(':').map(Number);
        const svg = el.ownerSVGElement.getBoundingClientRect().left - left;
        return [parts.reduce((sum, n) => sum * 60 + n, 0), svg + Number(el.getAttribute('x')) - 4];
      }),
    };
  }, seconds);

const timeAt = (v, px) => (px - v.left) / v.pps;

const layersAgree = (v, seconds, playhead) => {
  const near = (x, time) => expect(Math.abs(x - time * v.pps)).toBeLessThan(1.01);
  if (v.segment !== null) near(v.segment, seconds / 2);
  if (v.proposal !== null) near(v.proposal, seconds / 2 + 0.5);
  near(v.playhead, playhead);
  expect(v.ruler.length).toBeGreaterThan(0);
  for (const [time, x] of v.ruler) near(x, time);
  // The waveform covers the whole of the view.
  expect(v.canvas).toBeLessThanOrEqual(v.scroll + 1);
  expect(v.canvasEnd).toBeGreaterThanOrEqual(Math.min(v.scroll + v.width, seconds * v.pps) - 1);
};

const wheel = async (page, dy, steps = 1) => {
  await page.keyboard.down('Control');
  for (let i = 0; i < steps; i++) await page.mouse.wheel(0, dy);
  await page.keyboard.up('Control');
};

for (const seconds of [62, 2, 3600]) {
  test(`${seconds} s: Ctrl+wheel keeps the time under the pointer, in and back out`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const project = await make(seconds);
    await open(page, project);

    // The very short one starts wider than the view, so its middle can hold.
    // The others start with the segment in the middle.
    const start = await read(page, seconds);
    if (seconds === 2) {
      await page.mouse.move(start.viewLeft + 100, start.y);
      await wheel(page, -100, 30);
      await expect.poll(async () => (await read(page, seconds)).pps).toBe(1000);
      await wheel(page, 100, 3);
      await expect.poll(async () => (await read(page, seconds)).pps).toBeLessThan(760);
    }
    await page.evaluate((share) => {
      const box = document.querySelector('[data-timeline="track"]').parentElement;
      box.scrollLeft = (box.scrollWidth - box.clientWidth) * share;
    }, 0.5);
    await page.waitForTimeout(200);

    // From here on, with the recording loaded.
    const writes = [];
    page.on('request', (r) => {
      if (r.method() !== 'GET' && r.url().includes('/documents/')) writes.push(r.url());
    });
    const pageY = await page.evaluate(() => window.scrollY);
    for (const share of [0, 0.5, 1]) {
      const before = await read(page, seconds);
      const px = Math.round(before.viewLeft + share * (before.width - 1));
      const time = timeAt(before, px);
      await page.mouse.move(px, before.y);

      const steps = seconds === 2 ? 3 : 10;
      for (let i = 0; i < steps; i++) {
        const was = (await read(page, seconds)).pps;
        await wheel(page, -100);
        await expect.poll(async () => (await read(page, seconds)).pps).toBeGreaterThan(was);
        const v = await read(page, seconds);
        expect(Math.abs(timeAt(v, px) - time) * v.pps).toBeLessThan(1);
        layersAgree(v, seconds, 0);
      }
      for (let i = 0; i < steps; i++) {
        const was = (await read(page, seconds)).pps;
        await wheel(page, 100);
        await expect.poll(async () => (await read(page, seconds)).pps).toBeLessThan(was);
      }
      const back = await read(page, seconds);
      expect(back.pps).toBeCloseTo(before.pps, 3);
      expect(Math.abs(back.scroll - before.scroll)).toBeLessThanOrEqual(1);
      layersAgree(back, seconds, 0);

      // Steps sent as fast as they go, more than one between two frames.
      await page.evaluate(
        async ({ x, y, each }) => {
          const track = document.querySelector('[data-timeline="track"]');
          for (let i = 0; i < each * 2; i++) {
            track.dispatchEvent(
              new WheelEvent('wheel', {
                bubbles: true,
                cancelable: true,
                ctrlKey: true,
                clientX: x,
                clientY: y,
                deltaY: i < each ? -4 : 4,
              }),
            );
            await new Promise((done) => {
              const { port1, port2 } = new MessageChannel();
              port1.onmessage = done;
              port2.postMessage(0);
            });
          }
        },
        { x: px, y: before.y, each: steps },
      );
      await page.waitForTimeout(200);
      const burst = await read(page, seconds);
      expect(Math.abs(timeAt(burst, px) - time) * burst.pps).toBeLessThan(1);
    }

    expect(await page.evaluate(() => window.scrollY)).toBe(pageY);
    expect(await page.evaluate(() => window.visualViewport.scale)).toBe(1);
    expect(writes).toEqual([]);
  });
}

test('at the start of the recording and at the ends of the zoom, nothing jumps', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const seconds = 62;
  await open(page, await make(seconds));
  const first = await read(page, seconds);
  await page.mouse.move(first.viewLeft + first.width * 0.5, first.y);
  // Out from the recording's start: the view stays at the start.
  await wheel(page, 100, 5);
  await expect.poll(async () => (await read(page, seconds)).pps).toBeLessThan(first.pps * 0.7);
  expect((await read(page, seconds)).scroll).toBe(0);
  // In as far as it goes, then more: nothing moves.
  await wheel(page, -100, 45);
  await expect.poll(async () => (await read(page, seconds)).pps).toBe(1000);
  await page.waitForTimeout(200);
  const { scroll } = await read(page, seconds);
  await wheel(page, -100, 3);
  await page.waitForTimeout(200);
  expect((await read(page, seconds)).scroll).toBe(scroll);
});

test('zooming while it plays keeps the time under the pointer, and the playhead is followed again', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const seconds = 62;
  await open(page, await make(seconds));
  await page.keyboard.press('Shift+Space');
  await expect
    .poll(() => page.evaluate(() => document.querySelector('audio, video').paused))
    .toBe(false);
  const before = await read(page, seconds);
  const px = Math.round(before.viewLeft + before.width - 40);
  const time = timeAt(before, px);
  await page.mouse.move(px, before.y);
  // Far enough in to leave the playhead behind the left edge.
  await wheel(page, -100, 12);
  await page.waitForTimeout(400);
  const v = await read(page, seconds);
  expect(v.pps).toBeGreaterThan(before.pps * 2);
  expect(v.scroll).toBeGreaterThan(v.playhead);
  expect(Math.abs(timeAt(v, px) - time) * v.pps).toBeLessThan(1);
  // A move of playback brings the playhead back into view, still playing.
  await page.evaluate(() => {
    document.querySelector('audio, video').currentTime = 40;
  });
  await expect
    .poll(async () => {
      const now = await read(page, seconds);
      return now.playhead >= now.scroll && now.playhead <= now.scroll + now.width;
    })
    .toBe(true);
});
