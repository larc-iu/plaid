import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { openWizard, chooseFiles, toTable } from './elanWizard.js';

// A recording sent with an ELAN import over a slow connection: the bar moves
// with its bytes, the size sent is said under it, and Stop ends the upload.
// Two documents, each with a recording of 4 MB. The project is deleted
// afterwards.

const MB = 1024 * 1024;
const eaf = (name) =>
  Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"><MEDIA_DESCRIPTOR MEDIA_URL="file:///x/${name}.wav" MIME_TYPE="audio/x-wav"/></HEADER>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>hola amigos</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`);

let client;
let projectId;

test.beforeEach(async ({ page }) => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId } = await createScratchProject({
    name: `recording upload ${Date.now()}`,
    docName: 'other',
    body: '',
  }));
  await seedAuth(page);
});

test.afterEach(async () => {
  if (projectId) await client.projects.delete(projectId).catch(() => {});
  projectId = null;
});

test('the bar moves while a recording is sent, the bytes are said, and Stop ends the upload', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openWizard(page, projectId);
  const wav = wavBytes((4 * MB) / 16000);
  await chooseFiles(page, [
    { name: 'one.eaf', mimeType: 'text/xml', buffer: eaf('one') },
    { name: 'two.eaf', mimeType: 'text/xml', buffer: eaf('two') },
    { name: 'one.wav', mimeType: 'audio/wav', buffer: wav },
    { name: 'two.wav', mimeType: 'audio/wav', buffer: wav },
  ]);
  await toTable(page, ['tx'], {});
  // 400 kB a second: 4 MB takes about ten.
  const network = await page.context().newCDPSession(page);
  await network.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: 400 * 1024,
  });
  await page.getByRole('button', { name: 'Import 2 documents', exact: true }).click();

  const status = page.getByRole('main');
  await expect(status.getByText(/^\d+(\.\d+)? [kM]B of 4(\.\d+)? MB$/)).toBeVisible({
    timeout: 30_000,
  });
  const bar = status.getByRole('progressbar');
  const at = async () => Number(await bar.getAttribute('aria-valuenow'));
  const seen = await at();
  await expect.poll(at, { timeout: 15_000 }).toBeGreaterThan(seen);
  await expect(status.getByText(/^\d+:\d\d$/)).toBeVisible();

  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  // Neither recording was sent whole: the documents stay without them. The
  // toast and the page say the same number.
  await expect(page.getByText('2 recordings not added.')).toHaveCount(2, { timeout: 10_000 });
  await expect(bar).toHaveCount(0);
  await network.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  const docs = (await client.projects.listDocuments(projectId)).filter((d) => d.name !== 'other');
  expect(docs.map((d) => d.name).sort()).toEqual(['one', 'two']);
  for (const d of docs) {
    expect((await client.documents.get(d.id)).mediaUrl ?? null).toBeNull();
  }
  if (process.env.NK_SHOT) await page.screenshot({ path: process.env.NK_SHOT });
});
