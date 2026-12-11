import PlaidClient, { ROLES, cpSlice } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject, roleOf } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// Split and merge on the Media tab with speech detection's proposals: a
// segment of one word splits in time and its other half is proposed, a
// proposal splits in two and two proposals merge in one, and a segment
// merged with the proposal after it takes the proposal's time. What the
// document keeps is read back from the server and after a reload. A
// throwaway project.

let client;
let projectId;
let documentId;

const SHOTS = process.env.MEDIAFIX_OUT;

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `media split merge ${Date.now()}`,
    docName: 'split merge',
    body: '',
  }));
  await client.documents.uploadMedia(
    documentId,
    new File([wavBytes(12)], 'split.wav', { type: 'audio/wav' }),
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
      regions: [1, 3, 4, 6, 8, 10],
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
    ])
    .sort((a, b) => a[1] - b[1]);
};
// The kept proposals as [begin, end] pairs. The one a typed proposal became
// stays in the list, hidden under its segment, as it always has. One a
// segment is stretched over by a merge goes.
const keptRegions = async () => {
  const flat = (await client.documents.get(documentId)).metadata?.speechDetection?.regions ?? [];
  const pairs = [];
  for (let i = 0; i < flat.length; i += 2) pairs.push([flat[i], flat[i + 1]]);
  return pairs;
};

test('split and merge with proposals, kept on the document', async ({ page }) => {
  test.setTimeout(120_000);
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  const proposal = (time) => page.getByLabel(`Proposed segment at ${time}, text`);
  await expect(proposal('0:01.000')).toBeVisible({ timeout: 20000 });
  const seek = (t) =>
    page.evaluate(async (to) => {
      const el = document.querySelector('audio, video');
      el.currentTime = to;
      await new Promise((r) => setTimeout(r, 100));
    }, t);
  const proposalTimes = () =>
    page
      .locator('[data-vad-proposal-row]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-vad-proposal-row')));

  // A proposal typed into is a segment of one word. Split at 2 s with the
  // caret at its end, it keeps the word and 1 to 2 s, and 2 to 3 s is
  // proposed.
  await proposal('0:01.000').fill('uno');
  await proposal('0:01.000').press('Enter');
  const first = page.getByLabel('Segment 1 text');
  await expect(first).toHaveValue('uno', { timeout: 10000 });
  await expect.poll(segments).toEqual([['uno', 1, 3]]);
  await seek(2);
  await first.focus();
  await first.press('End');
  await first.press('Alt+Enter');
  await expect.poll(segments).toEqual([['uno', 1, 2]]);
  await expect(proposal('0:02.000')).toBeVisible();

  // A proposal splits in two at playback, and the two merge back.
  await seek(5);
  await proposal('0:04.000').focus();
  await proposal('0:04.000').press('Alt+Enter');
  await expect(proposal('0:05.000')).toBeVisible();
  await expect.poll(proposalTimes).toHaveLength(4);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/split-proposal.png` });
  await expect.poll(keptRegions).toEqual([
    [1, 3],
    [2, 3],
    [4, 5],
    [5, 6],
    [8, 10],
  ]);
  await proposal('0:04.000').press('Alt+M');
  await expect(proposal('0:05.000')).toHaveCount(0);
  await expect.poll(keptRegions).toEqual([
    [1, 3],
    [2, 3],
    [4, 6],
    [8, 10],
  ]);

  // The segment merged with the proposal after it takes its time, in one
  // write, and the proposal is no longer kept.
  await first.focus();
  await first.press('Alt+M');
  await expect.poll(segments).toEqual([['uno', 1, 3]]);
  await expect(proposal('0:02.000')).toHaveCount(0);
  await expect.poll(keptRegions).toEqual([
    [1, 3],
    [4, 6],
    [8, 10],
  ]);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/merged-segment.png` });

  // REV S1: split at the end and merge, again and again, keeps one copy of
  // the half at most. Each cycle stored another copy of it.
  for (const round of [1, 2, 3]) {
    await seek(2);
    await first.focus();
    await first.press('End');
    await first.press('Alt+Enter');
    await expect.poll(segments, `split ${round}`).toEqual([['uno', 1, 2]]);
    await expect.poll(keptRegions, `split ${round}`).toEqual([
      [1, 3],
      [2, 3],
      [4, 6],
      [8, 10],
    ]);
    await first.focus();
    await first.press('Alt+M');
    await expect.poll(segments, `merge ${round}`).toEqual([['uno', 1, 3]]);
    await expect.poll(keptRegions, `merge ${round}`).toEqual([
      [1, 3],
      [4, 6],
      [8, 10],
    ]);
  }
  await expect(page.locator('[data-vad-proposal-row]')).toHaveCount(2);

  // All of it after a reload.
  await page.reload();
  await expect(proposal('0:04.000')).toBeVisible({ timeout: 20000 });
  await expect(page.getByLabel('Segment 1 text')).toHaveValue('uno');
  expect(await proposalTimes()).toHaveLength(2);
});

// Two speakers' turns, one proposal each: neither a merge of the proposals
// nor a merge of Ana's segment with Ben's proposal takes Ben's turn.
test("refuses to merge across speakers, and keeps the other speaker's turn", async ({ page }) => {
  test.setTimeout(120_000);
  const { projectId: project, documentId: doc } = await createScratchProject({
    name: `media merge speakers ${Date.now()}`,
    docName: 'speakers',
    body: '',
  });
  await client.documents.uploadMedia(
    doc,
    new File([wavBytes(8)], 'two.wav', { type: 'audio/wav' }),
  );
  const media = await fetch(`${CORE}/api/v1/documents/${doc}/media`, {
    headers: { Authorization: `Bearer ${readToken().token}` },
  });
  const before = (await client.documents.get(doc)).metadata || {};
  await client.documents.setMetadata(doc, {
    ...before,
    speechDetection: {
      media: await mediaFingerprint(await media.blob()),
      method: 'builtin:silero',
      regions: [1, 3, 4, 6],
      speakers: ['Ana', 'Ben'],
      dismissed: [],
    },
  });
  const regions = async () =>
    (await client.documents.get(doc)).metadata?.speechDetection?.regions ?? null;

  await seedAuth(page);
  await page.goto(`/#/projects/${project}/documents/${doc}?tab=media`);
  const ana = page.getByLabel('Proposed segment at 0:01.000, text');
  await expect(ana).toBeVisible({ timeout: 20000 });
  await ana.focus();
  await ana.press('Alt+M');
  await expect(page.getByText('The two segments have different speakers.')).toBeVisible();
  expect(await regions()).toEqual([1, 3, 4, 6]);

  // Ana's proposal typed into is her segment, and it does not take Ben's
  // proposal either.
  await ana.fill('hola');
  await ana.press('Enter');
  const row = page.getByLabel('Segment 1 text');
  await expect(row).toHaveValue('hola', { timeout: 10000 });
  await row.focus();
  await row.press('Alt+M');
  await expect(page.getByText('The two segments have different speakers.').first()).toBeVisible();
  await expect(page.getByLabel('Proposed segment at 0:04.000, text')).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/merge-speakers-refused.png` });
  await expect(page.getByRole('button', { name: /^Segment 1 end,/ })).toHaveText(/^0:03\./);
});
