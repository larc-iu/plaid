import PlaidClient, { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject, roleOf } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// The selected block's controls stand over it, in a ribbon in a band of its
// own above the ruler with a stem down to the block, not in the timeline's
// header (the owner, 2026-12-12: "it's not really clear that this applies to
// the selected segment"). The ribbon follows the block through edge drags and
// scrolls, stays inside the view, is gone with the block out of view, and
// leaves the ruler, both edges and the neighbours to the pointer. The wheel
// over its band is the timeline's. Its buttons are for the pointer, and each
// names its key: S, M, Escape and the rest act as before. Tab passes over the
// timeline as one stop. A 40 s recording, two segments typed into
// proposals, a 0.2 s proposal and one near the end, on a throwaway project.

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

  // A click on segment 1 (1 to 4 s), which moves playback to 2.5 s: the
  // ribbon stands over the ruler centred on the playhead, with a stem down to
  // the block's top edge there, with Play, Split, Merge and the trash, and
  // the only Split.
  const stem = page.locator('[data-selection-stem]');
  await clickAt(2.5);
  await rowSelected('Segment 1 text');
  await expect(ribbon).toHaveAttribute('data-selection-ribbon', 'segment');
  await expect.poll(shown).toBe(true);
  {
    const { t, s, x } = await view();
    const r = await ribbon.boundingBox();
    expect(Math.abs(r.x + r.width / 2 - x(2.5))).toBeLessThan(3);
    expect(r.y + r.height).toBeLessThanOrEqual(s.y);
    const st = await stem.boundingBox();
    expect(Math.abs(st.x - x(2.5))).toBeLessThan(3);
    expect(Math.abs(st.y + st.height - t.y)).toBeLessThan(3);
  }
  for (const name of ['Play selection', 'Split', 'Merge', 'Delete segment']) {
    await expect(ribbon.getByRole('button', { name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: 'Split', exact: true })).toHaveCount(1);

  // Its buttons are no Tab stops, and each names its key.
  for (const [name, key] of [
    ['Play selection', 'Shift+Space'],
    ['Split', 'S'],
    ['Merge', 'M'],
    ['Delete segment', 'Alt+Delete'],
  ]) {
    const b = ribbon.getByRole('button', { name, exact: true });
    await expect(b).toHaveAttribute('tabindex', '-1');
    await expect(b).toHaveAttribute('aria-keyshortcuts', key);
  }
  // The timeline is one Tab stop: Tab from it goes on to what comes next,
  // with a block selected too, and steps through no blocks.
  {
    const scroller = page.locator('[aria-label="Timeline"][tabindex="0"]');
    await scroller.focus();
    await expect(scroller).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(scroller).not.toBeFocused();
    expect(
      await page.evaluate(() => !!document.activeElement?.closest?.('[data-selection-ribbon]')),
    ).toBe(false);
  }
  await page.locator('body').click({ position: { x: 2, y: 2 } });
  await clickAt(2.5);

  // The ruler is whole under the ribbon: a click on it over the selected
  // block, under where Split is, moves playback there and splits nothing.
  // The band beside the ribbon takes no click at all.
  const playback = () => page.evaluate(() => document.querySelector('audio, video').currentTime);
  {
    const split = await ribbon.getByRole('button', { name: 'Split', exact: true }).boundingBox();
    const { s, t, pps } = await view();
    const at = split.x + split.width / 2;
    await page.mouse.click(at, s.y + 8);
    await expect.poll(playback).toBeCloseTo((at - t.x) / pps, 1);
    await page.waitForTimeout(300);
    await expect(page.getByLabel(/^Proposed segment at 0:0[1-3]/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Segment 1 end,/ })).toHaveText('0:04.000');
    const before = await playback();
    await page.mouse.click(t.x + 20 * pps, s.y - 8);
    await page.waitForTimeout(300);
    expect(await playback()).toBe(before);
    await rowSelected('Segment 1 text');
  }

  // Both edges of the selected block take the pointer, under the ribbon's
  // band, and the ribbon stays on the playhead (where the ruler was
  // clicked), still in the block.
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
  await expect
    .poll(async () => {
      const r = await ribbon.boundingBox();
      return Math.abs(r.x + r.width / 2 - (await page.locator('[data-playhead]').boundingBox()).x);
    })
    .toBeLessThan(3);

  // A click on the neighbour (5 to 8 s) selects it, and the ribbon moves to
  // it, onto the playhead the click put at 6 s.
  await clickAt(6);
  await rowSelected('Segment 2 text');
  {
    const { x } = await view();
    await expect
      .poll(async () => {
        const r = await ribbon.boundingBox();
        return Math.abs(r.x + r.width / 2 - x(6));
      })
      .toBeLessThan(3);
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
  // Its last button is the proposal row's ×: it discards the proposal, and
  // the ribbon goes with it.
  {
    const discard = ribbon.getByRole('button', { name: 'Discard proposed segment', exact: true });
    await expect(discard).toHaveAttribute('aria-keyshortcuts', 'Alt+Delete');
    await discard.click();
    await expect(page.getByLabel('Proposed segment at 0:37.000, text')).toHaveCount(0, {
      timeout: 10000,
    });
    await expect(ribbon).toHaveCount(0);
  }

  // A stretch dragged out in a gap has Play only.
  {
    const { x } = await view();
    await drag(x(12.4), x(13.6), await mid());
  }
  await expect(ribbon).toHaveAttribute('data-selection-ribbon', 'stretch');
  await expect(ribbon.getByRole('button')).toHaveCount(1);
  await expect(ribbon.getByRole('button', { name: 'Play selection' })).toBeVisible();

  // The wheel over the band is the timeline's: Ctrl+wheel zooms about the
  // time under the pointer, a bare wheel then pans, and the page stays put.
  {
    const { s, t, pps } = await view();
    const px = s.x + s.width * 0.6;
    const py = s.y - 12;
    const timeAt = (tt, p) => (px - tt.x) / p;
    const was = timeAt(t, pps);
    const pageY = await page.evaluate(() => window.scrollY);
    await page.mouse.move(px, py);
    await page.keyboard.down('Control');
    for (let i = 0; i < 8; i++) {
      await page.mouse.wheel(0, -100);
      await page.waitForTimeout(50);
    }
    await page.keyboard.up('Control');
    await expect.poll(async () => (await view()).pps).toBeGreaterThan(pps * 1.5);
    {
      const v = await view();
      expect(Math.abs(timeAt(v.t, v.pps) - was)).toBeLessThan(0.5);
    }
    const left = await scroller.evaluate((el) => el.scrollLeft);
    await page.mouse.move(px, py);
    await page.mouse.wheel(0, 200);
    await expect.poll(() => scroller.evaluate((el) => el.scrollLeft)).toBeGreaterThan(left + 50);
    expect(await page.evaluate(() => window.scrollY)).toBe(pageY);
    expect(await page.evaluate(() => window.visualViewport.scale)).toBe(1);
  }
});

