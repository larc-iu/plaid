import { readFileSync } from 'node:fs';
import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, signInAdmin, CORE } from './fixtures.js';
import { mediaProject, openMedia } from './mediaFixture.js';
import { encodeMp3 } from '../src/domain/media/mp3Encode.js';
import { encodeWav } from '../src/domain/media/wavFixture.js';

// The Spectrogram and Pitch switches beside the timeline's zoom buttons. Off
// at first, kept by the browser, drawn from 100 px/s in, with the pitch line
// at the height of the sound: made-up voices at 150 Hz for six seconds and at
// 300 Hz for the next six. A recording with a speaker on each channel has a
// lane for each. A reader sees all of it. One that is too long to decode whole
// says that it has neither. And an MP3's stretch, decoded by itself, is the
// whole file's to the sample.

const READER = { email: 'media-spectrogram@x.com', password: 'media-pass-1' };
const RATE = 16000;
const voice = (hzAt, seconds = 14) =>
  Float32Array.from({ length: seconds * RATE }, (_, i) => {
    const t = i / RATE;
    const hz = hzAt(t);
    if (!hz) return 0;
    let sum = 0;
    for (let h = 1; h < 12; h += 1) sum += Math.sin(2 * Math.PI * h * hz * t) / h;
    return sum * 0.2;
  });
const steps = voice((t) => (t < 6 ? 150 : t < 12 ? 300 : 0));

let one;
let two;
let long;
test.beforeAll(async () => {
  test.setTimeout(120_000);
  one = await mediaProject({
    name: 'spectrogram',
    body: 'nasu kana',
    segments: [{ text: 'nasu', b: 1, e: 3, speaker: 'Ana' }],
    wav: encodeWav([steps], RATE),
  });
  two = await mediaProject({
    name: 'spectrogram channels',
    wav: encodeWav([steps, voice((t) => (t < 12 ? 200 : 0))], RATE),
  });
  const { metadata } = await two.client.documents.get(two.documentId);
  await two.client.documents.setMetadata(two.documentId, {
    ...metadata,
    channelSpeakers: ['Ana', 'Ben'],
  });
  // A browser's own recording, its header saying 25 minutes.
  const webm = readFileSync(
    new URL('../../plaid-core/src/test/plaid/media/formats/rec-audio.webm', import.meta.url),
  );
  const at = webm.indexOf(Buffer.from([0x44, 0x89, 0x84]));
  expect(at).toBeGreaterThan(0);
  webm.writeFloatBE(25 * 60 * 1000, at + 3);
  long = await mediaProject({
    name: 'spectrogram long',
    recording: new File([webm], 'long.webm', { type: 'audio/webm' }),
  });
  const exists = await one.client.users.get(READER.email).then(
    () => true,
    () => false,
  );
  if (!exists) await (await signInAdmin(CORE)).users.create(READER.email, READER.password, false);
  for (const { client, projectId } of [one, long]) {
    await client.projects.addReader(projectId, READER.email);
  }
});
test.afterAll(async () => {
  for (const it of [one, two, long]) if (it) await it.client.projects.delete(it.projectId);
});

const theSwitch = (page, name) => page.getByRole('button', { name, exact: true });
const zoomIs = (page, px) => expect(page.getByText(/^\d+px\/s$/)).toHaveText(`${px}px/s`);
const spectrogram = (page) => page.locator('canvas[data-spectrogram]');
const pitch = (page) => page.locator('svg[data-pitch]');
// The pitch line's Hz by the second, read off the line as it is drawn: the
// middle one of each second's heights, on the scale the lane says it has.
const hzBySecond = (lane) =>
  lane.evaluate((svg) => {
    const [low, high] = svg.dataset.pitchScale.split(' ').map(Number);
    const box = svg.viewBox.baseVal;
    const at = {};
    for (const [, x, y] of svg.lastElementChild
      .getAttribute('d')
      .matchAll(/[ML]([\d.]+) ([\d.]+)/g)) {
      const second = Math.floor(Number(x) / 1000);
      (at[second] ??= []).push(high * (low / high) ** (Number(y) / box.height));
    }
    return Object.fromEntries(
      Object.entries(at).map(([s, all]) => [s, all.sort((a, b) => a - b)[all.length >> 1]]),
    );
  });
// The share of dark pixels in a lane's spectrogram.
const inkOf = (lane) =>
  lane.evaluate((canvas) => {
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    let dark = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 60) dark += 1;
    return dark / (data.length / 4);
  });

