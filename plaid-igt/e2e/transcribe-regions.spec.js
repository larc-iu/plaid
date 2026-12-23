import PlaidClient, { TASKS } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// Transcription inside the proposed segments. The document keeps two
// speech-detection proposals for its recording, and a transcription service
// this spec serves accepts segments. The dialog says how many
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
    { tasks: [TASKS.TRANSCRIBE], writes: ['transcript'], accepts: ['segments'] },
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

  await page.getByRole('button', { name: 'Speech-to-text' }).click();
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

// While the server has not yet taken the run, the dialog waits with its verb
// turning: it does not say that its own run blocks it, and the banner, whose
// Stop the dialog would cover, is not up behind it.
test('Transcribe waits in its dialog for the server to take the run, then shows the banner', async ({
  page,
}) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(page.locator('[data-vad-proposal-row]')).toHaveCount(2, { timeout: 20000 });
  let release;
  const held = new Promise((r) => {
    release = r;
  });
  await page.route(/\/services\/[^/]+\/requests/, async (route) => {
    await held;
    await route.continue();
  });
  const before = seen.length;
  await page.getByRole('button', { name: 'Speech-to-text' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Transcribe', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Transcribe', exact: true })).toBeDisabled();
  await page.waitForTimeout(1000);
  await expect(dialog).toBeVisible();
  await expect(dialog).not.toContainText('One run at a time');
  await expect(page.locator('[data-run-banner]')).toHaveCount(0);

  release();
  await expect(dialog).toHaveCount(0, { timeout: 15000 });
  await expect.poll(() => seen.length, { timeout: 15000 }).toBe(before + 1);
  await expect(page.getByText('No speech found in the proposed segments.')).toBeVisible({
    timeout: 15000,
  });
  await page.unroute(/\/services\/[^/]+\/requests/);
});

// Closed while the server has not yet taken the run, the dialog leaves the
// document held for it, so the banner shows the run with its Stop, and Stop
// lets the request go and frees the document.
test('Transcribe closed while it waits shows its banner, and Stop frees the document', async ({
  page,
}) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(page.locator('[data-vad-proposal-row]')).toHaveCount(2, { timeout: 20000 });
  await page.route(/\/services\/[^/]+\/requests/, () => {});
  const before = seen.length;
  await page.getByRole('button', { name: 'Speech-to-text' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Transcribe', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Transcribe', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const banner = page.locator('[data-run-banner]');
  await expect(banner).toContainText('Transcribe');
  await expect(banner).toContainText('Editing paused.');
  await banner.getByRole('button', { name: 'Stop' }).click();
  await expect(banner).toHaveCount(0, { timeout: 5000 });
  await expect(page.getByText('Stopped. The transcript is unchanged.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Speech-to-text' })).toBeEnabled();
  expect(seen.length).toBe(before);
  await page.unroute(/\/services\/[^/]+\/requests/);
});

// A request lost on its way: the dialog says what the network did, not that
// the run goes on. The tab cannot tell a request the server never had from one
// whose answer was lost (review ASTRA F4), so the run is kept for a reload,
// and the reload, finding no such request, forgets it.
test('Transcribe says the server could not be reached when its request is lost on the way', async ({
  page,
}) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(page.locator('[data-vad-proposal-row]')).toHaveCount(2, { timeout: 20000 });
  await page.route(/\/services\/[^/]+\/requests/, (route) => route.abort('connectionreset'));
  const before = seen.length;
  await page.getByRole('button', { name: 'Speech-to-text' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Transcribe', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveText(
    'Failed to reach the server. Check your connection and try again.',
    { timeout: 20000 },
  );
  await expect(page.locator('[data-run-banner]')).toHaveCount(0);
  expect(seen.length).toBe(before);
  const kept = () =>
    page.evaluate(
      (id) =>
        Object.keys(sessionStorage)
          .concat(Object.keys(localStorage))
          .filter((k) => k.includes(id)),
      documentId,
    );
  // The run's record, and this tab's mark that it follows it.
  expect(await kept()).toHaveLength(2);
  await page.unroute(/\/services\/[^/]+\/requests/);
  await page.reload();
  await expect(page.locator('[data-vad-proposal-row]')).toHaveCount(2, { timeout: 20000 });
  await expect.poll(kept, { timeout: 15000 }).toEqual([]);
  await expect(page.locator('[data-run-banner]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Speech-to-text' })).toBeEnabled();
});

// The built-in detector has started when Detect is pressed: the model loads on
// the banner, with its clock and Stop, so a model that never comes is stopped
// there, and the proposals stay as they were.
test('speech detection loads its model on the banner, and Stop ends a model that never comes', async ({
  page,
}) => {
  await page.context().route(/silero_vad_16k.*\.onnx/, () => {});
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(page.locator('[data-vad-proposal-row]')).toHaveCount(2, { timeout: 20000 });
  await page.getByRole('button', { name: 'Speech-to-text' }).click();
  const dialog = page.getByRole('dialog', { name: 'Speech-to-text' });
  // Transcribe is ticked first. With it off, Detect speech is ticked and the
  // run is detection alone.
  await dialog.getByRole('checkbox', { name: 'Transcribe' }).uncheck();
  await expect(dialog.getByRole('checkbox', { name: 'Detect speech' })).toBeChecked();
  await dialog.getByRole('button', { name: 'Detect', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const banner = page.locator('[data-run-banner]');
  await expect(banner).toContainText('Detect speech');
  await expect(banner.getByRole('status')).toHaveText('Loading the speech model…');
  await expect(banner).toContainText('0:02', { timeout: 10000 });
  await banner.getByRole('button', { name: 'Stop' }).click();
  await expect(banner).toHaveCount(0, { timeout: 3000 });
  await expect(
    page.getByText('Stopped. The proposals on the document are unchanged.'),
  ).toBeVisible();
  await expect(page.locator('[data-vad-proposal-row]')).toHaveCount(2);
});

// A run that cannot start leaves its dialog open and says why. Here the service
// goes away between the dialog opening and Transcribe.
test('Transcribe stays open and says why when its service has gone', async ({ page }) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(page.locator('[data-vad-proposal-row]')).toHaveCount(2, { timeout: 20000 });
  await page.getByRole('button', { name: 'Speech-to-text' }).click();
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
  const before = seen.length;
  await page.waitForTimeout(500);
  expect(seen.length).toBe(before);
  await expect(page.locator('[data-run-banner]')).toHaveCount(0);
});