// A block in a lower lane: the stem comes down through the ruler and the
// upper lane to its top edge.
test('the stem reaches a block in the lower lane', async ({ page }) => {
  test.setTimeout(60_000);
  const { projectId: pid, documentId: did } = await createScratchProject({
    name: `media ribbon stem ${Date.now()}`,
    docName: 'ribbon stem',
    body: 'aa bb',
  });
  try {
    await client.documents.uploadMedia(
      did,
      new File([wavBytes(20)], 'stem.wav', { type: 'audio/wav' }),
    );
    const raw = await client.documents.get(did, true);
    const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
    const align = tl.tokenLayers.find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT);
    await client.tokens.bulkCreate([
      {
        tokenLayerId: align.id,
        text: tl.text.id,
        begin: 0,
        end: 2,
        metadata: { timeBegin: 2, timeEnd: 10, speaker: 'A' },
      },
      {
        tokenLayerId: align.id,
        text: tl.text.id,
        begin: 3,
        end: 5,
        metadata: { timeBegin: 5, timeEnd: 8, speaker: 'B' },
      },
    ]);
    await seedAuth(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/#/projects/${pid}/documents/${did}?tab=media`);
    const track = page.locator('[data-timeline="track"]');
    await expect(track).toBeVisible({ timeout: 20000 });
    await page.getByLabel('Segment 2 text').click();
    const ribbon = page.locator('[data-selection-ribbon="segment"]');
    await expect
      .poll(() => ribbon.evaluate((el) => getComputedStyle(el).visibility).catch(() => null))
      .toBe('visible');
    const t = await track.boundingBox();
    const x = (sec) => t.x + (sec * t.width) / 20;
    const st = await page.locator('[data-selection-stem]').boundingBox();
    expect(Math.abs(st.x - x(5))).toBeLessThan(3);
    // Down to the lower lane's top, the track's middle.
    expect(Math.abs(st.y + st.height - (t.y + t.height / 2))).toBeLessThan(3);
    const r = await ribbon.boundingBox();
    expect(Math.abs(st.y - (r.y + r.height))).toBeLessThan(3);
  } finally {
    await client.projects.delete(pid).catch((e) => console.error('cleanup failed:', e.message));
  }
});

