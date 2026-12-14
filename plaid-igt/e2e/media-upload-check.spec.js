import { readFileSync } from 'node:fs';
import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject } from './fixtureProject.js';

// A recording is checked when it is chosen (MEDIAHUNT MH-2): a file the
// browser cannot open is refused before anything is stored. One whose sound
// and the length the browser reads from it disagree (soundLength.js, MH-1) is
// taken: a note under the player gives both lengths, and its waveform is
// drawn at the times of its sound. A throwaway project per test.
//
// `media-fixtures/tones-6s.mp3` is synthetic, made with ffmpeg: six seconds
// of 8 kHz mono at 16 kbit/s whose Xing header names the six seconds, a 440 Hz
// tone from 1 to 2 s and from 4 to 5 s, silence elsewhere:
//   ffmpeg -f lavfi -i "aevalsrc='if(between(t,1,2)+between(t,4,5),0.6*sin(2*PI*440*t),0)':s=8000:d=6"
//     -ac 1 -c:a libmp3lame -b:a 16k tones-6s.mp3
// Its first 4000 bytes are a copy cut off part way: Chrome reads six seconds
// from the header and decodes 1.66 s of sound.

const TONES = readFileSync(new URL('./media-fixtures/tones-6s.mp3', import.meta.url));
const CUT = TONES.subarray(0, 4000);
// Random bytes named as an MP3, which every browser says it may play.
const NOISE = Buffer.from(Array.from({ length: 50_000 }, (_, i) => (i * 2654435761) >>> 24));

let client;
let projectId;
let documentId;

test.beforeEach(async ({ page }) => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `media upload check ${Date.now()}`,
    docName: 'upload check',
    body: '',
  }));
  await seedAuth(page);
});

test.afterEach(async () => {
  if (projectId) await client.projects.delete(projectId).catch(() => {});
  projectId = null;
});

const choose = async (page, name, bytes) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name, mimeType: 'audio/mpeg', buffer: Buffer.from(bytes) });
};

test('refuses a file the browser cannot open, and stores nothing', async ({ page }) => {
  await choose(page, 'noise.mp3', NOISE);
  await expect(
    page.getByText(
      'noise.mp3 cannot be played in this browser. Convert it to MP3 or PCM WAV first.',
    ),
  ).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('Media file uploaded')).toHaveCount(0);
  expect((await client.documents.get(documentId)).mediaUrl ?? null).toBeNull();
  await expect(page.getByRole('button', { name: 'Choose media file' })).toBeVisible();
});

test('takes a whole MP3, with no note on its length', async ({ page }) => {
  await choose(page, 'tones.mp3', TONES);
  await expect(page.getByText('Media file uploaded')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('[data-timeline="track"]')).toBeVisible({ timeout: 20000 });
  expect((await client.documents.get(documentId)).mediaUrl).toBeTruthy();
  // The waveform is drawn once the decode has landed.
  await expect
    .poll(() => page.evaluate(() => document.querySelectorAll('canvas[aria-hidden="true"]').length))
    .toBeGreaterThan(0);
  await expect(page.locator('[data-length-mismatch]')).toHaveCount(0);
});

// How loud the waveform is at second `s` of the timeline, 0 to 1, read off
// its canvases.
const loudnessAt = (page, seconds) =>
  page.evaluate((seconds) => {
    const duration = document.querySelector('video')?.duration;
    let most = 0;
    for (const c of document.querySelectorAll('canvas[aria-hidden="true"]')) {
      if (!c.width) continue;
      const left = parseFloat(c.style.left) / 100;
      const width = parseFloat(c.style.width) / 100;
      const x = Math.round(((seconds / duration - left) / width) * c.width);
      if (x < 0 || x >= c.width) continue;
      const column = c.getContext('2d').getImageData(x, 0, 1, c.height).data;
      let filled = 0;
      for (let y = 0; y < c.height; y += 1) if (column[y * 4 + 3] > 20) filled += 1;
      most = Math.max(most, filled / c.height);
    }
    return most;
  }, seconds);

test('takes a copy cut off part way, gives both lengths and draws it where its sound is', async ({
  page,
}) => {
  await choose(page, 'cut.mp3', CUT);
  await expect(page.getByText('Media file uploaded')).toBeVisible({ timeout: 15000 });
  expect((await client.documents.get(documentId)).mediaUrl).toBeTruthy();
  const note = page.locator('[data-length-mismatch]');
  await expect(note).toBeVisible({ timeout: 20000 });
  await expect(note).toHaveAttribute('data-tone', 'info');
  await expect(note).toContainText('but its timeline runs to 0:06.000');
  await page.screenshot({ path: test.info().outputPath('cut-note.png') });
  await page.getByRole('button', { name: 'Fit' }).click();
  await expect.poll(() => loudnessAt(page, 1.4)).toBeGreaterThan(0.5);
  // Spread over the six seconds the header names, the tone was drawn from
  // about 3.6 s on. Drawn at its own time, the timeline past 1.66 s is flat.
  expect(await loudnessAt(page, 4.5)).toBeLessThan(0.1);
  expect(await loudnessAt(page, 2.5)).toBeLessThan(0.1);
});
