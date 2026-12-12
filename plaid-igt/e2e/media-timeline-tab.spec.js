import PlaidClient, { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject, roleOf } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// Tab on the timeline steps through its boxes, segments and proposals in the
// transcript's order, the focus staying on the timeline, and leaves it past
// the last box, before the first, and after an Escape. Real keys, on a
// throwaway project: segments aa (2 to 4 s), bb (6 to 8 s) and cc (16 to
// 18 s), proposals at 10 and 13 s.

let client;
let projectId;
let documentId;

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `media timeline tab ${Date.now()}`,
    docName: 'timeline tab',
    body: 'aa bb cc',
  }));
  await client.documents.uploadMedia(
    documentId,
    new File([wavBytes(30)], 'tab.wav', { type: 'audio/wav' }),
  );
  const raw = await client.documents.get(documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const align = tl.tokenLayers.find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT);
  const segment = (begin, timeBegin) => ({
    tokenLayerId: align.id,
    text: tl.text.id,
    begin,
    end: begin + 2,
    metadata: { timeBegin, timeEnd: timeBegin + 2 },
  });
  await client.tokens.bulkCreate([segment(0, 2), segment(3, 6), segment(6, 16)]);
  const media = await fetch(`${CORE}/api/v1/documents/${documentId}/media`, {
    headers: { Authorization: `Bearer ${readToken().token}` },
  });
  const before = (await client.documents.get(documentId)).metadata || {};
  await client.documents.setMetadata(documentId, {
    ...before,
    speechDetection: {
      media: await mediaFingerprint(await media.blob()),
      method: 'builtin:silero',
      regions: [10, 11, 13, 14],
      dismissed: [],
    },
  });
});

test.afterAll(async () => {
  if (!projectId) return;
  await client.projects.delete(projectId).catch((e) => console.error('cleanup failed:', e.message));
});