// The ribbon's trash is the row's: a plain segment goes at once, with its
// text, and one whose text has annotations asks first, at its row.
test("the ribbon's trash deletes as the row's does", async ({ page }) => {
  test.setTimeout(60_000);
  const { projectId: pid, documentId: did } = await createScratchProject({
    name: `media ribbon trash ${Date.now()}`,
    docName: 'ribbon trash',
    body: 'aa bb cc',
  });
  try {
    await client.documents.uploadMedia(
      did,
      new File([wavBytes(12)], 'trash.wav', { type: 'audio/wav' }),
    );
    const raw = await client.documents.get(did, true);
    const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
    const of = (role) => tl.tokenLayers.find((l) => roleOf(l) === role);
    const segment = (begin, timeBegin) => ({
      tokenLayerId: of(ROLES.TIME_ALIGNMENT).id,
      text: tl.text.id,
      begin,
      end: begin + 2,
      metadata: { timeBegin, timeEnd: timeBegin + 2 },
    });
    await client.tokens.bulkCreate([segment(0, 1), segment(3, 4), segment(6, 7)]);
    // A note on the word in the second segment, made a word if it is not one.
    const W = of(ROLES.WORD);
    if (!W.tokens?.some((w) => w.begin === 3)) {
      await client.tokens.bulkCreate([{ tokenLayerId: W.id, text: tl.text.id, begin: 3, end: 5 }]);
    }
    const words = (await client.documents.get(did, true)).textLayers
      .find((l) => roleOf(l) === ROLES.BASELINE)
      .tokenLayers.find((l) => roleOf(l) === ROLES.WORD).tokens;
    const notes = await client.spanLayers.create(W.id, 'Notes');
    await client.spans.create(notes.id, [words.find((w) => w.begin === 3).id], 'n');

    await seedAuth(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/#/projects/${pid}/documents/${did}?tab=media`);
    const track = page.locator('[data-timeline="track"]');
    await expect(track).toBeVisible({ timeout: 20000 });
    await expect(page.getByLabel('Segment 3 text')).toBeVisible({ timeout: 20000 });
    const ribbon = page.locator('[data-selection-ribbon]');
    const clickAt = async (sec) => {
      const t = await track.boundingBox();
      await page.mouse.click(t.x + (sec * t.width) / 12, t.y + 60);
    };
    const trash = ribbon.getByRole('button', { name: 'Delete segment', exact: true });

    // Plain: gone at once, with its text, and the ribbon with it.
    await clickAt(2);
    await expect(trash).toBeVisible();
    await expect(trash).toHaveAttribute('aria-keyshortcuts', 'Alt+Delete');
    await trash.click();
    await expect(page.getByLabel('Segment 3 text')).toHaveCount(0, { timeout: 10000 });
    await expect(page.getByLabel('Segment 1 text')).toHaveValue('bb');
    await expect(ribbon).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // Annotated: the row's question first, and nothing goes until it is answered.
    await clickAt(5);
    await trash.click();
    const ask = page.getByRole('dialog');
    await expect(ask).toContainText(/annotation/);
    await expect(page.getByLabel('Segment 2 text')).toBeVisible();
    await ask.getByRole('button', { name: 'Delete text' }).click();
    await expect(page.getByLabel('Segment 2 text')).toHaveCount(0, { timeout: 10000 });
    await expect(page.getByLabel('Segment 1 text')).toHaveValue('cc');
    await expect(ribbon).toHaveCount(0);
  } finally {
    await client.projects.delete(pid).catch((e) => console.error('cleanup failed:', e.message));
  }
});

// With the playhead in the selected block the ribbon is centred on it, where
// Split acts, and its stem is the needle carried up. It takes the playhead at
// a seek and a pause, never while playing, so its buttons hold still.
test('the ribbon stands over the playhead in its block, and holds still while playing', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const { projectId: pid, documentId: did } = await createScratchProject({
    name: `media ribbon playhead ${Date.now()}`,
    docName: 'ribbon playhead',
    body: 'aa',
  });
  try {
    await client.documents.uploadMedia(
      did,
      new File([wavBytes(60)], 'playhead.wav', { type: 'audio/wav' }),
    );
    const raw = await client.documents.get(did, true);
    const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
    await client.tokens.bulkCreate([
      {
        tokenLayerId: tl.tokenLayers.find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT).id,
        text: tl.text.id,
        begin: 0,
        end: 2,
        metadata: { timeBegin: 2, timeEnd: 8 },
      },
    ]);
    await seedAuth(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/#/projects/${pid}/documents/${did}?tab=media`);
    const track = page.locator('[data-timeline="track"]');
    await expect(page.getByLabel('Segment 1 text')).toBeVisible({ timeout: 20000 });
    const ribbon = page.locator('[data-selection-ribbon="segment"]');
    const stem = page.locator('[data-selection-stem]');
    const needle = page.locator('[data-playhead]');
    const x = async (sec) => {
      const t = await track.boundingBox();
      return t.x + (sec * t.width) / 60;
    };
    const playback = () => page.evaluate(() => document.querySelector('audio, video').currentTime);
    const centre = async () => {
      const r = await ribbon.boundingBox();
      return r.x + r.width / 2;
    };
    const needleX = async () => (await needle.boundingBox()).x;
    const ruler = async (sec) => {
      const s = await track.locator('xpath=..').boundingBox();
      await page.mouse.click(await x(sec), s.y + 8);
      await expect.poll(playback).toBeCloseTo(sec, 1);
    };

    // The recording ready to play first: before, a click selects without
    // moving playback.
    await page.waitForFunction(() => document.querySelector('audio, video')?.readyState >= 3);
    // Selected by a click at 3 s, which moves playback there: centred on it,
    // the stem on the needle.
    await page.mouse.click(await x(3), (await track.boundingBox()).y + 60);
    await expect(ribbon).toBeVisible();
    await expect.poll(async () => Math.abs((await centre()) - (await needleX()))).toBeLessThan(3);
    await expect
      .poll(async () => Math.abs((await stem.boundingBox()).x - (await needleX())))
      .toBeLessThan(1);
    // Playback out of the block: back to its left end.
    await ruler(10);
    await expect
      .poll(async () => Math.abs((await ribbon.boundingBox()).x - (await x(2))))
      .toBeLessThan(3);
    // Into it again.
    await ruler(5);
    await expect.poll(async () => Math.abs((await centre()) - (await needleX()))).toBeLessThan(3);

    // Played: the ribbon holds still while the playhead moves on.
    const before = (await ribbon.boundingBox()).x;
    await page.keyboard.press('Space');
    await expect.poll(playback, { timeout: 5000 }).toBeGreaterThan(6);
    expect(Math.abs((await ribbon.boundingBox()).x - before)).toBeLessThan(1);
    // Paused: on the playhead again.
    await page.keyboard.press('Space');
    await expect.poll(async () => Math.abs((await centre()) - (await needleX()))).toBeLessThan(3);
    expect(Math.abs((await ribbon.boundingBox()).x - before)).toBeGreaterThan(20);
  } finally {
    await client.projects.delete(pid).catch((e) => console.error('cleanup failed:', e.message));
  }
});