test('the switches draw the two from 100 px/s in, at the right height, and are kept', async ({
  page,
}) => {
  await seedAuth(page);
  await openMedia(page, one.projectId, one.documentId);
  await zoomIs(page, 100);
  await expect(theSwitch(page, 'Spectrogram')).toHaveAttribute('aria-pressed', 'false');
  await expect(theSwitch(page, 'Pitch')).toHaveAttribute('aria-pressed', 'false');
  await expect(spectrogram(page)).toHaveCount(0);
  await theSwitch(page, 'Spectrogram').click();
  await expect(spectrogram(page)).toBeAttached();
  await expect.poll(() => inkOf(spectrogram(page))).toBeGreaterThan(0.05);
  await expect(pitch(page)).toHaveCount(0);
  await theSwitch(page, 'Pitch').click();
  await expect
    .poll(async () => Object.keys(await hzBySecond(pitch(page))).length)
    .toBeGreaterThanOrEqual(12);
  const hz = await hzBySecond(pitch(page));
  for (const second of [0, 1, 2, 3, 4, 5]) expect(Math.abs(hz[second] - 150)).toBeLessThan(2);
  for (const second of [6, 7, 8, 9, 10, 11]) expect(Math.abs(hz[second] - 300)).toBeLessThan(4);
  // Silent from 12 s.
  expect(hz[13]).toBeUndefined();
  await expect(page.locator('[data-pitch-marks]')).toHaveText('100200400');
  // The scale stands at the view's right edge, clear of the words of a segment
  // near the start.
  const [marks, view, words] = await Promise.all([
    page.locator('[data-pitch-marks] span').first().boundingBox(),
    page.locator('[data-timeline="track"]').locator('..').boundingBox(),
    page.locator('[data-segment-block] .font-text span').first().boundingBox(),
  ]);
  expect(Math.abs(marks.x + marks.width - (view.x + view.width))).toBeLessThan(3);
  expect(marks.x).toBeGreaterThan(words.x + words.width);

  // Further out the waveform is back, and the way in is said.
  const hint = page.getByText('Zoom in to 100px/s for pitch and spectrogram');
  await expect(hint).toHaveCount(0);
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await zoomIs(page, 50);
  await expect(hint).toBeVisible();
  await expect(spectrogram(page)).toHaveCount(0);
  await expect(pitch(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect(spectrogram(page)).toBeAttached();

  // A range for the segment's speaker moves the line within her segment alone.
  await page.getByRole('button', { name: 'Pitch range' }).click();
  await page.getByLabel('Ana, lowest pitch').fill('200');
  await page.getByLabel('Ana, lowest pitch').press('Enter');
  await page.keyboard.press('Escape');
  await expect
    .poll(async () => (await hzBySecond(pitch(page)))[2] ?? 999)
    .toBeGreaterThanOrEqual(200);
  expect(Math.abs((await hzBySecond(pitch(page)))[9] - 300)).toBeLessThan(4);

  await page.reload();
  await expect(theSwitch(page, 'Spectrogram')).toHaveAttribute('aria-pressed', 'true');
  await expect(theSwitch(page, 'Pitch')).toHaveAttribute('aria-pressed', 'true');
  await expect(pitch(page)).toHaveAttribute('data-pitch-scale', '200 500');
  await expect.poll(() => inkOf(spectrogram(page))).toBeGreaterThan(0.05);
});

test('a speaker on each channel has a lane of their own', async ({ page }) => {
  await seedAuth(page);
  await openMedia(page, two.projectId, two.documentId);
  await theSwitch(page, 'Spectrogram').click();
  await theSwitch(page, 'Pitch').click();
  await expect(pitch(page)).toHaveCount(2);
  await expect(spectrogram(page)).toHaveCount(2);
  const hzAt3 = async (lane) => (await hzBySecond(pitch(page).nth(lane)))[3] ?? 0;
  await expect.poll(() => hzAt3(0)).toBeCloseTo(150, -1);
  await expect.poll(() => hzAt3(1)).toBeCloseTo(200, -1);
});

test('a recording that has to be decoded whole says so while it is', async ({ page }) => {
  const webm = readFileSync(
    new URL('../../plaid-core/src/test/plaid/media/formats/rec-audio.webm', import.meta.url),
  );
  const short = await mediaProject({
    name: 'spectrogram whole',
    recording: new File([webm], 'short.webm', { type: 'audio/webm' }),
  });
  try {
    // The decode for the pictures held: the second one, after the waveform's.
    await page.addInitScript(() => {
      const real = OfflineAudioContext.prototype.decodeAudioData;
      window.letDecode = null;
      OfflineAudioContext.prototype.decodeAudioData = function (...args) {
        const held = window.holdDecodes && new Promise((resolve) => (window.letDecode = resolve));
        return Promise.resolve(held).then(() => real.apply(this, args));
      };
    });
    await seedAuth(page);
    await openMedia(page, short.projectId, short.documentId);
    await expect(page.locator('[data-timeline="track"] canvas')).toHaveCount(1);
    await expect(page.locator('[data-waveform]')).toHaveCount(0);
    await page.evaluate(() => (window.holdDecodes = true));
    await theSwitch(page, 'Spectrogram').click();
    const said = page.getByText('Loading pitch and spectrogram…');
    await expect(said).toBeVisible();
    await page.evaluate(() => window.letDecode());
    await expect(said).toHaveCount(0);
    await expect(spectrogram(page)).not.toHaveAttribute('data-spectrogram', '0');
  } finally {
    await short.client.projects.delete(short.projectId);
  }
});

test('a reader sees them, and is told when a recording has neither', async ({ page }) => {
  const { token } = await PlaidClient.login(CORE, READER.email, READER.password);
  await seedAuth(page, { token, userId: READER.email, isAdmin: false });
  await openMedia(page, one.projectId, one.documentId);
  await theSwitch(page, 'Pitch').click();
  await expect.poll(async () => (await hzBySecond(pitch(page)))[4] ?? 0).toBeCloseTo(150, -1);

  // His switch stays on, and the next recording says why there is no line.
  await openMedia(page, long.projectId, long.documentId);
  const said = 'Pitch and spectrogram are not available for this recording.';
  await expect(page.getByText(said, { exact: true })).toBeVisible();
  await expect(theSwitch(page, 'Pitch')).toHaveAttribute('aria-disabled', 'true');
  await expect(theSwitch(page, 'Pitch')).toHaveAttribute('aria-pressed', 'false');
  await expect(pitch(page)).toHaveCount(0);
});

test('whoever can replace the recording is told how', async ({ page }) => {
  await seedAuth(page);
  await openMedia(page, long.projectId, long.documentId);
  await expect(theSwitch(page, 'Spectrogram')).toHaveAttribute('aria-disabled', 'true');
  // The player's notice that the made-up header is wrong, which moves the
  // timeline down as it comes.
  await expect(page.getByText(/^The recording has/)).toBeVisible();
  await theSwitch(page, 'Spectrogram').hover();
  await expect(page.locator('[role="tooltip"]')).toContainText(
    'Convert it to MP3 and upload it again.',
  );
});

test("an MP3's stretch decoded by itself is the whole file's to the sample", async ({ page }) => {
  await seedAuth(page);
  await page.goto('/');
  // Encoded here, as the app's own conversion encodes.
  const files = [
    [16000, 32],
    [44100, 128],
  ].map(([rate, kbps]) => {
    let s = 1;
    const samples = Float32Array.from({ length: rate * 12 }, (_, i) => {
      s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
      const t = i / rate;
      return 0.3 * Math.sin(800 * t * (1 + t / 20)) + 0.05 * (s / 0x3fffffff - 1);
    });
    return [rate, Buffer.from(encodeMp3(samples, rate, kbps)).toString('base64')];
  });
  // Made-up stereo of variable bitrate at 24 kHz: three silences of 3 s with
  // 0.4 s of noise and a tone after each. The silence is in frames of 24 bytes,
  // and a sound's first frames borrow from two seconds of them.
  const silence = new URL('./media-fixtures/silence-vbr-12s.mp3', import.meta.url);
  files.push([24000, readFileSync(silence).toString('base64')]);
  const worst = await page.evaluate(async (encoded) => {
    const { openSoundSource } = await import('/src/domain/sound/soundSource.js');
    const out = {};
    for (const [rate, base64] of encoded) {
      const mp3 = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const source = await openSoundSource({
        blob: new Blob([mp3]),
        duration: 1e6,
        heldLimit: 2e8,
      });
      const whole = await new OfflineAudioContext(1, 1, rate).decodeAudioData(mp3.slice().buffer);
      const channels = Array.from({ length: whole.numberOfChannels }, (_, c) =>
        whole.getChannelData(c),
      );
      let most = 0;
      for (const from of [0, 0.013, 2.7, 3.3, 6.8, 7.77, 11]) {
        const cut = await source.cut(from, from + 2, null);
        if (!(cut.samples.length > 0)) throw new Error(`nothing at ${from}`);
        cut.samples.forEach((v, i) => {
          const at = cut.start + i;
          const mean = channels.reduce((sum, samples) => sum + samples[at], 0) / channels.length;
          most = Math.max(most, Math.abs(v - mean));
        });
      }
      out[rate] = most;
    }
    return out;
  }, files);
  // The mean of two channels is rounded.
  for (const most of Object.values(worst)) expect(most).toBeLessThan(1e-6);
  expect(Object.keys(worst)).toEqual(['16000', '24000', '44100']);
});
