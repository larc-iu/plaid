import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PlaidClient, { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE, signInAdmin } from './fixtures.js';
import { createScratchProject, roleOf } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { agentPython } from './assistantService.js';

// Transcribe run a second time, by the bundled Whisper service with Whisper
// replaced at its one seam (fakeWhisperService.py): the model hears what the
// spec writes to a file, so the second run hears other text. The machine
// segments nobody touched are replaced, a row a person rewrote stays, the
// run is one entry in History and restoring to the entry before it gives
// back the document as it was. Overwrite then replaces the person's row too.
// A second person who rewrites a row while a run replaces it is told the
// edit was not saved, and the run's row and the second person's own row
// stand. A throwaway project, deleted afterwards.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SERVICE_ID = 'asr:whisper-asr';

let admin;
let projectId;
let documentId;
let service;
let dir;

const hear = (segments, delay = 0) =>
  fs.writeFileSync(path.join(dir, 'heard.json'), JSON.stringify({ segments, delay }));

const FIRST = [
  { text: ' uno dos', start: 0.0, end: 1.5 },
  { text: ' tres', start: 1.5, end: 3.0 },
  { text: ' cuatro cinco', start: 3.0, end: 4.5 },
];
const SECOND = [
  { text: ' one two', start: 0.0, end: 1.5 },
  { text: ' three', start: 1.5, end: 3.0 },
  { text: ' four five', start: 3.0, end: 4.5 },
];

