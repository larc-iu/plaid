import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject } from './fixtureProject.js';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// The first play of a stretch the player has not buffered starts within a
// few round trips, also right after the tab opens. The recording's print
// (mediaFingerprint.js) reads 32 small ranges of the player's own link, and
// Chrome lets one request at a time use a URL's cache entry: the reads went
// one round trip after another, and the player's request for the stretch
// waited behind all of them (the owner, 2026-12-12: "a ~3s pause before it
// plays"). Here every request takes 400 ms more, as on a far line, and the
// play is asked for the moment the player has read the recording's header,
// while the print is being read. A throwaway project.

const LATENCY_MS = 400;

// A minute of silent 44.1 kHz stereo, 10 MB, so the player has buffered only
// the start of it when the stretch near the end is played.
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
  return buf;
};

const WAV = wav(60);
let client;
let projectId;
let documentId;

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `media first play ${Date.now()}`,
    docName: 'first play',
    body: '',
  }));
  await client.documents.uploadMedia(
    documentId,
    new File([WAV], 'first-play.wav', { type: 'audio/wav' }),
  );
  const before = (await client.documents.get(documentId)).metadata || {};
  await client.documents.setMetadata(documentId, {
    ...before,
    speechDetection: {
      media: await mediaFingerprint(new Blob([WAV])),
      method: 'builtin:silero',
      regions: [50, 54],
      dismissed: [],
    },
  });
});

test.afterAll(async () => {
  if (!projectId) return;
  await client.projects.delete(projectId).catch((e) => console.error('cleanup failed:', e.message));
});

test('the first play near the end of a recording starts within a few round trips while its print is read', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  await seedAuth(page);
  await page.addInitScript(() => localStorage.setItem('plaid_igt_play_on_focus', 'false'));
  // The app's own code loaded on a fast line, then the Media tab opened
  // again on a slow one, with a new link and nothing of the recording read.
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  const proposal = page.getByLabel('Proposed segment at 0:50.000, text');
  await expect(proposal).toBeVisible({ timeout: 20_000 });
  await page.getByRole('tab', { name: 'Analyze' }).click();
  await expect(proposal).toHaveCount(0);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: LATENCY_MS,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  // The print's reads past its first: the play is asked for while they are
  // out. Watched, not routed, since routing turns the browser's cache off.
  let printReads = 0;
  page.on('request', (r) => {
    const range = r.headers().range;
    if (r.resourceType() === 'fetch' && /^bytes=[1-9]\d*-\d+$/.test(range ?? '')) printReads += 1;
  });
  await page.getByRole('tab', { name: 'Media' }).click();
  await expect(proposal).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => printReads, { timeout: 30_000 }).toBeGreaterThan(20);
  await proposal.click();
  await page.evaluate(() => {
    const el = document.querySelector('video');
    window.__firstPlay = new Promise((resolve) => {
      let t0 = null;
      document.addEventListener(
        'keydown',
        (e) => {
          if (e.code === 'Space' && e.shiftKey && t0 === null) t0 = performance.now();
        },
        true,
      );
      el.addEventListener('playing', () => resolve(performance.now() - t0), { once: true });
    });
  });
  await proposal.press('Shift+Space');
  const ms = await page.evaluate(() => window.__firstPlay);
  // A few round trips: two on HTTP/2, as prod serves it, and up to about
  // eight on this HTTP/1.1 dev server, whose six connections the print's
  // reads share with the player. Behind the print's reads in the cache it
  // was 31 round trips, over 12 s.
  expect(ms).toBeLessThan(6000);
});
