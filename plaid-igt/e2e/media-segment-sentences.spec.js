import PlaidClient, { ROLES, cpSlice } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject, roleOf } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// A new segment's text is a sentence of its own: typed into the New segment
// row, into a speech-detection proposal, or by two people at once. A segment
// whose text is all of one sentence splits and merges that sentence with it.
// What the document keeps is read back from the server, the Analyze tab shows
// one sentence per segment, and the integrity check that runs on open finds
// nothing. A throwaway project.

let client;
let projectId;
let documentId;

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `media segment sentences ${Date.now()}`,
    docName: 'segment sentences',
    body: '',
  }));
  await client.documents.uploadMedia(
    documentId,
    new File([wavBytes(16)], 'sentences.wav', { type: 'audio/wav' }),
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
      regions: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
      dismissed: [],
    },
  });
});

// The stored document: its segments' texts in time order, its sentences'
// texts in text order, and whether every sentence is exactly one segment's
// text with the spaces after it.
const stored = async () => {
  const raw = await client.documents.get(documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const of = (role) => tl.tokenLayers.find((l) => roleOf(l) === role)?.tokens || [];
  const text = (t) => cpSlice(tl.text.body, t.begin, t.end);
  const segments = [...of(ROLES.TIME_ALIGNMENT)].sort(
    (a, b) => a.metadata.timeBegin - b.metadata.timeBegin,
  );
  const sentences = [...of(ROLES.SENTENCE)].sort((a, b) => a.begin - b.begin);
  return {
    body: tl.text.body,
    segments: segments.map(text),
    sentences: sentences.map((s) => text(s).trim()),
  };
};

const openTab = async (page, tab) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=${tab}`);
};
const noFinding = async (page) => {
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(500);
  await expect(page.getByText('Data integrity issue detected')).toHaveCount(0);
};
// The sentences the Analyze tab shows, as their words.
const analyzed = async (page) => {
  await openTab(page, 'analyze');
  await expect(page.locator('[data-sentence-id]').first()).toBeVisible({ timeout: 20000 });
  await noFinding(page);
  return page.locator('[data-sentence-id]').count();
};

test('each new segment is a sentence of its own, and split and merge take the sentence along', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  await openTab(page, 'media');
  const proposal = (time) => page.getByLabel(`Proposed segment at ${time}, text`);
  await expect(proposal('0:01.000')).toBeVisible({ timeout: 20000 });
  await noFinding(page);
  const seek = (t) =>
    page.evaluate(async (to) => {
      const el = document.querySelector('audio, video');
      el.currentTime = to;
      await new Promise((r) => setTimeout(r, 100));
    }, t);

  // A proposal typed into, on a document with no sentence yet.
  await proposal('0:03.000').fill('dos tres');
  await proposal('0:03.000').press('Enter');
  await expect.poll(async () => (await stored()).sentences).toEqual(['dos tres']);
  // One before it and one after it, the earlier one landing in front of the
  // text there is.
  await proposal('0:01.000').fill('uno');
  await proposal('0:01.000').press('Enter');
  await expect.poll(async () => (await stored()).sentences).toEqual(['uno', 'dos tres']);
  await proposal('0:05.000').fill('cuatro');
  await proposal('0:05.000').press('Enter');
  await expect.poll(async () => (await stored()).sentences).toEqual(['uno', 'dos tres', 'cuatro']);
  let s = await stored();
  expect(s.sentences).toEqual(s.segments);
  await noFinding(page);

  // Split at playback with the caret before "tres": the segment's sentence
  // splits with it. Merged back, so do the sentences.
  const second = page.getByLabel('Segment 2 text');
  await expect(second).toHaveValue('dos tres', { timeout: 10000 });
  await seek(3.5);
  await second.focus();
  await second.press('End');
  for (let i = 0; i < 4; i++) await second.press('ArrowLeft');
  await second.press('Alt+Enter');
  await expect
    .poll(async () => (await stored()).sentences)
    .toEqual(['uno', 'dos', 'tres', 'cuatro']);
  s = await stored();
  expect(s.sentences).toEqual(s.segments);
  await page.getByLabel('Segment 2 text').focus();
  await page.getByLabel('Segment 2 text').press('Alt+M');
  await expect.poll(async () => (await stored()).sentences).toEqual(['uno', 'dos tres', 'cuatro']);

  // The Analyze tab shows one sentence per segment.
  expect(await analyzed(page)).toBe(3);

  // Two people fill a proposal each at the same time.
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  try {
    const [A, B] = await Promise.all(contexts.map((c) => c.newPage()));
    await Promise.all([openTab(A, 'media'), openTab(B, 'media')]);
    const at = (p, time) => p.getByLabel(`Proposed segment at ${time}, text`);
    await expect(at(A, '0:07.000')).toBeVisible({ timeout: 20000 });
    await expect(at(B, '0:09.000')).toBeVisible({ timeout: 20000 });
    await at(A, '0:07.000').fill('cinco');
    await at(B, '0:09.000').fill('seis');
    await Promise.all([at(A, '0:07.000').press('Enter'), at(B, '0:09.000').press('Enter')]);
    await expect
      .poll(async () => (await stored()).sentences)
      .toEqual(['uno', 'dos tres', 'cuatro', 'cinco', 'seis']);
  } finally {
    await Promise.all(contexts.map((c) => c.close()));
  }

  // The New segment row, at playback after the last segment.
  await openTab(page, 'media');
  await page.reload();
  const fresh = page.getByLabel('New segment text');
  await expect(page.getByLabel('Segment 5 text')).toHaveValue('seis', { timeout: 20000 });
  await expect
    .poll(() => page.evaluate(() => document.querySelector('audio, video')?.readyState ?? 0))
    .toBeGreaterThan(0);
  await seek(13);
  // Drawn only while a new segment is being made: reached by Enter in the
  // last row.
  await page.getByLabel('Segment 5 text').press('Enter');
  await expect(fresh).toBeFocused();
  await expect(page.getByText(/to 0:13\.000 \(playback\)/)).toBeVisible();
  await fresh.fill('siete');
  await fresh.press('Enter');
  await expect
    .poll(async () => (await stored()).sentences)
    .toEqual(['uno', 'dos tres', 'cuatro', 'cinco', 'seis', 'siete']);
  s = await stored();
  expect(s.sentences).toEqual(s.segments);
  expect(await analyzed(page)).toBe(6);
  // A line per sentence on the Baseline tab, as an import gives.
  expect(s.body).toBe('uno\ndos tres\ncuatro\ncinco\nseis\nsiete');
  await openTab(page, 'baseline');
  await expect(page.locator('p.whitespace-pre-wrap').first()).toHaveText(
    /^uno\ndos tres\ncuatro\ncinco\nseis\nsiete$/,
    { timeout: 20000 },
  );
});