// The document as the server has it: the body, the sentences and the
// segments in text order, each `[text, provenance]`.
async function stored() {
  const raw = await admin.documents.get(documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const body = tl.text?.body ?? '';
  const of = (role) =>
    (tl.tokenLayers.find((l) => roleOf(l) === role)?.tokens || [])
      .slice()
      .sort((a, b) => a.begin - b.begin);
  return {
    body,
    sentences: of(ROLES.SENTENCE).map((t) => body.slice(t.begin, t.end)),
    segments: of(ROLES.TIME_ALIGNMENT).map((t) => [
      body.slice(t.begin, t.end),
      t.metadata?.provConfirmed ? 'confirmed' : (t.metadata?.prov ?? null),
    ]),
  };
}

const audit = async () =>
  (await admin.documents.audit(documentId))
    .slice()
    .sort((a, b) => (a.endTime || a.time).localeCompare(b.endTime || b.time));

test.beforeAll(async () => {
  admin = new PlaidClient(CORE, readToken().token);
  ({ projectId } = await createScratchProject({
    name: `transcribe rerun ${Date.now()}`,
    docName: 'other',
    body: 'x',
  }));
  documentId = (await admin.documents.create(projectId, 'rerun')).id;
  await admin.documents.uploadMedia(
    documentId,
    new File([wavBytes(6)], 'rerun.wav', { type: 'audio/wav' }),
  );
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plaid-e2e-whisper-'));
  hear(FIRST);
  let output = '';
  const child = spawn(
    agentPython(),
    [path.join(REPO, 'plaid-igt', 'e2e', 'fakeWhisperService.py'), projectId, '--url', CORE],
    {
      cwd: dir,
      env: {
        ...process.env,
        PYTHONPATH: path.join(REPO, 'plaid-client-py', 'src'),
        FAKE_WHISPER_SEGMENTS: path.join(dir, 'heard.json'),
        PLAID_SERVICE_TOKEN: readToken().token,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const exited = new Promise((resolve) => child.on('exit', resolve));
  service = {
    log: () => output,
    stop: async () => {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
      await exited;
      clearTimeout(timer);
    },
  };
  await expect
    .poll(
      async () =>
        (await admin.messages.discoverServices(projectId)).some(
          (s) => s.serviceId === SERVICE_ID && s.online,
        ),
      { timeout: 30_000, message: () => service.log() },
    )
    .toBe(true);
});

test.afterAll(async () => {
  await service?.stop();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  if (projectId) await admin.projects.delete(projectId).catch(() => {});
});

async function transcribe(page, { overwrite = false } = {}) {
  await page.getByRole('button', { name: 'Speech-to-text' }).click();
  const dialog = page.getByRole('dialog');
  // Whisper asks for speech detection first, so Detect speech starts ticked
  // only on a document with no segment and no proposal yet. A rerun starts
  // with it off, and is tested as it comes. This spec's first run hears the
  // whole recording too, so there it is turned off.
  const detectFirst = dialog.getByRole('checkbox', { name: 'Detect speech' });
  if ((await stored()).segments.length === 0) {
    await expect(detectFirst).toBeChecked();
    await detectFirst.uncheck();
  } else {
    await expect(detectFirst).not.toBeChecked();
  }
  await expect(dialog).toContainText(
    'A new segment replaces a machine segment under it that nobody has checked.',
  );
  // The service's options are under Options on the Transcribe line.
  await dialog
    .getByRole('group', { name: 'Transcribe' })
    .getByRole('button', { name: 'Options' })
    .click();
  const box = dialog.getByRole('switch', {
    name: 'Replace segments a person made, checked or annotated',
  });
  await expect(box).not.toBeChecked();
  if (overwrite) await box.check();
  await dialog.getByRole('button', { name: 'Transcribe', exact: true }).click();
  await expect(dialog).toHaveCount(0, { timeout: 15_000 });
}

test('a second run replaces the unchecked segments and leaves the one a person rewrote', async ({
  page,
}) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(page.getByRole('button', { name: 'Speech-to-text' })).toBeEnabled({
    timeout: 20_000,
  });

  await transcribe(page);
  await expect(page.getByText('Added 3 segments.')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByLabel('Segment 3 text')).toBeVisible();
  expect((await stored()).segments).toEqual([
    ['uno dos', 'inferred'],
    ['tres', 'inferred'],
    ['cuatro cinco', 'inferred'],
  ]);

  // Row 2: "tres" becomes "tres!", which makes it the person's.
  const text = page.getByLabel('Segment 2 text');
  await text.click();
  await text.press('End');
  await text.pressSequentially('!');
  await text.press('Enter');
  await expect
    .poll(async () => (await stored()).segments[1], { timeout: 10_000 })
    .toEqual(['tres!', null]);
  await expect(page.getByLabel('Segment 2 text')).not.toHaveClass(/plaid-prov--machine/);

  const beforeSecond = await stored();
  const entriesBefore = (await audit()).length;
  hear(SECOND);
  await transcribe(page);
  await expect(
    page.getByText(
      'Added 2 segments. Replaced 2 segments already here. Left 1 segment alone that a person made, checked or annotated, or whose sentence holds other text (“Replace segments a person made, checked or annotated” replaces it).',
    ),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByLabel('Segment 1 text')).toHaveValue('one two', { timeout: 15_000 });
  await expect(page.getByLabel('Segment 2 text')).toHaveValue('tres!');
  await expect(page.getByLabel('Segment 3 text')).toHaveValue('four five');
  await expect(page.getByLabel('Segment 1 text')).toHaveClass(/plaid-prov--machine/);
  await expect(page.getByLabel('Segment 2 text')).not.toHaveClass(/plaid-prov--machine/);
  const afterSecond = await stored();
  expect(afterSecond).toEqual({
    body: 'one two tres! four five',
    sentences: ['one two', ' tres!', ' four five'],
    segments: [
      ['one two', 'inferred'],
      ['tres!', null],
      ['four five', 'inferred'],
    ],
  });

  // The run is one entry in History, and restoring to the entry before it
  // gives back the document as it was.
  const log = await audit();
  expect(log).toHaveLength(entriesBefore + 1);
  expect(log.at(-1).message).toMatch(/^Transcribe audio \(Whisper ASR\)/);
  const at = log[entriesBefore - 1];
  await admin.documents.restore(documentId, at.endTime || at.time);
  expect(await stored()).toEqual(beforeSecond);
  await page.reload();
  await expect(page.getByLabel('Segment 1 text')).toHaveValue('uno dos', { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('Data integrity issue detected')).toHaveCount(0);

  // The same run again, then once more with nothing new: nothing changes.
  await transcribe(page);
  await expect(page.getByLabel('Segment 1 text')).toHaveValue('one two', { timeout: 30_000 });
  expect(await stored()).toEqual(afterSecond);
  const entriesSame = (await audit()).length;
  await transcribe(page);
  await expect(page.getByText('Nothing new to transcribe')).toBeVisible({ timeout: 30_000 });
  await expect(
    page.getByText(
      'Left 1 segment alone that a person made, checked or annotated, or whose sentence holds other text (“Replace segments a person made, checked or annotated” replaces it). Kept 2 segments that came out the same.',
    ),
  ).toBeVisible();
  expect(await stored()).toEqual(afterSecond);
  expect((await audit()).length).toBe(entriesSame);

  // Overwrite replaces the person's row too.
  await transcribe(page, { overwrite: true });
  await expect(page.getByLabel('Segment 2 text')).toHaveValue('three', { timeout: 30_000 });
  expect((await stored()).segments).toEqual([
    ['one two', 'inferred'],
    ['three', 'inferred'],
    ['four five', 'inferred'],
  ]);
  await page.reload();
  await expect(page.getByLabel('Segment 3 text')).toHaveValue('four five', { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('Data integrity issue detected')).toHaveCount(0);
});

test("a second person's edit to a row a run replaces is not saved, and both end on valid data", async ({
  page,
  browser,
}, testInfo) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(page.getByRole('button', { name: 'Speech-to-text' })).toBeEnabled({
    timeout: 20_000,
  });
  // Three machine segments, whatever the test before left.
  hear(SECOND);
  await transcribe(page, { overwrite: true });
  await expect(page.getByLabel('Segment 3 text')).toHaveValue('four five', { timeout: 30_000 });

  const email = `rerun-${Date.now().toString(36)}@example.org`;
  const session = await signInAdmin(CORE);
  await session.users.create(email, 'rerun-pass-1', false, 'Rerun B');
  await admin.projects.addWriter(projectId, email);
  const { token } = await PlaidClient.login(CORE, email, 'rerun-pass-1');
  const otherContext = await browser.newContext({ baseURL: testInfo.project.use.baseURL });
  const other = await otherContext.newPage();
  try {
    await seedAuth(other, { token, userId: email, isAdmin: false });
    await other.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
    await expect(other.getByLabel('Segment 3 text')).toBeVisible({ timeout: 20_000 });

    // The third row is the second person's.
    const theirs = other.getByLabel('Segment 3 text');
    await theirs.click();
    await theirs.press('End');
    await theirs.pressSequentially('!');
    await theirs.press('Enter');
    await expect
      .poll(async () => (await stored()).segments[2], { timeout: 10_000 })
      .toEqual(['four five!', null]);

    hear(
      [
        { text: ' uno', start: 0.0, end: 1.5 },
        { text: ' dos', start: 1.5, end: 3.0 },
        { text: ' tres', start: 3.0, end: 4.5 },
      ],
      4,
    );
    await transcribe(page);
    // While the run holds the document, the second person rewrites the first
    // row, which the run is replacing. The dumb outcome: the run's text
    // stands, and the second person is told their edit was not saved, with
    // its text, as for any edit to something changed elsewhere.
    await expect(page.locator('[data-run-banner]')).toBeVisible();
    const first = other.getByLabel('Segment 1 text');
    await first.click();
    await first.press('End');
    await first.pressSequentially('?');
    await first.press('Enter');

    await expect(page.getByText('Added 2 segments. Replaced 2 segments already here.')).toBeVisible(
      {
        timeout: 30_000,
      },
    );
    await expect(other.getByText('Not saved, 0:00.000 to 0:01.500: one two?')).toBeVisible({
      timeout: 15_000,
    });
    expect((await stored()).segments).toEqual([
      ['uno', 'inferred'],
      ['dos', 'inferred'],
      ['four five!', null],
    ]);
    await expect(other.getByLabel('Segment 1 text')).toHaveValue('uno', { timeout: 15_000 });
    for (const p of [page, other]) {
      await p.reload();
      await expect(p.getByLabel('Segment 3 text')).toHaveValue('four five!', { timeout: 20_000 });
      await p.waitForLoadState('networkidle');
      await expect(p.getByText('Data integrity issue detected')).toHaveCount(0);
    }
  } finally {
    await otherContext.close();
    await session.users.delete(email).catch(() => {});
  }
});

// REV-RERUN S1. A correction typed on the Baseline tab stamps the segment as
// the same edit in its Media row does (PROVFIX), so the next run keeps it.
test('a segment whose text a person corrected on Baseline is kept', async ({ page }) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(page.getByRole('button', { name: 'Speech-to-text' })).toBeEnabled({
    timeout: 20_000,
  });
  hear(FIRST);
  await transcribe(page, { overwrite: true });
  await expect(page.getByLabel('Segment 2 text')).toHaveValue('tres', { timeout: 30_000 });

  // "tres" becomes "trees" on the Baseline tab.
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=baseline`);
  await page.getByRole('button', { name: 'Edit text' }).click();
  const box = page.getByPlaceholder('Type or paste the text');
  await box.click();
  const at = (await stored()).body.indexOf('tres') + 2;
  await box.evaluate((el, u) => el.setSelectionRange(u, u), at);
  await page.keyboard.type('e');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(async () => (await stored()).segments[1][0]).toBe('trees');

  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  hear(SECOND);
  await transcribe(page);
  await expect(page.getByLabel('Segment 1 text')).toHaveValue('one two', { timeout: 30_000 });
  expect((await stored()).segments.map(([text]) => text)).toEqual([
    'one two',
    'trees',
    'four five',
  ]);
});