test('Tab steps through the timeline boxes and leaves at either end', async ({ page }) => {
  test.setTimeout(90_000);
  await seedAuth(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(page.getByLabel('Proposed segment at 0:10.000, text')).toBeVisible({
    timeout: 20000,
  });
  const timeline = page
    .getByRole('region', { name: 'Timeline' })
    .or(page.getByLabel('Timeline', { exact: true }));
  const ribbon = page.locator('[data-selection-ribbon]');
  const spoken = page.locator('[data-timeline-spoken]');
  const onTimeline = () =>
    page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Timeline');
  const playback = () => page.evaluate(() => document.querySelector('audio, video').currentTime);
  const segmentRow = (n) =>
    page.locator('[data-segment-id]').filter({ has: page.getByLabel(`Segment ${n} text`) });
  const proposalRow = (time) =>
    page
      .locator('[data-vad-proposal-row]')
      .filter({ has: page.getByLabel(`Proposed segment at ${time}, text`) });

  // In from Fit, by Tab: the timeline is one stop.
  await page.getByRole('button', { name: 'Fit', exact: true }).focus();
  await page.keyboard.press('Tab');
  expect(await onTimeline()).toBe(true);
  await expect(ribbon).toHaveCount(0);

  // Three Tabs: aa, bb, then the proposal at 10 s, each with its ribbon, the
  // focus on the timeline and playback where it was.
  await page.keyboard.press('Tab');
  await expect(segmentRow(1)).toHaveAttribute('data-selected', '');
  await expect(ribbon).toHaveAttribute('data-selection-ribbon', 'segment');
  await expect(spoken).toHaveText('Segment 1, 0:02.000 to 0:04.000, aa');
  await page.keyboard.press('Tab');
  await expect(segmentRow(2)).toHaveAttribute('data-selected', '');
  await expect(ribbon).toHaveAttribute('data-selection-ribbon', 'segment');
  await page.keyboard.press('Tab');
  await expect(proposalRow('0:10.000')).toHaveAttribute('data-selected', '');
  await expect(ribbon).toHaveAttribute('data-selection-ribbon', 'proposal');
  await expect(spoken).toHaveText('Proposed segment, 0:10.000 to 0:11.000');
  expect(await onTimeline()).toBe(true);
  expect(await playback()).toBe(0);

  // Shift+Tab back to bb, and Enter into its row.
  await page.keyboard.press('Shift+Tab');
  await expect(segmentRow(2)).toHaveAttribute('data-selected', '');
  expect(await onTimeline()).toBe(true);
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Segment 2 text')).toBeFocused();

  // Escape lets the selection go, and the next Tab leaves.
  await timeline.focus();
  await page.keyboard.press('Escape');
  await expect(ribbon).toHaveCount(0);
  await page.keyboard.press('Tab');
  expect(await onTimeline()).toBe(false);
  await expect(ribbon).toHaveCount(0);

  // From the last box (cc, by Shift+Tab with nothing selected), Tab leaves.
  await timeline.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(segmentRow(3)).toHaveAttribute('data-selected', '');
  await page.keyboard.press('Tab');
  expect(await onTimeline()).toBe(false);
  await expect(segmentRow(3)).toHaveAttribute('data-selected', '');

  // From the first box (aa), Shift+Tab leaves backward.
  await timeline.focus();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Fit', exact: true }).focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(segmentRow(1)).toHaveAttribute('data-selected', '');
  await page.keyboard.press('Shift+Tab');
  expect(await onTimeline()).toBe(false);
  await expect(page.getByRole('button', { name: 'Fit', exact: true })).toBeFocused();

  // S splits the box Tab selected, at playback: bb at 7 s.
  {
    const t = await page.locator('[data-timeline="track"]').boundingBox();
    const s = await page.locator('[data-timeline="track"]').locator('xpath=..').boundingBox();
    const pps = t.width / 30;
    await page.mouse.click(t.x + 7 * pps, s.y + 8);
    await expect.poll(playback).toBeCloseTo(7, 1);
  }
  await timeline.focus();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Fit', exact: true }).focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(segmentRow(2)).toHaveAttribute('data-selected', '');
  await page.keyboard.press('s');
  await expect(page.getByLabel('Proposed segment at 0:07.000, text')).toBeVisible({
    timeout: 10000,
  });
  await expect(page.getByRole('button', { name: /^Segment 2 end,/ })).toHaveText('0:07.000');

  // The other keys of the ribbon's buttons, from the timeline, on boxes Tab
  // selected. M merges bb with the half split off.
  expect(await onTimeline()).toBe(true);
  await page.keyboard.press('m');
  await expect(page.getByLabel('Proposed segment at 0:07.000, text')).toHaveCount(0, {
    timeout: 10000,
  });
  await expect(page.getByRole('button', { name: /^Segment 2 end,/ })).toHaveText('0:08.000');
  // Shift+Space plays it, and again pauses.
  await page.keyboard.press('Shift+Space');
  await expect.poll(playback, { timeout: 5000 }).toBeGreaterThan(6.2);
  await page.keyboard.press('Shift+Space');
  const paused = await playback();
  await page.waitForTimeout(300);
  expect(await playback()).toBeCloseTo(paused, 2);
  // Shift+M merges the proposal at 13 s with the one before it.
  await page.keyboard.press('Tab');
  await expect(proposalRow('0:10.000')).toHaveAttribute('data-selected', '');
  await page.keyboard.press('Tab');
  await expect(proposalRow('0:13.000')).toHaveAttribute('data-selected', '');
  await page.keyboard.press('Shift+M');
  await expect(page.getByLabel('Proposed segment at 0:13.000, text')).toHaveCount(0, {
    timeout: 10000,
  });
  await expect(page.getByLabel('Proposed segment at 0:10.000, text')).toBeVisible();
  // Alt+Delete deletes cc as its row's trash does.
  await timeline.focus();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Fit', exact: true }).focus();
  await page.keyboard.press('Tab');
  // Playback rests in bb, so Shift+Tab takes bb, then Tab twice cc.
  await page.keyboard.press('Shift+Tab');
  await expect(segmentRow(2)).toHaveAttribute('data-selected', '');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(segmentRow(3)).toHaveAttribute('data-selected', '');
  await page.keyboard.press('Alt+Delete');
  await expect(page.getByLabel('Segment 3 text')).toHaveCount(0, { timeout: 10000 });
  await expect(ribbon).toHaveCount(0);
});
