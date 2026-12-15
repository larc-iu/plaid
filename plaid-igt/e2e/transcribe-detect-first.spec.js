import PlaidClient, { TASKS } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// Speech detection as Transcribe's first step. A transcription service this
// spec serves declares `regions` and `detectSpeechFirst`, so the
// Speech-to-text dialog offers Detect speech beside Transcribe. The document
// keeps two proposals, so the box starts off, and they are what the service is sent, with no
// detection. Turned on, a detection service served here proposes two other
// stretches in their place,
// and one Run detects, then sends the service those. The transcriber writes
// nothing and says it heard no speech, so the proposals stay. A throwaway
// project, deleted afterwards.

const stamp = Date.now().toString(36);
const TRANSCRIBER = {
  serviceId: `e2e-detect-first-asr-${stamp}`,
  serviceName: 'Detect-first probe',
  description: 'Records what a transcription request carries.',
};
const DETECTOR = {
  serviceId: `e2e-detect-first-vad-${stamp}`,
  serviceName: 'Scripted detector',
  description: 'Proposes two stretches.',
};

let client;
let projectId;
let documentId;
const registrations = [];
let print;
// Proposals kept on the document, as the page keeps them.
const keepProposals = async (regions) => {
  const before = (await client.documents.get(documentId)).metadata || {};
  await client.documents.setMetadata(documentId, {
    ...before,
    speechDetection: { media: print, method: 'builtin:silero', regions, dismissed: [] },
  });
};
const heard = [];
const asked = [];

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `transcribe detect first ${Date.now()}`,
    docName: 'detect first',
    body: 'uno',
  }));
  await client.documents.uploadMedia(
    documentId,
    new File([wavBytes(8)], 'detect-first.wav', { type: 'audio/wav' }),
  );
  // The proposals name the recording by its print, read from the bytes the
  // server keeps, as the page reads them.
  const media = await fetch(`${CORE}/api/v1/documents/${documentId}/media`, {
    headers: { Authorization: `Bearer ${readToken().token}` },
  });
  expect(media.ok).toBe(true);
  print = await mediaFingerprint(await media.blob());
  await keepProposals([0.5, 1.5, 3.0, 3.5]);
  registrations.push(
    client.messages.serve(
      projectId,
      DETECTOR,
      async (data, helper) => {
        asked.push(data);
        helper.complete({
          segments: [
            { timeBegin: 1, timeEnd: 2.5 },
            { timeBegin: 4, timeEnd: 6 },
          ],
        });
      },
      { tasks: [TASKS.DETECT_SPEECH] },
    ),
    client.messages.serve(
      projectId,
      TRANSCRIBER,
      async (data, helper) => {
        heard.push(data);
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
      { tasks: [TASKS.TRANSCRIBE], regions: true, detectSpeechFirst: true },
    ),
  );
  await expect
    .poll(
      async () =>
        (await client.messages.discoverServices(projectId)).filter((s) => s.online).length,
      { timeout: 15000 },
    )
    .toBe(2);
});

test.afterAll(async () => {
  for (const r of registrations) r.stop();
  for (const { serviceId } of [TRANSCRIBER, DETECTOR]) {
    await expect
      .poll(
        () =>
          client.messages.releaseService(projectId, serviceId).then(
            () => 'released',
            (e) => (e.status === 409 ? 'connected' : 'none held'),
          ),
        { timeout: 15000 },
      )
      .not.toBe('connected');
  }
  if (projectId) await client.projects.delete(projectId).catch(() => {});
});

test('with proposals on the document the box starts off, and Transcribe sends them and runs no detection', async ({
  page,
}) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(page.locator('[data-vad-proposal-row]')).toHaveCount(2, { timeout: 20000 });
  const before = { heard: heard.length, asked: asked.length };
  await page.getByRole('button', { name: 'Speech-to-text' }).click();
  const dialog = page.getByRole('dialog', { name: 'Speech-to-text' });
  await expect(dialog.getByRole('checkbox', { name: 'Detect speech' })).not.toBeChecked();
  await expect(dialog).toContainText('Text is written into the 2 proposed segments.');
  await dialog.getByRole('button', { name: 'Transcribe', exact: true }).click();
  await expect.poll(() => heard.length, { timeout: 15000 }).toBe(before.heard + 1);
  expect(asked.length).toBe(before.asked);
  expect(heard.at(-1).regions).toEqual([
    { timeBegin: 0.5, timeEnd: 1.5 },
    { timeBegin: 3, timeEnd: 3.5 },
  ]);
  await expect(page.getByText('No speech found in the proposed segments.')).toBeVisible({
    timeout: 15000,
  });
});

