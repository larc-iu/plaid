import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// Speech-detection proposals kept on the document show as soon as the
// transcript does, while the recording's print (mediaFingerprint.js, read by
// range from the recording) is still on its way. On a slow line that read
// waited seconds behind the player's own. The print then checks them: they
// stay when they were kept for this recording, and go when they were kept for
// another of the same length. Here every read of the recording by script is
// held until the test lets it go. A throwaway project.

const WAV = wavBytes(90); // 1.4 MB, so the print is read by range
let projectId;
let documentId;
let print;
let client;

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `media proposals early ${Date.now()}`,
    docName: 'proposals early',
    body: '',
  }));
  await client.documents.uploadMedia(
    documentId,
    new File([WAV], 'early.wav', { type: 'audio/wav' }),
  );
  print = await mediaFingerprint(new Blob([WAV]));
});

const keep = async (media) => {
  const before = (await client.documents.get(documentId)).metadata || {};
  await client.documents.setMetadata(documentId, {
    ...before,
    speechDetection: {
      media,
      method: 'builtin:silero',
      regions: [1, 3, 4, 6, 8, 10],
      dismissed: [],
    },
  });
};

// Holds the script's reads of the recording (the print's), not the player's
// and not core's envelope. `release()` lets them and any later ones through.
const holdReads = async (page) => {
  const held = [];
  let open = false;
  await page.route(/\/documents\/[^/]+\/media\?/, (route) => {
    if (open || route.request().resourceType() !== 'fetch') return route.continue();
    held.push(route);
    return undefined;
  });
  return {
    held,
    release: async () => {
      open = true;
      for (const route of held.splice(0)) await route.continue();
    },
  };
};

const proposals = (page) => page.locator('[data-vad-proposal-row]');

test('kept proposals show before the recording is read, and stay once its print agrees', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await keep(print);
  await seedAuth(page);
  const reads = await holdReads(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(proposals(page)).toHaveCount(3, { timeout: 20_000 });
  // The print's reads have gone out and none has been answered.
  await expect.poll(() => reads.held.length, { timeout: 20_000 }).toBeGreaterThan(0);
  await expect(proposals(page)).toHaveCount(3);
  await reads.release();
  await page.waitForTimeout(2000);
  await expect(proposals(page)).toHaveCount(3);
});

test('kept proposals of another recording of the same length go once the print is read, and stay on the document', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const other = `${WAV.length}:0123456789abcdef`;
  await keep(other);
  await seedAuth(page);
  const reads = await holdReads(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(proposals(page)).toHaveCount(3, { timeout: 20_000 });
  await expect.poll(() => reads.held.length, { timeout: 20_000 }).toBeGreaterThan(0);
  await reads.release();
  await expect(proposals(page)).toHaveCount(0, { timeout: 10_000 });
  await page.waitForTimeout(2000);
  expect((await client.documents.get(documentId)).metadata.speechDetection.media).toBe(other);
});
