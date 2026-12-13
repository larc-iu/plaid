import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject } from './fixtureProject.js';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// Entering a row while paused reads the start of its stretch ahead
// (readAhead.js), so a play pressed a moment later starts from bytes in hand
// rather than one round trip later (the owner, 2026-12-12: "look for
// opportunities to proactively fetch media"). Playback does not move on
// entry. Here every request takes 400 ms more, as on a far line, and the
// stretch is one the player has not read. The whole file, read behind the
// player and played from once it is here (PLAY_FROM_FILE_LIMIT), lands first
// on a local line, and in a worker that the page's throttling does not slow:
// then the player holds all of it and asks the network for nothing at all.
// The read ahead is for the time before it lands, and for a longer
// recording. A throwaway project.

const LATENCY_MS = 400;

// A minute of silent 44.1 kHz stereo, 10 MB: the player holds only its
// first seconds when the stretch at 50 s is entered.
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
    name: `media read ahead ${Date.now()}`,
    docName: 'read ahead',
    body: '',
  }));
  await client.documents.uploadMedia(
    documentId,
    new File([WAV], 'read-ahead.wav', { type: 'audio/wav' }),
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

test('a play pressed a moment after entering a row starts from bytes read ahead, and entering moves no playback', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  await seedAuth(page);
  await page.addInitScript(() => localStorage.setItem('plaid_igt_play_on_focus', 'false'));
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  const proposal = page.getByLabel('Proposed segment at 0:50.000, text');
  await expect(proposal).toBeVisible({ timeout: 20_000 });
  await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 1, null, {
    timeout: 20_000,
  });
  // The page's own reads (the print, the envelope) done, then a far line.
  await page.waitForTimeout(2000);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: LATENCY_MS,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  const player = () =>
    page.evaluate(() => {
      const el = document.querySelector('video');
      const held = [];
      for (let i = 0; i < el.buffered.length; i++)
        held.push([el.buffered.start(i), el.buffered.end(i)]);
      return {
        at: el.currentTime,
        paused: el.paused,
        held,
        fromFile: el.currentSrc.startsWith('blob:'),
      };
    });
  const before = await player();
  if (!before.fromFile) expect(before.held.some(([s, e]) => s <= 50 && e >= 51)).toBe(false);
  await proposal.click();
  await page.waitForTimeout(2500);
  expect(await player()).toMatchObject({ at: before.at, paused: true });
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
  // What the player asks for between the key and `playing`: watched, not
  // routed, since routing turns the browser's cache off.
  const asked = [];
  const onRequest = (r) => {
    if (r.resourceType() !== 'media' || !r.url().startsWith('http')) return;
    const from = /^bytes=(\d+)-/.exec(r.headers().range ?? '')?.[1];
    if (from != null) asked.push(Number(from));
  };
  page.on('request', onRequest);
  await proposal.press('Shift+Space');
  const ms = await page.evaluate(() => window.__firstPlay);
  page.off('request', onRequest);
  test.info().annotations.push({ type: 'to playing', description: `${Math.round(ms)} ms` });
  // The stretch's first second was in hand: nothing before its end was asked
  // for again. The player may ask for what follows. Without the read ahead it
  // asked from the stretch's start, and played one round trip of 400 ms later.
  const firstSecondEnd = 44 + 51 * 44100 * 2 * 2;
  expect(asked.filter((from) => from < firstSecondEnd)).toEqual([]);
});
