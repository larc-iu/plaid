import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject } from './fixtureProject.js';

// A PCM WAV's waveform comes from the envelope core computed at upload
// (GET /documents/:id/media/envelope), sent gzipped and drawn as it arrives,
// so on a slow line the stretch on screen is drawn within seconds, long
// before the recording could have come down, and the recording is not read
// whole for it: it is read whole once, to play from (PLAY_FROM_FILE_LIMIT),
// and the print is read by range. Without the envelope (here, a 404) the tab
// draws the very same picture from that one read. A throwaway project.

const SECONDS = 600;
const RATE = 16000;

// Ten minutes of 16 kHz mono with seeded noise that swells and fades, so the
// bars vary and a wrong one shows.
const noisyWav = () => {
  const frames = SECONDS * RATE;
  const buf = Buffer.alloc(44 + 2 * frames);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + 2 * frames, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(RATE, 24);
  buf.writeUInt32LE(RATE * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(2 * frames, 40);
  let seed = 7;
  for (let f = 0; f < frames; f += 1) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    const loud = 0.05 + 0.6 * Math.abs(Math.sin(f / 9973));
    buf.writeInt16LE(Math.round((seed / 4294967296 - 0.5) * 2 * loud * 32767), 44 + 2 * f);
  }
  return buf;
};

let projectId;
let documentId;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `media envelope ${Date.now()}`,
    docName: 'envelope',
    body: 'uno dos tres',
  }));
  await client.documents.uploadMedia(
    documentId,
    new File([noisyWav()], 'long.wav', { type: 'audio/wav' }),
  );
  const raw = await client.documents.get(documentId, false);
  const version = new URL(raw.mediaUrl, CORE).searchParams.get('v');
  const res = await fetch(`${CORE}/api/v1/documents/${documentId}/media/envelope?v=${version}`, {
    headers: { Authorization: `Bearer ${readToken().token}`, 'Accept-Encoding': 'gzip' },
  });
  expect(res.status).toBe(200);
  expect(res.headers.get('content-encoding')).toBe('gzip');
  // A header and 1000 float32s a second.
  expect((await res.arrayBuffer()).byteLength).toBe(32 + 4 * SECONDS * 1000);
});

const waveform = (page) =>
  page.locator('[data-timeline="track"] canvas:not([data-waveform-partial])').first();

// Every canvas of the drawn waveform, as pixels.
const pictures = (page) =>
  page.evaluate(() =>
    [
      ...document.querySelectorAll('[data-timeline="track"] canvas:not([data-waveform-partial])'),
    ].map((c) => c.toDataURL()),
  );

test('the waveform comes from the envelope on a slow line, before the recording could have come down', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const reads = [];
  page.on('request', (r) => {
    const url = r.url();
    if (/\/media(\/envelope)?\?/.test(url)) {
      reads.push({ url, type: r.resourceType(), range: r.headers().range ?? null });
    }
  });
  await seedAuth(page);
  // The app loaded first on a fast line: the dev server's hundreds of modules
  // are not what is measured.
  await page.goto(`/#/projects/${projectId}`);
  await page.waitForLoadState('networkidle');
  // 4 Mbit/s: the envelope (2.4 MB, about 1.3 MB gzipped) in a few seconds,
  // its first block at once, the recording (19 MB) in nearly 40.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 40,
    downloadThroughput: (4 * 1e6) / 8,
    uploadThroughput: (4 * 1e6) / 8,
  });
  const started = Date.now();
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  // The start is drawn while the rest of the envelope arrives.
  await expect(
    page.locator('[data-timeline="track"] canvas[data-waveform-partial]').first(),
  ).toBeVisible({
    timeout: 15_000,
  });
  const firstMs = Date.now() - started;
  await expect(waveform(page)).toBeVisible({ timeout: 30_000 });
  const tookMs = Date.now() - started;
  expect(tookMs).toBeLessThan(30_000);
  await expect(page.locator('[data-timeline="track"] [data-waveform]')).toHaveCount(0);
  // Long enough for a whole-file read to have started, were there one.
  await page.waitForTimeout(3000);
  const envelopeReads = reads.filter((r) => r.url.includes('/media/envelope?'));
  expect(envelopeReads).toHaveLength(1);
  expect(envelopeReads[0].url).toMatch(/[?&]v=/);
  // The reads of the recording by script are the print's, by range, and one
  // whole read, to play from, which at 4 Mbit/s takes nearly 40 s and which
  // the waveform did not wait for. The element's own reads are media requests.
  const scriptReads = reads.filter(
    (r) => !r.url.includes('/media/envelope?') && r.type === 'fetch',
  );
  expect(scriptReads.filter((r) => !r.range)).toHaveLength(1);
  console.log(
    `first stretch after ${firstMs} ms, waveform after ${tookMs} ms at 4 Mbit/s, ${reads.length} media requests`,
  );
});

test('without the envelope the tab reads the recording and draws the same picture', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const shot = async (blockEnvelope) => {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await context.newPage();
    if (blockEnvelope) {
      await page.route(/\/media\/envelope\?/, (route) =>
        route.fulfill({
          status: 404,
          contentType: 'application/json',
          body: '{"error":"No waveform envelope for this recording"}',
        }),
      );
    }
    let wholeReads = 0;
    page.on('request', (r) => {
      if (/\/media\?/.test(r.url()) && r.resourceType() === 'fetch' && !r.headers().range) {
        wholeReads += 1;
      }
    });
    await seedAuth(page);
    await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
    await expect(waveform(page)).toBeVisible({ timeout: 90_000 });
    await expect(page.locator('[data-timeline="track"] [data-waveform]')).toHaveCount(0, {
      timeout: 90_000,
    });
    await page.waitForTimeout(500);
    const picture = await pictures(page);
    await context.close();
    return { picture, wholeReads };
  };
  const fromFile = await shot(true);
  const fromEnvelope = await shot(false);
  // One whole read either way: the one to play from, which the waveform drawn
  // from the file shares.
  expect(fromFile.wholeReads).toBe(1);
  expect(fromEnvelope.wholeReads).toBe(1);
  expect(fromEnvelope.picture.length).toBeGreaterThan(0);
  expect(fromEnvelope.picture).toEqual(fromFile.picture);
});