// The ribbon's trash with the segment's row scrolled out of the transcript:
// the row is brought into view first, so its question opens on screen, and
// a key meant for playback answers nothing. A plain segment out of view is
// brought into view and deleted the same way.
test("the ribbon's trash brings a row out of view into view before it asks", async ({ page }) => {
  test.setTimeout(90_000);
  const words = Array.from({ length: 60 }, (_, i) => `w${i + 1}`);
  const { projectId: pid, documentId: did } = await createScratchProject({
    name: `media ribbon trash far ${Date.now()}`,
    docName: 'ribbon trash far',
    body: words.join(' '),
  });
  try {
    await client.documents.uploadMedia(
      did,
      new File([wavBytes(70)], 'far.wav', { type: 'audio/wav' }),
    );
    const raw = await client.documents.get(did, true);
    const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
    const of = (role) => tl.tokenLayers.find((l) => roleOf(l) === role);
    let at = 0;
    const segments = words.map((w, i) => {
      const op = {
        tokenLayerId: of(ROLES.TIME_ALIGNMENT).id,
        text: tl.text.id,
        begin: at,
        end: at + w.length,
        metadata: { timeBegin: i + 1, timeEnd: i + 1.8 },
      };
      at += w.length + 1;
      return op;
    });
    await client.tokens.bulkCreate(segments);
    // A note on the word of segment 50.
    const W = of(ROLES.WORD);
    const s50 = segments[49];
    if (!W.tokens?.some((w) => w.begin === s50.begin)) {
      await client.tokens.bulkCreate([
        { tokenLayerId: W.id, text: tl.text.id, begin: s50.begin, end: s50.end },
      ]);
    }
    const word = (await client.documents.get(did, true)).textLayers
      .find((l) => roleOf(l) === ROLES.BASELINE)
      .tokenLayers.find((l) => roleOf(l) === ROLES.WORD)
      .tokens.find((w) => w.begin === s50.begin);
    const notes = await client.spanLayers.create(W.id, 'Notes');
    await client.spans.create(notes.id, [word.id], 'n');

    await seedAuth(page);
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.goto(`/#/projects/${pid}/documents/${did}?tab=media`);
    await expect(page.getByLabel('Segment 60 text')).toBeAttached({ timeout: 20000 });
    await page.waitForFunction(() => document.querySelector('audio, video')?.readyState >= 3);
    const rows = page.locator('[data-segment-id]');
    const ribbon = page.locator('[data-selection-ribbon="segment"]');
    const trash = ribbon.getByRole('button', { name: 'Delete segment', exact: true });
    const toTop = () =>
      rows.first().evaluate((el) => {
        let p = el.parentElement;
        while (
          p &&
          !(p.scrollHeight > p.clientHeight + 5 && getComputedStyle(p).overflowY !== 'visible')
        )
          p = p.parentElement;
        p.scrollTop = 0;
      });
    const inViewport = async (loc) => {
      const b = await loc.boundingBox();
      return !!b && b.y >= 0 && b.y + b.height <= page.viewportSize().height;
    };

    // Segment 50 selected from its row, the rows scrolled back to the top.
    await page.getByLabel('Segment 50 text').click();
    await page.mouse.click(5, 5);
    // By hand, until it holds: the row's own reveal on entry settles over a
    // few frames.
    await expect
      .poll(async () => {
        await toTop();
        await page.waitForTimeout(100);
        return inViewport(page.getByLabel('Segment 50 text'));
      })
      .toBe(false);
    await expect(trash).toBeVisible();
    await trash.click();
    const ask = page.getByRole('dialog');
    await expect(ask).toContainText(/annotation/);
    await expect.poll(() => inViewport(ask)).toBe(true);
    await expect.poll(() => inViewport(page.getByLabel('Segment 50 text'))).toBe(true);
    // Space, meant for playback, answers nothing.
    await page.keyboard.press('Space');
    await page.waitForTimeout(800);
    await expect(rows).toHaveCount(60);
    await expect(ask).toBeVisible();
    await page.keyboard.press('Space');
    await ask.getByRole('button', { name: 'Delete text' }).click();
    await expect(rows).toHaveCount(59, { timeout: 10000 });
    await expect(page.getByLabel('Segment 50 text')).toHaveValue('w51');

    // A plain segment out of view: brought into view and deleted.
    await page.getByLabel('Segment 40 text').click();
    await page.mouse.click(5, 5);
    await expect
      .poll(async () => {
        await toTop();
        await page.waitForTimeout(100);
        return inViewport(page.getByLabel('Segment 40 text'));
      })
      .toBe(false);
    await trash.click();
    await expect(rows).toHaveCount(58, { timeout: 10000 });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(() => inViewport(page.getByLabel('Segment 40 text'))).toBe(true);
    await expect(page.getByLabel('Segment 40 text')).toHaveValue('w41');
  } finally {
    await client.projects.delete(pid).catch((e) => console.error('cleanup failed:', e.message));
  }
});