test('Transcribe with the box on detects speech first, then fills what detection proposed', async ({
  page,
}) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  // One opener on the player row, where there were two.
  await expect(page.locator('[data-vad-proposal-row]')).toHaveCount(2, { timeout: 20000 });
  await expect(page.getByRole('button', { name: 'Detect speech' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Speech-to-text' }).click();
  const dialog = page.getByRole('dialog', { name: 'Speech-to-text' });
  await expect(dialog).toContainText(TRANSCRIBER.serviceName);
  const first = dialog.getByRole('checkbox', { name: 'Detect speech' });
  await expect(first).not.toBeChecked();
  await first.check();
  await expect(dialog).toContainText(
    'Speech detection runs again and replaces the 2 proposed segments.',
  );
  // Detection's own method, on its line: the scripted detector.
  await dialog.getByRole('group', { name: 'Detect speech' }).getByRole('combobox').click();
  await page.getByRole('option', { name: DETECTOR.serviceName }).click();
  await dialog.getByRole('button', { name: 'Transcribe', exact: true }).click();
  await expect(dialog).toHaveCount(0, { timeout: 15000 });

  await expect.poll(() => heard.length, { timeout: 15000 }).toBe(2);
  expect(asked).toHaveLength(1);
  expect(heard[1].regions).toEqual([
    { timeBegin: 1, timeEnd: 2.5 },
    { timeBegin: 4, timeEnd: 6 },
  ]);
  await expect(page.getByText('No speech found in the proposed segments.')).toBeVisible({
    timeout: 15000,
  });
  // Nothing was written, so detection's proposals are on the transcript.
  await expect(page.locator('[data-vad-proposal-row]')).toHaveCount(2);
  await expect(page.locator('[data-run-banner]')).toHaveCount(0);
});

// Turned on over a segment, detection proposes nothing over it, so the
// service is sent only the stretch between segments.
test('with the box turned on over a segment, Transcribe sends only the stretches between segments', async ({
  page,
}) => {
  await keepProposals([1, 2.5, 4, 6]);
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  const first = page.getByLabel('Proposed segment at 0:01.000, text');
  await expect(first).toBeVisible({ timeout: 20000 });
  await first.fill('hola');
  await first.press('Enter');
  await expect(page.getByLabel('Segment 1 text')).toHaveValue('hola', { timeout: 10000 });
  await expect(page.locator('[data-vad-proposal-row]')).toHaveCount(1);

  const before = { heard: heard.length, asked: asked.length };
  await page.getByRole('button', { name: 'Speech-to-text' }).click();
  const dialog = page.getByRole('dialog', { name: 'Speech-to-text' });
  const box = dialog.getByRole('checkbox', { name: 'Detect speech' });
  await expect(box).not.toBeChecked();
  await box.check();
  await expect(dialog).toContainText(
    'Speech detection runs again and replaces the proposed segment.',
  );
  await expect(dialog).toContainText(
    'Only the stretches between segments are transcribed, and the segments are left as they are.',
  );
  await dialog.getByRole('group', { name: 'Detect speech' }).getByRole('combobox').click();
  await page.getByRole('option', { name: DETECTOR.serviceName }).click();
  await dialog.getByRole('button', { name: 'Transcribe', exact: true }).click();
  await expect(dialog).toHaveCount(0, { timeout: 15000 });

  await expect.poll(() => heard.length, { timeout: 15000 }).toBe(before.heard + 1);
  expect(asked.length).toBe(before.asked + 1);
  // The detector proposed 1-2.5 s and 4-6 s, and the segment holds 1-2.5 s.
  expect(heard.at(-1).regions).toEqual([{ timeBegin: 4, timeEnd: 6 }]);
  await expect(page.getByLabel('Segment 1 text')).toHaveValue('hola');
});
