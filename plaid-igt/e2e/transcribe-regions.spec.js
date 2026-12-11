import PlaidClient, { TASKS } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// Transcription inside the proposed segments. The document keeps two
// speech-detection proposals for its recording, and a transcription service
// this spec serves declares `regions: true`. The dialog says how many
// proposals get text, and the request carries them with their times. The
// service writes nothing and reports that it heard no speech, so the notice
// names the proposals. A throwaway project, deleted afterwards.

const SERVICE = {
  serviceId: `e2e-transcribe-regions-${Date.now().toString(36)}`,
  serviceName: 'Regions probe',
  description: 'Records what a transcription request carries.',
};

let client;
let projectId;
let documentId;
let registration;
const seen = [];

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `transcribe regions ${Date.now()}`,
    docName: 'regions',
    body: 'uno',
  }));
  await client.documents.uploadMedia(
    documentId,
    new File([wavBytes(6)], 'regions.wav', { type: 'audio/wav' }),
  );
  // The proposals name the recording by its print, read from the bytes the
  // server keeps, as the page reads them.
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
      regions: [1.0, 2.0, 3.0, 4.5],
      dismissed: [],
    },
  });

  registration = client.messages.serve(
    projectId,
    SERVICE,
    async (data, helper) => {
      seen.push(data);
      helper.complete({
        documentId,
        status: 'success',
        reason: 'no-speech',
        segmentsTranscribed: 0,
        segmentsAdded: 0,
        segmentsSkipped: 0,
        segmentsEmpty: 2,
      });
    },
    { tasks: [TASKS.TRANSCRIBE], regions: true },
  );
  await expect
    .poll(
      async () =>
        (await client.messages.discoverServices(projectId)).some(
          (s) => s.serviceId === SERVICE.serviceId && s.online,
        ),
      { timeout: 15000 },
    )
    .toBe(true);
});

test.afterAll(async () => {
  registration?.stop();
  // Refused (409) until the channel has closed.
  await expect
    .poll(
      () =>
        client.messages.releaseService(projectId, SERVICE.serviceId).then(
          () => 'released',
          (e) => (e.status === 409 ? 'connected' : 'none held'),
        ),
      { timeout: 15000 },
    )
    .not.toBe('connected');
  if (projectId) await client.projects.delete(projectId).catch(() => {});
});

test('Transcribe sends the proposed segments to a service that takes them, and says so', async ({
  page,
}) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(page.locator('[data-vad-proposal-row]')).toHaveCount(2, { timeout: 20000 });

  await page.getByRole('button', { name: 'Transcribe' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Text is written into the 2 proposed segments.');
  await expect(dialog).toContainText(SERVICE.serviceName);
  await dialog.getByRole('button', { name: 'Transcribe', exact: true }).click();
  // The service has taken the request: the dialog closes.
  await expect(dialog).toHaveCount(0);

  await expect.poll(() => seen.length, { timeout: 15000 }).toBe(1);
  expect(seen[0].regions).toEqual([
    { timeBegin: 1, timeEnd: 2 },
    { timeBegin: 3, timeEnd: 4.5 },
  ]);
  expect(seen[0].documentId).toBe(documentId);
  await expect(page.getByText('No speech found in the proposed segments.')).toBeVisible({
    timeout: 15000,
  });
  // Nothing was written, so the proposals are still there.
  await expect(page.locator('[data-vad-proposal-row]')).toHaveCount(2);
});

// A run that cannot start leaves its dialog open and says why. Here the service
// goes away between the dialog opening and Transcribe.
test('Transcribe stays open and says why when its service has gone', async ({ page }) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(page.locator('[data-vad-proposal-row]')).toHaveCount(2, { timeout: 20000 });
  await page.getByRole('button', { name: 'Transcribe' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(SERVICE.serviceName);

  registration.stop();
  await expect
    .poll(
      async () =>
        (await client.messages.discoverServices(projectId)).some(
          (s) => s.serviceId === SERVICE.serviceId && s.online,
        ),
      { timeout: 15000 },
    )
    .toBe(false);
  await dialog.getByRole('button', { name: 'Transcribe', exact: true }).click();

  await expect(dialog.getByRole('alert')).toHaveText(
    `${SERVICE.serviceName} is not running on this project.`,
    { timeout: 15000 },
  );
  await expect(dialog).toBeVisible();
  expect(seen).toHaveLength(1);
  await expect(page.locator('[data-run-banner]')).toHaveCount(0);
});
