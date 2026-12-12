import PlaidClient, { ROLES, cpSlice } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject, roleOf } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// Transcribing before diarization. An edge that slips a pixel or a few into a
// neighbour lands on its edge, and nobody is given a speaker. (A drag from a
// gap marks exactly what was dragged since 2026-12-12, see
// media-free-drag.spec.js.) Segments with no speaker made to overlap on purpose, by a typed
// time and by a drag from inside another segment, are saved, and each one
// without a speaker in the overlap is given a placeholder, Speaker 1, Speaker
// 2, read back from the server. A throwaway project.

let client;
let projectId;
let documentId;

const SHOTS = process.env.MEDIAFIX_OUT;

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `media overlap ${Date.now()}`,
    docName: 'overlap',
    body: '',
  }));
  await client.documents.uploadMedia(
    documentId,
    new File([wavBytes(12)], 'overlap.wav', { type: 'audio/wav' }),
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
      regions: [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5],
      dismissed: [],
    },
  });
});

const segments = async () => {
  const raw = await client.documents.get(documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = tl.tokenLayers.find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT);
  return (layer?.tokens || [])
    .map((tok) => [
      cpSlice(tl.text.body, tok.begin, tok.end),
      tok.metadata.timeBegin,
      tok.metadata.timeEnd,
      tok.metadata.speaker ?? null,
    ])
    .sort((a, b) => a[1] - b[1] || a[2] - b[2]);
};

// The timeline's scale, and the x of a time on screen.
const timelineAt = async (page) => {
  const pps = Number(
    (
      await page
        .getByText(/\d+px\/s/)
        .first()
        .textContent()
    ).match(/\d+/)[0],
  );
  const box = await page.locator('[data-timeline="track"]').boundingBox();
  const scroll = await page.evaluate(
    () => document.querySelector('[data-timeline="track"]').parentElement.scrollLeft,
  );
  return { pps, y: box.y + box.height - 6, xAt: (s) => box.x + s * pps - scroll };
};

const typeInto = async (page, time, text, n) => {
  const box = page.getByLabel(`Proposed segment at ${time}, text`);
  await box.fill(text);
  await box.press('Enter');
  await expect(page.getByLabel(`Segment ${n} text`)).toHaveValue(text, { timeout: 10000 });
};

test.describe.configure({ mode: 'serial' });

// Seven segments of half a second, "s1" at 1 s to "s7" at 7 s, half a
// second apart, none with a speaker.
const NAMES = ['s1', 's2', 's3', 's4', 's5', 's6', 's7'];

test('a slipped edge stops at the neighbour, and nobody is labelled', async ({ page }) => {
  test.setTimeout(120_000);
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(page.getByLabel('Proposed segment at 0:01.000, text')).toBeVisible({
    timeout: 20000,
  });
  for (const [i, name] of NAMES.entries()) {
    await typeInto(page, `0:0${i + 1}.000`, name, i + 1);
  }
  const { xAt, y } = await timelineAt(page);
  const drag = async (from, to) => {
    await page.mouse.move(from, y);
    await page.mouse.down();
    await page.mouse.move((from + to) / 2, y, { steps: 4 });
    await page.mouse.move(to, y, { steps: 4 });
    await page.mouse.up();
  };

  // A right edge dragged 1, 2 and 4 px past the next segment's start lands
  // on it. The grip is pressed 2 px inside the edge.
  for (const [name, end, px] of [
    ['s1', 1.5, 1],
    ['s3', 3.5, 2],
    ['s5', 5.5, 4],
  ]) {
    await drag(xAt(end) - 2, xAt(end + 0.5) - 2 + px);
    await expect.poll(segments).toContainEqual([name, end - 0.5, end + 0.5, null]);
  }
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/slip-edge.png` });

  // A new segment dragged from the middle of a gap to 2 px short of the next
  // segment, which the next test needs.
  for (const [from, to, text] of [
    [2.7, 3, 'g1'],
    [4.7, 5, 'g2'],
    [6.7, 7, 'g3'],
  ]) {
    await drag(xAt(from), xAt(to) - 2);
    // The new-segment row takes the stretch, with the caret.
    const rowText = page.getByLabel('New segment text');
    await expect(rowText).toBeFocused({ timeout: 5000 });
    await rowText.fill(text);
    await rowText.press('Enter');
    await expect
      .poll(async () => {
        const seg = (await segments()).find((one) => one[0] === text);
        return seg && seg[2] < to && seg[2] > to - 0.05 && seg[3] === null;
      })
      .toBe(true);
  }
  expect((await segments()).every((seg) => seg[3] === null)).toBe(true);
});

test('segments with no speaker overlap on purpose and are given placeholders', async ({ page }) => {
  test.setTimeout(120_000);
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(page.getByLabel('Segment 1 text')).toHaveValue('s1', { timeout: 20000 });

  // "s2"'s end, 2.500, typed to 3.500, over "g1" (about 2.7 to 3 s) and "s3"
  // (3 to 4 s). "s2" starts first and is Speaker 1, the other two Speaker 2.
  await page.getByRole('button', { name: /^Segment 2 end,/ }).click();
  const end = page.getByLabel('Segment 2 end seconds');
  await end.click();
  await end.fill('03');
  await end.press('Enter');
  await expect.poll(segments).toContainEqual(['s2', 2, 3.5, 'Speaker 1']);
  await expect
    .poll(async () => (await segments()).find((seg) => seg[0] === 'g1')[3])
    .toBe('Speaker 2');
  await expect.poll(segments).toContainEqual(['s3', 3, 4, 'Speaker 2']);
  await expect(page.getByLabel('Segment 2 speaker')).toHaveValue('Speaker 1');

  // A drag that starts inside "s6" (6 to 6.5 s) and runs on over "g3" and
  // into "s7": an overlap meant.
  const { xAt, y } = await timelineAt(page);
  await page.mouse.move(xAt(6.2), y);
  await page.mouse.down();
  await page.mouse.move(xAt(6.8), y, { steps: 5 });
  await page.mouse.move(xAt(7.3), y, { steps: 5 });
  await page.mouse.up();
  const text = page.getByLabel('New segment text');
  await expect(text).toBeFocused({ timeout: 5000 });
  await text.fill('meant');
  await text.press('Enter');
  await expect
    .poll(async () => (await segments()).find((seg) => seg[0] === 'meant')?.[3])
    .toBe('Speaker 2');
  const all = await segments();
  const speakerOf = (name) => all.find((seg) => seg[0] === name)[3];
  expect(speakerOf('s6')).toBe('Speaker 1');
  expect(speakerOf('g3')).toBe('Speaker 1');
  expect(speakerOf('s7')).toBe('Speaker 1');
  // Untouched: no overlap of theirs was made.
  expect(speakerOf('s4')).toBeNull();
  expect(speakerOf('s5')).toBeNull();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/overlap-speakers.png` });
});
